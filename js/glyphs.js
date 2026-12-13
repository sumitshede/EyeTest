// Characters and symbols, and how they are drawn on a canvas.

export const FONT = '"Helvetica Neue", Helvetica, Arial, sans-serif';

// Five point star in a 100 by 100 box
function starPath() {
  let d = '';
  for (let i = 0; i < 10; i++) {
    const radius = i % 2 === 0 ? 50 : 20;
    const angle = (-90 + i * 36) * Math.PI / 180;
    const x = 50 + radius * Math.cos(angle);
    const y = 54.8 + radius * Math.sin(angle);
    d += (i === 0 ? 'M' : 'L') + x.toFixed(2) + ' ' + y.toFixed(2);
  }
  return d + 'Z';
}

const ARROW = 'M50 0L96 46H66V100H34V46H4Z';
const LETTER_E = 'M0 0H100V20H20V40H100V60H20V80H100V100H0Z';

// Every symbol is a filled path in a 100 by 100 box, turned by rot degrees
export const SYMBOLS = {
  circle: { name: 'Circle', d: 'M50 0A50 50 0 1 1 50 100A50 50 0 1 1 50 0Z', rot: 0 },
  square: { name: 'Square', d: 'M0 0H100V100H0Z', rot: 0 },
  triangle: { name: 'Triangle', d: 'M50 5L100 95H0Z', rot: 0 },
  star: { name: 'Star', d: starPath(), rot: 0 },
  heart: { name: 'Heart', d: 'M50 94C20 70 2 52 2 31C2 15 14 5 28 5C38 5 46 10 50 19C54 10 62 5 72 5C86 5 98 15 98 31C98 52 80 70 50 94Z', rot: 0 },
  plus: { name: 'Plus', d: 'M36 0H64V36H100V64H64V100H36V64H0V36H36Z', rot: 0 },
  arrowUp: { name: 'Arrow up', d: ARROW, rot: 0 },
  arrowRight: { name: 'Arrow right', d: ARROW, rot: 90 },
  arrowDown: { name: 'Arrow down', d: ARROW, rot: 180 },
  arrowLeft: { name: 'Arrow left', d: ARROW, rot: 270 },
  eRight: { name: 'E open right', d: LETTER_E, rot: 0 },
  eDown: { name: 'E open down', d: LETTER_E, rot: 90 },
  eLeft: { name: 'E open left', d: LETTER_E, rot: 180 },
  eUp: { name: 'E open up', d: LETTER_E, rot: 270 }
};

// Free mode: the two rows of keys per set
export const SETS = {
  letters: ['ABCDEFGHIJKLM'.split(''), 'NOPQRSTUVWXYZ'.split('')],
  numbers: ['12345'.split(''), '67890'.split('')],
  symbols: [
    ['circle', 'square', 'triangle', 'star', 'heart', 'plus'],
    ['arrowUp', 'arrowRight', 'arrowDown', 'arrowLeft', 'eRight', 'eDown', 'eLeft', 'eUp']
  ]
};

// Daily test: characters that are about equally hard to read.
// The letters are the ten used on standard eye charts. I, 1, 0 and 4 are left
// out because they are much easier or look like another character.
export const POOLS = {
  letters: 'CDHKNORSVZ'.split(''),
  numbers: '235689'.split(''),
  e: ['eRight', 'eDown', 'eLeft', 'eUp']
};

export const CHARSET_LABEL = { letters: 'Letters', numbers: 'Numbers', e: 'E directions', free: 'Picked by hand' };

// Own keys only, so a saved value like "constructor" is not taken for a set or a symbol
function own(object, key) {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(object, key);
}

export function isSetName(set) {
  return own(SETS, set);
}

export function inSet(set, glyph) {
  return isSetName(set) && (SETS[set][0].includes(glyph) || SETS[set][1].includes(glyph));
}

export function glyphName(glyph) {
  return own(SYMBOLS, glyph) ? SYMBOLS[glyph].name : String(glyph);
}

// Height of a capital letter as a share of the font size
export function measureCapRatio(ctx) {
  ctx.font = 'bold 200px ' + FONT;
  const metrics = ctx.measureText('H');
  return metrics.actualBoundingBoxAscent > 0 ? metrics.actualBoundingBoxAscent / 200 : 0.716;
}

// Draws one glyph centred on (cx, cy). size is the height of a capital letter
// in points, and a symbol gets the same height.
export function drawGlyph(ctx, glyph, size, cx, cy, capRatio) {
  const symbol = own(SYMBOLS, glyph) ? SYMBOLS[glyph] : null;
  if (symbol) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(symbol.rot * Math.PI / 180);
    ctx.scale(size / 100, size / 100);
    ctx.translate(-50, -50);
    ctx.fill(new Path2D(symbol.d));
    ctx.restore();
    return;
  }
  ctx.font = 'bold ' + (size / capRatio) + 'px ' + FONT;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const metrics = ctx.measureText(glyph);
  const x = cx + (metrics.actualBoundingBoxLeft - metrics.actualBoundingBoxRight) / 2;
  ctx.fillText(glyph, x, cy + size / 2);
}
