// The rule of the automatic test. Pure functions, no browser needed.
//
// Level index 0 is the biggest size, the last index the smallest.
// 1. Descent: one showing per size, two sizes smaller after each right answer.
//    The first wrong answer goes one size bigger and starts step 2.
// 2. Confirm: several showings at one size. Enough right answers pass the
//    size and go one smaller, enough wrong answers fail it and go one bigger.
//    The test ends when a passed size sits next to a failed one.
// The result is the smallest passed size.

// E has only 4 directions, so a guess is right 1 time in 4. It needs 3 right.
export const RULES = {
  letters: { pass: 2, fail: 2 },
  numbers: { pass: 2, fail: 2 },
  e: { pass: 3, fail: 2 }
};

export const MAX_TRIALS = 60;

// Where the test stands after the given answers (true is right).
// The same answers always give the same position, which makes Undo simple:
// drop the last answer and evaluate again.
export function evaluate(config, answers) {
  const last = config.levelCount - 1;
  let index = Math.min(last, Math.max(0, config.startIndex));
  let phase = 'descent';
  let right = 0;
  let wrong = 0;
  let used = 0;
  let result = null;
  const passed = new Set();
  const failed = new Set();

  const finish = (levelIndex, flags) => {
    phase = 'done';
    result = Object.assign({ index: levelIndex, floor: false, ceiling: false, capped: false }, flags);
  };

  for (const correct of answers) {
    if (phase === 'done') break;
    used++;
    if (phase === 'descent') {
      if (!correct) {
        index = Math.max(0, index - 1);
        phase = 'confirm';
      } else if (index === last) {
        phase = 'confirm';
      } else {
        index = Math.min(last, index + 2);
      }
    } else {
      if (correct) right++;
      else wrong++;
      if (right >= config.pass) {
        passed.add(index);
        if (index === last) finish(index, { floor: true });
        else if (failed.has(index + 1)) finish(index, {});
        else {
          index++;
          right = 0;
          wrong = 0;
        }
      } else if (wrong >= config.fail) {
        failed.add(index);
        if (index === 0) finish(null, { ceiling: true });
        else if (passed.has(index - 1)) finish(index - 1, {});
        else {
          index--;
          right = 0;
          wrong = 0;
        }
      }
    }
    if (phase !== 'done' && used >= MAX_TRIALS) {
      finish(passed.size ? Math.max(...passed) : null, { capped: true });
    }
  }

  return { done: phase === 'done', phase, index, right, wrong, used, result };
}

// Start near 6/60 (logMAR 1.0), or at the biggest size the screen can show
export function startIndexFor(levels) {
  for (let i = 0; i < levels.length; i++) {
    if (levels[i] <= 1.0 + 1e-9) return i;
  }
  return Math.max(0, levels.length - 1);
}

// A random character from the pool, never the same twice in a row
export function pickGlyph(pool, previous, random = Math.random) {
  const choices = pool.length > 1 ? pool.filter((glyph) => glyph !== previous) : pool;
  return choices[Math.min(choices.length - 1, Math.floor(random() * choices.length))];
}
