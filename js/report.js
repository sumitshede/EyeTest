// The texts of a result: the lines on the result screen and the block that is
// copied into an AI chat. Pure functions, no browser needed.

import { snellen, linesBetter, heightMm } from './acuity.js';
import { glyphName, POOLS, CHARSET_LABEL } from './glyphs.js';
import { backupText } from './store.js';

export const AI_NOTE =
  'Note for the AI: Save this block unchanged as one dated record for this child, then compare it with the earlier records. ' +
  'logMAR is the size of the smallest characters read. Lower is better, 0.0 equals 6/6, and each 0.1 is one line of an eye chart. ' +
  'A change of one line from day to day is normal for a child. ' +
  'When a result would be 2 or more lines worse than usual, the app shows the failed size a second time before it ends the test. ' +
  'Point out a result that is 2 or more lines worse than usual on 3 or more test days, and a lasting difference of 2 or more lines between the two eyes. ' +
  'This is a home check on a tablet and not a clinical measurement, so suggest a visit to the eye doctor and do not give a diagnosis.';

const EYE_NAMES = { R: 'Right eye', L: 'Left eye', B: 'Both eyes' };
const SCREEN_TEXT = {
  default: 'iPad size assumed, not confirmed in Settings',
  ipad: 'iPad',
  mini: 'iPad mini',
  card: 'measured with a card'
};

export function eyeName(eye) {
  return EYE_NAMES[eye] || 'Both eyes';
}

// "2026-12-13T18:42:05+05:30" becomes "2026-12-13 18:42 +05:30"
export function when(stamp) {
  return stamp.slice(0, 10) + ' ' + stamp.slice(11, 16) + ' ' + (stamp.slice(19) === 'Z' ? '+00:00' : stamp.slice(19));
}

export function day(stamp) {
  return stamp.slice(0, 10);
}

// One decimal for chart lines, two for anything in between
export function level(value) {
  const rounded = Math.round(value * 100) / 100 + 0;
  return Number.isInteger(Math.round(rounded * 1000) / 100) ? rounded.toFixed(1) : rounded.toFixed(2);
}

function mm(value) {
  return (Math.round(value * 10) / 10).toFixed(1);
}

export function counts(trials) {
  return { right: trials.filter((trial) => trial.correct).length, total: trials.length };
}

// The headline of one eye, for example "6/9.5"
export function resultShort(result) {
  if (result.logMAR === null) return 'No result';
  return snellen(result.logMAR) + (result.floor ? ' or better' : '');
}

export function resultLong(result) {
  if (result.logMAR === null) {
    if (result.ceiling && result.limit !== null) return 'could not read the biggest size (' + snellen(result.limit) + ')';
    return 'no size was read reliably';
  }
  let text = snellen(result.logMAR) + (result.floor ? ' or better' : '') + ' (logMAR ' + level(result.logMAR) + ')';
  if (result.floor) text += ', the smallest size the screen can show at this distance';
  if (result.capped) text += ', test stopped at the limit of showings';
  return text;
}

export const RECENT_TESTS = 7;
export const USUAL_NEEDS = 3;

// The earlier daily results of one eye that were measured the same way as the
// given session: same distance, same characters, same spectacles setting.
// Other tests measure against another smallest size or another guess chance.
function sameWayResults(eye, session, earlier) {
  const before = [];
  for (const other of earlier) {
    if (other.mode !== 'auto' || other.glasses !== session.glasses) continue;
    if (other.distanceM !== session.distanceM || other.charset !== session.charset) continue;
    for (const otherRun of other.runs) {
      if (otherRun.eye === eye && otherRun.result.logMAR !== null) {
        before.push({ date: day(other.startedAt), logMAR: otherRun.result.logMAR });
      }
    }
  }
  return before;
}

// The usual result of one eye as logMAR: the middle value of its last results
// measured the same way. null until there are enough of them. The middle
// value is used and not the average, so one odd day does not move it.
export function usualLogMAR(eye, session, earlier) {
  const recent = sameWayResults(eye, session, earlier).slice(-RECENT_TESTS).map((item) => item.logMAR).sort((a, b) => a - b);
  if (recent.length < USUAL_NEEDS) return null;
  const middle = Math.floor(recent.length / 2);
  return recent.length % 2 ? recent[middle] : (recent[middle - 1] + recent[middle]) / 2;
}

// Compares one eye of a daily test with the earlier daily tests of that eye
// done the same way.
export function compareRun(run, session, earlier) {
  const before = sameWayResults(run.eye, session, earlier);
  if (run.result.logMAR === null || !before.length) return { last: null, average: null };
  const last = before[before.length - 1];
  const recent = before.slice(-RECENT_TESTS);
  const mean = recent.reduce((sum, item) => sum + item.logMAR, 0) / recent.length;
  return {
    last: { date: last.date, lines: linesBetter(last.logMAR, run.result.logMAR) },
    average: { logMAR: mean, count: recent.length, lines: linesBetter(mean, run.result.logMAR) }
  };
}

function linesText(lines) {
  if (lines === 0) return 'same as';
  const size = Math.abs(lines);
  return size + (size === 1 ? ' line ' : ' lines ') + (lines > 0 ? 'better than' : 'worse than');
}

export function changeText(comparison) {
  if (!comparison.last) return 'first result for this eye with the same distance, characters and spectacles setting';
  let text = linesText(comparison.last.lines) + ' the last test (' + comparison.last.date + ')';
  if (comparison.average.count > 1) {
    text += ', average of the last ' + comparison.average.count + ' tests ' + snellen(comparison.average.logMAR) +
      ' (logMAR ' + level(comparison.average.logMAR) + ')';
  }
  return text;
}

function headerLines(session, childName) {
  const lines = ['EYE TEST RESULT', 'Date: ' + when(session.startedAt)];
  if (childName) lines.push('Child: ' + childName);
  return lines;
}

function conditionsLine(session) {
  return 'Distance: ' + session.distanceM + ' m. Spectacles: ' + (session.glasses ? 'on' : 'off') +
    '. Screen size: ' + (SCREEN_TEXT[session.screen.source] || SCREEN_TEXT.default) + '.';
}

function autoText(session, earlier, childName) {
  const lines = headerLines(session, childName);
  const pool = POOLS[session.charset] || [];
  lines.push('Test: daily test, automatic. Characters: ' + CHARSET_LABEL[session.charset] + ' (' + pool.map(glyphName).join(' ') + '), black on white.');
  lines.push(conditionsLine(session));
  lines.push('');
  for (const run of session.runs) {
    const count = counts(run.trials);
    let line = eyeName(run.eye) + ': ' + resultLong(run.result);
    if (run.result.logMAR !== null) line += ', characters ' + mm(heightMm(run.result.logMAR, session.distanceM)) + ' mm high';
    line += ', ' + count.right + ' right of ' + count.total + '.';
    if (run.result.rechecks > 0) {
      line += run.result.rechecks === 1
        ? ' 1 size was shown a second time, because the test was about to end 2 or more lines worse than usual.'
        : ' ' + run.result.rechecks + ' sizes were shown a second time, because the test was about to end 2 or more lines worse than usual.';
    }
    lines.push(line);
  }
  lines.push('');
  lines.push('Change:');
  for (const run of session.runs) {
    lines.push(eyeName(run.eye) + ': ' + changeText(compareRun(run, session, earlier)) + '.');
  }
  lines.push('');
  lines.push('Showings in the order shown (size as logMAR, character, R right or W wrong):');
  for (const run of session.runs) {
    const shown = run.trials.map((trial) => level(trial.logMAR) + ' ' + glyphName(trial.glyph) + ' ' + (trial.correct ? 'R' : 'W'));
    lines.push(eyeName(run.eye) + ': ' + (shown.join(', ') || 'none'));
  }
  lines.push('');
  lines.push(AI_NOTE);
  return lines.join('\n');
}

function freeText(session, childName) {
  const lines = headerLines(session, childName);
  const count = counts(session.shows);
  lines.push('Test: free mode. Characters, sizes and colours were picked by the parent.');
  lines.push(conditionsLine(session));
  lines.push('');
  lines.push('Score: ' + count.right + ' right of ' + count.total + '.');
  lines.push('');
  lines.push('By size, biggest first:');
  const groups = new Map();
  for (const show of session.shows) {
    const key = mm(show.sizeMm);
    if (!groups.has(key)) groups.set(key, { sizeMm: show.sizeMm, logMAR: show.logMAR, right: 0, total: 0 });
    const group = groups.get(key);
    group.total++;
    if (show.correct) group.right++;
  }
  for (const group of [...groups.values()].sort((a, b) => b.sizeMm - a.sizeMm)) {
    lines.push(mm(group.sizeMm) + ' mm (about ' + snellen(group.logMAR) + ', logMAR ' + level(group.logMAR) + '): ' +
      group.right + ' right of ' + group.total);
  }
  lines.push('');
  lines.push('Showings in the order shown (eye, size, character, font colour on background colour, R right or W wrong):');
  session.shows.forEach((show, index) => {
    lines.push((index + 1) + '. ' + eyeName(show.eye) + ', ' + mm(show.sizeMm) + ' mm, ' + glyphName(show.glyph) + ', ' +
      show.fg + ' on ' + show.bg + ', ' + (show.correct ? 'R' : 'W'));
  });
  lines.push('');
  lines.push(AI_NOTE);
  return lines.join('\n');
}

// The block that is copied into an AI chat after one test
export function sessionText(session, earlier, childName) {
  return session.mode === 'auto' ? autoText(session, earlier, childName) : freeText(session, childName);
}

// One short line for lists
export function summaryLine(session) {
  if (session.mode === 'auto') {
    return session.runs.map((run) => eyeName(run.eye) + ' ' + resultShort(run.result)).join(', ');
  }
  const count = counts(session.shows);
  return 'Free mode, ' + count.right + ' right of ' + count.total;
}

// Everything saved on the device as one text: a readable table, the note for
// the AI and the backup part that Restore reads.
// With recent = { days, now } only the tests of the last days go in, the text
// says so, and the backup part holds only those tests. now is a time in
// milliseconds, passed in so that the same input always gives the same text.
export function historyText(data, recent) {
  const all = data.sessions;
  const sessions = recent ? all.filter((session) => Date.parse(session.startedAt) >= recent.now - recent.days * 86400000) : all;
  const lines = ['EYE TEST HISTORY'];
  if (data.settings.childName) lines.push('Child: ' + data.settings.childName);
  if (!sessions.length) {
    lines.push(recent && all.length ? 'No tests in the last ' + recent.days + ' days.' : 'No tests yet.');
    return lines.join('\n');
  }
  lines.push('Tests: ' + sessions.length + ', from ' + day(sessions[0].startedAt) + ' to ' + day(sessions[sessions.length - 1].startedAt));
  if (recent) lines.push('Only the last ' + recent.days + ' days: ' + sessions.length + ' of ' + all.length + ' saved tests.');
  lines.push('');
  lines.push('Date | Test | Spectacles | Distance | Result');
  for (const session of sessions) {
    const result = session.mode === 'auto'
      ? session.runs.map((run) => eyeName(run.eye) + ' ' + resultLong(run.result)).join(' | ')
      : summaryLine(session);
    lines.push([
      when(session.startedAt),
      session.mode === 'auto' ? 'daily, ' + CHARSET_LABEL[session.charset].toLowerCase() : 'free mode',
      session.glasses ? 'on' : 'off',
      session.distanceM + ' m',
      result
    ].join(' | '));
  }
  lines.push('');
  lines.push(AI_NOTE);
  lines.push('');
  lines.push('Backup part. Keep it unchanged to restore ' + (recent ? 'these tests' : 'the history') + ' in the app:');
  lines.push(backupText({ sessions }));
  return lines.join('\n');
}
