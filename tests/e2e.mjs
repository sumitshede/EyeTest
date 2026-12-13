// Browser tests: runs the real app in headless Chrome at iPad screen sizes.
// Run with: node tests/e2e.mjs
// Needs Chrome or Edge. Set CHROME_PATH when it is not in a usual place.
// No packages needed: it talks to the browser over its debugging port.

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.env.EYETEST_SHOTS || '';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail && !ok ? '  [' + detail + ']' : ''));
}
const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;

/* ---------- a small web server for the app folder ---------- */

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json'
};
const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://x').pathname);
  const file = normalize(join(root, path === '/' ? 'index.html' : path));
  if (!file.startsWith(root) || !existsSync(file)) {
    response.writeHead(404);
    response.end('not found');
    return;
  }
  response.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  response.end(readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const appUrl = 'http://127.0.0.1:' + server.address().port + '/';

/* ---------- the browser ---------- */

const chromePath = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser'
].find((path) => path && existsSync(path));
if (!chromePath) {
  console.log('No Chrome or Edge found. Set CHROME_PATH.');
  process.exit(2);
}
const debugPort = 9300 + Math.floor(Math.random() * 500);
const profile = mkdtempSync(join(tmpdir(), 'eyetest-chrome-'));
const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=' + debugPort, '--user-data-dir=' + profile,
  '--no-first-run', '--no-default-browser-check', '--window-size=1024,768', 'about:blank'], { stdio: 'ignore' });

let socket;
let nextId = 0;
const pending = new Map();
const errors = [];

async function connect() {
  let target;
  for (let i = 0; i < 75 && !target; i++) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + debugPort + '/json')).json();
      target = list.find((item) => item.type === 'page');
    } catch (e) {
      // The browser is still starting
    }
    if (!target) await sleep(200);
  }
  if (!target) throw new Error('The browser did not start');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener('open', resolve));
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
    if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params.exceptionDetails;
      errors.push(details.text + ' ' + ((details.exception && details.exception.description) || ''));
    }
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
      errors.push(message.params.entry.text + ' ' + (message.params.entry.url || ''));
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      errors.push('console.error ' + message.params.args.map((arg) => arg.value || arg.description).join(' '));
    }
  });
}

const send = (method, params = {}) => new Promise((resolve) => {
  const id = ++nextId;
  pending.set(id, resolve);
  socket.send(JSON.stringify({ id, method, params }));
});

async function js(expression) {
  const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (reply.result.exceptionDetails) throw new Error('Page script failed: ' + expression.slice(0, 80) + ' ' + JSON.stringify(reply.result.exceptionDetails.exception));
  return reply.result.result.value;
}

const viewport = async (width, height) => {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
  await sleep(350);
};
const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
async function clickAt(x, y) {
  await mouse('mousePressed', x, y);
  await mouse('mouseReleased', x, y);
}
async function box(selector) {
  return js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ block: 'center' });
    const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; })()`);
}
async function tap(selector, pause = 60) {
  const target = await box(selector);
  if (!target || target.width < 1 || target.height < 1) throw new Error('Nothing visible to click: ' + selector);
  await clickAt(target.x, target.y);
  await sleep(pause);
}
// Like a person: waits until the button can be pressed (some are off for a moment)
async function click(selector, pause = 60) {
  await waitFor(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return !!e && !e.disabled; })()`);
  await tap(selector, pause);
}
async function waitFor(expression, timeout = 4000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await js(expression);
    if (value) return value;
    if (Date.now() > end) throw new Error('Waited in vain for: ' + expression.slice(0, 90));
    await sleep(25);
  }
}
async function shot(name) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  const reply = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shots, name + '.png'), Buffer.from(reply.result.data, 'base64'));
}

const view = () => js(`[...document.querySelectorAll('.view')].filter((v) => !v.hidden).map((v) => v.id.replace('view-', '')).join()`);
const stored = () => js(`JSON.parse(localStorage.getItem('eyetest.v2') || 'null')`);
const text = (selector) => js(`(document.querySelector(${JSON.stringify(selector)}) || {}).textContent || ''`);
const value = (selector) => js(`document.querySelector(${JSON.stringify(selector)}).value`);
const toastText = () => js(`document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent`);
const pressed = (container) => js(`[...document.querySelectorAll(${JSON.stringify(container + ' [aria-pressed="true"]')})].map((e) => e.textContent.trim()).join('|')`);

async function reload() {
  await send('Page.reload');
  await sleep(700);
  await waitFor(`document.querySelector('.view:not([hidden])') && document.getElementById('version').textContent !== ''`);
}
async function fresh(extra) {
  await js(`(() => { localStorage.clear(); ${extra || ''} })()`);
  await reload();
}
async function home() {
  for (let i = 0; i < 5 && (await view()) !== 'home'; i++) {
    await js(`(() => { const v = document.querySelector('.view:not([hidden])');
      const b = v.querySelector('[data-go="home"]') || v.querySelector('#summaryDone') || v.querySelector('#freeHome') || v.querySelector('[data-go]');
      if (b) b.click(); })()`);
    await sleep(40);
  }
  if ((await view()) !== 'home') throw new Error('Cannot get back to the home screen from ' + (await view()));
}
async function go(name) {
  await home();
  await click('#view-home [data-go="' + name + '"]');
}

// Bounding box of what is drawn on a canvas, in screen points
const ink = (id) => js(`(() => {
  const c = document.getElementById(${JSON.stringify(id)}), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  const bg = [d[0], d[1], d[2]]; let l = c.width, r = -1, t = c.height, b = -1, fg = null, best = 0;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) { const i = (y * c.width + x) * 4;
    const diff = Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]);
    if (diff > 200) { if (x < l) l = x; if (x > r) r = x; if (y < t) t = y; if (y > b) b = y; if (diff > best) { best = diff; fg = [d[i], d[i + 1], d[i + 2]]; } } }
  const k = devicePixelRatio, rect = c.getBoundingClientRect();
  return { empty: r < 0, w: (r - l + 1) / k, h: (b - t + 1) / k, cx: (l + r + 1) / 2 / k, cy: (t + b + 1) / 2 / k, stageW: rect.width, stageH: rect.height, bg, fg };
})()`);

// Which half of a canvas holds more dark ink
const weight = (id) => js(`(() => { const c = document.getElementById(${JSON.stringify(id)}), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let L = 0, R = 0, T = 0, B = 0;
  for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) { const i = (y * c.width + x) * 4; if (d[i] < 128) { if (x < c.width / 2) L++; else R++; if (y < c.height / 2) T++; else B++; } }
  return { L, R, T, B }; })()`);

// Nothing may stick out of the screen. On a scrolling page only the width is checked.
async function layout(label, width, height) {
  const info = await js(`(() => {
    const v = document.querySelector('.view:not([hidden])'); const page = v.querySelector('.page');
    const items = [...v.querySelectorAll('button, input, textarea, canvas, .result, svg')].filter((e) => e.offsetParent !== null).map((e) => e.getBoundingClientRect());
    return { sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, scrolls: !!page,
      wide: items.filter((r) => r.left < -0.5 || r.right > innerWidth + 0.5).length,
      tall: items.filter((r) => r.top < -0.5 || r.bottom > innerHeight + 0.5).length,
      small: [...v.querySelectorAll('button')].filter((e) => e.offsetParent !== null).map((e) => e.getBoundingClientRect()).filter((r) => r.width < 30 || r.height < 30).length,
      pageWide: page ? page.scrollWidth - page.clientWidth : 0 }; })()`);
  const ok = info.sw === width && info.sh === height && info.wide === 0 && info.small === 0 && info.pageWide <= 0 && (info.scrolls || info.tall === 0);
  check(label + ': fits the screen', ok, JSON.stringify(info));
}

/* ---------- the daily test, driven like a parent would ---------- */

const eyeOf = (label) => (label.startsWith('Right') ? 'R' : label.startsWith('Left') ? 'L' : 'B');

// State of the test screen: a card, a shown character, or another screen
async function testState(lastShow) {
  return waitFor(`(() => {
    const current = [...document.querySelectorAll('.view')].find((v) => !v.hidden).id;
    if (current !== 'view-test') return { screen: current.replace('view-', '') };
    if (!document.getElementById('testCard').hidden) return { card: document.getElementById('cardTitle').textContent, button: document.getElementById('cardStart').textContent, undo: !document.getElementById('cardUndo').hidden };
    const c = document.getElementById('testCanvas');
    if (c.dataset.glyph && c.dataset.show !== ${JSON.stringify(String(lastShow))} && !document.getElementById('answerRight').disabled) return { glyph: c.dataset.glyph, logmar: Number(c.dataset.logmar), sizePx: Number(c.dataset.sizePx), show: c.dataset.show, eye: document.getElementById('testEye').textContent, label: document.getElementById('testShown').textContent };
    return null; })()`);
}

// Plays a whole daily test. reads(eye, logMAR) says whether the child reads that size.
async function playDaily(reads) {
  const log = [];
  let lastShow = -1;
  for (;;) {
    const state = await testState(lastShow);
    if (state.screen) return { log, screen: state.screen };
    if (state.card) {
      await click('#cardStart');
      continue;
    }
    lastShow = state.show;
    const eye = eyeOf(state.eye);
    const correct = reads(eye, state.logmar);
    log.push({ eye, glyph: state.glyph, logmar: state.logmar, sizePx: state.sizePx, correct });
    await click(correct ? '#answerRight' : '#answerWrong', 20);
    if (log.length > 200) throw new Error('The daily test does not end');
  }
}

async function setup(options) {
  await go('setup');
  const want = options.eyes;
  for (const eye of ['R', 'L', 'B']) {
    const on = await js(`document.querySelector('#setupEyes [data-eye="${eye}"]').getAttribute('aria-pressed') === 'true'`);
    if (want.includes(eye) && !on) await click(`#setupEyes [data-eye="${eye}"]`);
  }
  for (const eye of ['R', 'L', 'B']) {
    const on = await js(`document.querySelector('#setupEyes [data-eye="${eye}"]').getAttribute('aria-pressed') === 'true'`);
    if (!want.includes(eye) && on) await click(`#setupEyes [data-eye="${eye}"]`);
  }
  await click(`#setupGlasses [data-glasses="${options.glasses === false ? 'off' : 'on'}"]`);
  await click(`#setupCharset [data-charset="${options.charset || 'letters'}"]`);
  const distance = options.distance || 3;
  if ([1, 2, 3, 4, 5, 6].includes(distance)) {
    await click(`#setupDistance [data-distance="${distance}"]`);
  } else {
    await click('#distanceOther');
    await js(`(() => { distanceInput.value = ${JSON.stringify(String(distance))}; })()`);
    await click('#distanceUse');
  }
}

/* ---------- the checks ---------- */

async function main() {
  await connect();
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  await send('Network.enable');
  await viewport(1024, 768);
  await send('Page.navigate', { url: appUrl });
  await sleep(900);
  await fresh();

  /* Home */
  check('home: opens on the home screen', (await view()) === 'home');
  check('home: shows the version', /^\d+\.\d+\.\d+$/.test(await text('#version')));
  check('home: says that no test was done yet', (await text('#homeLast')).startsWith('No daily test yet'));
  check('home: no warning when results can be saved', await js('homeNotice.hidden'));
  check('home: five menu buttons', (await js(`document.querySelectorAll('#view-home .menu .big').length`)) === 5);
  await layout('home 1024x768', 1024, 768);
  await shot('home');

  /* Settings of version 1 are taken over */
  await fresh(`localStorage.setItem('eyetest', JSON.stringify({ set: 'numbers', glyph: '8', size: 200, fg: '#ff0000', bg: '#ffff00' }));`);
  await go('free');
  let k = await ink('canvas');
  check('upgrade: old size and colours are taken over', near(k.h, 200, 8) && k.fg.join() === '255,0,0' && k.bg.join() === '255,255,0', JSON.stringify(k));
  check('upgrade: old set is taken over', (await pressed('#sets')) === '123');
  await fresh();

  /* Free mode: everything the first version did */
  await go('free');
  check('free: opens with keys and slider', (await view()) === 'free' && (await js(`[row1.children.length, row2.children.length].join()`)) === '13,13');
  k = await ink('canvas');
  check('free: default is a black A of 120 points on white, centred', !k.empty && near(k.h, 120, 2) && k.fg.join() === '0,0,0' && k.bg.join() === '255,255,255' && near(k.cx, k.stageW / 2, 1.5) && near(k.cy, k.stageH / 2, 1.5), JSON.stringify(k));
  check('free: says which distance and spectacles setting it records', (await text('#freeSetup')).startsWith('Recorded as 3 m, spectacles on.'), await text('#freeSetup'));
  await layout('free 1024x768', 1024, 768);
  await click('.key[data-glyph="B"]');
  check('free: tapped key is not highlighted', await js(`(() => { const a = getComputedStyle(document.querySelector('.key[data-glyph="B"]')), b = getComputedStyle(document.querySelector('.key[data-glyph="C"]')); return a.backgroundColor === b.backgroundColor && a.color === b.color; })()`));
  for (const glyph of ['W', 'I', 'M']) {
    await click(`.key[data-glyph="${glyph}"]`);
    k = await ink('canvas');
    check(`free: letter ${glyph} is centred`, near(k.cx, k.stageW / 2, 1.5) && near(k.cy, k.stageH / 2, 2.5), JSON.stringify(k));
  }
  await click('.pill[data-set="numbers"]');
  check('free: numbers in two rows of 5', (await js(`[row1.children.length, row2.children.length].join()`)) === '5,5');
  await click('.pill[data-set="symbols"]');
  check('free: symbols in rows of 6 and 8', (await js(`[row1.children.length, row2.children.length].join()`)) === '6,8' && (await pressed('#sets')) === 'Symbols');
  let allSymbols = true;
  for (const glyph of ['circle', 'square', 'triangle', 'star', 'heart', 'plus', 'arrowUp', 'arrowRight', 'arrowDown', 'arrowLeft', 'eRight', 'eDown', 'eLeft', 'eUp']) {
    await click(`.key[data-glyph="${glyph}"]`, 30);
    k = await ink('canvas');
    if (k.empty || !near(k.cx, k.stageW / 2, 6) || !near(k.cy, k.stageH / 2, 6) || Math.max(k.w, k.h) > 121 || Math.max(k.w, k.h) < 90) allSymbols = false;
  }
  check('free: all 14 symbols are drawn, centred and 120 points', allSymbols);
  const sides = {};
  for (const glyph of ['arrowUp', 'arrowRight', 'arrowDown', 'arrowLeft', 'eRight', 'eDown', 'eLeft', 'eUp']) {
    await click(`.key[data-glyph="${glyph}"]`, 30);
    sides[glyph] = await weight('canvas');
  }
  check('free: arrows point the named way', sides.arrowUp.T > sides.arrowUp.B && sides.arrowRight.R > sides.arrowRight.L && sides.arrowDown.B > sides.arrowDown.T && sides.arrowLeft.L > sides.arrowLeft.R);
  check('free: the E opens to the named side', sides.eRight.L > sides.eRight.R * 1.2 && sides.eDown.T > sides.eDown.B * 1.2 && sides.eLeft.R > sides.eLeft.L * 1.2 && sides.eUp.B > sides.eUp.T * 1.2);

  await click('.pill[data-set="letters"]');
  await click('.key[data-glyph="E"]');
  const size0 = Number(await text('#sizeNumber'));
  await click('#bigger');
  const size1 = Number(await text('#sizeNumber'));
  await click('#smaller');
  await click('#smaller');
  const size2 = Number(await text('#sizeNumber'));
  check('free: + and - change the size', size1 > size0 && size2 < size0, [size0, size1, size2].join());
  const track = await box('#track');
  await clickAt(track.x, track.top + 2);
  await sleep(60);
  k = await ink('canvas');
  const biggest = await js(`(() => { const r = stage.getBoundingClientRect(); return Math.min(r.height * 0.9, r.width * 0.9 / 1.4); })()`);
  check('free: slider top is the biggest size and fits', near(k.h, biggest, 4) && k.h < k.stageH && k.w < k.stageW, JSON.stringify(k));
  await click('.key[data-glyph="W"]');
  k = await ink('canvas');
  check('free: the widest letter fits at the biggest size', k.w < k.stageW - 10);
  await clickAt(track.x, track.bottom - 2);
  await sleep(60);
  check('free: slider bottom is the smallest size', (await text('#sizeNumber')) === '4');
  await mouse('mousePressed', track.x, track.bottom - 2);
  for (let y = track.bottom - 2; y >= track.y; y -= 25) await mouse('mouseMoved', track.x, y);
  await mouse('mouseMoved', track.x, track.y);
  await mouse('mouseReleased', track.x, track.y);
  await sleep(60);
  check('free: dragging to the middle gives the middle size', near(Number(await text('#sizeNumber')), Math.sqrt(4 * biggest), 2), await text('#sizeNumber'));

  await click('#fgButton');
  check('free: Font opens the colour chooser inside the screen', await js(`(() => { const r = pop.getBoundingClientRect(); return !pop.hidden && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && document.querySelectorAll('.swatch').length === 6; })()`));
  await click('.swatch[data-colour="#ff0000"]');
  await click('#bgButton');
  await click('.swatch[data-colour="#ffff00"]');
  k = await ink('canvas');
  check('free: red on yellow is applied', k.fg.join() === '255,0,0' && k.bg.join() === '255,255,0' && (await js('pop.hidden')), JSON.stringify(k));
  await click('#bgButton');
  await js(`(() => { custom.value = '#123456'; custom.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  k = await ink('canvas');
  check('free: a custom colour is applied', k.bg.join() === '18,52,86');
  const stage = await box('#stage');
  await clickAt(stage.x, stage.y);
  await sleep(60);
  check('free: tapping outside closes the chooser', await js('pop.hidden'));
  await sleep(500);
  const before = (await stored()).free;
  await reload();
  await go('free');
  k = await ink('canvas');
  check('free: size and colours survive a reload', JSON.stringify((await stored()).free) === JSON.stringify(before) && k.bg.join() === '18,52,86' && k.fg.join() === '255,0,0');

  /* Free mode: scoring */
  await fresh();
  await go('free');
  check('free score: starts at 0 of 0, Undo off', (await text('#freeCount')) === '0 right of 0' && (await js('freeUndo.disabled')));
  await click('.key[data-glyph="K"]');
  await click('#freeRight');
  k = await ink('canvas');
  check('free score: after a score the stage is blank and the count is 1 of 1', k.empty && (await text('#freeCount')) === '1 right of 1');
  check('free score: no second score for the same showing', (await js('freeRight.disabled && freeWrong.disabled')));
  await tap('#freeRight');
  check('free score: a tap on the disabled button changes nothing', (await text('#freeCount')) === '1 right of 1');
  await click('#freeEye');
  check('free score: the eye button steps to Right eye', (await text('#freeEye')) === 'Right eye');
  await click('.pill[data-set="symbols"]');
  await click('.key[data-glyph="star"]');
  await click('#smaller');
  await click('#freeWrong');
  check('free score: a wrong answer counts', (await text('#freeCount')) === '1 right of 2');
  await click('.pill[data-set="numbers"]');
  await click('.key[data-glyph="8"]');
  await click('#freeWrong');
  await click('#freeUndo');
  k = await ink('canvas');
  check('free score: Undo takes the last score back and shows the character again', (await text('#freeCount')) === '1 right of 2' && !k.empty);
  await click('#freeRight');
  await shot('free-scoring');
  await click('#freeFinish');
  check('free score: Finish opens the result', (await view()) === 'summary' && (await text('#summaryCards .value')) === '2 right of 3');
  let report = await value('#summaryText');
  check('free score: the text lists score and showings', report.includes('Test: free mode.') && report.includes('Score: 2 right of 3.') && /1\. Both eyes, 23\.1 mm, K, #000000 on #ffffff, R/.test(report) && /2\. Right eye, [\d.]+ mm, Star, #000000 on #ffffff, W/.test(report) && /3\. Right eye, [\d.]+ mm, 8, .* R/.test(report), report);
  check('free score: the test is saved', (await stored()).sessions.length === 1 && (await stored()).sessions[0].mode === 'free');
  await layout('result 1024x768', 1024, 768);
  await click('#summaryDone');
  await go('free');
  await click('#freeHome');
  check('free score: leaving without a score saves nothing', (await view()) === 'home' && (await stored()).sessions.length === 1);

  /* Daily test: setup */
  await fresh();
  await go('setup');
  check('setup: defaults are Right and Left eye, spectacles on, letters, 3 m', (await pressed('#setupEyes')) === 'Right eye|Left eye' && (await pressed('#setupGlasses')) === 'On' && (await pressed('#setupCharset')) === 'Letters' && (await pressed('#setupDistance')) === '3 m');
  check('setup: tells the range of sizes', (await text('#setupRange')) === 'At 3 m this screen can show sizes from 6/120 down to 6/3.', await text('#setupRange'));
  await click('#setupEyes [data-eye="R"]');
  await click('#setupEyes [data-eye="L"]');
  check('setup: the last eye cannot be switched off', (await pressed('#setupEyes')) === 'Left eye');
  await click('#setupDistance [data-distance="1"]');
  check('setup: at 1 m the smallest size is 6/6', (await text('#setupRange')).includes('down to 6/6.'), await text('#setupRange'));
  await layout('setup 1024x768', 1024, 768);

  /* Setup: distances up to 6 m by button, any other through Other */
  check('setup: buttons for 1 to 6 m and Other', (await js(`[...document.querySelectorAll('#setupDistance .chip')].map((c) => c.textContent).join('|')`)) === '1 m|2 m|3 m|4 m|5 m|6 m|Other' && (await js('distanceBox.hidden')));
  await click('#setupDistance [data-distance="6"]');
  check('setup: 6 m is kept and its range is told', (await stored()).settings.distanceM === 6 && (await pressed('#setupDistance')) === '6 m' && (await text('#setupRange')) === 'At 6 m this screen can show sizes from 6/75 down to 6/3.', await text('#setupRange'));
  await click('#distanceOther');
  check('setup: Other opens a box with the distance in use', !(await js('distanceBox.hidden')) && (await value('#distanceInput')) === '6' && (await js('document.activeElement.id')) === 'distanceInput');
  await layout('setup with Other 1024x768', 1024, 768);
  for (const wrong of ['12', '3.3', '0.5', 'four', '']) {
    await js(`(() => { distanceInput.value = ${JSON.stringify(wrong)}; })()`);
    await click('#distanceUse');
    const refused = (await toastText()).startsWith('Enter a distance from 1 to 10 m, in steps of 0.5 m.') && (await stored()).settings.distanceM === 6 && !(await js('distanceBox.hidden'));
    check('setup: Other refuses "' + wrong + '"', refused, await toastText());
    await js(`document.getElementById('toast').hidden = true`);
  }
  await js(`(() => { distanceInput.value = '4,5'; })()`);
  await click('#distanceUse');
  check('setup: Other takes 4,5 as 4.5 m', (await stored()).settings.distanceM === 4.5 && (await js('distanceBox.hidden')) && (await pressed('#setupDistance')) === 'Other: 4.5 m' && (await text('#setupRange')).startsWith('At 4.5 m this screen'), await pressed('#setupDistance'));
  await click('#distanceOther');
  await js(`(() => { distanceInput.value = '7'; })()`);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await sleep(60);
  check('setup: Enter in the box uses the distance', (await stored()).settings.distanceM === 7 && (await pressed('#setupDistance')) === 'Other: 7 m');
  await click('#distanceOther');
  await home();
  await go('setup');
  check('setup: coming back closes the box and keeps the distance', (await js('distanceBox.hidden')) && (await pressed('#setupDistance')) === 'Other: 7 m');
  await reload();
  await go('setup');
  check('setup: Other: 7 m survives a reload', (await pressed('#setupDistance')) === 'Other: 7 m');

  /* Daily test at 6 m and at 4.5 m: the first size and the text */
  for (const distance of [6, 4.5]) {
    await setup({ eyes: ['R'], charset: 'letters', distance });
    await click('#setupStart');
    await click('#cardStart');
    const firstShown = await testState(-1);
    const firstInk = await ink('testCanvas');
    const size6m60 = distance * 1000 * Math.tan((5 / 60) * Math.PI / 180) * 10 * 132 / 25.4;
    check('daily ' + distance + ' m: the first size is 6/60 drawn for ' + distance + ' m', firstShown.logmar === 1 && near(firstShown.sizePx, size6m60, 0.01) && near(firstInk.h, size6m60, size6m60 * 0.05 + 2), JSON.stringify([firstShown, firstInk.h]));
    const atDistance = await playDaily((eye, logmar) => logmar >= 0.2 - 1e-9);
    report = await value('#summaryText');
    check('daily ' + distance + ' m: result and text name the distance', atDistance.screen === 'summary' && (await text('#summaryCards .value')) === '6/9.5' && report.includes('Distance: ' + distance + ' m.') && (await text('#summaryWhen')).includes(', ' + distance + ' m,'), await text('#summaryWhen'));
    await click('#summaryDone');
  }
  await go('free');
  check('free: records the distance of the setup', (await text('#freeSetup')).startsWith('Recorded as 4.5 m,'), await text('#freeSetup'));
  await fresh();

  /* Daily test: letters, both eyes one after the other */
  await setup({ eyes: ['R', 'L'], charset: 'letters', distance: 3 });
  await click('#setupStart');
  let state = await testState(-1);
  check('daily: starts with a card for the right eye', state.card === 'Right eye' && state.button === 'Start' && !state.undo && (await text('#cardText')).includes('Cover the LEFT eye'));
  check('daily: answers are off while the card is open', await js('answerRight.disabled && answerWrong.disabled && testUndo.disabled'));
  await layout('daily card 1024x768', 1024, 768);
  await shot('daily-card');
  await click('#cardStart');
  state = await testState(-1);
  k = await ink('testCanvas');
  const pxPerMm = 132 / 25.4;
  const expectPx = (logmar, distance, perMm) => distance * 1000 * Math.tan((5 / 60) * Math.PI / 180) * Math.pow(10, logmar) * (perMm || pxPerMm);
  check('daily: the first size is 6/60 for 3 m', state.logmar === 1 && near(state.sizePx, expectPx(1, 3), 0.01) && near(k.h, expectPx(1, 3), expectPx(1, 3) * 0.05 + 2), JSON.stringify([state, k.h]));
  check('daily: black on white, centred', k.fg.join() === '0,0,0' && k.bg.join() === '255,255,255' && near(k.cx, k.stageW / 2, 3) && near(k.cy, k.stageH / 2, 4));
  check('daily: the bar names the eye and counts the showings', state.eye === 'Right eye (1 of 2)' && state.label === 'Showing 1', JSON.stringify(state));
  check('daily: the bar never names the character, so the child cannot read the answer there', !(await text('.testbar')).includes(': ') && (await text('#testShown')) === 'Showing 1', await text('.testbar'));
  check('daily: uses only the ten chart letters', 'CDHKNORSVZ'.includes(state.glyph));
  await layout('daily test 1024x768', 1024, 768);
  await shot('daily-test');

  // Two fast taps must count as one answer
  const twice = await box('#answerRight');
  await clickAt(twice.x, twice.y);
  await clickAt(twice.x, twice.y);
  let second = await testState(state.show);
  check('daily: a double tap counts as one answer', second.label === 'Showing 2' && second.logmar === 0.8, JSON.stringify(second));
  check('daily: the next character is a different one', second.glyph !== state.glyph);
  // Undo returns to the first showing with the same character
  await click('#testUndo');
  let again = await testState(second.show);
  check('daily: Undo shows the same character and size again', again.glyph === state.glyph && again.logmar === 1 && again.label === 'Showing 1', JSON.stringify(again));
  // A slow double tap, 250 ms apart, must not score the next character either
  await clickAt(twice.x, twice.y);
  await sleep(250);
  await clickAt(twice.x, twice.y);
  const slow = await testState(again.show);
  check('daily: a slow double tap counts as one answer too', slow.label === 'Showing 2' && slow.logmar === 0.8, JSON.stringify(slow));
  await click('#testUndo');
  again = await testState(slow.show);
  check('daily: Undo works after the slow double tap', again.glyph === state.glyph && again.label === 'Showing 1', JSON.stringify(again));

  // The child reads the right eye down to 0.2 and the left eye down to 0.4
  const limits = { R: 0.2, L: 0.4 };
  let played = await playDaily((eye, logmar) => logmar >= limits[eye] - 1e-9);
  check('daily: ends on the result screen', played.screen === 'summary');
  const rightLog = played.log.filter((item) => item.eye === 'R');
  const leftLog = played.log.filter((item) => item.eye === 'L');
  check('daily: both eyes were tested, the right eye first', rightLog.length > 0 && leftLog.length > 0 && played.log.findIndex((item) => item.eye === 'L') === rightLog.length);
  check('daily: a test of one eye is short', rightLog.length <= 14 && leftLog.length <= 14, rightLog.length + ' and ' + leftLog.length);
  check('daily: no character twice in a row', played.log.every((item, index) => index === 0 || played.log[index - 1].eye !== item.eye || played.log[index - 1].glyph !== item.glyph));
  check('daily: every size matches its chart line', played.log.every((item) => near(item.sizePx, expectPx(item.logmar, 3), 0.01)));
  let cards = await js(`[...document.querySelectorAll('#summaryCards .result')].map((c) => [...c.children].map((e) => e.textContent))`);
  check('daily: result of the right eye is 6/9.5', cards[0][0] === 'Right eye' && cards[0][1] === '6/9.5' && cards[0][2].startsWith('logMAR 0.2, characters 6.9 mm high'), JSON.stringify(cards[0]));
  check('daily: result of the left eye is 6/15', cards[1][0] === 'Left eye' && cards[1][1] === '6/15' && cards[1][2].startsWith('logMAR 0.4, characters 11.0 mm high'), JSON.stringify(cards[1]));
  check('daily: first test says so', cards[0][3] === 'First result for this eye with the same distance, characters and spectacles setting');
  report = await value('#summaryText');
  check('daily: the text for the AI is complete', report.startsWith('EYE TEST RESULT\nDate: ') && report.includes('Test: daily test, automatic. Characters: Letters (C D H K N O R S V Z), black on white.') && report.includes('Distance: 3 m. Spectacles: on. Screen size: iPad size assumed, not confirmed in Settings.') && report.includes('Right eye: 6/9.5 (logMAR 0.2), characters 6.9 mm high, ') && report.includes('Left eye: 6/15 (logMAR 0.4), characters 11.0 mm high, ') && report.includes('Note for the AI:') && !report.includes('Child:'), report);
  const lineOf = (eye) => report.split('\n').find((line) => line.startsWith(eye + ': 1.0 '));
  check('daily: the text lists every showing in order', lineOf('Right eye') === 'Right eye: ' + rightLog.map((item) => item.logmar.toFixed(1) + ' ' + item.glyph + ' ' + (item.correct ? 'R' : 'W')).join(', '), lineOf('Right eye'));
  await shot('daily-result');
  await layout('daily result 1024x768', 1024, 768);
  await click('#summaryCopy');
  await sleep(150);
  check('daily: Copy for AI answers with a message', /Copied|Select the text/.test(await toastText()), await toastText());
  await click('#summaryDone');
  check('daily: home shows the last result', (await text('#homeLast')).endsWith('Right eye 6/9.5, Left eye 6/15.'), await text('#homeLast'));
  let saved = await stored();
  check('daily: the test is saved with every showing', saved.sessions.length === 1 && saved.sessions[0].runs.length === 2 && saved.sessions[0].runs[0].trials.length === rightLog.length && saved.sessions[0].runs[0].result.logMAR === 0.2);

  /* Daily test: second test is compared with the first */
  await setup({ eyes: ['R', 'L'], charset: 'letters', distance: 3 });
  await click('#setupStart');
  played = await playDaily((eye, logmar) => logmar >= (eye === 'R' ? 0.3 : 0.2) - 1e-9);
  cards = await js(`[...document.querySelectorAll('#summaryCards .result')].map((c) => [...c.children].map((e) => e.textContent))`);
  check('daily: a worse eye is reported as worse', cards[0][1] === '6/12' && cards[0][3].startsWith('1 line worse than the last test ('), JSON.stringify(cards[0]));
  check('daily: a better eye is reported as better', cards[1][1] === '6/9.5' && cards[1][3].startsWith('2 lines better than the last test ('), JSON.stringify(cards[1]));
  await click('#summaryDone');

  /* Daily test: card Undo after the last answer of an eye */
  await setup({ eyes: ['B'], charset: 'numbers', distance: 2, glasses: false });
  await click('#setupStart');
  await click('#cardStart');
  let last = -1;
  let count = 0;
  const numbersShown = [];
  for (;;) {
    state = await testState(last);
    if (state.card) break;
    last = state.show;
    count++;
    numbersShown.push(state.glyph);
    await click(state.logmar >= 0.5 - 1e-9 ? '#answerRight' : '#answerWrong', 20);
  }
  check('daily: numbers use the six chart numbers', numbersShown.length > 3 && numbersShown.every((glyph) => '235689'.includes(glyph)), numbersShown.join());
  check('daily: the last card says Test finished and offers Undo', state.card === 'Test finished' && state.button === 'Show result' && state.undo);
  const withEye = (await stored()).sessions.length;
  await click('#cardUndo');
  state = await testState(last);
  check('daily: Undo on the card reopens the last showing', !!state.glyph && state.label === 'Showing ' + count && '235689'.includes(state.glyph), JSON.stringify(state));
  check('daily: Undo on the card takes the saved eye back', (await stored()).sessions.length === withEye - 1, String(withEye));
  await click(state.logmar >= 0.5 - 1e-9 ? '#answerRight' : '#answerWrong', 20);
  state = await testState(state.show);
  await click('#cardStart');
  cards = await js(`[...document.querySelectorAll('#summaryCards .result')].map((c) => [...c.children].map((e) => e.textContent))`);
  report = await value('#summaryText');
  check('daily: both eyes, numbers, 2 m, spectacles off', (await view()) === 'summary' && cards.length === 1 && cards[0][0] === 'Both eyes' && cards[0][1] === '6/19' && report.includes('Characters: Numbers (2 3 5 6 8 9)') && report.includes('Distance: 2 m. Spectacles: off.'), JSON.stringify(cards) + report);
  check('daily: spectacles off is not compared with spectacles on', cards[0][3] === 'First result for this eye with the same distance, characters and spectacles setting');
  await click('#summaryDone');

  /* Daily test: E directions at 1 m, a child who reads everything */
  await setup({ eyes: ['R'], charset: 'e', distance: 1 });
  await click('#setupStart');
  await click('#cardStart');
  state = await testState(-1);
  k = await ink('testCanvas');
  check('daily E: the E is a square of the chart size', near(k.w, state.sizePx, 2) && near(k.h, state.sizePx, 2) && near(state.sizePx, expectPx(1, 1), 0.01), JSON.stringify([k.w, k.h, state.sizePx]));
  const half = await weight('testCanvas');
  const open = { eRight: half.L > half.R, eLeft: half.R > half.L, eDown: half.T > half.B, eUp: half.B > half.T }[state.glyph];
  check('daily E: the E opens to the side its name says', open && state.label === 'Showing 1', state.glyph + ' ' + JSON.stringify(half));
  played = await playDaily(() => true);
  cards = await js(`[...document.querySelectorAll('#summaryCards .result')].map((c) => [...c.children].map((e) => e.textContent))`);
  report = await value('#summaryText');
  check('daily E: reading everything gives 6/6 or better', cards[0][1] === '6/6 or better' && report.includes('Right eye: 6/6 or better (logMAR 0.0), the smallest size the screen can show at this distance'), JSON.stringify(cards[0]));
  const atFloor = (await stored()).sessions.slice(-1)[0].runs[0].trials.filter((trial) => trial.logMAR === 0);
  check('daily E: the smallest size needs 3 right answers', atFloor.filter((trial) => trial.correct).length >= 3, JSON.stringify(atFloor));
  await click('#summaryDone');

  /* Daily test: a child who reads nothing */
  await setup({ eyes: ['L'], charset: 'letters', distance: 3 });
  await click('#setupStart');
  played = await playDaily(() => false);
  cards = await js(`[...document.querySelectorAll('#summaryCards .result')].map((c) => [...c.children].map((e) => e.textContent))`);
  report = await value('#summaryText');
  check('daily: reading nothing gives No result, with the reason', cards[0][1] === 'No result' && cards[0][2].startsWith('Could not read the biggest size (6/120)') && report.includes('Left eye: could not read the biggest size (6/120), 0 right of '), JSON.stringify(cards[0]));
  check('daily: reading nothing ends fast', played.log.length <= 8 && played.log.every((item) => !item.correct), String(played.log.length));
  await click('#summaryDone');

  /* Daily test: Stop */
  let sessionsBefore = (await stored()).sessions.length;
  await setup({ eyes: ['R', 'L'], charset: 'letters', distance: 3 });
  await click('#setupStart');
  await click('#cardStart');
  state = await testState(-1);
  await click('#testStop');
  check('daily stop: asks first', await js(`!dialog.hidden && dialogText.textContent.startsWith('Stop the test?')`));
  await layout('question 1024x768', 1024, 768);
  check('daily stop: the question takes the focus', (await js('document.activeElement.id')) === 'dialogNo');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(60);
  check('daily stop: Escape closes the question and scores nothing', (await js('dialog.hidden')) && (await view()) === 'test' && (await text('#testShown')) === 'Showing 1');
  await click('#testStop');
  await click('#dialogNo');
  check('daily stop: Cancel continues the test', (await view()) === 'test' && (await js('dialog.hidden')) && !!(await js('testCanvas.dataset.glyph')));
  await click('#testStop');
  await click('#dialogYes');
  check('daily stop: stopping before an eye is finished saves nothing', (await view()) === 'home' && (await stored()).sessions.length === sessionsBefore);
  await setup({ eyes: ['R', 'L'], charset: 'letters', distance: 3 });
  await click('#setupStart');
  last = -1;
  for (;;) {
    state = await testState(last);
    if (state.card && state.card === 'Left eye') break;
    if (state.card) {
      await click('#cardStart');
      continue;
    }
    last = state.show;
    await click(state.logmar >= 0.3 - 1e-9 ? '#answerRight' : '#answerWrong', 20);
  }
  check('daily: the card between the eyes names the next eye and what to cover', (await text('#cardText')).startsWith('Right eye finished. Cover the RIGHT eye'), await text('#cardText'));
  check('daily: a finished eye is saved at once', (await stored()).sessions.length === sessionsBefore + 1 && (await stored()).sessions.slice(-1)[0].runs.length === 1);
  await click('#cardStart');
  state = await testState(last);
  await click('#answerRight', 20);
  await reload();
  check('daily: a finished eye survives when the app is closed in the middle of the test', (await view()) === 'home' && (await stored()).sessions.length === sessionsBefore + 1 && (await text('#homeLast')).endsWith('Right eye 6/12.'), await text('#homeLast'));
  await js(`(() => { const all = JSON.parse(localStorage.getItem('eyetest.v2')); all.sessions.pop(); localStorage.setItem('eyetest.v2', JSON.stringify(all)); })()`);
  await reload();
  await setup({ eyes: ['R', 'L'], charset: 'letters', distance: 3 });
  await click('#setupStart');
  last = -1;
  for (;;) {
    state = await testState(last);
    if (state.card && state.card === 'Left eye') break;
    if (state.card) {
      await click('#cardStart');
      continue;
    }
    last = state.show;
    await click(state.logmar >= 0.3 - 1e-9 ? '#answerRight' : '#answerWrong', 20);
  }
  await click('#testStop');
  await click('#dialogYes');
  cards = await js(`[...document.querySelectorAll('#summaryCards .result')].map((c) => [...c.children].map((e) => e.textContent))`);
  check('daily stop: the finished eye is kept', (await view()) === 'summary' && cards.length === 1 && cards[0][0] === 'Right eye' && cards[0][1] === '6/12' && (await stored()).sessions.length === sessionsBefore + 1, JSON.stringify(cards));
  await click('#summaryDone');

  /* History */
  await go('history');
  saved = await stored();
  check('history: lists every test, newest first', (await js(`document.querySelectorAll('#historyList li').length`)) === saved.sessions.length && (await text('#historyList li b')).includes('Right eye 6/12'));
  const dots = await js(`[...document.querySelectorAll('#chart circle')].map((c) => c.dataset.eye).join('')`);
  const wanted = saved.sessions.filter((s) => s.mode === 'auto').reduce((sum, s) => sum + s.runs.filter((run) => run.result.logMAR !== null).length, 0);
  check('history: the chart has one dot per result', dots.length === wanted && dots.includes('R') && dots.includes('L') && dots.includes('B'), dots + ' wanted ' + wanted);
  check('history: the chart is labelled in 6/x', (await js(`[...document.querySelectorAll('#chart text')].map((t) => t.textContent).join(' ')`)).includes('6/6'));
  await layout('history 1024x768', 1024, 768);
  await shot('history');
  await click('#historyList li:last-child .pill');
  check('history: View opens the result of that test', (await view()) === 'summary' && (await value('#summaryText')).includes('Right eye: 6/9.5 (logMAR 0.2)'));
  await click('#summaryBack');
  check('history: Back returns to the history', (await view()) === 'history');
  await click('#historyList li:first-child .pill:last-child');
  check('history: Delete asks first', await js(`!dialog.hidden && dialogText.textContent.startsWith('Delete the test of ')`));
  await click('#dialogNo');
  check('history: Cancel deletes nothing', (await stored()).sessions.length === saved.sessions.length);
  await click('#historyList li:first-child .pill:last-child');
  await click('#dialogYes');
  check('history: Delete removes that test only', (await stored()).sessions.length === saved.sessions.length - 1 && (await js(`document.querySelectorAll('#historyList li').length`)) === saved.sessions.length - 1);
  saved = await stored();
  await click('#historyCopy');
  await sleep(150);
  const backup = await value('#historyOut');
  check('history: Copy all history gives table, note and backup part', backup.startsWith('EYE TEST HISTORY\nTests: ' + saved.sessions.length) && backup.includes('Date | Test | Spectacles | Distance | Result') && backup.includes('-----BEGIN EYETEST DATA-----') && backup.includes('Note for the AI:'), backup.slice(0, 200));

  /* Settings: erase, then restore from the copied text */
  await go('settings');
  await click('#eraseAll');
  check('settings: Erase asks first and names the number', await js(`!dialog.hidden && dialogText.textContent.startsWith('Erase all ${saved.sessions.length} results')`));
  await click('#dialogYes');
  check('settings: all results are erased', (await stored()).sessions.length === 0);
  await go('history');
  check('history: empty history says so', (await js('!historyEmpty.hidden')) && (await js('historyCopy.disabled')) && (await text('#chart')).startsWith('The trend appears here'));
  await click('#restoreOpen');
  await js(`(() => { restoreText.value = 'just some words'; })()`);
  await click('#restoreApply');
  check('restore: a wrong text is refused with a reason', (await toastText()).startsWith('This text has no backup part') && (await stored()).sessions.length === 0);
  await js(`(() => { restoreText.value = ${JSON.stringify('The AI said: here is your history.\n\n' + backup + '\n\nAnything else?')}; })()`);
  await click('#restoreApply');
  check('restore: the copied history brings every test back', JSON.stringify((await stored()).sessions) === JSON.stringify(saved.sessions) && (await toastText()) === saved.sessions.length + ' tests restored.', await toastText());
  await click('#restoreOpen');
  await js(`(() => { restoreText.value = ${JSON.stringify(backup)}; })()`);
  await click('#restoreApply');
  check('restore: restoring twice doubles nothing', (await stored()).sessions.length === saved.sessions.length && (await toastText()) === 'All tests in this text are already here.');

  /* Daily test: the second try. Three earlier tests make 6/9.5 the usual result of the right eye. */
  const earlierTest = (id, stamp) => ({ id, startedAt: stamp, mode: 'auto', distanceM: 3, glasses: true, charset: 'letters', screen: { pxPerMm: 132 / 25.4, source: 'ipad' },
    runs: [{ eye: 'R', result: { logMAR: 0.2, floor: false, ceiling: false, capped: false, limit: null, rechecks: 0 }, trials: [{ logMAR: 1, sizeMm: 43.63, glyph: 'H', correct: true }] }], shows: [] });
  const usualData = { sessions: [earlierTest('u1', '2026-10-01T18:00:00+05:30'), earlierTest('u2', '2026-10-02T18:00:00+05:30'), earlierTest('u3', '2026-10-03T18:00:00+05:30')] };
  await fresh(`localStorage.setItem('eyetest.v2', ${JSON.stringify(JSON.stringify(usualData))});`);
  check('second try: the three earlier tests are loaded', (await stored()).sessions.length === 3 && (await text('#homeLast')).includes('Right eye 6/9.5'));
  await setup({ eyes: ['R'], charset: 'letters', distance: 3 });
  await click('#setupStart');
  // The child reads 6/9.5 as usual, but slips three times high up: once at 0.6, twice at 0.7
  let slips = 3;
  played = await playDaily((eye, logmar) => {
    if (slips > 0 && logmar > 0.55 && logmar < 0.75) {
      slips--;
      return false;
    }
    return logmar >= 0.2 - 1e-9;
  });
  cards = await js(`[...document.querySelectorAll('#summaryCards .result')].map((c) => [...c.children].map((e) => e.textContent))`);
  report = await value('#summaryText');
  saved = await stored();
  const secondRun = saved.sessions[saved.sessions.length - 1].runs[0];
  const atFailed = played.log.filter((item) => near(item.logmar, 0.7, 1e-9)).map((item) => (item.correct ? 'R' : 'W')).join('');
  check('second try: three slips high up do not end the test there', played.screen === 'summary' && cards[0][1] === '6/9.5' && secondRun.result.logMAR === 0.2, JSON.stringify(cards[0]));
  check('second try: the failed size was shown again and needed 3 right answers', atFailed === 'WWRRR' && secondRun.result.rechecks === 1, atFailed + ' ' + JSON.stringify(secondRun.result));
  check('second try: the text for the AI says so', report.includes('1 size was shown a second time, because the test was about to end 2 or more lines worse than usual.') && cards[0][3].startsWith('Same as the last test (2026-10-03), average of the last 3 tests 6/9.5'), cards[0][3]);
  await click('#summaryDone');

  /* History: only the last 30 days */
  await go('history');
  await click('#historyRecent');
  await sleep(150);
  const recentText = await value('#historyOut');
  check('history: Copy last 30 days leaves the older tests out, also of the backup part', recentText.includes('Only the last 30 days: 1 of 4 saved tests.') && !recentText.includes('2026-10-0') && recentText.includes('-----BEGIN EYETEST DATA-----') && recentText.includes('to restore these tests'), recentText.slice(0, 300));
  await click('#historyCopy');
  await sleep(150);
  check('history: Copy all history still has every test', (await value('#historyOut')).startsWith('EYE TEST HISTORY\nTests: 4, from 2026-10-01'));

  /* Settings: name and screen size */
  await go('settings');
  check('settings: no unreadable data, so no buttons for it', await js('corruptBox.hidden'));
  check('settings: screen size starts as not set', (await pressed('#screenChips')) === '' && (await text('#screenInfo')).startsWith('Not set yet'));
  await layout('settings 1024x768', 1024, 768);
  await js(`(() => { childName.value = '<img src=x onerror=alert(1)> Test'; childName.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click('#screenChips [data-screen="mini"]');
  check('settings: iPad mini is stored', (await pressed('#screenChips')) === 'iPad mini' && near((await stored()).settings.screen.pxPerMm, 163 / 25.4, 1e-9) && (await text('#screenInfo')) === 'A character of 10 mm is drawn 64.2 points high.', await text('#screenInfo'));
  await sleep(500);
  await setup({ eyes: ['R'], charset: 'letters', distance: 3 });
  await click('#setupStart');
  await click('#cardStart');
  state = await testState(-1);
  check('settings: on an iPad mini the same chart line is drawn with more points', near(state.sizePx, expectPx(1, 3, 163 / 25.4), 0.01), String(state.sizePx));
  played = await playDaily((eye, logmar) => logmar >= 0.1 - 1e-9);
  report = await value('#summaryText');
  check('settings: the name goes into the text as plain text', report.includes('Child: <img src=x onerror=alert(1)> Test') && report.includes('Screen size: iPad mini.') && (await js(`document.querySelector('img') === null`)));
  await click('#summaryDone');
  await go('settings');
  await click('#screenChips [data-screen="card"]');
  check('measure: opens with a box in the shape of a card', (await view()) === 'calibrate' && near((await box('#calBox')).width / (await box('#calBox')).height, 85.6 / 53.98, 0.01));
  await layout('measure 1024x768', 1024, 768);
  await js(`(() => { calRange.value = '428'; calRange.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click('#calPlus');
  await click('#calPlus');
  check('measure: + widens the box in half points', near((await box('#calBox')).width, 429, 0.01));
  await click('#calSave');
  check('measure: Save stores the measured size', (await view()) === 'settings' && (await pressed('#screenChips')) === 'Measure with a card' && near((await stored()).settings.screen.pxPerMm, 429 / 85.6, 1e-9) && (await toastText()) === 'Screen size saved.');
  await go('guide');
  check('guide: nine steps and the doctor advice', (await js(`document.querySelectorAll('#view-guide ol li').length`)) === 9 && (await text('#view-guide')).includes('See the eye doctor when'));
  await layout('guide 1024x768', 1024, 768);

  /* Every screen at the other iPad sizes */
  for (const [width, height] of [[768, 1024], [744, 1133], [1366, 1024]]) {
    await viewport(width, height);
    for (const name of ['home', 'setup', 'free', 'history', 'guide', 'settings']) {
      if (name === 'home') await home();
      else await go(name);
      await sleep(80);
      await layout(name + ' ' + width + 'x' + height, width, height);
      if (name === 'free') {
        k = await ink('canvas');
        check('free ' + width + 'x' + height + ': character centred and inside', !k.empty && near(k.cx, k.stageW / 2, Math.max(1.5, k.h * 0.01)) && near(k.cy, k.stageH / 2, Math.max(2.5, k.h * 0.01)) && k.w < k.stageW && k.h < k.stageH, JSON.stringify(k));
        if (width === 768) await shot('free-portrait');
      }
    }
    await go('settings');
    await click('#screenChips [data-screen="card"]');
    await layout('measure ' + width + 'x' + height, width, height);
    await setup({ eyes: ['R'], charset: 'letters', distance: 3 });
    const startAt = await box('#setupStart');
    await clickAt(startAt.x, startAt.y);
    await sleep(250);
    await clickAt(startAt.x, startAt.y);
    await sleep(300);
    state = await testState(-1);
    check('daily ' + width + 'x' + height + ': a double tap on Start does not skip the card', state.card === 'Right eye', JSON.stringify(state));
    await layout('daily card ' + width + 'x' + height, width, height);
    await click('#cardStart');
    state = await testState(-1);
    k = await ink('testCanvas');
    check('daily ' + width + 'x' + height + ': the test screen is open', (await view()) === 'test' && !!state.glyph);
    await layout('daily test ' + width + 'x' + height, width, height);
    check('daily ' + width + 'x' + height + ': character centred and inside', !k.empty && near(k.cx, k.stageW / 2, 3) && near(k.cy, k.stageH / 2, 4) && k.w < k.stageW && k.h < k.stageH, JSON.stringify(k));
    if (width === 768) await shot('daily-portrait');
    played = await playDaily((eye, logmar) => logmar >= 0.2 - 1e-9);
    check('daily ' + width + 'x' + height + ': ends with 6/9.5', played.screen === 'summary' && (await text('#summaryCards .value')) === '6/9.5');
    await layout('result ' + width + 'x' + height, width, height);
    await click('#summaryDone');
  }
  await viewport(1024, 768);

  /* Saved data that cannot be read */
  const keep = await js(`localStorage.getItem('eyetest.v2')`);
  await js(`localStorage.setItem('eyetest.v2', '{"sessions": [oops')`);
  await reload();
  check('damaged data: the app still opens and says what happened', (await view()) === 'home' && (await toastText()).startsWith('The saved results could not be read'));
  check('damaged data: a copy is kept', (await js(`localStorage.getItem('eyetest.v2.corrupt')`)) === '{"sessions": [oops');
  await go('settings');
  check('damaged data: Settings offers the copy', !(await js('corruptBox.hidden')) && (await js('corruptOut.hidden')));
  await layout('settings with unreadable data 1024x768', 1024, 768);
  await click('#corruptCopy');
  await sleep(150);
  check('damaged data: Copy unreadable data shows and copies it', (await value('#corruptOut')) === '{"sessions": [oops' && /Copied|Select the text/.test(await toastText()), await toastText());
  await click('#corruptDelete');
  check('damaged data: Delete the copy asks first', await js(`!dialog.hidden && dialogText.textContent.startsWith('Delete the copy of the unreadable results?')`));
  await click('#dialogNo');
  check('damaged data: Cancel keeps the copy', (await js(`localStorage.getItem('eyetest.v2.corrupt')`)) === '{"sessions": [oops');
  await click('#corruptDelete');
  await click('#dialogYes');
  check('damaged data: Delete removes the copy and its buttons', (await js(`localStorage.getItem('eyetest.v2.corrupt')`)) === null && (await js('corruptBox.hidden')));
  await js(`(() => { localStorage.setItem('eyetest.v2', ${JSON.stringify(keep)}); localStorage.removeItem('eyetest.v2.corrupt'); })()`);
  await reload();

  /* The app open a second time: its saves are taken over, not overwritten */
  await home();
  await js(`(() => { const all = JSON.parse(localStorage.getItem('eyetest.v2')); all.sessions = [];
    window.dispatchEvent(new StorageEvent('storage', { key: 'eyetest.v2', newValue: JSON.stringify(all) })); })()`);
  check('second tab: its change shows up here', (await text('#homeLast')).startsWith('No daily test yet'), await text('#homeLast'));
  await go('setup');
  await click('#setupGlasses [data-glasses="off"]');
  check('second tab: the next save here does not bring the old results back', (await stored()).sessions.length === 0);
  await js(`localStorage.setItem('eyetest.v2', ${JSON.stringify(keep)})`);
  await reload();
  check('second tab: test data is back', (await stored()).sessions.length > 0);

  /* Storage that refuses to save */
  await js(`Storage.prototype.setItem = function () { throw new DOMException('full', 'QuotaExceededError'); }`);
  await go('settings');
  await click('#screenChips [data-screen="card"]');
  await click('#calSave');
  check('full storage: no "saved" message when the save failed', (await toastText()).startsWith('Could not save'), await toastText());
  await go('history');
  await click('#restoreOpen');
  await js(`(() => { restoreText.value = ${JSON.stringify(backup)}; })()`);
  await click('#restoreApply');
  check('full storage: no "restored" message when the save failed', (await toastText()).startsWith('Could not save'), await toastText());
  await reload();
  check('full storage: the results saved before are still there', (await text('#homeLast')).startsWith('Last daily test:') && (await js(`localStorage.getItem('eyetest.v2')`)) === keep);

  /* Storage that is blocked, as Safari does with all cookies blocked */
  const blocker = await send('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('blocked', 'SecurityError'); } });` });
  await reload();
  check('blocked storage: the app opens and says that results cannot be saved', (await view()) === 'home' && !(await js('homeNotice.hidden')) && (await text('#homeNotice')).startsWith('Results cannot be saved'), await text('#homeNotice'));
  await layout('home with warning 1024x768', 1024, 768);
  await go('free');
  k = await ink('canvas');
  check('blocked storage: free mode still draws', !k.empty);
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: blocker.result.identifier });
  await reload();
  check('blocked storage: after unblocking the results are back', (await js('homeNotice.hidden')) && (await text('#homeLast')).startsWith('Last daily test:'));

  /* Offline */
  check('offline: the service worker is active', (await js(`navigator.serviceWorker.ready.then((r) => !!r.active)`)) === true);
  await sleep(600);
  check('offline: one cache named after the version', (await js(`caches.keys().then((keys) => keys.join())`)) === 'eyetest-' + (await text('#version')));
  await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await reload();
  check('offline: the app opens without a network', (await view()) === 'home' && (await text('#homeLast')).startsWith('Last daily test:'));
  await go('free');
  k = await ink('canvas');
  check('offline: free mode draws', !k.empty);
  const files = await js(`Promise.all(['manifest.webmanifest', 'icon-180.png', 'icon-512.png', 'css/app.css', 'js/app.js', 'js/acuity.js', 'js/staircase.js', 'js/store.js', 'js/report.js', 'js/glyphs.js', 'js/version.js'].map((u) => fetch(u).then((r) => r.ok).catch(() => false)))`);
  check('offline: every file of the app is served', files.every(Boolean), JSON.stringify(files));
  await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  check('no script, console or security policy errors', errors.filter((error) => !/ERR_INTERNET_DISCONNECTED/.test(error)).length === 0, errors.join(' | '));
  socket.close();
}

let crashed = null;
try {
  await main();
} catch (error) {
  crashed = error;
  console.log('TEST SCRIPT ERROR ' + (error.stack || error));
  if (errors.length) console.log('Page errors: ' + errors.join(' | '));
}
chrome.kill();
server.close();
await sleep(700);
try {
  rmSync(profile, { recursive: true, force: true });
} catch (e) {
  // The browser may still hold its profile folder for a moment
}
const failed = results.filter((result) => !result.ok).length + (crashed ? 1 : 0);
console.log('\n' + (results.length - results.filter((result) => !result.ok).length) + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
