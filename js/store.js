// What is saved on the device, and how it is checked, migrated and backed up.
// Pure functions. The storage itself is passed in (localStorage in the app,
// a plain object in the tests).

import { SCREENS } from './acuity.js';
import { SETS, inSet, isSetName } from './glyphs.js';

export const STORE_KEY = 'eyetest.v2';
export const LEGACY_KEY = 'eyetest';
export const CORRUPT_KEY = 'eyetest.v2.corrupt';
export const BEGIN = '-----BEGIN EYETEST DATA-----';
export const END = '-----END EYETEST DATA-----';

const EYES = ['R', 'L', 'B'];
const CHARSETS = ['letters', 'numbers', 'e'];
// Distance of the daily test: 1 to 10 m in steps of half a metre
export const DISTANCE_MIN = 1;
export const DISTANCE_MAX = 10;
const SOURCES = ['default', 'ipad', 'mini', 'card'];
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/;
const GLYPH = /^[A-Za-z0-9]{1,12}$/;
const COLOUR = /^#[0-9a-f]{6}$/i;

export function isDistance(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= DISTANCE_MIN && value <= DISTANCE_MAX &&
    Number.isInteger(value * 2);
}

export function defaults() {
  return {
    version: 2,
    settings: {
      childName: '',
      distanceM: 3,
      glasses: true,
      eyes: ['R', 'L'],
      charset: 'letters',
      screen: { pxPerMm: SCREENS.ipad.pxPerMm, source: 'default' }
    },
    free: { set: 'letters', glyph: 'A', size: 120, fg: '#000000', bg: '#ffffff', eye: 'B' },
    sessions: []
  };
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function num(value, min, max, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

function colour(value, fallback) {
  return typeof value === 'string' && COLOUR.test(value) ? value.toLowerCase() : fallback;
}

function sanitizeScreen(raw, fallback) {
  if (!isObject(raw)) return Object.assign({}, fallback);
  const pxPerMm = num(raw.pxPerMm, 2, 12, null);
  if (pxPerMm === null) return Object.assign({}, fallback);
  return { pxPerMm, source: SOURCES.includes(raw.source) ? raw.source : 'default' };
}

export function sanitizeSettings(raw) {
  const base = defaults().settings;
  if (!isObject(raw)) return base;
  const eyes = Array.isArray(raw.eyes) ? EYES.filter((eye) => raw.eyes.includes(eye)) : [];
  return {
    childName: typeof raw.childName === 'string' ? raw.childName.trim().slice(0, 40) : '',
    distanceM: isDistance(raw.distanceM) ? raw.distanceM : base.distanceM,
    glasses: typeof raw.glasses === 'boolean' ? raw.glasses : base.glasses,
    eyes: eyes.length ? eyes : base.eyes,
    charset: CHARSETS.includes(raw.charset) ? raw.charset : base.charset,
    screen: sanitizeScreen(raw.screen, base.screen)
  };
}

export function sanitizeFree(raw) {
  const base = defaults().free;
  if (!isObject(raw)) return base;
  const set = isSetName(raw.set) ? raw.set : base.set;
  return {
    set,
    glyph: typeof raw.glyph === 'string' && inSet(set, raw.glyph) ? raw.glyph : SETS[set][0][0],
    size: num(raw.size, 1, 5000, base.size),
    fg: colour(raw.fg, base.fg),
    bg: colour(raw.bg, base.bg),
    eye: EYES.includes(raw.eye) ? raw.eye : base.eye
  };
}

function sanitizeResult(raw) {
  if (!isObject(raw)) return null;
  const logMAR = raw.logMAR === null ? null : num(raw.logMAR, -1, 3, undefined);
  if (logMAR === undefined) return null;
  return {
    logMAR,
    floor: raw.floor === true,
    ceiling: raw.ceiling === true,
    capped: raw.capped === true,
    limit: num(raw.limit, -1, 3, null),
    rechecks: num(raw.rechecks, 0, 60, 0)
  };
}

function sanitizeTrial(raw) {
  if (!isObject(raw) || typeof raw.correct !== 'boolean') return null;
  if (typeof raw.glyph !== 'string' || !GLYPH.test(raw.glyph)) return null;
  const logMAR = num(raw.logMAR, -1, 3, null);
  const sizeMm = num(raw.sizeMm, 0, 5000, null);
  if (logMAR === null || sizeMm === null) return null;
  return { logMAR, sizeMm, glyph: raw.glyph, correct: raw.correct };
}

function sanitizeRun(raw) {
  if (!isObject(raw) || !EYES.includes(raw.eye) || !Array.isArray(raw.trials)) return null;
  const result = sanitizeResult(raw.result);
  if (!result) return null;
  return { eye: raw.eye, result, trials: raw.trials.slice(0, 200).map(sanitizeTrial).filter(Boolean) };
}

function sanitizeShow(raw) {
  const trial = sanitizeTrial(raw);
  if (!trial) return null;
  return Object.assign(trial, {
    sizePx: num(raw.sizePx, 0, 5000, 0),
    fg: colour(raw.fg, '#000000'),
    bg: colour(raw.bg, '#ffffff'),
    eye: EYES.includes(raw.eye) ? raw.eye : 'B'
  });
}

// Returns a clean session, or null when it cannot be trusted
export function sanitizeSession(raw) {
  if (!isObject(raw)) return null;
  if (typeof raw.id !== 'string' || !ID.test(raw.id)) return null;
  if (typeof raw.startedAt !== 'string' || !STAMP.test(raw.startedAt) || Number.isNaN(Date.parse(raw.startedAt))) return null;
  if (raw.mode !== 'auto' && raw.mode !== 'free') return null;
  const session = {
    id: raw.id,
    startedAt: raw.startedAt,
    mode: raw.mode,
    distanceM: num(raw.distanceM, 0.2, 10, 3),
    glasses: raw.glasses === true,
    charset: raw.mode === 'auto' && CHARSETS.includes(raw.charset) ? raw.charset : raw.mode === 'auto' ? 'letters' : 'free',
    screen: sanitizeScreen(raw.screen, defaults().settings.screen),
    runs: [],
    shows: []
  };
  if (raw.mode === 'auto') {
    session.runs = Array.isArray(raw.runs) ? raw.runs.slice(0, 6).map(sanitizeRun).filter(Boolean) : [];
    if (!session.runs.length) return null;
  } else {
    session.shows = Array.isArray(raw.shows) ? raw.shows.slice(0, 500).map(sanitizeShow).filter(Boolean) : [];
    if (!session.shows.length) return null;
  }
  return session;
}

// Oldest first. Sorts the given list itself and returns it.
export function sortSessions(sessions) {
  return sessions.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}

function sanitizeSessions(raw) {
  const seen = new Set();
  const sessions = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const session = sanitizeSession(item);
    if (session && !seen.has(session.id)) {
      seen.add(session.id);
      sessions.push(session);
    }
  }
  return sortSessions(sessions);
}

// Any saved value in, a complete and valid data object out
export function sanitize(raw) {
  if (!isObject(raw)) return defaults();
  return {
    version: 2,
    settings: sanitizeSettings(raw.settings),
    free: sanitizeFree(raw.free),
    sessions: sanitizeSessions(raw.sessions)
  };
}

function read(backend, key) {
  try {
    return backend.getItem(key);
  } catch (e) {
    return null;
  }
}

// Loads the saved data. notice is 'migrated' when the settings of version 1
// were taken over, 'corrupt' when the saved data could not be read or has the
// wrong shape (a copy is kept under CORRUPT_KEY), else null.
export function load(backend) {
  let notice = null;
  const saved = read(backend, STORE_KEY);
  if (saved !== null && saved !== undefined) {
    try {
      const parsed = JSON.parse(saved);
      if (!isObject(parsed) || ('sessions' in parsed && !Array.isArray(parsed.sessions))) throw new Error('wrong shape');
      return { data: sanitize(parsed), notice };
    } catch (e) {
      try {
        backend.setItem(CORRUPT_KEY, saved);
      } catch (ignore) {
        // Nothing more can be done for the unreadable copy
      }
      notice = 'corrupt';
    }
  }
  const data = defaults();
  const legacy = read(backend, LEGACY_KEY);
  if (legacy !== null && legacy !== undefined) {
    try {
      data.free = sanitizeFree(JSON.parse(legacy));
      notice = notice || 'migrated';
    } catch (e) {
      // Unreadable old settings are ignored
    }
  }
  return { data, notice };
}

// Returns false when the device refused to save (storage full or blocked)
export function save(backend, data) {
  try {
    backend.setItem(STORE_KEY, JSON.stringify(data));
    return true;
  } catch (e) {
    return false;
  }
}

// Adds sessions that are not in the data yet. Returns how many were added.
export function mergeSessions(data, sessions) {
  const known = new Set(data.sessions.map((session) => session.id));
  let added = 0;
  for (const item of sessions) {
    const session = sanitizeSession(item);
    if (session && !known.has(session.id)) {
      known.add(session.id);
      data.sessions.push(session);
      added++;
    }
  }
  sortSessions(data.sessions);
  return added;
}

export function backupText(data) {
  return BEGIN + '\n' + JSON.stringify({ version: 2, sessions: data.sessions }) + '\n' + END;
}

// Reads the sessions out of a text made by "Copy all history". The text may
// hold several backup parts, for example two histories pasted one after the
// other. A damaged part is skipped when another part can be read.
// Throws an Error with a message for the user when the text cannot be used.
export function parseBackup(text) {
  const source = typeof text === 'string' ? text : '';
  const found = [];
  let parts = 0;
  let readable = 0;
  let from = source.indexOf(BEGIN);
  while (from >= 0) {
    const to = source.indexOf(END, from + BEGIN.length);
    if (to < 0) break;
    parts++;
    try {
      const parsed = JSON.parse(source.slice(from + BEGIN.length, to));
      readable++;
      if (isObject(parsed) && Array.isArray(parsed.sessions)) {
        for (const item of parsed.sessions) found.push(item);
      }
    } catch (e) {
      // Counted as a part that could not be read
    }
    from = source.indexOf(BEGIN, to + END.length);
  }
  if (!parts) throw new Error('This text has no backup part. Paste the whole text from Copy all history.');
  if (!readable) throw new Error('The backup part of this text is damaged and cannot be read.');
  const sessions = sanitizeSessions(found);
  if (!sessions.length) throw new Error('No test results were found in this text.');
  return sessions;
}
