// The screens of the app. All rules and maths live in the other modules.

import { VERSION } from './version.js';
import { SCREENS, CARD_WIDTH_MM, heightMm, logMARForHeight, snellen, levelsFor } from './acuity.js';
import { RULES, evaluate, pickGlyph, startIndexFor, expectIndexFor } from './staircase.js';
import * as store from './store.js';
import * as report from './report.js';
import { SYMBOLS, SETS, POOLS, glyphName, measureCapRatio, drawGlyph } from './glyphs.js';

const $ = (id) => document.getElementById(id);

const MIN_SIZE = 4;
// The stage stays blank this long between two showings
const BLANK_MS = 150;
// Right and Wrong stay off this long after an answer, longer than a slow double tap
const LOCK_MS = 500;
// The button of a card stays off this long, so the tap that opened the card cannot press it
const CARD_MS = 400;
// store.js keeps at most this many showings of one free mode test
const FREE_MAX_SHOWS = 500;
// "Copy last 30 days" in the history
const RECENT_DAYS = 30;
const BLACK = '#000000';
const WHITE = '#ffffff';
const CARD_HEIGHT_MM = 53.98;
const EYES = ['R', 'L', 'B'];
const SWATCHES = [
  ['Black', '#000000'],
  ['White', '#ffffff'],
  ['Red', '#ff0000'],
  ['Green', '#00c000'],
  ['Blue', '#0000ff'],
  ['Yellow', '#ffff00']
];
const COVER = {
  R: 'Cover the LEFT eye with a palm. Do not press on it.',
  L: 'Cover the RIGHT eye with a palm. Do not press on it.',
  B: 'Keep both eyes open.'
};
const EYE_COLOUR = { R: '#58a6ff', L: '#f0883e', B: '#3fb950' };

/* ---------- small helpers ---------- */

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs || {})) {
    if (name === 'class') node.className = value;
    else if (name === 'text') node.textContent = value;
    else node.setAttribute(name, value);
  }
  for (const child of children) {
    if (child !== null && child !== undefined) node.append(child);
  }
  return node;
}

function svgEl(tag, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attrs || {})) node.setAttribute(name, value);
  return node;
}

function round(value, digits) {
  const factor = Math.pow(10, digits);
  return Math.round(value * factor) / factor;
}

function capital(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function newId() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

// Local time with its offset, for example 2026-12-13T18:42:05+05:30
function localIso(date) {
  const two = (n) => String(n).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  const size = Math.abs(offset);
  return date.getFullYear() + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate()) + 'T' +
    two(date.getHours()) + ':' + two(date.getMinutes()) + ':' + two(date.getSeconds()) +
    (offset >= 0 ? '+' : '-') + two(Math.floor(size / 60)) + ':' + two(size % 60);
}

/* ---------- saved data ---------- */

// localStorage, or a memory copy when the browser blocks it (for example with
// all cookies blocked). Only reading is tried here: a storage that is full
// still holds the results and must be opened, not replaced by the memory copy.
let storageBlocked = false;
function browserStorage() {
  try {
    const storage = window.localStorage;
    storage.getItem(store.STORE_KEY);
    return storage;
  } catch (e) {
    storageBlocked = true;
    const memory = new Map();
    return {
      getItem: (key) => (memory.has(key) ? memory.get(key) : null),
      setItem: (key, value) => { memory.set(key, String(value)); },
      removeItem: (key) => { memory.delete(key); }
    };
  }
}

const backend = browserStorage();
const loaded = store.load(backend);
const data = loaded.data;
let saveTimer = null;

// Returns false when the device refused to save, after telling the user
function persist() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (store.save(backend, data)) return true;
  toast('Could not save on this iPad. Use Copy all history to keep a backup.');
  return false;
}

// Puts a test into the saved results, or replaces the saved copy of the same test
function saveSession(session) {
  const at = data.sessions.findIndex((item) => item.id === session.id);
  if (at < 0) data.sessions.push(session);
  else data.sessions[at] = session;
  store.sortSessions(data.sessions);
  return persist();
}

function removeSession(id) {
  data.sessions = data.sessions.filter((item) => item.id !== id);
  return persist();
}

// For values that change many times a second, like the size slider
function persistSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persist, 400);
}

function flush() {
  if (saveTimer !== null) persist();
}
window.addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flush();
});

// The app open a second time (another tab) saved something: take its results
// and settings over, so that the next save here does not overwrite them
window.addEventListener('storage', (event) => {
  if (event.key !== store.STORE_KEY || typeof event.newValue !== 'string') return;
  let fresh;
  try {
    fresh = store.sanitize(JSON.parse(event.newValue));
  } catch (e) {
    return;
  }
  data.sessions = fresh.sessions;
  data.settings = fresh.settings;
  if (current !== 'free') data.free = fresh.free;
  if (['home', 'setup', 'history', 'settings'].includes(current) && $('dialog').hidden) enter[current]();
});

/* ---------- messages and questions ---------- */

let toastTimer = null;
function toast(text) {
  const box = $('toast');
  box.textContent = text;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 3200);
}

// A question with Cancel and one action. Resolves to true for the action.
// The focus moves to Cancel, so a key press cannot reach a button behind the
// question. Escape cancels.
function ask(text, action) {
  return new Promise((resolve) => {
    const before = document.activeElement;
    const onKey = (event) => {
      if (event.key === 'Escape') close(false);
    };
    const close = (value) => {
      $('dialog').hidden = true;
      $('dialogYes').onclick = null;
      $('dialogNo').onclick = null;
      document.removeEventListener('keydown', onKey);
      if (before && before !== document.body && typeof before.focus === 'function') before.focus();
      resolve(value);
    };
    $('dialogText').textContent = text;
    $('dialogYes').textContent = action;
    $('dialogYes').onclick = () => close(true);
    $('dialogNo').onclick = () => close(false);
    document.addEventListener('keydown', onKey);
    $('dialog').hidden = false;
    $('dialogNo').focus();
  });
}

async function copyText(text, area) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied. Paste it into your AI chat.');
    return;
  } catch (e) {
    // Older browsers: fall through to the selection way
  }
  try {
    area.focus();
    area.select();
    area.setSelectionRange(0, text.length);
    if (document.execCommand('copy')) {
      toast('Copied. Paste it into your AI chat.');
      return;
    }
  } catch (e) {
    // Fall through to the manual way
  }
  toast('Select the text in the box and copy it.');
}

/* ---------- drawing ---------- */

let capRatio = measureCapRatio(document.createElement('canvas').getContext('2d'));

// Paints the stage of a canvas: the background and, when given, one glyph
function paint(canvas, shown) {
  const stage = canvas.parentElement;
  const rect = stage.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return;
  const ratio = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(rect.width * ratio));
  const height = Math.max(1, Math.round(rect.height * ratio));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.fillStyle = shown.bg;
  ctx.fillRect(0, 0, rect.width, rect.height);
  stage.style.background = shown.bg;
  if (shown.glyph) {
    ctx.fillStyle = shown.fg;
    drawGlyph(ctx, shown.glyph, shown.sizePx, rect.width / 2, rect.height / 2, capRatio);
    canvas.setAttribute('aria-label', glyphName(shown.glyph));
  } else {
    canvas.setAttribute('aria-label', 'Blank');
  }
}

// Biggest character height that fits a stage, the widest letter included
function stageMax(stage) {
  const rect = stage.getBoundingClientRect();
  return Math.min(rect.height * 0.9, rect.width * 0.9 / 1.4);
}

/* ---------- moving between screens ---------- */

let current = 'home';
const enter = {};

function show(name) {
  closePop();
  document.querySelectorAll('.view').forEach((view) => {
    view.hidden = view.id !== 'view-' + name;
  });
  const from = current;
  current = name;
  if (enter[name]) enter[name](from);
  const page = $('view-' + name).querySelector('.page');
  if (page) page.scrollTop = 0;
}

document.addEventListener('click', (event) => {
  const target = event.target.closest('[data-go]');
  if (target) show(target.dataset.go);
});

function markChips(container, key, isOn) {
  container.querySelectorAll('.chip').forEach((chip) => {
    chip.setAttribute('aria-pressed', isOn(chip.dataset[key]) ? 'true' : 'false');
  });
}

function onChip(container, key, handler) {
  container.addEventListener('click', (event) => {
    const chip = event.target.closest('.chip');
    if (chip) handler(chip.dataset[key]);
  });
}

/* ---------- home ---------- */

enter.home = function () {
  $('version').textContent = VERSION;
  const daily = data.sessions.filter((session) => session.mode === 'auto');
  const last = daily[daily.length - 1];
  $('homeLast').textContent = last
    ? 'Last daily test: ' + report.day(last.startedAt) + ', ' + report.summaryLine(last) + '.'
    : 'No daily test yet. Read the Guide once, then start the Daily test.';
  // navigator.standalone exists only in Safari on iPhone and iPad. false means
  // a Safari tab, where Safari may clear the saved results after a week.
  const notice = storageBlocked
    ? 'Results cannot be saved: this browser blocks storage for websites. Copy each result right after the test.'
    : navigator.standalone === false
      ? 'Opened in Safari. Safari can delete saved results after 7 days without a visit. Tap Share, then Add to Home Screen, and test from that icon.'
      : '';
  $('homeNotice').textContent = notice;
  $('homeNotice').hidden = !notice;
};

/* ---------- daily test: setup ---------- */

function setupLevels() {
  const settings = data.settings;
  const maxPx = Math.min((window.innerHeight - 110) * 0.9, window.innerWidth * 0.9 / 1.4);
  return levelsFor({ distanceM: settings.distanceM, pxPerMm: settings.screen.pxPerMm, maxPx });
}

// The distances with a button of their own. Any other comes through Other.
const CHIP_DISTANCES = [1, 2, 3, 4, 5, 6];

// from is the screen the user came from. Coming from another screen closes
// the box of Other, a change on this screen keeps it as it is.
enter.setup = function (from) {
  const settings = data.settings;
  if (from && from !== 'setup') $('distanceBox').hidden = true;
  const custom = !CHIP_DISTANCES.includes(settings.distanceM);
  $('distanceOther').textContent = custom ? 'Other: ' + settings.distanceM + ' m' : 'Other';
  markChips($('setupEyes'), 'eye', (value) => settings.eyes.includes(value));
  markChips($('setupGlasses'), 'glasses', (value) => (value === 'on') === settings.glasses);
  markChips($('setupCharset'), 'charset', (value) => value === settings.charset);
  markChips($('setupDistance'), 'distance', (value) => (value === 'other' ? custom : Number(value) === settings.distanceM));
  const levels = setupLevels();
  if (levels.length) {
    const smallest = levels[levels.length - 1];
    $('setupRange').textContent = 'At ' + settings.distanceM + ' m this screen can show sizes from ' + snellen(levels[0]) +
      ' down to ' + snellen(smallest) + '.' + (smallest > 0 ? ' A longer distance can measure smaller sizes.' : '');
  } else {
    $('setupRange').textContent = 'This screen cannot show the sizes for this distance.';
  }
  $('setupStart').disabled = !levels.length;
};

onChip($('setupEyes'), 'eye', (eye) => {
  const settings = data.settings;
  const has = settings.eyes.includes(eye);
  if (has && settings.eyes.length === 1) return;
  settings.eyes = EYES.filter((value) => (value === eye ? !has : settings.eyes.includes(value)));
  persist();
  enter.setup();
});
onChip($('setupGlasses'), 'glasses', (value) => {
  data.settings.glasses = value === 'on';
  persist();
  enter.setup();
});
onChip($('setupCharset'), 'charset', (value) => {
  if (!RULES[value]) return;
  data.settings.charset = value;
  persist();
  enter.setup();
});
onChip($('setupDistance'), 'distance', (value) => {
  if (value === 'other') {
    $('distanceBox').hidden = false;
    $('distanceInput').value = String(data.settings.distanceM);
    $('distanceInput').focus();
    return;
  }
  $('distanceBox').hidden = true;
  data.settings.distanceM = Number(value);
  persist();
  enter.setup();
});

// A comma is taken as the decimal sign, as many iPad keyboards type one
function useOtherDistance() {
  const text = $('distanceInput').value.trim().replace(',', '.');
  const value = /^\d+(\.\d+)?$/.test(text) ? Number(text) : NaN;
  if (!store.isDistance(value)) {
    toast('Enter a distance from ' + store.DISTANCE_MIN + ' to ' + store.DISTANCE_MAX + ' m, in steps of 0.5 m.');
    return;
  }
  data.settings.distanceM = value;
  $('distanceBox').hidden = true;
  persist();
  enter.setup();
}
$('distanceUse').addEventListener('click', useOtherDistance);
$('distanceInput').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') useOtherDistance();
});
$('setupStart').addEventListener('click', startDaily);

/* ---------- daily test: running ---------- */

// auto.run.answers is the whole truth of a run. The position, the next size
// and the result all follow from it through evaluate().
let auto = null;
let stageBlank = false;
let answerLock = false;
let blankTimer = null;
let lockTimer = null;
let cardTimer = null;
let showCount = 0;

function startDaily() {
  const settings = data.settings;
  auto = {
    session: {
      id: newId(),
      startedAt: localIso(new Date()),
      mode: 'auto',
      distanceM: settings.distanceM,
      glasses: settings.glasses,
      charset: settings.charset,
      screen: { pxPerMm: settings.screen.pxPerMm, source: settings.screen.source },
      runs: [],
      shows: []
    },
    eyes: settings.eyes.slice(),
    eyeAt: 0,
    run: null
  };
  show('test');
  showCard();
}

// The card between the eyes: says which eye is next and what to cover
function showCard() {
  const finished = auto.run && auto.run.finished;
  const nextEye = auto.eyes[finished ? auto.eyeAt + 1 : auto.eyeAt];
  if (nextEye === undefined) {
    $('cardTitle').textContent = 'Test finished';
    $('cardText').textContent = report.eyeName(auto.run.eye) + ' finished.';
    $('cardStart').textContent = 'Show result';
  } else {
    $('cardTitle').textContent = report.eyeName(nextEye);
    $('cardText').textContent = (finished ? report.eyeName(auto.run.eye) + ' finished. ' : '') +
      COVER[nextEye] + ' Tap Start when the child is ready.';
    $('cardStart').textContent = 'Start';
  }
  $('cardUndo').hidden = !finished;
  $('cardStart').disabled = true;
  clearTimeout(cardTimer);
  cardTimer = setTimeout(() => { $('cardStart').disabled = false; }, CARD_MS);
  $('testCard').hidden = false;
  renderTest();
}

// Puts a finished run into the session and saves the session at once, so a
// finished eye survives when the iPad closes the app before the test ends
function saveFinishedRun() {
  const run = auto.run;
  const session = auto.session;
  const result = run.finished;
  session.runs.push({
    eye: run.eye,
    result: {
      logMAR: result.index === null ? null : run.levels[result.index],
      floor: result.floor,
      ceiling: result.ceiling,
      capped: result.capped,
      limit: result.ceiling ? run.levels[0] : result.floor ? run.levels[run.levels.length - 1] : null,
      rechecks: result.rechecks
    },
    trials: run.answers.map((answer) => ({
      logMAR: run.levels[answer.index],
      sizeMm: round(heightMm(run.levels[answer.index], session.distanceM), 2),
      glyph: answer.glyph,
      correct: answer.correct
    }))
  });
  saveSession(session);
}

// Undo on the card: the run that was just saved is open again
function unsaveFinishedRun() {
  const session = auto.session;
  session.runs.pop();
  if (session.runs.length) saveSession(session);
  else removeSession(session.id);
}

function startRun() {
  const session = auto.session;
  const levels = levelsFor({ distanceM: session.distanceM, pxPerMm: session.screen.pxPerMm, maxPx: stageMax($('testStage')) });
  if (!levels.length) {
    auto = null;
    show('setup');
    toast('This screen cannot show the sizes for this distance.');
    return;
  }
  const rule = RULES[session.charset];
  const eye = auto.eyes[auto.eyeAt];
  // The usual result of this eye lets the rule recheck an end far above it
  const usual = report.usualLogMAR(eye, session, data.sessions.filter((item) => item.id !== session.id));
  auto.run = {
    eye,
    levels,
    config: { levelCount: levels.length, startIndex: startIndexFor(levels), pass: rule.pass, fail: rule.fail, expectIndex: expectIndexFor(levels, usual) },
    answers: [],
    current: null,
    finished: null
  };
  $('testCard').hidden = true;
  present();
}

function present() {
  const run = auto.run;
  const position = evaluate(run.config, run.answers.map((answer) => answer.correct));
  if (position.done) {
    run.current = null;
    run.finished = position.result;
    saveFinishedRun();
    showCard();
    return;
  }
  // Only the letters avoid a repeat. With 4 directions or 6 numbers a child
  // who knows that nothing repeats could rule one out and guess better.
  const pool = POOLS[auto.session.charset];
  const previous = pool.length > 6 && run.answers.length ? run.answers[run.answers.length - 1].glyph : null;
  run.current = { index: position.index, glyph: pickGlyph(pool, previous) };
  blankThenShow();
}

// A short blank between two showings, so a change is always noticed. Right and
// Wrong stay off a little longer, so a double tap cannot answer the next
// character by accident.
function blankThenShow() {
  stageBlank = true;
  answerLock = true;
  renderTest();
  clearTimeout(blankTimer);
  clearTimeout(lockTimer);
  blankTimer = setTimeout(() => {
    stageBlank = false;
    showCount++;
    renderTest();
  }, BLANK_MS);
  lockTimer = setTimeout(() => {
    answerLock = false;
    renderTest();
  }, LOCK_MS);
}

function renderTest() {
  if (!auto) return;
  const canvas = $('testCanvas');
  const run = auto.run;
  const shown = run && run.current && !stageBlank ? run.current : null;
  if (shown) {
    const level = run.levels[shown.index];
    const sizePx = heightMm(level, auto.session.distanceM) * auto.session.screen.pxPerMm;
    paint(canvas, { glyph: shown.glyph, sizePx, fg: BLACK, bg: WHITE });
    canvas.dataset.glyph = shown.glyph;
    canvas.dataset.logmar = String(level);
    canvas.dataset.sizePx = String(sizePx);
    canvas.dataset.show = String(showCount);
  } else {
    paint(canvas, { glyph: null, sizePx: 0, fg: BLACK, bg: WHITE });
    canvas.dataset.glyph = '';
  }
  const eye = run ? run.eye : auto.eyes[auto.eyeAt];
  const place = auto.eyes.length > 1 ? ' (' + (auto.eyes.indexOf(eye) + 1) + ' of ' + auto.eyes.length + ')' : '';
  $('testEye').textContent = eye ? report.eyeName(eye) + place : '';
  // The bar never names the character: at 1 m and 2 m this text is bigger
  // than the smallest test characters and the child could read the answer
  $('testShown').textContent = run && run.current ? 'Showing ' + (run.answers.length + 1) : '';
  $('answerRight').disabled = !shown || answerLock;
  $('answerWrong').disabled = !shown || answerLock;
  $('testUndo').disabled = !(run && run.answers.length && !run.finished);
}

function answer(correct) {
  const run = auto && auto.run;
  if (!run || !run.current || stageBlank || answerLock || !$('dialog').hidden) return;
  run.answers.push({ index: run.current.index, glyph: run.current.glyph, correct });
  run.current = null;
  present();
}

// Takes the last answer back and shows that character again
function undoAnswer() {
  const run = auto && auto.run;
  if (!run || !run.answers.length || stageBlank) return;
  if (run.finished) unsaveFinishedRun();
  const last = run.answers.pop();
  run.finished = null;
  run.current = { index: last.index, glyph: last.glyph };
  $('testCard').hidden = true;
  blankThenShow();
}

// Every finished eye is saved already. This only closes the test.
function finishDaily() {
  clearTimeout(blankTimer);
  clearTimeout(lockTimer);
  clearTimeout(cardTimer);
  stageBlank = false;
  answerLock = false;
  const session = auto.session;
  auto = null;
  $('testCard').hidden = true;
  if (!session.runs.length) {
    show('home');
    return;
  }
  openSummary(session.id, 'home');
}

$('cardStart').addEventListener('click', () => {
  if (!auto) return;
  if (auto.run && auto.run.finished) {
    auto.run = null;
    auto.eyeAt++;
    if (auto.eyeAt >= auto.eyes.length) {
      finishDaily();
      return;
    }
  }
  startRun();
});
$('cardUndo').addEventListener('click', undoAnswer);
$('answerRight').addEventListener('click', () => answer(true));
$('answerWrong').addEventListener('click', () => answer(false));
$('testUndo').addEventListener('click', undoAnswer);
$('testStop').addEventListener('click', async () => {
  const stop = await ask('Stop the test? Eyes that are finished are kept.', 'Stop');
  if (stop && auto) finishDaily();
});

/* ---------- result of one test ---------- */

let summaryOrigin = 'home';

function resultCard(eye, value, detail, change) {
  return el('div', { class: 'result' },
    el('div', { class: 'eye', text: eye }),
    el('div', { class: 'value', text: value }),
    el('div', { class: 'detail', text: detail }),
    change ? el('div', { class: 'change', text: change }) : null);
}

function openSummary(id, origin) {
  const index = data.sessions.findIndex((session) => session.id === id);
  if (index < 0) {
    show(origin);
    return;
  }
  const session = data.sessions[index];
  const earlier = data.sessions.slice(0, index);
  summaryOrigin = origin;
  $('summaryWhen').textContent = report.when(session.startedAt) + ', ' +
    (session.mode === 'auto' ? 'daily test' : 'free mode') + ', ' + session.distanceM + ' m, spectacles ' +
    (session.glasses ? 'on' : 'off');
  const cards = $('summaryCards');
  cards.textContent = '';
  if (session.mode === 'auto') {
    for (const run of session.runs) {
      const count = report.counts(run.trials);
      const detail = run.result.logMAR === null
        ? capital(report.resultLong(run.result)) + ', ' + count.right + ' right of ' + count.total
        : 'logMAR ' + report.level(run.result.logMAR) + ', characters ' +
          round(heightMm(run.result.logMAR, session.distanceM), 1).toFixed(1) + ' mm high, ' +
          count.right + ' right of ' + count.total;
      cards.append(resultCard(report.eyeName(run.eye), report.resultShort(run.result), detail,
        capital(report.changeText(report.compareRun(run, session, earlier)))));
    }
  } else {
    const count = report.counts(session.shows);
    cards.append(resultCard('Free mode', count.right + ' right of ' + count.total,
      'Sizes and characters were picked by hand. The text below lists every showing.', null));
  }
  $('summaryText').value = report.sessionText(session, earlier, data.settings.childName);
  $('summaryShare').hidden = typeof navigator.share !== 'function';
  show('summary');
}

$('summaryCopy').addEventListener('click', () => copyText($('summaryText').value, $('summaryText')));
$('summaryShare').addEventListener('click', () => {
  navigator.share({ title: 'Eye test result', text: $('summaryText').value }).catch(() => {});
});
$('summaryBack').addEventListener('click', () => show(summaryOrigin));
$('summaryDone').addEventListener('click', () => show('home'));

/* ---------- free mode ---------- */

const track = $('track');
const thumb = $('thumb');
const pop = $('pop');
const custom = $('custom');
let popTarget = null;
let freeRun = { startedAt: localIso(new Date()), shows: [], blank: false };

function freeMax() {
  return Math.max(MIN_SIZE + 1, stageMax($('stage')));
}

// The slider is exponential, so small sizes get the fine steps
function sizeToShare(size) {
  return Math.log(size / MIN_SIZE) / Math.log(freeMax() / MIN_SIZE);
}

function shareToSize(share) {
  return MIN_SIZE * Math.pow(freeMax() / MIN_SIZE, share);
}

function setFreeSize(size) {
  data.free.size = Math.min(freeMax(), Math.max(MIN_SIZE, size));
  persistSoon();
  renderFree();
}

function renderFree() {
  const free = data.free;
  paint($('canvas'), { glyph: freeRun.blank ? null : free.glyph, sizePx: free.size, fg: free.fg, bg: free.bg });

  const share = Math.min(1, Math.max(0, sizeToShare(free.size)));
  const travel = track.clientHeight - thumb.offsetHeight - 8;
  const bottom = 4 + share * Math.max(0, travel);
  thumb.style.bottom = bottom + 'px';
  $('fill').style.height = (bottom + thumb.offsetHeight + 4) + 'px';
  $('sizeNumber').textContent = Math.round(free.size);
  track.setAttribute('aria-valuemin', MIN_SIZE);
  track.setAttribute('aria-valuemax', Math.round(freeMax()));
  track.setAttribute('aria-valuenow', Math.round(free.size));

  $('fgDot').style.background = free.fg;
  $('bgDot').style.background = free.bg;

  const count = report.counts(freeRun.shows);
  $('freeCount').textContent = count.right + ' right of ' + count.total;
  $('freeEye').textContent = report.eyeName(free.eye);
  $('freeSetup').textContent = 'Recorded as ' + data.settings.distanceM + ' m, spectacles ' + (data.settings.glasses ? 'on' : 'off') +
    '. Change it in the Daily test setup.';
  $('freeUndo').disabled = !freeRun.shows.length;
  $('freeRight').disabled = freeRun.blank;
  $('freeWrong').disabled = freeRun.blank;
}

function keyButton(glyph) {
  const button = el('button', { class: 'key', 'data-glyph': glyph });
  const symbol = SYMBOLS[glyph];
  if (symbol) {
    button.setAttribute('aria-label', symbol.name);
    const svg = svgEl('svg', { viewBox: '-8 -8 116 116', 'aria-hidden': 'true' });
    svg.append(svgEl('path', { d: symbol.d, transform: 'rotate(' + symbol.rot + ' 50 50)' }));
    button.append(svg);
  } else {
    button.textContent = glyph;
  }
  return button;
}

// The tapped key is deliberately not highlighted, so the child cannot read
// the answer off the keyboard
function renderKeys() {
  const rows = SETS[data.free.set];
  ['row1', 'row2'].forEach((id, index) => {
    const row = $(id);
    row.textContent = '';
    rows[index].forEach((glyph) => row.append(keyButton(glyph)));
  });
  document.querySelectorAll('#sets .pill').forEach((pill) => {
    pill.setAttribute('aria-pressed', pill.dataset.set === data.free.set ? 'true' : 'false');
  });
}

function freeResize() {
  const rect = $('stage').getBoundingClientRect();
  // A stage with no size yet (app still opening) must not shrink the saved size
  if (rect.width < 1 || rect.height < 1) return;
  if (data.free.size > freeMax()) {
    data.free.size = freeMax();
    persistSoon();
  }
  closePop();
  renderFree();
}

enter.free = function () {
  freeRun = { startedAt: localIso(new Date()), shows: [], blank: false };
  renderKeys();
  freeResize();
};

$('sets').addEventListener('click', (event) => {
  const pill = event.target.closest('.pill');
  if (!pill || !SETS[pill.dataset.set] || pill.dataset.set === data.free.set) return;
  data.free.set = pill.dataset.set;
  data.free.glyph = SETS[data.free.set][0][0];
  freeRun.blank = false;
  persistSoon();
  renderKeys();
  renderFree();
});

function onKey(event) {
  const key = event.target.closest('.key');
  if (!key) return;
  data.free.glyph = key.dataset.glyph;
  freeRun.blank = false;
  persistSoon();
  renderFree();
}
$('row1').addEventListener('click', onKey);
$('row2').addEventListener('click', onKey);

// Size slider: drag anywhere on the track, top is biggest
function sizeFromPointer(event) {
  const rect = track.getBoundingClientRect();
  const half = thumb.offsetHeight / 2 + 4;
  const travel = rect.height - 2 * half;
  const share = travel > 0 ? (rect.bottom - half - event.clientY) / travel : 0;
  setFreeSize(shareToSize(Math.min(1, Math.max(0, share))));
}
let dragging = false;
track.addEventListener('pointerdown', (event) => {
  dragging = true;
  if (track.setPointerCapture) track.setPointerCapture(event.pointerId);
  sizeFromPointer(event);
  event.preventDefault();
});
track.addEventListener('pointermove', (event) => {
  if (dragging) sizeFromPointer(event);
});
track.addEventListener('pointerup', () => { dragging = false; });
track.addEventListener('pointercancel', () => { dragging = false; });
track.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowUp' || event.key === 'ArrowRight') setFreeSize(data.free.size * 1.05);
  else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') setFreeSize(data.free.size / 1.05);
  else return;
  event.preventDefault();
});
$('bigger').addEventListener('click', () => setFreeSize(Math.max(data.free.size + 1, data.free.size * 1.05)));
$('smaller').addEventListener('click', () => setFreeSize(Math.min(data.free.size - 1, data.free.size / 1.05)));

// Colour chooser, shared by Font and Background
SWATCHES.forEach(([name, value]) => {
  const swatch = el('button', { class: 'swatch', 'aria-label': name, 'data-colour': value });
  swatch.style.background = value;
  $('swatches').append(swatch);
});

function setColour(value) {
  if (!popTarget || !/^#[0-9a-f]{6}$/i.test(value)) return;
  data.free[popTarget] = value.toLowerCase();
  persistSoon();
  renderFree();
}

function closePop() {
  pop.hidden = true;
  popTarget = null;
}

function openPop(button) {
  popTarget = button.dataset.target;
  custom.value = data.free[popTarget];
  pop.hidden = false;
  const rect = button.getBoundingClientRect();
  const left = Math.min(rect.left, window.innerWidth - pop.offsetWidth - 8);
  pop.style.left = Math.max(8, left) + 'px';
  pop.style.top = Math.max(8, rect.top - pop.offsetHeight - 8) + 'px';
}

['fgButton', 'bgButton'].forEach((id) => {
  const button = $(id);
  button.addEventListener('click', () => {
    if (!pop.hidden && popTarget === button.dataset.target) closePop();
    else openPop(button);
  });
});
$('swatches').addEventListener('click', (event) => {
  const swatch = event.target.closest('.swatch');
  if (!swatch) return;
  setColour(swatch.dataset.colour);
  closePop();
});
custom.addEventListener('input', () => setColour(custom.value));
document.addEventListener('pointerdown', (event) => {
  if (pop.hidden) return;
  if (pop.contains(event.target) || event.target.closest('#fgButton, #bgButton')) return;
  closePop();
});

// Scoring. One showing gets one score, then the stage goes blank until the
// next character is tapped.
function freeScore(correct) {
  if (freeRun.blank) return;
  if (freeRun.shows.length >= FREE_MAX_SHOWS) {
    toast('This test is full. Tap Finish to save it, then start a new one.');
    return;
  }
  const free = data.free;
  const settings = data.settings;
  const sizeMm = free.size / settings.screen.pxPerMm;
  freeRun.shows.push({
    glyph: free.glyph,
    sizePx: round(free.size, 1),
    sizeMm: round(sizeMm, 2),
    logMAR: round(logMARForHeight(sizeMm, settings.distanceM), 2),
    fg: free.fg,
    bg: free.bg,
    eye: free.eye,
    correct
  });
  freeRun.blank = true;
  renderFree();
}

function freeUndo() {
  const last = freeRun.shows.pop();
  if (!last) return;
  data.free.glyph = last.glyph;
  data.free.size = Math.min(freeMax(), Math.max(MIN_SIZE, last.sizePx));
  data.free.fg = last.fg;
  data.free.bg = last.bg;
  data.free.eye = last.eye;
  freeRun.blank = false;
  persistSoon();
  renderFree();
}

// Saves the scored showings as one test. Without a score it just goes home.
function freeFinish() {
  if (!freeRun.shows.length) {
    show('home');
    return;
  }
  const settings = data.settings;
  const session = {
    id: newId(),
    startedAt: freeRun.startedAt,
    mode: 'free',
    distanceM: settings.distanceM,
    glasses: settings.glasses,
    charset: 'free',
    screen: { pxPerMm: settings.screen.pxPerMm, source: settings.screen.source },
    runs: [],
    shows: freeRun.shows
  };
  freeRun = { startedAt: localIso(new Date()), shows: [], blank: false };
  saveSession(session);
  openSummary(session.id, 'home');
}

$('freeRight').addEventListener('click', () => freeScore(true));
$('freeWrong').addEventListener('click', () => freeScore(false));
$('freeUndo').addEventListener('click', freeUndo);
$('freeFinish').addEventListener('click', freeFinish);
$('freeHome').addEventListener('click', freeFinish);
$('freeEye').addEventListener('click', () => {
  data.free.eye = EYES[(EYES.indexOf(data.free.eye) + 1) % EYES.length];
  persistSoon();
  renderFree();
});

/* ---------- history ---------- */

// Trend of the daily tests: one line per eye, better results higher up
function renderChart() {
  const box = $('chart');
  box.textContent = '';
  const daily = data.sessions.filter((session) => session.mode === 'auto');
  const points = [];
  daily.forEach((session, index) => {
    session.runs.forEach((run) => {
      if (run.result.logMAR !== null) points.push({ index, eye: run.eye, value: run.result.logMAR, glasses: session.glasses });
    });
  });
  if (!points.length) {
    box.append(el('p', { class: 'muted', text: 'The trend appears here after the first daily test.' }));
    return;
  }
  const width = 700;
  const height = 280;
  const left = 62;
  const right = 18;
  const top = 16;
  const bottom = 34;
  const values = points.map((point) => point.value);
  const low = Math.round((Math.min(0, ...values) - 0.1) * 10);
  const high = Math.round((Math.max(0.3, ...values) + 0.1) * 10);
  const x = (index) => (daily.length === 1 ? (left + width - right) / 2 : left + (index / (daily.length - 1)) * (width - left - right));
  const y = (value) => top + ((value * 10 - low) / (high - low)) * (height - top - bottom);

  const svg = svgEl('svg', { viewBox: '0 0 ' + width + ' ' + height, role: 'img', 'aria-label': 'Smallest size read per eye over the daily tests' });
  const step = high - low > 10 ? 2 : 1;
  for (let tenths = low; tenths <= high; tenths += step) {
    const line = y(tenths / 10);
    svg.append(svgEl('line', { x1: left, x2: width - right, y1: line, y2: line, stroke: '#3d444d', 'stroke-width': 1 }));
    const label = svgEl('text', { x: left - 8, y: line + 4, 'text-anchor': 'end', fill: '#9da7b3', 'font-size': 12 });
    label.textContent = snellen(tenths / 10);
    svg.append(label);
  }
  const marks = daily.length <= 4 ? daily.map((session, index) => index) : [0, Math.floor((daily.length - 1) / 2), daily.length - 1];
  marks.forEach((index) => {
    const anchor = daily.length === 1 ? 'middle' : index === 0 ? 'start' : index === daily.length - 1 ? 'end' : 'middle';
    const label = svgEl('text', { x: x(index), y: height - 10, 'text-anchor': anchor, fill: '#9da7b3', 'font-size': 12 });
    label.textContent = report.day(daily[index].startedAt);
    svg.append(label);
  });
  const legend = el('div', { class: 'legend' });
  EYES.forEach((eye) => {
    const own = points.filter((point) => point.eye === eye);
    if (!own.length) return;
    if (own.length > 1) {
      svg.append(svgEl('polyline', {
        points: own.map((point) => x(point.index) + ',' + y(point.value)).join(' '),
        fill: 'none', stroke: EYE_COLOUR[eye], 'stroke-width': 2.5, 'stroke-linejoin': 'round'
      }));
    }
    own.forEach((point) => {
      svg.append(svgEl('circle', {
        cx: x(point.index), cy: y(point.value), r: 5, 'data-eye': eye,
        fill: point.glasses ? EYE_COLOUR[eye] : '#2b3138', stroke: EYE_COLOUR[eye], 'stroke-width': 2.5
      }));
    });
    legend.append(el('span', null, el('i', { class: 'eye' + eye }), report.eyeName(eye)));
  });
  legend.append(el('span', { text: 'Higher is better. Hollow dot: spectacles off.' }));
  box.append(svg, legend);
}

enter.history = function () {
  renderChart();
  const list = $('historyList');
  list.textContent = '';
  const sessions = data.sessions.slice().reverse();
  $('historyEmpty').hidden = sessions.length > 0;
  $('historyCopy').disabled = !sessions.length;
  $('historyRecent').disabled = !sessions.length;
  $('historyOut').hidden = true;
  $('restoreBox').hidden = true;
  for (const session of sessions) {
    const view = el('button', { class: 'pill', text: 'View' });
    view.addEventListener('click', () => openSummary(session.id, 'history'));
    const remove = el('button', { class: 'pill', text: 'Delete' });
    remove.addEventListener('click', async () => {
      const yes = await ask('Delete the test of ' + report.when(session.startedAt).slice(0, 16) + '? This cannot be undone.', 'Delete');
      if (!yes) return;
      removeSession(session.id);
      enter.history();
    });
    const about = (session.mode === 'auto' ? 'Daily test' : 'Free mode') + ', ' + session.distanceM + ' m, spectacles ' +
      (session.glasses ? 'on' : 'off');
    list.append(el('li', null,
      el('div', { class: 'what' },
        el('b', { text: report.when(session.startedAt).slice(0, 16) + '  ' + report.summaryLine(session) }),
        el('span', { text: about })),
      view, remove));
  }
};

function copyHistory(recent) {
  const out = $('historyOut');
  out.value = report.historyText(data, recent);
  out.hidden = false;
  copyText(out.value, out);
}
$('historyCopy').addEventListener('click', () => copyHistory(null));
$('historyRecent').addEventListener('click', () => copyHistory({ days: RECENT_DAYS, now: Date.now() }));
$('restoreOpen').addEventListener('click', () => {
  $('restoreBox').hidden = false;
  $('restoreText').value = '';
  $('restoreText').focus();
});
$('restoreCancel').addEventListener('click', () => { $('restoreBox').hidden = true; });
$('restoreApply').addEventListener('click', () => {
  let sessions;
  try {
    sessions = store.parseBackup($('restoreText').value);
  } catch (error) {
    toast(error.message);
    return;
  }
  const added = store.mergeSessions(data, sessions);
  const saved = persist();
  enter.history();
  // A failed save has told the user already. Saying "restored" would hide that.
  if (saved) toast(added ? added + (added === 1 ? ' test restored.' : ' tests restored.') : 'All tests in this text are already here.');
});

/* ---------- settings ---------- */

// The copy that store.load keeps when the saved results could not be read
function unreadableCopy() {
  try {
    return backend.getItem(store.CORRUPT_KEY);
  } catch (e) {
    return null;
  }
}

enter.settings = function () {
  const screen = data.settings.screen;
  $('corruptBox').hidden = typeof unreadableCopy() !== 'string';
  $('corruptOut').hidden = true;
  $('childName').value = data.settings.childName;
  markChips($('screenChips'), 'screen', (value) => value === screen.source);
  $('screenInfo').textContent = (screen.source === 'default' ? 'Not set yet, the size of a standard iPad is assumed. ' : '') +
    'A character of 10 mm is drawn ' + round(screen.pxPerMm * 10, 1) + ' points high.';
};

$('childName').addEventListener('input', () => {
  data.settings.childName = $('childName').value.trim().slice(0, 40);
  persistSoon();
});
onChip($('screenChips'), 'screen', (value) => {
  if (value === 'card') {
    show('calibrate');
    return;
  }
  if (!SCREENS[value]) return;
  data.settings.screen = { pxPerMm: SCREENS[value].pxPerMm, source: value };
  persist();
  enter.settings();
});
$('corruptCopy').addEventListener('click', () => {
  const out = $('corruptOut');
  out.value = unreadableCopy() || '';
  out.hidden = false;
  copyText(out.value, out);
});
$('corruptDelete').addEventListener('click', async () => {
  const yes = await ask('Delete the copy of the unreadable results? This cannot be undone. Use Copy unreadable data first to keep it.', 'Delete');
  if (!yes) return;
  try {
    backend.removeItem(store.CORRUPT_KEY);
  } catch (e) {
    toast('Could not delete the copy on this iPad.');
    return;
  }
  enter.settings();
  toast('The copy is deleted.');
});
$('eraseAll').addEventListener('click', async () => {
  if (!data.sessions.length) {
    toast('There are no results to erase.');
    return;
  }
  const yes = await ask('Erase all ' + data.sessions.length + ' results on this iPad? This cannot be undone. Use Copy all history first to keep a backup.', 'Erase');
  if (!yes) return;
  data.sessions = [];
  if (persist()) toast('All results erased.');
});

/* ---------- screen size with a bank card ---------- */

function renderCal() {
  const width = Number($('calRange').value);
  $('calBox').style.width = width + 'px';
  $('calBox').style.height = (width * CARD_HEIGHT_MM / CARD_WIDTH_MM) + 'px';
}

enter.calibrate = function () {
  const range = $('calRange');
  const room = $('calBox').parentElement.clientWidth - 40;
  range.max = String(Math.max(300, Math.floor(room)));
  range.value = String(Math.min(Number(range.max), Math.max(Number(range.min), data.settings.screen.pxPerMm * CARD_WIDTH_MM)));
  renderCal();
};

function nudgeCal(step) {
  const range = $('calRange');
  range.value = String(Math.min(Number(range.max), Math.max(Number(range.min), Number(range.value) + step)));
  renderCal();
}
$('calRange').addEventListener('input', renderCal);
$('calMinus').addEventListener('click', () => nudgeCal(-0.5));
$('calPlus').addEventListener('click', () => nudgeCal(0.5));
$('calSave').addEventListener('click', () => {
  const pxPerMm = Number($('calRange').value) / CARD_WIDTH_MM;
  if (!(pxPerMm >= 2 && pxPerMm <= 12)) {
    toast('This size cannot be right. Try again.');
    return;
  }
  data.settings.screen = { pxPerMm, source: 'card' };
  const saved = persist();
  show('settings');
  if (saved) toast('Screen size saved.');
});

/* ---------- start ---------- */

function onResize() {
  if (current === 'free') freeResize();
  else if (current === 'test') renderTest();
  else if (current === 'setup') enter.setup();
}
if (window.ResizeObserver) {
  const observer = new ResizeObserver(onResize);
  observer.observe($('stage'));
  observer.observe($('testStage'));
}
window.addEventListener('resize', onResize);
window.addEventListener('orientationchange', onResize);

// Safari ignores the no-zoom wish of the page. A pinch would draw every
// character bigger than calculated, so the pinch gesture is refused.
document.addEventListener('gesturestart', (event) => event.preventDefault());

if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => {
    capRatio = measureCapRatio(document.createElement('canvas').getContext('2d'));
    onResize();
  });
}

show('home');
if (loaded.notice === 'corrupt') toast('The saved results could not be read. A copy was kept on this iPad.');

// Ask the browser not to clear the results when the iPad runs low on space
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// Offline use after the first visit, and a notice when a new version arrived
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadWorker = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then((registration) => {
    // A Home Screen app can stay open in the background for days, so the
    // check for a new version also runs each time it comes back to the front
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') registration.update().catch(() => {});
    });
  }).catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadWorker) $('updateBanner').hidden = false;
  });
}
$('updateBanner').addEventListener('click', () => location.reload());
