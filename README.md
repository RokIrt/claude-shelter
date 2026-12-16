# Claude Shelter

**Watch your Claude Code agents at work, as little robots in a retro pixel-art underground shelter.**

![The shelter at rush hour: robots working at four model machines, the reactor humming below](docs/screenshots/rush-hour.png)

## What is this?

When you use [Claude Code](https://claude.com/claude-code), Claude often works on several things at once: one main agent talks to you, and it can send out helper agents (subagents) to research, write code or review. That all happens out of sight, in a terminal.

Claude Shelter turns it into something you can watch. It opens a small window showing a cutaway of an underground shelter, a cosy little world where:

- **Every agent is a robot worker.** The main agent wears a yellow hard hat; helpers wear a headset, a head-lamp or a green eyeshade depending on their job.
- **Every Claude model is a machine.** Fable is a glass dome full of crackling coils, Opus a huge mainframe with pumping pistons and tape reels, Sonnet an assembly line with robot arms, and Haiku a tidy card sorter. Other models get a machine of their own too.
- **Where a robot stands tells you what it is doing.**
  - Working: at its model's machine.
  - Waiting for you to answer: in the **control room**.
  - Session left alone for an hour: on the sofa in the **lounge**.
  - Gone for a day: it leaves the shelter.
- **A staff bus runs on the surface.** New robots arrive on it and walk into the hatch house above the elevator; robots that have clocked off wait in the hatch house until three have gathered, then a bus takes them away. Up there, day and night take turns every 20 minutes.
- **A question pops up in a speech bubble.** When an agent asks you something (a multiple-choice question in Claude Code), a comic-strip bubble appears over its head; click it to read the question and its options. With the question hook installed (below) you can answer right there.
- **Work is visible.** Crates (what Claude reads) roll in on the belts, packages (what Claude writes) roll out, and the busier a machine is, the faster it runs.
- **A full head makes a short temper.** Every agent has a context limit that follows the context window of its model: 400k tokens on a model with a 1M window (where Claude Code compacts a conversation by default), the whole window on an older model with 200k. At 80 % of its limit the robot turns **angry**: a scowl and a red anger mark by its head. At 92 % it is **furious** (gritted teeth, steam from its head), and once it is over the limit it is **raging** (red screen, shouting, trembling) and the shelter raises a warning. Compact or clear the conversation and it is calm again.

  | Model's context window | Models | Limit | Angry | Furious | Raging |
  |---|---|---|---|---|---|
  | 1M | Fable, Mythos, Opus 4.7 and later, Sonnet 5 and later, Haiku 5.5, any `[1m]` variant, unknown models | 400k | 320k | 368k | over 400k |
  | 200k | Opus 4.6 and earlier, Sonnet 4.6 and earlier, Haiku 4.5 and earlier | 200k | 160k | 184k | (the window is full) |

  An agent holding more than 200k is on a 1M window whatever its model is called. The limit is Claude Code's default, not your own setting: if you raised the auto-compact window (`/autocompact 1M`), your agents can grow past 400k, and they rage about it.

### Your usage limits become the drama

Claude plans come with usage limits. Instead of a dry percentage, the shelter shows them as the state of its power plant:

| What happens to your usage | What happens in the shelter |
|---|---|
| A model's limit is projected to run out before its reset | That machine starts to smoke: a wisp at first, then thick columns and smoke pooling under the ceiling as the end comes nearer |
| Your session limit (or the weekly one) is projected to run out before its reset | The central reactor starts to smoke, the same way, and so does every machine an agent is using |
| A model's own limit is getting close | That machine runs hot and starts to steam |
| A model's limit is used up | That machine catches fire, and the other machines keep going |
| Your 5-hour session limit is used up | The switchboard trips; amber emergency lights and a countdown to the reset |
| Your weekly limit is getting close | The reactor in the basement runs hotter and hotter |
| Your weekly limit is used up | Reactor meltdown: red emergency power, smoke up the elevator shaft |
| You have extra usage credits | A backup generator kicks in and keeps the lights on |
| A limit resets | Repair crews cheer, the fire goes out, the machines restart |

It also tells you in plain sentences what is coming, for example *"Fable machine projected to overheat in 2 hours"* or *"Central power will run out 18 hours before reset"*, and a **what-if** slider lets you see what would happen if you worked twice as hard (or half as hard).

Normal days are calm and cosy, a single fire is more funny than scary, and a weekly meltdown is a proper spectacle.

<table>
  <tr>
    <td><img src="docs/screenshots/machine-fire.png" alt="The Fable machine on fire while the rest of the shelter keeps working"></td>
    <td><img src="docs/screenshots/power-trip.png" alt="The switchboard has tripped: amber lights and a reset countdown in every room"></td>
  </tr>
  <tr>
    <td align="center"><b>Machine fire:</b> one model's limit is used up</td>
    <td align="center"><b>Power trip:</b> the session limit is used up</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/meltdown.png" alt="Reactor meltdown: red emergency lighting and smoke rising from the reactor"></td>
    <td><img src="docs/screenshots/compact.png" alt="The narrow one-column layout for a side pane" width="240"></td>
  </tr>
  <tr>
    <td align="center"><b>Meltdown:</b> the weekly limit is used up</td>
    <td align="center"><b>Narrow layout</b> to keep beside your terminal</td>
  </tr>
</table>

### Click on anything

Click a robot to see what it is doing, which agent sent it, which model it runs on and how many tokens it has used. Click a machine, the switchboard or the reactor to see that limit, when it resets and the forecast.

![The full app: the shelter, the allowance meters on top and an inspector panel describing the selected robot](docs/screenshots/app.jpg)

### Or keep it in your terminal

There is also a text version that fits in a terminal pane next to Claude Code:

```
 TOKEN SHELTER  SIM: Calm shift                     [POWER NORMAL]
╔═╤═ CONTROL ROOM ═══════════════════════════════════════════════╗
║ │ @  docs-site                asleep 14m    Sonnet   -         ║
║ ├─ LOUNGE ─────────────────────────────────────────────────────╢
║ │ @  old-spike                asleep 3h     Haiku    -         ║
║ ├─ MACHINES ───────────────────────────────────────────────────╢
║ │ Fable   ▂▅█ █████▌░░░░░░░░  39% run  rst 3d 4h            @p ║
║ │    lasts to reset, ~15% spare                                ║
║ │ Opus    ▂▅█ ██▌░░░░░░░░░░░  18% run  rst 3d 4h             v ║
║ │ Sonnet  ▂▅█ █▌░░░░░░░░░░░░   9% run  rst 3d 4h            pp ║
║ │ Haiku   ▂▅█ ──────────── shared run  1.7k/min              r ║
║ ├─ POWER ROOM ─────────────────────────────────────────────────╢
║ │ Session ╞═╡ ███░░░░░░░░░░░  22% ok   rst 2h 12m              ║
╠═╧═ REACTOR ════════════════════════════════════════════════════╣
║   Weekly  (░) ████▌░░░░░░░░░  31% ok   rst 3d 4h               ║
╚════════════════════════════════════════════════════════════════╝
```

## Your data stays on your computer

- The shelter only reads files Claude Code already keeps on your machine (in `~/.claude`). It never changes them; only `npm run hook:install`, which you run yourself, adds one entry to your settings.
- It runs a small web server that only your own computer can reach (`127.0.0.1`). Nothing is uploaded anywhere.
- To read your usage limits it asks the Claude Code command line (`claude -p /usage`) about once a minute. That does not send a prompt to Claude.
- The one exception to read-only: if you install the question hook, answers you send from the shelter page go to the waiting Claude Code session. Without the hook, nothing in the shelter can change anything.

## Try it

You need [Node.js](https://nodejs.org) 20 or newer. To see your own agents you also need Claude Code installed and logged in. Nothing else to install: the project has no dependencies.

```sh
git clone https://github.com/RokIrt/claude-shelter.git
cd claude-shelter
npm start
```

Then open <http://127.0.0.1:4780> in your browser (or run `node server.mjs --open` to open it for you).

**No Claude Code? Just curious?** Run the built-in demo instead. It plays a two-minute tour of every event, from quiet work to a full meltdown:

```sh
npm run sim
```

You can switch between your live data and the demo scenarios from the **Controls** panel on the page at any time.

**Terminal view:** with the shelter running, open a second terminal and run `npm run tui`. Or try it without a server: `node bin/shelter-tui.mjs --sim tour`.

Sound is off by default; turn it on with the **Sound** button. There is no background noise: you only hear events, such as an agent arriving, getting to work, stopping to wait for you, asking a question or losing its temper, a machine starting to smoke, and a limit being reached or reset.

## Answer agents' questions in the shelter

When Claude Code asks you a multiple-choice question, the shelter can take it: click the speech bubble, pick an answer and send it, and the agent carries on. This needs a small hook in your Claude Code settings:

```sh
npm run hook:install      # adds the hook to ~/.claude/settings.json (a backup is kept)
npm run hook:uninstall    # takes it out again
```

Sessions started after installing use it. How it behaves:

- While the shelter waits for your click, the question is **not** shown in the terminal. It waits up to 60 seconds (`questionWaitSec`), or until you press **Answer in terminal**; then the terminal asks as usual.
- If the shelter is not running, the hook steps aside at once and nothing changes.
- Only the shelter page itself can send answers, and only answers that match the question's options (or your own words).

## Settings

Copy `shelter.config.example.json` to `shelter.config.json` to change:

- `port`: the web server's port (default `4780`)
- `usageIntervalSec`: how often to read your usage limits (default every `60` seconds, at least `15`, at most `3600`)
- `questionWaitSec`: how long a question waits for your answer in the shelter before the terminal asks it (default `60`, at most `90`)
- `extraModels`: give other models their own name, colours and machine design

## How it works (for the curious)

- **Collector** (`src/collector`): watches Claude Code's local session files, transcripts and subagent records, counts tokens per agent and model, notes how big each agent's context is (what its latest request was sent), and reads your plan's usage limits with `claude -p /usage`. Usage history is kept in `.data/` to work out burn rates.
- **Forecasts** (`src/shared`): a burn rate from recent readings projects when each limit runs out and whether it lasts until the reset. The same code turns the raw facts into the shelter's state (heat, smoke, fires, power, tempers) and events (arrivals, resets).
- **Shelter** (`src/world`, `src/gfx`): everything is drawn pixel by pixel into a small 64-colour framebuffer with a few lighting modes (normal, amber, emergency red, dark), then scaled up in the browser. All the art is drawn in code; there are no image files.
- **Browser app** (`public/app`): the page, the panels and a small synthesizer for the event sounds.
- **Terminal view** (`src/tui`): the same state rendered as text.

No build step and no npm packages: plain JavaScript modules that run in Node and the browser.

```sh
npm test                                          # run the test suite
node tools/snap.mjs tour 88 full out/frame.png 2  # render a demo frame to a PNG
```

## Disclaimer

Claude Shelter is an unofficial fan project. It is not made, endorsed or supported by Anthropic. Claude and Claude Code are trademarks of Anthropic.

## License

[MIT](LICENSE)
