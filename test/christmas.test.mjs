// The Christmas switch: 24 December to 6 January inclusive, every year, by the local calendar.
//   node --test test/christmas.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isChristmas } from '../src/world/christmas.mjs';

test('Christmas is on from 24 December to 6 January, every year', () => {
  for (const y of [2026, 2027, 2028]) {
    assert.equal(isChristmas(new Date(y, 11, 23, 23, 59, 59).getTime()), false, `23 Dec ${y}`);
    assert.equal(isChristmas(new Date(y, 11, 24).getTime()), true, `24 Dec ${y}`);
    assert.equal(isChristmas(new Date(y, 11, 31, 23, 59, 59).getTime()), true, `31 Dec ${y}`);
    assert.equal(isChristmas(new Date(y + 1, 0, 6, 23, 59, 59).getTime()), true, `6 Jan ${y + 1}`);
    assert.equal(isChristmas(new Date(y + 1, 0, 7).getTime()), false, `7 Jan ${y + 1}`);
    assert.equal(isChristmas(new Date(y, 6, 1).getTime()), false, `1 Jul ${y}`);
  }
  assert.equal(isChristmas(NaN), false);
});
