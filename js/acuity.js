// Vision maths. Pure functions, no browser needed.
//
// A character counts as 6/6 size when its height covers 5 minutes of arc at
// the eye. logMAR 0.0 is that size, and every 0.1 is one line of an eye chart
// (each line is about 1.26 times bigger). Lower is better.

// Height in mm of a 6/6 character for every metre of distance
export const MM_PER_METRE = 1000 * Math.tan((5 / 60) * (Math.PI / 180));

export const LEVEL_MAX = 1.3;
export const LEVEL_MIN = -0.3;

// A character smaller than this many screen points is too coarse to trust
export const MIN_PX = 7;

export const CARD_WIDTH_MM = 85.6;

export const SCREENS = {
  ipad: { label: 'iPad', pxPerMm: 132 / 25.4 },
  mini: { label: 'iPad mini', pxPerMm: 163 / 25.4 }
};

const SNELLEN = {
  13: '120', 12: '95', 11: '75', 10: '60', 9: '48', 8: '38', 7: '30', 6: '24',
  5: '19', 4: '15', 3: '12', 2: '9.5', 1: '7.5', 0: '6', '-1': '4.8', '-2': '3.8', '-3': '3'
};

// Rounds to one decimal and never returns minus zero
export function roundLevel(value) {
  return Math.round(value * 10) / 10 + 0;
}

export function heightMm(logMAR, distanceM) {
  return distanceM * MM_PER_METRE * Math.pow(10, logMAR);
}

export function logMARForHeight(mm, distanceM) {
  return Math.log10(mm / (distanceM * MM_PER_METRE));
}

// "6/12" style text. Chart lines use the usual chart values, anything in
// between is calculated.
export function snellen(logMAR) {
  const tenths = Math.round(logMAR * 10);
  if (Math.abs(logMAR * 10 - tenths) < 0.05 && SNELLEN[tenths] !== undefined) return '6/' + SNELLEN[tenths];
  const value = 6 * Math.pow(10, logMAR);
  const text = value >= 10 ? String(Math.round(value)) : String(Math.round(value * 10) / 10);
  return '6/' + text;
}

// Chart lines this screen can show at this distance, biggest first
export function levelsFor({ distanceM, pxPerMm, maxPx, minPx = MIN_PX }) {
  const levels = [];
  for (let tenths = Math.round(LEVEL_MAX * 10); tenths >= Math.round(LEVEL_MIN * 10); tenths--) {
    const level = tenths / 10 + 0;
    const px = heightMm(level, distanceM) * pxPerMm;
    if (px <= maxPx && px >= minPx) levels.push(level);
  }
  return levels;
}

// How many chart lines "now" is better than "before". Negative means worse.
export function linesBetter(before, now) {
  return Math.round((before - now) * 10) + 0;
}
