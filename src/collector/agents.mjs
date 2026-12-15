// Turns live sessions and their subagents into AgentInfo records.
import fs from 'node:fs';
import path from 'node:path';
import { BUILTIN_MODELS, modelKeyOf } from '../shared/models.mjs';
import { JsonlTail } from './tail.mjs';
import { TranscriptStats, withAgentType } from './transcript.mjs';
import { SessionReader, findTranscript, isSafeId } from './sessions.mjs';

/** How long a finished subagent stays listed (status 'done') so it can be seen leaving. */
export const DONE_LINGER_MS = 30_000;
const TRANSCRIPT_RETRY_MS = 2_000;
const SETTINGS_TTL_MS = 10_000;
const META_FILE = /^agent-(.+)\.meta\.json$/;

/** One line, at most `max` characters. */
export function clip(text, max = 80) {
  if (typeof text !== 'string') return null;
  const s = text.replace(/\s+/g, ' ').trim();
  if (!s) return null;
  return s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;
}

/** When the file was written, and a version that changes whenever it is; nulls when it cannot be read. */
function statOf(file) {
  try {
    const st = fs.statSync(file);
    return { writtenAt: st.mtimeMs, version: `${st.mtimeMs}:${st.size}` };
  } catch {
    return { writtenAt: null, version: null };
  }
}

function listDir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function readJson(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

/**
 * One run of the Workflow tool. Its agents live in a folder of their own, and unlike other
 * subagents their meta files never say `finished`: the run's journal records each result, and
 * the run's state file is written once the whole run is over. (An agent that failed is in
 * neither while the run goes on; its transcript ends in an API error.)
 */
class WorkflowRun {
  constructor(sessionDir, runId) {
    this.dir = path.join(sessionDir, 'subagents', 'workflows', runId);
    this.stateFile = path.join(sessionDir, 'workflows', `${runId}.json`);
    this.journal = new JsonlTail(path.join(this.dir, 'journal.jsonl'));
    this.results = new Set();   // agentIds that handed in their result
    this.endedAt = null;        // when the state file was written
  }

  poll() {
    this.journal.poll((line) => {
      try {
        const entry = JSON.parse(line);
        if (entry?.type === 'result') this.results.add(entry.agentId);
      } catch { /* not a line we know */ }
    }, () => this.results.clear());
    this.endedAt = statOf(this.stateFile).writtenAt;
  }

  /** startedAt: when the agent's meta file was written (a resumed run has agents newer than its end) */
  isOver(agentId, startedAt) {
    return this.results.has(agentId) || (this.endedAt != null && startedAt <= this.endedAt);
  }
}

export class AgentTracker {
  /**
   * @param {{configDir:string, extraModels?:object[], isAlive?:(pid:number)=>boolean,
   *          excludeCwds?:Iterable<string>, excludePids?:()=>Iterable<number>,
   *          doneLingerMs?:number}} opts
   */
  constructor({ configDir, extraModels = [], isAlive, excludeCwds, excludePids, doneLingerMs = DONE_LINGER_MS }) {
    this.configDir = configDir;
    this.extraModels = extraModels;
    this.doneLingerMs = doneLingerMs;
    this.reader = new SessionReader({ configDir, isAlive, excludeCwds, excludePids });
    this.knownKeys = new Set([...extraModels, ...BUILTIN_MODELS].map((m) => m.key));
    this.sessions = new Map();   // sessionId -> session state
    this.settings = { at: -Infinity, model: null };
  }

  /**
   * Re-read whatever changed on disk and list the agents as of `now`.
   * @returns {import('../shared/contract.mjs').AgentInfo[]}
   */
  update(now) {
    const live = this.reader.read();
    const liveIds = new Set(live.map((s) => s.sessionId));
    // A session that is gone takes its subagents with it.
    for (const id of this.sessions.keys()) if (!liveIds.has(id)) this.sessions.delete(id);

    const agents = [];
    for (const session of live) {
      let state = this.sessions.get(session.sessionId);
      if (!state) {
        state = {
          firstSeenAt: now, transcript: null, tail: null, lookedAt: -Infinity,
          stats: new TranscriptStats({ main: true }),
          // ignored: agentId -> version of its meta file when it was set aside
          subs: new Map(), ignored: new Map(), baselined: false,
          runs: new Map(),   // runId -> WorkflowRun
        };
        this.sessions.set(session.sessionId, state);
      }
      this.#readMain(session, state, now);
      this.#scanSubagents(session, state, now);
      agents.push(...this.#describe(session, state, now));
    }
    return agents;
  }

  #readMain(session, state, now) {
    if (state.tail && !state.tail.exists) {
      state.transcript = null;
      state.tail = null;
    }
    if (!state.transcript && now - state.lookedAt >= TRANSCRIPT_RETRY_MS) {
      state.lookedAt = now;
      state.transcript = findTranscript(this.configDir, session.sessionId, session.cwd);
      if (state.transcript) {
        state.tail = new JsonlTail(state.transcript);
        state.stats.reset();
      }
    }
    state.tail?.poll((line) => state.stats.consumeLine(line), () => state.stats.reset());
  }

  #scanSubagents(session, state, now) {
    if (!state.transcript) return;   // subagents live next to the transcript
    const baseline = !state.baselined;
    const present = new Set();
    for (const { agentId, dir, run } of this.#subagentFiles(session, state)) {
      present.add(agentId);
      let sub = state.subs.get(agentId);
      // A run writes an agent's meta file once, so there is no news in it (and a run can
      // have a thousand agents).
      if (run && (sub || state.ignored.has(agentId))) continue;

      // The meta file is only re-read when it was rewritten. That is also how an agent
      // that was set aside (finished, dropped) comes back: its meta loses `finished`.
      const metaFile = path.join(dir, `agent-${agentId}.meta.json`);
      const { version, writtenAt } = statOf(metaFile);
      const known = sub ? sub.metaVersion : state.ignored.get(agentId);
      if (version != null && version === known) continue;
      const meta = readJson(metaFile);
      if (!meta) continue;   // being written; look again next time
      const finished = run ? run.isOver(agentId, writtenAt) : meta.finished === true;

      if (!sub) {
        const setAside = state.ignored.has(agentId);
        // Finished before anyone was watching, or still finished since it was set aside.
        if (finished && (baseline || setAside)) {
          state.ignored.set(agentId, version);
          continue;
        }
        state.ignored.delete(agentId);
        // A new tail reads the whole transcript, so its totals are complete.
        sub = {
          agentId, meta, metaVersion: version, firstSeenAt: now, finishedAt: null,
          run, metaWrittenAt: writtenAt,
          tail: new JsonlTail(path.join(dir, `agent-${agentId}.jsonl`)),
          stats: new TranscriptStats(),
        };
        state.subs.set(agentId, sub);
      } else {
        sub.meta = meta;
        sub.metaVersion = version;
      }
      if (finished) sub.finishedAt ??= now;
      else sub.finishedAt = null;   // running, or resumed while clocking out
    }
    state.baselined = true;

    for (const [agentId, sub] of state.subs) {
      if (!present.has(agentId) || (sub.finishedAt != null && now - sub.finishedAt >= this.doneLingerMs)) {
        state.subs.delete(agentId);
        if (present.has(agentId)) state.ignored.set(agentId, sub.metaVersion);
        continue;
      }
      sub.tail.poll((line) => sub.stats.consumeLine(line), () => sub.stats.reset());
      if (sub.run) {
        // Failed before it was ever seen at work. Once a limit is used up, every agent a run
        // still has to start ends like this, hundreds in a row: they are not worth a visit.
        if (sub.stats.failed && sub.firstSeenAt === now) {
          state.subs.delete(agentId);
          state.ignored.set(agentId, sub.metaVersion);
          continue;
        }
        if (sub.stats.failed || sub.run.isOver(agentId, sub.metaWrittenAt)) sub.finishedAt ??= now;
        else sub.finishedAt = null;
      }
      // Left unfinished by an earlier run of this session (crash, kill): its last entry
      // predates the process that owns the session now, so nothing is running it.
      if (baseline && sub.finishedAt == null && sub.stats.lastTs != null
        && session.startedAt != null && sub.stats.lastTs < session.startedAt) {
        state.subs.delete(agentId);
        state.ignored.set(agentId, sub.metaVersion);
      }
    }
  }

  /**
   * The session's subagents on disk: its own, and those of its workflow runs (run != null).
   * @returns {{agentId:string, dir:string, run:WorkflowRun|null}[]}
   */
  #subagentFiles(session, state) {
    const sessionDir = path.join(path.dirname(state.transcript), session.sessionId);
    const found = [];
    const collect = (dir, run) => {
      for (const name of listDir(dir)) {
        const agentId = META_FILE.exec(name)?.[1];
        if (agentId && isSafeId(agentId)) found.push({ agentId, dir, run });
      }
    };
    collect(path.join(sessionDir, 'subagents'), null);
    for (const runId of listDir(path.join(sessionDir, 'subagents', 'workflows'))) {
      if (!isSafeId(runId)) continue;
      let run = state.runs.get(runId);
      if (!run) state.runs.set(runId, run = new WorkflowRun(sessionDir, runId));
      run.poll();
      collect(run.dir, run);
    }
    return found;
  }

  #describe(session, state, now) {
    const { stats } = state;
    const project = session.cwd ? path.basename(session.cwd) || null : null;
    const mainModel = stats.model ?? stats.requestedModel ?? this.#defaultModel(now) ?? '';
    // An open question means it waits for the user, whatever the session file says.
    const waiting = session.status !== 'busy' || stats.question != null;
    const startedAt = session.startedAt ?? stats.firstTs ?? state.firstSeenAt;
    const main = {
      id: session.sessionId,
      sessionId: session.sessionId,
      parentId: null,
      kind: 'main',
      name: clip(session.name) ?? clip(stats.title) ?? project ?? 'session',
      agentType: null,
      project,
      model: mainModel,
      modelKey: this.#keyOf(mainModel),
      status: waiting ? 'waiting' : 'working',
      activity: waiting ? 'idle' : stats.activity ?? 'think',
      tool: stats.tool,
      task: clip(stats.title),
      startedAt,
      lastActiveAt: Math.max(startedAt, stats.lastTs ?? 0, session.statusUpdatedAt ?? 0),
      finishedAt: null,
      tokens: { ...stats.tokens },
      rate: stats.rate(now),
      context: stats.context,
      question: stats.question,
    };

    // Which agent made the tool call that spawned each subagent (nested agents).
    const spawner = new Map();
    for (const sub of state.subs.values()) {
      for (const toolUseId of sub.stats.spawned) spawner.set(toolUseId, `${session.sessionId}:${sub.agentId}`);
    }

    const subs = [];
    for (const sub of state.subs.values()) {
      const { meta, stats: s } = sub;
      const id = `${session.sessionId}:${sub.agentId}`;
      const agentType = typeof meta.agentType === 'string' && meta.agentType ? meta.agentType : null;
      const model = s.model ?? s.requestedModel ?? this.#alias(meta.model) ?? mainModel;
      const done = sub.finishedAt != null;
      const subStarted = s.firstTs ?? sub.firstSeenAt;
      const parent = spawner.get(meta.toolUseId);
      subs.push({
        id,
        sessionId: session.sessionId,
        parentId: parent && parent !== id ? parent : main.id,
        kind: 'sub',
        name: clip(meta.description) ?? agentType ?? sub.agentId,
        agentType,
        project,
        model,
        modelKey: this.#keyOf(model),
        status: done ? 'done' : 'working',
        activity: done ? 'idle' : withAgentType(s.activity ?? 'think', agentType),
        tool: s.tool,
        task: clip(meta.description),
        startedAt: subStarted,
        lastActiveAt: Math.max(subStarted, s.lastTs ?? 0),
        finishedAt: sub.finishedAt,
        tokens: { ...s.tokens },
        rate: s.rate(now),
        context: s.context,
        question: s.question,
      });
    }
    subs.sort((a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1));
    return [main, ...subs];
  }

  #keyOf(model) {
    return model ? modelKeyOf(model, this.extraModels) : 'unknown';
  }

  /** A model alias ('haiku', 'opus[1m]') is only trusted when it names a machine we know. */
  #alias(alias) {
    if (typeof alias !== 'string' || !alias.trim()) return null;
    return this.knownKeys.has(modelKeyOf(alias, this.extraModels)) ? alias.trim() : null;
  }

  /** The user's default model, for a session that has not made a request yet. */
  #defaultModel(now) {
    if (now - this.settings.at >= SETTINGS_TTL_MS || now < this.settings.at) {
      const settings = readJson(path.join(this.configDir, 'settings.json'));
      this.settings = { at: now, model: this.#alias(settings?.model) };
    }
    return this.settings.model;
  }
}
