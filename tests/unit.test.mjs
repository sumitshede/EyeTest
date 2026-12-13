// Unit tests of the rules and maths. Run with: node --test tests/unit.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import * as acuity from '../js/acuity.js';
import { RULES, MAX_TRIALS, RECHECK_EXTRA, evaluate, startIndexFor, expectIndexFor, pickGlyph } from '../js/staircase.js';
import * as store from '../js/store.js';
import * as report from '../js/report.js';
import { SETS, POOLS, SYMBOLS, inSet, glyphName } from '../js/glyphs.js';
import { VERSION } from '../js/version.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const near = (actual, expected, tolerance, label) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, (label || 'value') + ': ' + actual + ' is not within ' + tolerance + ' of ' + expected);

// A storage like localStorage, kept in memory
function memory(initial) {
  const map = new Map(Object.entries(initial || {}));
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); }
  };
}

function dailySession(id, stamp, results, extra) {
  return Object.assign({
    id,
    startedAt: stamp,
    mode: 'auto',
    distanceM: 3,
    glasses: true,
    charset: 'letters',
    screen: { pxPerMm: acuity.SCREENS.ipad.pxPerMm, source: 'ipad' },
    runs: Object.entries(results).map(([eye, logMAR]) => ({
      eye,
      result: { logMAR, floor: false, ceiling: logMAR === null, capped: false, limit: logMAR === null ? 1.2 : null, rechecks: 0 },
      trials: [
        { logMAR: 1.0, sizeMm: 43.63, glyph: 'H', correct: true },
        { logMAR: 0.8, sizeMm: 27.53, glyph: 'K', correct: true },
        { logMAR: 0.6, sizeMm: 17.37, glyph: 'D', correct: false }
      ]
    })),
    shows: []
  }, extra || {});
}

function freeSession(id, stamp) {
  return {
    id,
    startedAt: stamp,
    mode: 'free',
    distanceM: 3,
    glasses: true,
    charset: 'free',
    screen: { pxPerMm: acuity.SCREENS.ipad.pxPerMm, source: 'card' },
    runs: [],
    shows: [
      { glyph: 'A', sizePx: 120, sizeMm: 23.09, logMAR: 0.72, fg: '#000000', bg: '#ffffff', eye: 'B', correct: true },
      { glyph: 'star', sizePx: 120, sizeMm: 23.09, logMAR: 0.72, fg: '#ff0000', bg: '#ffff00', eye: 'R', correct: false },
      { glyph: '8', sizePx: 60, sizeMm: 11.55, logMAR: 0.42, fg: '#000000', bg: '#ffffff', eye: 'L', correct: true }
    ]
  };
}

/* ---------- vision maths ---------- */

test('a 6/6 character covers 5 minutes of arc', () => {
  near(acuity.MM_PER_METRE, 1.4544, 0.0001);
  near(acuity.heightMm(0, 6), 8.727, 0.001, '6/6 at 6 m');
  near(acuity.heightMm(0, 3), 4.363, 0.001, '6/6 at 3 m');
  near(acuity.heightMm(1.0, 6), 87.27, 0.01, '6/60 at 6 m');
  near(acuity.heightMm(0.3, 3), 8.706, 0.001, '6/12 at 3 m');
});

test('height and logMAR convert both ways', () => {
  for (const distance of [1, 2, 3, 6]) {
    for (let tenths = -3; tenths <= 13; tenths++) {
      near(acuity.logMARForHeight(acuity.heightMm(tenths / 10, distance), distance), tenths / 10, 1e-9);
    }
  }
});

test('6/x text uses the usual chart values', () => {
  assert.equal(acuity.snellen(0), '6/6');
  assert.equal(acuity.snellen(0.1), '6/7.5');
  assert.equal(acuity.snellen(0.2), '6/9.5');
  assert.equal(acuity.snellen(0.3), '6/12');
  assert.equal(acuity.snellen(1.0), '6/60');
  assert.equal(acuity.snellen(-0.1), '6/4.8');
  assert.equal(acuity.snellen(0.30000000000000004), '6/12');
  assert.equal(acuity.snellen(0.25), '6/11');
  assert.equal(acuity.snellen(0.05), '6/6.7');
  assert.equal(acuity.snellen(0.72), '6/31');
});

test('levels fit the screen and run from big to small', () => {
  const ipad = acuity.SCREENS.ipad.pxPerMm;
  const at3 = acuity.levelsFor({ distanceM: 3, pxPerMm: ipad, maxPx: 450 });
  assert.equal(at3[0], 1.2);
  assert.equal(at3[at3.length - 1], -0.3);
  assert.equal(at3.length, 16);
  const at1 = acuity.levelsFor({ distanceM: 1, pxPerMm: ipad, maxPx: 450 });
  assert.equal(at1[at1.length - 1], 0, 'at 1 m an iPad cannot draw below 6/6');
  for (const [distance, levels] of [[3, at3], [1, at1]]) {
    levels.forEach((level, index) => {
      const px = acuity.heightMm(level, distance) * ipad;
      assert.ok(px <= 450 && px >= acuity.MIN_PX, 'level ' + level + ' is ' + px + ' points');
      if (index) near(levels[index - 1] - level, 0.1, 1e-9, 'step');
      assert.ok(!Object.is(level, -0), 'no minus zero');
    });
  }
  assert.deepEqual(acuity.levelsFor({ distanceM: 3, pxPerMm: ipad, maxPx: 5 }), []);
});

test('lines better or worse', () => {
  assert.equal(acuity.linesBetter(0.3, 0.2), 1);
  assert.equal(acuity.linesBetter(0.2, 0.4), -2);
  assert.equal(acuity.linesBetter(0.2, 0.2), 0);
  assert.equal(acuity.linesBetter(0.22, 0.2), 0);
});

/* ---------- the rule of the automatic test ---------- */

// A child who reads every size down to threshold (an index) and nothing smaller
function runObserver(config, threshold) {
  const answers = [];
  const shownAt = [];
  for (;;) {
    const position = evaluate(config, answers);
    if (position.done) return { result: position.result, answers, shownAt };
    assert.ok(position.index >= 0 && position.index < config.levelCount, 'index in range');
    shownAt.push(position.index);
    answers.push(position.index <= threshold);
    assert.ok(answers.length <= MAX_TRIALS, 'the test must end');
  }
}

test('a steady reader gets exactly the smallest size he reads', () => {
  let longest = 0;
  for (const [name, rule] of Object.entries(RULES)) {
    for (let levelCount = 1; levelCount <= 17; levelCount++) {
      for (let startIndex = 0; startIndex < levelCount; startIndex++) {
        for (let threshold = -1; threshold < levelCount; threshold++) {
          const config = { levelCount, startIndex, pass: rule.pass, fail: rule.fail };
          const { result, answers } = runObserver(config, threshold);
          const label = name + ' levels ' + levelCount + ' start ' + startIndex + ' threshold ' + threshold;
          longest = Math.max(longest, answers.length);
          assert.equal(result.capped, false, label);
          if (threshold < 0) {
            assert.equal(result.index, null, label);
            assert.equal(result.ceiling, true, label);
          } else {
            assert.equal(result.index, threshold, label);
            assert.equal(result.ceiling, false, label);
            assert.equal(result.floor, threshold === levelCount - 1, label);
          }
        }
      }
    }
  }
  assert.ok(longest <= 45, 'longest steady test took ' + longest + ' showings');
});

test('a typical test is short', () => {
  // 16 levels, start at 6/60 (index 2), reads down to 6/9.5 (index 10)
  const { answers } = runObserver({ levelCount: 16, startIndex: 2, pass: 2, fail: 2 }, 10);
  assert.ok(answers.length <= 12, 'took ' + answers.length + ' showings');
});

test('undo: dropping the last answer returns to the size that was shown', () => {
  const config = { levelCount: 16, startIndex: 2, pass: 2, fail: 2 };
  const { answers, shownAt } = runObserver(config, 9);
  for (let count = 0; count < answers.length; count++) {
    const position = evaluate(config, answers.slice(0, count));
    assert.equal(position.done, false);
    assert.equal(position.index, shownAt[count], 'showing ' + (count + 1));
  }
});

test('random answers always end with a valid result', () => {
  let seed = 12345;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  for (let round = 0; round < 3000; round++) {
    const levelCount = 1 + Math.floor(random() * 17);
    const rule = Object.values(RULES)[Math.floor(random() * 3)];
    const config = { levelCount, startIndex: Math.floor(random() * levelCount), pass: rule.pass, fail: rule.fail };
    const answers = [];
    let position = evaluate(config, answers);
    while (!position.done) {
      assert.ok(position.index >= 0 && position.index < levelCount);
      answers.push(random() < 0.5);
      assert.ok(answers.length <= MAX_TRIALS);
      position = evaluate(config, answers);
    }
    const index = position.result.index;
    assert.ok(index === null || (Number.isInteger(index) && index >= 0 && index < levelCount));
    assert.equal(position.result.ceiling && index !== null, false);
  }
});

test('answers after the end are ignored', () => {
  const config = { levelCount: 5, startIndex: 0, pass: 2, fail: 2 };
  const { answers, result } = runObserver(config, 2);
  const later = evaluate(config, answers.concat([true, true, false, true]));
  assert.deepEqual(later.result, result);
  assert.equal(later.used, answers.length);
});

test('a start index outside the levels is pulled inside', () => {
  assert.equal(evaluate({ levelCount: 4, startIndex: 99, pass: 2, fail: 2 }, []).index, 3);
  assert.equal(evaluate({ levelCount: 4, startIndex: -5, pass: 2, fail: 2 }, []).index, 0);
});

test('the test starts near 6/60', () => {
  assert.equal(startIndexFor([1.2, 1.1, 1.0, 0.9]), 2);
  assert.equal(startIndexFor([0.8, 0.7, 0.6]), 0);
  assert.equal(startIndexFor([1.3, 1.2]), 1);
  assert.equal(startIndexFor([]), 0);
  assert.equal(startIndexFor(acuity.levelsFor({ distanceM: 3, pxPerMm: acuity.SCREENS.ipad.pxPerMm, maxPx: 450 })), 2);
});

test('the next character is never the same as the last', () => {
  for (const pool of Object.values(POOLS)) {
    for (const previous of pool) {
      for (const value of [0, 0.25, 0.5, 0.75, 0.999999, 1]) {
        const glyph = pickGlyph(pool, previous, () => value);
        assert.ok(pool.includes(glyph));
        assert.notEqual(glyph, previous);
      }
    }
  }
  assert.equal(pickGlyph(['A'], 'A', () => 0.5), 'A');
});

test('E needs 3 right because a guess is right 1 time in 4', () => {
  assert.deepEqual(RULES.e, { pass: 3, fail: 2 });
  assert.deepEqual(RULES.letters, { pass: 2, fail: 2 });
});

/* ---------- the second try ---------- */

// Ten sizes, start at the biggest. R is a right answer, W a wrong one.
const play = (config, letters) => evaluate(Object.assign({ levelCount: 10, startIndex: 0, pass: 2, fail: 2 }, config), letters.split('').map((letter) => letter === 'R'));
// Down to size 4, wrong there, size 3 failed, size 2 passed: the rule of step 2 ends with size 2
const SLIPS = 'RRW' + 'WW' + 'RR';

test('without a usual result nothing is shown a second time', () => {
  const position = play({}, SLIPS);
  assert.equal(position.done, true);
  assert.deepEqual(position.result, { index: 2, floor: false, ceiling: false, capped: false, rechecks: 0 });
  assert.deepEqual(play({ expectIndex: null }, SLIPS).result, position.result);
});

test('an end 2 or more sizes above the usual result gives the failed size a second try', () => {
  const usual = { expectIndex: 6 };
  let position = play(usual, SLIPS);
  assert.equal(position.done, false, 'the test does not end at size 2');
  assert.equal(position.index, 3, 'the failed size is shown again');
  assert.equal(position.need, 2 + RECHECK_EXTRA);
  assert.equal(position.rechecks, 1);
  position = play(usual, SLIPS + 'RR');
  assert.equal(position.index, 3, 'two right answers are not enough on the second try');
  position = play(usual, SLIPS + 'RRR');
  assert.equal(position.index, 4, 'three right answers pass it');
  assert.equal(position.need, 2, 'the next size needs the normal number again');
  position = play(usual, SLIPS + 'RRR' + 'RR' + 'RR' + 'WW');
  assert.deepEqual(position.result, { index: 5, floor: false, ceiling: false, capped: false, rechecks: 1 }, 'an end 1 size above the usual result is not rechecked');
});

test('a size that fails its second try ends the test, there is no third try', () => {
  const position = play({ expectIndex: 6 }, SLIPS + 'WW');
  assert.deepEqual(position.result, { index: 2, floor: false, ceiling: false, capped: false, rechecks: 1 });
  const mixed = play({ expectIndex: 6 }, SLIPS + 'RRW' + 'W');
  assert.deepEqual(mixed.result, { index: 2, floor: false, ceiling: false, capped: false, rechecks: 1 });
});

test('an end close to the usual result is never rechecked', () => {
  assert.deepEqual(play({ expectIndex: 3 }, SLIPS).result, { index: 2, floor: false, ceiling: false, capped: false, rechecks: 0 });
  assert.deepEqual(play({ expectIndex: 2 }, SLIPS).result, { index: 2, floor: false, ceiling: false, capped: false, rechecks: 0 });
  assert.equal(play({ expectIndex: 4 }, SLIPS).done, false, 'exactly 2 sizes above the usual result is rechecked');
});

test('the biggest size gets a second try too before "no result"', () => {
  let position = play({ expectIndex: 5 }, 'WWW');
  assert.equal(position.done, false);
  assert.equal(position.index, 0);
  assert.equal(position.need, 3);
  position = play({ expectIndex: 5 }, 'WWW' + 'WW');
  assert.deepEqual(position.result, { index: null, floor: false, ceiling: true, capped: false, rechecks: 1 });
  assert.deepEqual(play({ expectIndex: 0 }, 'WWW').result, { index: null, floor: false, ceiling: true, capped: false, rechecks: 0 }, 'not when the usual result is the biggest size itself');
});

test('with a usual result every answer sequence still ends, and Undo still works', () => {
  let seed = 4711;
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  let longest = 0;
  for (let i = 0; i < 3000; i++) {
    const levelCount = 1 + Math.floor(random() * 17);
    const config = { levelCount, startIndex: Math.floor(random() * levelCount), pass: random() < 0.5 ? 2 : 3, fail: 2, expectIndex: Math.floor(random() * levelCount) };
    const chance = random();
    const answers = [];
    let position = evaluate(config, answers);
    while (!position.done) {
      answers.push(random() < chance);
      assert.ok(answers.length <= MAX_TRIALS, 'never more showings than the limit');
      position = evaluate(config, answers);
    }
    const result = position.result;
    assert.ok(result.index === null || (result.index >= 0 && result.index < levelCount));
    assert.ok(result.rechecks <= levelCount, 'each size is rechecked once at most');
    const undone = evaluate(config, answers.slice(0, -1));
    assert.equal(undone.done, false, 'one answer less is never finished');
    assert.deepEqual(evaluate(config, answers), position, 'the same answers give the same position');
    longest = Math.max(longest, answers.length);
  }
  assert.ok(longest <= MAX_TRIALS);
});

test('the second try keeps a child who slips from a result far above the real size', () => {
  // 17 sizes from 1.3 to -0.3. The child reads 0.2 and bigger, guesses below
  // (1 in 10), and slips 1 time in 10 at sizes it can read.
  const levels = acuity.levelsFor({ distanceM: 3, pxPerMm: acuity.SCREENS.ipad.pxPerMm, maxPx: 600 });
  const usual = levels.indexOf(0.2);
  const config = { levelCount: levels.length, startIndex: startIndexFor(levels), pass: 2, fail: 2 };
  const farOff = (extra) => {
    let seed = 20261213;
    const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    let count = 0;
    for (let i = 0; i < 4000; i++) {
      const answers = [];
      let position = evaluate(Object.assign({}, config, extra), answers);
      while (!position.done) {
        answers.push(random() < (levels[position.index] >= 0.2 - 1e-9 ? 0.9 : 0.1));
        position = evaluate(Object.assign({}, config, extra), answers);
      }
      if (position.result.index === null || position.result.index <= usual - 2) count++;
    }
    return count / 4000;
  };
  const today = farOff({});
  const withSecondTry = farOff({ expectIndex: usual });
  assert.ok(today > 0.05, 'without it more than 5 in 100 tests end 2 or more lines too poor: ' + today);
  assert.ok(withSecondTry < today / 4, 'with it less than a quarter of that: ' + withSecondTry + ' against ' + today);
});

test('the usual result finds its place in the sizes of today', () => {
  const levels = [1.0, 0.8, 0.6, 0.4, 0.2, 0.0];
  assert.equal(expectIndexFor(levels, 0.4), 3);
  assert.equal(expectIndexFor(levels, 0.30000000000000004), 3, 'between two sizes it takes the bigger one');
  assert.equal(expectIndexFor(levels, -0.2), 5, 'smaller than every size: the smallest');
  assert.equal(expectIndexFor(levels, 1.2), null, 'bigger than every size: no usual place');
  assert.equal(expectIndexFor(levels, null), null);
  assert.equal(expectIndexFor(levels, NaN), null);
  assert.equal(expectIndexFor([], 0.2), null);
});

test('the usual result of an eye is the middle of its last results measured the same way', () => {
  const earlier = [
    dailySession('u1', '2026-12-01T18:00:00+05:30', { R: 0.9, L: 0.3 }),
    dailySession('u2', '2026-12-02T18:00:00+05:30', { R: 0.2 }),
    dailySession('u3', '2026-12-03T18:00:00+05:30', { R: 0.1 }, { distanceM: 1 }),
    dailySession('u4', '2026-12-04T18:00:00+05:30', { R: 0.0 }, { charset: 'e' }),
    dailySession('u5', '2026-12-05T18:00:00+05:30', { R: 0.6 }, { glasses: false }),
    freeSession('u6', '2026-12-06T18:00:00+05:30'),
    dailySession('u7', '2026-12-07T18:00:00+05:30', { R: null })
  ];
  const today = dailySession('u9', '2026-12-13T18:00:00+05:30', { R: 0.2 });
  assert.equal(report.usualLogMAR('R', today, earlier), null, 'two results the same way are not enough');
  assert.equal(report.usualLogMAR('L', today, earlier), null);
  earlier.push(dailySession('u8', '2026-12-08T18:00:00+05:30', { R: 0.3 }));
  assert.equal(report.usualLogMAR('R', today, earlier), 0.3, 'middle of 0.9, 0.2 and 0.3: one odd day does not move it');
  earlier.push(dailySession('u10', '2026-12-09T18:00:00+05:30', { R: 0.2 }));
  near(report.usualLogMAR('R', today, earlier), 0.25, 1e-9, 'even count');
  for (let i = 0; i < 7; i++) earlier.push(dailySession('v' + i, '2026-12-1' + (i < 3 ? 0 + i : 0) + 'T19:0' + i + ':00+05:30', { R: 0.1 }));
  assert.equal(report.usualLogMAR('R', today, earlier), 0.1, 'only the last 7 count');
});

/* ---------- characters ---------- */

test('character sets are consistent', () => {
  assert.equal(SETS.letters[0].length + SETS.letters[1].length, 26);
  assert.equal(SETS.numbers[0].length + SETS.numbers[1].length, 10);
  assert.equal(SETS.symbols[0].length + SETS.symbols[1].length, Object.keys(SYMBOLS).length);
  for (const glyph of POOLS.letters) assert.ok(inSet('letters', glyph));
  for (const glyph of POOLS.numbers) assert.ok(inSet('numbers', glyph));
  for (const glyph of POOLS.e) assert.ok(SYMBOLS[glyph]);
  assert.equal(glyphName('eUp'), 'E open up');
  assert.equal(glyphName('K'), 'K');
  assert.equal(inSet('nothing', 'A'), false);
});

/* ---------- saved data ---------- */

test('a new device starts with the defaults', () => {
  const { data, notice } = store.load(memory());
  assert.equal(notice, null);
  assert.deepEqual(data, store.defaults());
  assert.deepEqual(data.settings.eyes, ['R', 'L']);
  assert.equal(data.settings.distanceM, 3);
  assert.equal(data.settings.glasses, true);
  assert.equal(data.settings.childName, '');
});

test('the settings of version 1 are taken over', () => {
  const backend = memory({ eyetest: JSON.stringify({ set: 'numbers', glyph: '8', size: 200, fg: '#FF0000', bg: '#ffff00' }) });
  const { data, notice } = store.load(backend);
  assert.equal(notice, 'migrated');
  assert.deepEqual(data.free, { set: 'numbers', glyph: '8', size: 200, fg: '#ff0000', bg: '#ffff00', eye: 'B' });
  assert.deepEqual(data.sessions, []);
});

test('unreadable saved data is kept as a copy, never silently lost', () => {
  const backend = memory({ 'eyetest.v2': '{"sessions": [oops' });
  const { data, notice } = store.load(backend);
  assert.equal(notice, 'corrupt');
  assert.equal(backend.map.get(store.CORRUPT_KEY), '{"sessions": [oops');
  assert.deepEqual(data, store.defaults());
});

test('saved data of the wrong shape is kept as a copy too', () => {
  for (const saved of ['null', '[]', '123', '"text"', '{"sessions":"x"}', '{"sessions":{"0":1}}']) {
    const backend = memory({ 'eyetest.v2': saved });
    const { data, notice } = store.load(backend);
    assert.equal(notice, 'corrupt', saved);
    assert.equal(backend.map.get(store.CORRUPT_KEY), saved);
    assert.deepEqual(data, store.defaults());
  }
  const noSessions = store.load(memory({ 'eyetest.v2': '{"settings":{"distanceM":2}}' }));
  assert.equal(noSessions.notice, null, 'data without a session list is fine');
  assert.equal(noSessions.data.settings.distanceM, 2);
});

test('names that every object has are not taken for a set or a symbol', () => {
  const session = dailySession('keep-1', '2026-12-12T18:40:00+05:30', { R: 0.2 });
  for (const name of ['constructor', 'toString', '__proto__', 'valueOf', 'hasOwnProperty']) {
    assert.deepEqual(store.sanitizeFree({ set: name, glyph: 'A' }), store.defaults().free, name);
    assert.equal(inSet(name, 'A'), false);
    assert.equal(glyphName(name), name);
    const backend = memory({ 'eyetest.v2': JSON.stringify({ free: { set: name }, sessions: [session] }) });
    const { data, notice } = store.load(backend);
    assert.equal(notice, null, name);
    assert.equal(data.sessions.length, 1, 'the results survive an odd free mode value');
  }
});

test('save and load give the same data back', () => {
  const backend = memory();
  const data = store.defaults();
  data.settings.childName = 'Test Child';
  data.sessions.push(dailySession('a1', '2026-12-12T18:40:00+05:30', { R: 0.2, L: 0.3 }), freeSession('f1', '2026-12-13T09:00:00+05:30'));
  assert.equal(store.save(backend, data), true);
  assert.deepEqual(store.load(backend).data, data);
});

test('save reports a full or blocked storage', () => {
  const blocked = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); }, removeItem: () => {} };
  assert.equal(store.save(blocked, store.defaults()), false);
  const broken = { getItem: () => { throw new Error('SecurityError'); }, setItem: () => {}, removeItem: () => {} };
  assert.deepEqual(store.load(broken).data, store.defaults());
});

test('a distance from 1 to 10 m in half metres is kept, any other falls back to 3 m', () => {
  for (const distanceM of [1, 1.5, 2, 3, 4, 4.5, 5, 6, 7, 9.5, 10]) {
    assert.equal(store.isDistance(distanceM), true, String(distanceM));
    assert.equal(store.sanitizeSettings({ distanceM }).distanceM, distanceM);
  }
  for (const distanceM of [0, 0.5, 3.3, 10.5, 12, -2, NaN, Infinity, '4', null]) {
    assert.equal(store.isDistance(distanceM), false, String(distanceM));
    assert.equal(store.sanitizeSettings({ distanceM }).distanceM, 3);
  }
});

test('saved values that make no sense fall back to the defaults', () => {
  for (const junk of [null, 5, 'text', [], { settings: 7, free: [], sessions: 'x' }]) {
    assert.deepEqual(store.sanitize(junk), store.defaults());
  }
  const settings = store.sanitizeSettings({
    childName: '  ' + 'x'.repeat(60), distanceM: 7.3, glasses: 'yes', eyes: ['X'], charset: 'runes', screen: { pxPerMm: 100, source: 'card' }
  });
  assert.equal(settings.childName.length, 40);
  assert.equal(settings.distanceM, 3);
  assert.equal(settings.glasses, true);
  assert.deepEqual(settings.eyes, ['R', 'L']);
  assert.equal(settings.charset, 'letters');
  assert.deepEqual(settings.screen, store.defaults().settings.screen);
  assert.deepEqual(store.sanitizeSettings({ eyes: ['B', 'R'] }).eyes, ['R', 'B'], 'eyes keep the test order');
  assert.equal(store.sanitizeFree({ set: 'numbers', glyph: 'Q' }).glyph, '1');
  assert.equal(store.sanitizeFree({ fg: 'red' }).fg, '#000000');
});

test('a session that cannot be trusted is dropped', () => {
  const good = dailySession('ok-1', '2026-12-12T18:40:00+05:30', { R: 0.2 });
  assert.deepEqual(store.sanitizeSession(good), good);
  const bad = [
    Object.assign({}, good, { id: 'has space' }),
    Object.assign({}, good, { id: '<script>' }),
    Object.assign({}, good, { startedAt: 'yesterday' }),
    Object.assign({}, good, { startedAt: '2026-13-45T99:99:99+05:30' }),
    Object.assign({}, good, { mode: 'other' }),
    Object.assign({}, good, { runs: [] }),
    Object.assign({}, good, { runs: [{ eye: 'X', result: good.runs[0].result, trials: [] }] }),
    Object.assign({}, good, { runs: [{ eye: 'R', result: { logMAR: 'small' }, trials: [] }] }),
    Object.assign({}, freeSession('f', '2026-12-12T18:40:00+05:30'), { shows: [] }),
    null, 'text', []
  ];
  for (const item of bad) assert.equal(store.sanitizeSession(item), null);
});

test('bad showings inside a session are removed, the rest is kept', () => {
  const session = dailySession('ok-2', '2026-12-12T18:40:00+05:30', { R: 0.2 });
  session.runs[0].trials.push({ logMAR: 0.5, sizeMm: 10, glyph: '<img src=x>', correct: true }, { logMAR: 0.5, sizeMm: 10, glyph: 'K' }, 'junk');
  session.extra = 'ignored';
  const clean = store.sanitizeSession(session);
  assert.equal(clean.runs[0].trials.length, 3);
  assert.equal('extra' in clean, false);
});

test('sessions are sorted by date and never doubled', () => {
  const data = store.sanitize({
    sessions: [
      dailySession('b', '2026-12-13T08:00:00+05:30', { R: 0.2 }),
      dailySession('a', '2026-12-12T08:00:00+05:30', { R: 0.3 }),
      dailySession('a', '2026-12-14T08:00:00+05:30', { R: 0.4 })
    ]
  });
  assert.deepEqual(data.sessions.map((session) => session.id), ['a', 'b']);
  const added = store.mergeSessions(data, [
    dailySession('b', '2026-12-13T08:00:00+05:30', { R: 0.2 }),
    dailySession('c', '2026-12-11T08:00:00+05:30', { R: 0.1 }),
    { id: 'junk' }
  ]);
  assert.equal(added, 1);
  assert.deepEqual(data.sessions.map((session) => session.id), ['c', 'a', 'b']);
});

test('a copied history restores every test', () => {
  const data = store.defaults();
  data.settings.childName = 'Test Child';
  data.sessions.push(
    dailySession('a1', '2026-12-12T18:40:00+05:30', { R: 0.2, L: 0.3 }),
    freeSession('f1', '2026-12-13T09:00:00+05:30'),
    dailySession('a2', '2026-12-14T18:45:00+05:30', { R: null, L: -0.1 }, { glasses: false, charset: 'e' })
  );
  const text = report.historyText(data);
  assert.deepEqual(store.parseBackup(text), data.sessions);
  assert.deepEqual(store.parseBackup('Here is what you sent me:\n\n' + text + '\n\nAnything else?'), data.sessions);
  const fresh = store.defaults();
  assert.equal(store.mergeSessions(fresh, store.parseBackup(text)), 3);
  assert.deepEqual(fresh.sessions, data.sessions);
});

test('two histories pasted one after the other are both restored', () => {
  const first = store.defaults();
  first.sessions.push(dailySession('p1', '2026-12-10T18:00:00+05:30', { R: 0.2 }), dailySession('p2', '2026-12-11T18:00:00+05:30', { R: 0.3 }));
  const second = store.defaults();
  second.sessions.push(dailySession('p2', '2026-12-11T18:00:00+05:30', { R: 0.3 }), dailySession('p3', '2026-12-12T18:00:00+05:30', { R: 0.1 }));
  const damaged = store.BEGIN + '\n{"sessions": [\n' + store.END;
  const text = report.historyText(first) + '\n\nand the newer one:\n\n' + damaged + '\n' + report.historyText(second);
  assert.deepEqual(store.parseBackup(text).map((session) => session.id), ['p1', 'p2', 'p3']);
});

test('sessions can be put back in date order after a new one is added', () => {
  const sessions = [
    dailySession('late', '2026-12-13T08:00:00+05:30', { R: 0.2 }),
    dailySession('early', '2026-12-12T22:00:00-03:00', { R: 0.2 }),
    dailySession('first', '2026-12-12T08:00:00+05:30', { R: 0.2 })
  ];
  assert.equal(store.sortSessions(sessions), sessions);
  assert.deepEqual(sessions.map((session) => session.id), ['first', 'early', 'late']);
});

test('a result saved before version 2.1 gets 0 second tries, a newer one keeps its number', () => {
  const session = dailySession('r1', '2026-12-12T18:40:00+05:30', { R: 0.2 });
  delete session.runs[0].result.rechecks;
  assert.equal(store.sanitizeSession(session).runs[0].result.rechecks, 0);
  session.runs[0].result.rechecks = 2;
  assert.equal(store.sanitizeSession(session).runs[0].result.rechecks, 2);
  session.runs[0].result.rechecks = 'many';
  assert.equal(store.sanitizeSession(session).runs[0].result.rechecks, 0);
});

test('the history of the last 30 days holds only those tests and restores them', () => {
  const data = store.defaults();
  data.sessions.push(
    dailySession('old', '2026-10-01T18:00:00+05:30', { R: 0.3 }),
    dailySession('edge', '2026-11-13T18:00:01+05:30', { R: 0.2 }),
    dailySession('new', '2026-12-12T18:00:00+05:30', { R: 0.2 })
  );
  const now = Date.parse('2026-12-13T18:00:00+05:30');
  const text = report.historyText(data, { days: 30, now });
  const lines = text.split('\n');
  assert.equal(lines[1], 'Tests: 2, from 2026-11-13 to 2026-12-12');
  assert.equal(lines[2], 'Only the last 30 days: 2 of 3 saved tests.');
  assert.ok(!text.includes('2026-10-01'));
  assert.ok(text.includes('Backup part. Keep it unchanged to restore these tests in the app:'));
  assert.deepEqual(store.parseBackup(text).map((session) => session.id), ['edge', 'new']);
  assert.equal(report.historyText(data, { days: 30, now: Date.parse('2027-06-01T00:00:00Z') }), 'EYE TEST HISTORY\nNo tests in the last 30 days.');
  assert.equal(report.historyText(store.defaults(), { days: 30, now }), 'EYE TEST HISTORY\nNo tests yet.');
  assert.equal(report.historyText(data).split('\n')[1], 'Tests: 3, from 2026-10-01 to 2026-12-12', 'the full history is unchanged');
});

test('the result text says when a size was shown a second time', () => {
  const today = dailySession('s1', '2026-12-13T18:42:05+05:30', { R: 0.2, L: 0.3, B: 0.2 });
  today.runs[0].result.rechecks = 1;
  today.runs[1].result.rechecks = 2;
  const lines = report.sessionText(today, [], '').split('\n');
  assert.ok(lines.find((line) => line.startsWith('Right eye: 6/9.5')).endsWith('2 right of 3. 1 size was shown a second time, because the test was about to end 2 or more lines worse than usual.'));
  assert.ok(lines.find((line) => line.startsWith('Left eye: 6/12')).endsWith('2 right of 3. 2 sizes were shown a second time, because the test was about to end 2 or more lines worse than usual.'));
  assert.ok(lines.find((line) => line.startsWith('Both eyes: 6/9.5')).endsWith('2 right of 3.'));
  assert.ok(report.AI_NOTE.includes('shows the failed size a second time'));
});

test('restore explains what is wrong with a text', () => {
  assert.throws(() => store.parseBackup('hello'), /no backup part/);
  assert.throws(() => store.parseBackup(null), /no backup part/);
  assert.throws(() => store.parseBackup(store.BEGIN + '\n{"sessions": [\n' + store.END), /damaged/);
  assert.throws(() => store.parseBackup(store.BEGIN + '\n{"sessions": []}\n' + store.END), /No test results/);
  assert.throws(() => store.parseBackup(store.BEGIN + '\n[1,2]\n' + store.END), /No test results/);
});

/* ---------- result texts ---------- */

test('number and date formats', () => {
  assert.equal(report.level(0.2), '0.2');
  assert.equal(report.level(1), '1.0');
  assert.equal(report.level(-0.1), '-0.1');
  assert.equal(report.level(0.22), '0.22');
  assert.equal(report.level(0.30000000000000004), '0.3');
  assert.equal(report.level(-0.0001), '0.0');
  assert.equal(report.when('2026-12-13T18:42:05+05:30'), '2026-12-13 18:42 +05:30');
  assert.equal(report.when('2026-12-13T18:42:05Z'), '2026-12-13 18:42 +00:00');
  assert.equal(report.eyeName('R'), 'Right eye');
  assert.equal(report.eyeName('L'), 'Left eye');
  assert.equal(report.eyeName('B'), 'Both eyes');
});

test('result wording for normal, best and worst cases', () => {
  const normal = { logMAR: 0.2, floor: false, ceiling: false, capped: false, limit: null };
  assert.equal(report.resultShort(normal), '6/9.5');
  assert.equal(report.resultLong(normal), '6/9.5 (logMAR 0.2)');
  const best = { logMAR: 0, floor: true, ceiling: false, capped: false, limit: 0 };
  assert.equal(report.resultShort(best), '6/6 or better');
  assert.equal(report.resultLong(best), '6/6 or better (logMAR 0.0), the smallest size the screen can show at this distance');
  const worst = { logMAR: null, floor: false, ceiling: true, capped: false, limit: 1.2 };
  assert.equal(report.resultShort(worst), 'No result');
  assert.equal(report.resultLong(worst), 'could not read the biggest size (6/95)');
});

test('a daily result is compared with the same eye and the same spectacles setting', () => {
  const earlier = [
    dailySession('d1', '2026-12-10T18:00:00+05:30', { R: 0.4, L: 0.3 }),
    dailySession('d2', '2026-12-11T18:00:00+05:30', { R: 0.1 }, { glasses: false }),
    freeSession('f1', '2026-12-11T19:00:00+05:30'),
    dailySession('d3', '2026-12-12T18:00:00+05:30', { R: 0.3, L: null })
  ];
  const today = dailySession('d4', '2026-12-13T18:00:00+05:30', { R: 0.2, L: 0.5, B: 0.2 });
  const right = report.compareRun(today.runs[0], today, earlier);
  assert.deepEqual(right.last, { date: '2026-12-12', lines: 1 });
  assert.equal(right.average.count, 2);
  near(right.average.logMAR, 0.35, 1e-9);
  assert.equal(report.changeText(right), '1 line better than the last test (2026-12-12), average of the last 2 tests 6/13 (logMAR 0.35)');
  const left = report.compareRun(today.runs[1], today, earlier);
  assert.deepEqual(left.last, { date: '2026-12-10', lines: -2 }, 'a test without a result is skipped');
  assert.equal(report.changeText(left), '2 lines worse than the last test (2026-12-10)');
  const both = report.compareRun(today.runs[2], today, earlier);
  assert.equal(report.changeText(both), 'first result for this eye with the same distance, characters and spectacles setting');
  const same = dailySession('d5', '2026-12-14T18:00:00+05:30', { R: 0.2 });
  assert.match(report.changeText(report.compareRun(same.runs[0], same, earlier.concat([today]))), /^same as the last test \(2026-12-13\)/);
});

test('a daily result is not compared with another distance or other characters', () => {
  const earlier = [
    dailySession('n1', '2026-12-10T18:00:00+05:30', { R: 0.0 }, { distanceM: 1 }),
    dailySession('n2', '2026-12-11T18:00:00+05:30', { R: 0.4 }, { charset: 'e' })
  ];
  const today = dailySession('n3', '2026-12-12T18:00:00+05:30', { R: 0.2 });
  assert.deepEqual(report.compareRun(today.runs[0], today, earlier), { last: null, average: null });
  const near1m = dailySession('n4', '2026-12-13T18:00:00+05:30', { R: 0.1 }, { distanceM: 1 });
  assert.deepEqual(report.compareRun(near1m.runs[0], near1m, earlier.concat([today])).last, { date: '2026-12-10', lines: -1 });
  const directions = dailySession('n5', '2026-12-13T19:00:00+05:30', { R: 0.3 }, { charset: 'e' });
  assert.deepEqual(report.compareRun(directions.runs[0], directions, earlier.concat([today])).last, { date: '2026-12-11', lines: 1 });
});

test('the text of a daily test says everything an AI needs', () => {
  const earlier = [dailySession('d1', '2026-12-12T18:00:00+05:30', { R: 0.3, L: 0.3 })];
  const today = dailySession('d2', '2026-12-13T18:42:05+05:30', { R: 0.2, L: 0.3 });
  const text = report.sessionText(today, earlier, 'Test Child');
  const lines = text.split('\n');
  assert.equal(lines[0], 'EYE TEST RESULT');
  assert.equal(lines[1], 'Date: 2026-12-13 18:42 +05:30');
  assert.equal(lines[2], 'Child: Test Child');
  assert.equal(lines[3], 'Test: daily test, automatic. Characters: Letters (C D H K N O R S V Z), black on white.');
  assert.equal(lines[4], 'Distance: 3 m. Spectacles: on. Screen size: iPad.');
  assert.ok(lines.includes('Right eye: 6/9.5 (logMAR 0.2), characters 6.9 mm high, 2 right of 3.'));
  assert.ok(lines.includes('Left eye: 6/12 (logMAR 0.3), characters 8.7 mm high, 2 right of 3.'));
  assert.ok(lines.includes('Right eye: 1 line better than the last test (2026-12-12).'));
  assert.ok(lines.includes('Left eye: same as the last test (2026-12-12).'));
  assert.ok(lines.includes('Right eye: 1.0 H R, 0.8 K R, 0.6 D W'));
  assert.equal(lines[lines.length - 1], report.AI_NOTE);
  assert.equal(report.sessionText(today, earlier, '').includes('Child:'), false, 'no name line without a name');
  assert.equal(report.summaryLine(today), 'Right eye 6/9.5, Left eye 6/12');
});

test('the text of an E test names the directions', () => {
  const session = dailySession('e1', '2026-12-13T18:42:05+05:30', { R: null }, { charset: 'e', glasses: false });
  session.runs[0].trials = [{ logMAR: 1.2, sizeMm: 69.15, glyph: 'eUp', correct: false }];
  const text = report.sessionText(session, [], '');
  assert.ok(text.includes('Characters: E directions (E open right E open down E open left E open up)'));
  assert.ok(text.includes('Spectacles: off.'));
  assert.ok(text.includes('Right eye: could not read the biggest size (6/95), 0 right of 1.'));
  assert.ok(text.includes('Right eye: 1.2 E open up W'));
});

test('the text of a free mode test lists score, sizes and showings', () => {
  const text = report.sessionText(freeSession('f1', '2026-12-13T09:00:00+05:30'), [], '');
  const lines = text.split('\n');
  assert.ok(lines.includes('Test: free mode. Characters, sizes and colours were picked by the parent.'));
  assert.ok(lines.includes('Distance: 3 m. Spectacles: on. Screen size: measured with a card.'));
  assert.ok(lines.includes('Score: 2 right of 3.'));
  assert.ok(lines.includes('23.1 mm (about 6/31, logMAR 0.72): 1 right of 2'));
  assert.ok(lines.includes('11.6 mm (about 6/16, logMAR 0.42): 1 right of 1'));
  assert.ok(lines.indexOf('23.1 mm (about 6/31, logMAR 0.72): 1 right of 2') < lines.indexOf('11.6 mm (about 6/16, logMAR 0.42): 1 right of 1'));
  assert.ok(lines.includes('2. Right eye, 23.1 mm, Star, #ff0000 on #ffff00, W'));
  assert.equal(report.summaryLine(freeSession('f1', '2026-12-13T09:00:00+05:30')), 'Free mode, 2 right of 3');
});

test('the history text has a readable table and the backup part', () => {
  const data = store.defaults();
  assert.equal(report.historyText(data), 'EYE TEST HISTORY\nNo tests yet.');
  data.sessions.push(dailySession('a1', '2026-12-12T18:40:00+05:30', { R: 0.2, L: 0.3 }), freeSession('f1', '2026-12-13T09:00:00+05:30'));
  const lines = report.historyText(data).split('\n');
  assert.equal(lines[1], 'Tests: 2, from 2026-12-12 to 2026-12-13');
  assert.ok(lines.includes('2026-12-12 18:40 +05:30 | daily, letters | on | 3 m | Right eye 6/9.5 (logMAR 0.2) | Left eye 6/12 (logMAR 0.3)'));
  assert.ok(lines.includes('2026-12-13 09:00 +05:30 | free mode | on | 3 m | Free mode, 2 right of 3'));
  assert.ok(lines.includes(store.BEGIN) && lines.includes(store.END));
});

test('texts for people hold no long dashes and no semicolons', () => {
  const data = store.defaults();
  data.sessions.push(dailySession('a1', '2026-12-12T18:40:00+05:30', { R: 0.2, L: null }), freeSession('f1', '2026-12-13T09:00:00+05:30'));
  const texts = [
    report.AI_NOTE,
    report.sessionText(data.sessions[0], [], 'Test Child'),
    report.sessionText(data.sessions[1], [], ''),
    report.historyText(data).split(store.BEGIN)[0],
    readFileSync(join(root, 'index.html'), 'utf8').replace(/<meta http-equiv[^>]*>/, '').replace(/&[a-z]+;/g, '')
  ];
  for (const text of texts) assert.equal(/[–—;]/.test(text), false, text.slice(0, 60));
});

/* ---------- release checks ---------- */

test('the version is the same everywhere', () => {
  const worker = readFileSync(join(root, 'sw.js'), 'utf8');
  assert.equal(worker.match(/const VERSION = '([^']+)'/)[1], VERSION);
  assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, VERSION);
});

test('the offline list holds every file of the app, and only files that exist', () => {
  const worker = readFileSync(join(root, 'sw.js'), 'utf8');
  const listed = [...worker.match(/const FILES = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
  const needed = ['index.html', 'manifest.webmanifest', 'icon-180.png', 'icon-512.png']
    .concat(readdirSync(join(root, 'css')).map((name) => 'css/' + name))
    .concat(readdirSync(join(root, 'js')).map((name) => 'js/' + name));
  for (const file of needed) assert.ok(listed.includes(file), file + ' is missing in sw.js');
  for (const file of listed) {
    if (file !== './') assert.ok(existsSync(join(root, file)), file + ' is listed but does not exist');
  }
  assert.ok(listed.includes('./'));
});

test('the page follows its own security policy: nothing inline', () => {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  assert.ok(html.includes("script-src 'self'") && html.includes("style-src 'self'"));
  assert.equal(/<style[\s>]/.test(html), false, 'no style block');
  assert.equal(/\sstyle=/.test(html), false, 'no style attribute');
  assert.equal(/\son[a-z]+=/.test(html), false, 'no inline event handler');
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  assert.ok(scripts[0][1].includes('src="js/app.js"') && scripts[0][2].trim() === '');
});

test('every imported module file exists', () => {
  for (const name of readdirSync(join(root, 'js'))) {
    const source = readFileSync(join(root, 'js', name), 'utf8');
    for (const match of source.matchAll(/from '\.\/([^']+)'/g)) {
      assert.ok(existsSync(join(root, 'js', match[1])), name + ' imports ' + match[1]);
    }
  }
});
