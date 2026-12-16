// ZeroLife widget tests — run with: node widget/test/widget.test.mjs   (Node 22, no dependencies)
//
// Loads widget/ZeroLife.js in a fresh vm context with strict mocks of the Scriptable API.
// The mocks only expose members documented at https://scriptable.app/docs, so using an
// invented API (or assigning an undocumented property) fails the test. Every "run" reloads
// the script in a new context (like a real widget refresh) while the mocked FileManager,
// Keychain and network persist, like they do on the phone.

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.join(here, '..', 'ZeroLife.js');
const CODE = fs.readFileSync(SCRIPT_PATH, 'utf8');

/* ───────────────────────────── tiny test runner ───────────────────────────── */

const results = [];
const queue = [];
function test(name, fn) { queue.push({ name, fn }); }
const plain = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const eq = (a, b, msg) => assert.deepStrictEqual(plain(a), plain(b), msg);

/* ───────────────────────────── Scriptable mocks ───────────────────────────── */

const DOC = {
  ListWidget: ['backgroundColor', 'backgroundImage', 'backgroundGradient', 'backgroundStyle', 'addAccessoryWidgetBackground', 'spacing', 'url', 'refreshAfterDate'],
  WidgetStack: ['backgroundColor', 'backgroundImage', 'backgroundGradient', 'spacing', 'size', 'cornerRadius', 'borderWidth', 'borderColor', 'url'],
  WidgetText: ['text', 'font', 'textColor', 'textOpacity', 'lineLimit', 'minimumScaleFactor', 'shadowColor', 'shadowRadius', 'shadowOffset', 'url'],
  WidgetImage: ['image', 'resizable', 'imageSize', 'imageOpacity', 'cornerRadius', 'borderWidth', 'borderColor', 'containerRelativeShape', 'tintColor', 'url'],
  WidgetSpacer: ['length'],
  DrawContext: ['size', 'respectScreenScale', 'opaque'],
  LinearGradient: ['colors', 'locations', 'startPoint', 'endPoint'],
  Request: ['url', 'method', 'headers', 'body', 'timeoutInterval', 'onRedirect', 'allowInsecureRequest', 'response'],
  Alert: ['title', 'message'],
  Notification: ['title', 'subtitle', 'body', 'threadIdentifier', 'sound', 'openURL', 'identifier'],
};
const FONT_STATICS = ['blackMonospacedSystemFont', 'blackRoundedSystemFont', 'blackSystemFont', 'body', 'boldMonospacedSystemFont', 'boldRoundedSystemFont',
  'boldSystemFont', 'callout', 'caption1', 'caption2', 'footnote', 'headline', 'heavyMonospacedSystemFont', 'heavyRoundedSystemFont', 'heavySystemFont',
  'italicSystemFont', 'largeTitle', 'lightMonospacedSystemFont', 'lightRoundedSystemFont', 'lightSystemFont', 'mediumMonospacedSystemFont',
  'mediumRoundedSystemFont', 'mediumSystemFont', 'regularMonospacedSystemFont', 'regularRoundedSystemFont', 'regularSystemFont', 'semiboldMonospacedSystemFont',
  'semiboldRoundedSystemFont', 'semiboldSystemFont', 'subheadline', 'systemFont', 'thinMonospacedSystemFont', 'thinRoundedSystemFont', 'thinSystemFont',
  'title1', 'title2', 'title3', 'ultraLightMonospacedSystemFont', 'ultraLightRoundedSystemFont', 'ultraLightSystemFont'];

/** SF Symbols the script may use (all exist in SF Symbols 4 / iOS 16+, iPhone 15 ships iOS 17+). */
const KNOWN_SYMBOLS = new Set(['moon.stars.fill', 'figure.walk', 'book.fill', 'mic.fill', 'lock.shield.fill', 'dumbbell.fill', 'safari.fill', 'bed.double.fill',
  'heart.fill', 'drop.fill', 'brain.head.profile', 'pencil.line', 'figure.run', 'music.note', 'leaf.fill', 'chevron.left.forwardslash.chevron.right', 'star.fill',
  'checkmark.circle.fill', 'circle.fill', 'flame.fill', 'flame', 'trophy.fill', 'arrow.uturn.backward', 'clock.fill', 'checkmark.circle', 'sparkles', 'lock.fill',
  'scalemass.fill', 'indianrupeesign', 'shuffle', 'airplane', 'checkmark.seal.fill', 'xmark.circle', 'circle.dashed', 'circle', 'link.circle.fill',
  'exclamationmark.triangle.fill', 'icloud.slash',
  'cup.and.saucer.fill', 'sunrise.fill', 'lightbulb.fill', 'pencil.tip', 'binoculars.fill', 'globe', 'briefcase.fill', 'face.smiling']);

function strict(kind, target, props, validators = {}) {
  for (const p of props) if (!(p in target)) target[p] = undefined;
  return new Proxy(target, {
    get(t, p) {
      if (typeof p === 'symbol' || p in t) return t[p];
      if (p === 'then' || p === 'toJSON' || p === 'constructor' || String(p).startsWith('_')) return undefined;
      throw new Error(`Undocumented API used: ${kind}.${String(p)}`);
    },
    set(t, p, v) {
      if (typeof p === 'string' && p.startsWith('_')) { t[p] = v; return true; }
      if (!props.includes(p)) throw new Error(`Undocumented property set: ${kind}.${String(p)}`);
      if (validators[p] && v !== null && v !== undefined && !validators[p](v)) throw new Error(`Bad value for ${kind}.${p}: ${JSON.stringify(v)}`);
      t[p] = v;
      return true;
    },
  });
}

/**
 * opts.tapFeedback: undefined keeps the original widget-preview feedback (most tests assert the
 * preview's content); 'banner' leaves prefs.json out, i.e. the shipped default.
 */
function createDevice(opts = {}) {
  const files = new Map();
  if (opts.tapFeedback !== 'banner') {
    files.set('/var/mobile/Library/zerolife', { dir: true, mtime: 0 });
    files.set('/var/mobile/Library/zerolife/prefs.json', { text: JSON.stringify({ tapFeedback: 'preview' }), mtime: 0 });
  }
  return {
    notifications: [],
    files, // path -> { dir?: true, text?, image?, mtime }
    keychain: new Map(),
    net: { handler: null, log: [] },
    alerts: [],
    alertAnswers: [],
    textField: '',
    presented: [],
    widgetsSet: [],
    completed: 0,
    safari: [],
    pasteboard: null,
    symbols: new Set(),
    fontsByName: new Set(),
    logs: [],
    shortcutOutputs: [],
    drawOps: 0,
    images: 0,
  };
}

function makeSandbox(dev, cfg = {}) {
  class Color {
    constructor(hex, alpha) {
      if (typeof hex !== 'string' || !/^#?[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$/.test(hex)) throw new Error('Color: bad hex ' + hex);
      if (alpha !== undefined && !(alpha >= 0 && alpha <= 1)) throw new Error('Color: bad alpha ' + alpha);
      this.hex = hex.replace('#', '').toUpperCase(); this.alpha = alpha === undefined ? 1 : alpha; this._isColor = true;
    }
    static dynamic(a, b) { return a; }
  }
  for (const n of ['black', 'blue', 'brown', 'clear', 'cyan', 'darkGray', 'gray', 'green', 'lightGray', 'magenta', 'orange', 'purple', 'red', 'white', 'yellow']) {
    Color[n] = () => new Color('#FFFFFF');
  }
  class Font {
    constructor(name, size) {
      if (typeof name !== 'string' || !(size > 0)) throw new Error('Font: bad args');
      this.name = name; this.size = size; this._isFont = true; dev.fontsByName.add(name);
    }
  }
  for (const n of FONT_STATICS) Font[n] = (size) => { const f = new Font('system:' + n, size || 17); return f; };
  class Point { constructor(x, y) { if (!isFinite(x) || !isFinite(y)) throw new Error('Point NaN'); this.x = x; this.y = y; this._isPoint = true; } }
  class Size { constructor(w, h) { if (!isFinite(w) || !isFinite(h)) throw new Error('Size NaN'); this.width = w; this.height = h; this._isSize = true; } }
  class Rect {
    constructor(x, y, w, h) { if (![x, y, w, h].every(isFinite)) throw new Error('Rect NaN'); this.x = x; this.y = y; this.width = w; this.height = h; }
    get minX() { return this.x; } get minY() { return this.y; } get maxX() { return this.x + this.width; } get maxY() { return this.y + this.height; }
  }
  class Image {
    constructor(w, h) { this.size = new Size(w, h); this._isImage = true; dev.images++; }
    static fromFile() { return null; }
    static fromData() { return null; }
  }
  const isColor = (v) => v && v._isColor;
  const isSize = (v) => v && v._isSize;
  const isPoint = (v) => v && v._isPoint;
  const isImage = (v) => v && v._isImage;
  const isStr = (v) => typeof v === 'string';
  const isNum = (v) => typeof v === 'number' && isFinite(v);
  const isGrad = (v) => v && v._isGradient;
  const isUrl = (v) => typeof v === 'string' && /^[a-z]+:/.test(v);

  function makeText(s) {
    return strict('WidgetText', { _kind: 'text', text: s }, DOC.WidgetText, {
      text: isStr, font: (v) => v && v._isFont, textColor: isColor, textOpacity: isNum, lineLimit: isNum, minimumScaleFactor: (v) => isNum(v) && v >= 0 && v <= 1,
      shadowColor: isColor, shadowRadius: isNum, shadowOffset: isPoint, url: isUrl,
    });
  }
  function makeImage(img) {
    const t = { _kind: 'image', image: img };
    for (const m of ['leftAlignImage', 'centerAlignImage', 'rightAlignImage', 'applyFittingContentMode', 'applyFillingContentMode']) t[m] = () => {};
    return strict('WidgetImage', t, DOC.WidgetImage, {
      image: isImage, resizable: (v) => typeof v === 'boolean', imageSize: isSize, imageOpacity: isNum, cornerRadius: isNum, borderWidth: isNum, borderColor: isColor,
      containerRelativeShape: (v) => typeof v === 'boolean', tintColor: isColor, url: isUrl,
    });
  }
  function makeSpacer(len) {
    if (len !== undefined && len !== null && !isNum(len)) throw new Error('addSpacer: bad length');
    return strict('WidgetSpacer', { _kind: 'spacer', length: len === undefined ? null : len }, DOC.WidgetSpacer, { length: isNum });
  }
  function makeContainer(isWidget) {
    const kind = isWidget ? 'ListWidget' : 'WidgetStack';
    const t = { _kind: isWidget ? 'widget' : 'stack', _layout: isWidget ? 'v' : 'h', _children: [], _pad: null };
    const add = (el) => { t._children.push(el); return el; };
    t.addText = (s) => { if (typeof s !== 'string') throw new Error('addText expects a string'); return add(makeText(s)); };
    t.addImage = (img) => { if (!isImage(img)) throw new Error('addImage expects an Image'); return add(makeImage(img)); };
    t.addSpacer = (len) => add(makeSpacer(len));
    t.addStack = () => add(makeContainer(false));
    t.addDate = (d) => add(makeText(String(d)));
    t.addProgress = () => add(makeContainer(false));
    t.addButton = () => {}; t.addRefreshButton = () => {}; t.addToggle = () => {};
    t.setPadding = (...p) => { if (p.length !== 4 || !p.every(isNum)) throw new Error('setPadding needs 4 numbers'); t._pad = p; };
    t.useDefaultPadding = () => { t._pad = null; };
    if (isWidget) {
      for (const f of ['presentSmall', 'presentMedium', 'presentLarge', 'presentExtraLarge', 'presentExtraLargePortrait', 'presentAccessoryCircular', 'presentAccessoryRectangular', 'presentAccessoryInline']) {
        t[f] = async () => { dev.presented.push({ fn: f, widget: proxy }); };
      }
    } else {
      t.layoutHorizontally = () => { t._layout = 'h'; };
      t.layoutVertically = () => { t._layout = 'v'; };
      t.topAlignContent = () => {}; t.centerAlignContent = () => {}; t.bottomAlignContent = () => {};
      t.setAction = () => {};
    }
    const proxy = strict(kind, t, isWidget ? DOC.ListWidget : DOC.WidgetStack, {
      backgroundColor: isColor, backgroundImage: isImage, backgroundGradient: isGrad, spacing: isNum, url: isUrl, refreshAfterDate: (v) => v instanceof Date || (v && typeof v.getTime === 'function'),
      size: isSize, cornerRadius: isNum, borderWidth: isNum, borderColor: isColor,
    });
    return proxy;
  }
  class ListWidget { constructor() { return makeContainer(true); } }
  class LinearGradient {
    constructor() {
      return strict('LinearGradient', { _isGradient: true }, DOC.LinearGradient, {
        colors: (v) => Array.isArray(v) && v.every(isColor), locations: (v) => Array.isArray(v) && v.every((x) => x >= 0 && x <= 1), startPoint: isPoint, endPoint: isPoint,
      });
    }
  }
  class Path {
    constructor() {
      const t = { _pts: 0 };
      const pt = (p) => { if (!isPoint(p)) throw new Error('Path expects Point'); t._pts++; };
      t.move = pt; t.addLine = pt; t.addLines = (ps) => ps.forEach(pt);
      t.addRect = () => {}; t.addRects = () => {}; t.addEllipse = () => {}; t.addRoundedRect = () => {};
      t.addCurve = (a, b, c) => { pt(a); pt(b); pt(c); }; t.addQuadCurve = (a, b) => { pt(a); pt(b); };
      t.closeSubpath = () => {};
      return strict('Path', t, []);
    }
  }
  class DrawContext {
    constructor() {
      const t = { respectScreenScale: true, opaque: true };
      const need = () => { if (!t.size) throw new Error('DrawContext.size must be set before drawing'); dev.drawOps++; };
      const rectOk = (r) => { need(); if (!(r instanceof Rect)) throw new Error('expects Rect'); };
      Object.assign(t, {
        setFillColor: (c) => { if (!isColor(c)) throw new Error('setFillColor'); }, setStrokeColor: (c) => { if (!isColor(c)) throw new Error('setStrokeColor'); },
        setLineWidth: (w) => { if (!isNum(w)) throw new Error('setLineWidth'); }, setFont: (f) => { if (!f || !f._isFont) throw new Error('setFont'); },
        setFontSize: () => {}, setTextColor: (c) => { if (!isColor(c)) throw new Error('setTextColor'); },
        setTextAlignedLeft: () => {}, setTextAlignedCenter: () => {}, setTextAlignedRight: () => {},
        fill: rectOk, fillRect: rectOk, fillEllipse: rectOk, stroke: rectOk, strokeRect: rectOk, strokeEllipse: rectOk,
        addPath: (p) => { need(); if (!p || p._pts === undefined) throw new Error('addPath expects Path'); }, strokePath: need, fillPath: need,
        drawText: (s, p) => { need(); if (typeof s !== 'string' || !isPoint(p)) throw new Error('drawText'); },
        drawTextInRect: (s, r) => { need(); if (typeof s !== 'string' || !(r instanceof Rect)) throw new Error('drawTextInRect'); },
        drawImageAtPoint: need, drawImageInRect: need,
        getImage: () => { need(); const sc = t.respectScreenScale ? 3 : 1; return new Image(t.size.width * sc, t.size.height * sc); },
      });
      return strict('DrawContext', t, DOC.DrawContext, { size: isSize, respectScreenScale: (v) => typeof v === 'boolean', opaque: (v) => typeof v === 'boolean' });
    }
  }
  const SFSymbol = {
    named(name) {
      if (typeof name !== 'string') throw new Error('SFSymbol.named expects string');
      dev.symbols.add(name);
      const t = { image: new Image(20, 20), applyFont: (f) => { if (!f || !f._isFont) throw new Error('applyFont'); } };
      for (const w of ['UltraLight', 'Thin', 'Light', 'Regular', 'Medium', 'Semibold', 'Bold', 'Heavy', 'Black']) t['apply' + w + 'Weight'] = () => {};
      return strict('SFSymbol', t, ['image']);
    },
  };
  const Keychain = {
    contains: (k) => dev.keychain.has(k),
    get: (k) => { if (!dev.keychain.has(k)) throw new Error('Keychain.get: missing key ' + k); return dev.keychain.get(k); },
    set: (k, v) => { if (typeof k !== 'string' || typeof v !== 'string') throw new Error('Keychain.set expects strings'); dev.keychain.set(k, v); },
    remove: (k) => { dev.keychain.delete(k); },
  };
  const FM = {
    libraryDirectory: () => '/var/mobile/Library', documentsDirectory: () => '/var/mobile/Documents', cacheDirectory: () => '/var/mobile/Caches', temporaryDirectory: () => '/tmp',
    joinPath: (a, b) => a.replace(/\/+$/, '') + '/' + b,
    fileExists: (p) => dev.files.has(p),
    isDirectory: (p) => !!(dev.files.get(p) || {}).dir,
    createDirectory: (p) => { dev.files.set(p, { dir: true, mtime: Date.now() }); },
    readString: (p) => { const f = dev.files.get(p); if (!f || f.text === undefined) throw new Error('readString: no file ' + p); return f.text; },
    writeString: (p, s) => { if (typeof s !== 'string') throw new Error('writeString expects string'); dev.files.set(p, { text: s, mtime: Date.now() }); },
    readImage: (p) => { const f = dev.files.get(p); return f && f.image ? f.image : null; },
    writeImage: (p, img) => { if (!isImage(img)) throw new Error('writeImage expects Image'); dev.files.set(p, { image: img, mtime: Date.now() }); },
    remove: (p) => { for (const k of [...dev.files.keys()]) if (k === p || k.startsWith(p + '/')) dev.files.delete(k); },
    listContents: (d) => [...dev.files.keys()].filter((k) => k.startsWith(d + '/') && !k.slice(d.length + 1).includes('/')).map((k) => k.slice(d.length + 1)),
    modificationDate: (p) => new Date((dev.files.get(p) || {}).mtime || 0),
  };
  const FileManager = { local: () => strict('FileManager', { ...FM }, []), iCloud: () => strict('FileManager', { ...FM }, []) };
  class Request {
    constructor(url) {
      const t = { url, method: 'GET', headers: {}, body: undefined, timeoutInterval: 60, response: undefined };
      t.loadString = async () => {
        const entry = { url: t.url, method: t.method, headers: { ...t.headers }, body: t.body, timeout: t.timeoutInterval };
        dev.net.log.push(entry);
        const r = dev.net.handler ? dev.net.handler(entry) : 'offline';
        if (r === 'offline') throw new Error('The Internet connection appears to be offline.');
        t.response = { statusCode: r.status || 200, url: t.url };
        return typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
      };
      t.loadJSON = async () => JSON.parse(await t.loadString());
      t.load = async () => { throw new Error('not mocked'); };
      t.loadImage = async () => { throw new Error('not mocked'); };
      for (const m of ['addParameterToMultipart', 'addFileDataToMultipart', 'addFileToMultipart', 'addImageToMultipart']) t[m] = () => {};
      return strict('Request', t, DOC.Request, { url: isStr, method: isStr, headers: (v) => typeof v === 'object', body: isStr, timeoutInterval: isNum });
    }
  }
  class Alert {
    constructor() {
      const rec = { title: '', message: '', actions: [], fields: [] };
      dev.alerts.push(rec);
      const t = { title: undefined, message: undefined };
      const answer = async () => { rec.title = t.title; rec.message = t.message; return dev.alertAnswers.length ? dev.alertAnswers.shift() : -1; };
      Object.assign(t, {
        addAction: (s) => rec.actions.push(s), addDestructiveAction: (s) => rec.actions.push('!' + s), addCancelAction: (s) => rec.actions.push('x' + s),
        addTextField: (p, v) => { rec.fields.push(v || ''); return {}; }, addSecureTextField: (p, v) => { rec.fields.push(v || ''); return {}; },
        textFieldValue: () => dev.textField, present: answer, presentAlert: answer, presentSheet: answer,
      });
      return strict('Alert', t, DOC.Alert, { title: isStr, message: isStr });
    }
  }
  class Notification {
    constructor() {
      const t = { title: undefined, subtitle: undefined, body: undefined, threadIdentifier: undefined, sound: undefined, openURL: undefined, identifier: undefined };
      t.schedule = async () => { if (dev.notificationsFail) throw new Error('not allowed'); dev.notifications.push({ title: t.title, body: t.body }); };
      return strict('Notification', t, DOC.Notification, { title: isStr, body: isStr, threadIdentifier: isStr });
    }
  }
  const sandbox = {
    Notification,
    Color, Font, Point, Size, Rect, Image, ListWidget, LinearGradient, Path, DrawContext, SFSymbol, Keychain, FileManager, Request, Alert,
    Pasteboard: { paste: () => dev.pasteboard, pasteString: () => dev.pasteboard, copy: (s) => { dev.pasteboard = s; }, copyString: (s) => { dev.pasteboard = s; }, copyImage: () => {}, pasteImage: () => null },
    Script: { name: () => cfg.scriptName || 'ZeroLife', setWidget: (w) => dev.widgetsSet.push(w), complete: () => { dev.completed++; }, setShortcutOutput: (v) => { dev.shortcutOutputs.push(v); } },
    Device: { name: () => 'iPhone', model: () => 'iPhone', systemName: () => 'iOS', systemVersion: () => '18.2', screenScale: () => 3, locale: () => 'en_IN', language: () => 'en', isPhone: () => true, isPad: () => false, isUsingDarkAppearance: () => true },
    UUID: { string: () => (dev.uuid ? dev.uuid() : randomUUID().toUpperCase()) },
    Safari: { open: (u) => dev.safari.push(u), openInApp: async (u) => dev.safari.push(u) },
    config: Object.assign({ runsInApp: false, runsInWidget: false, runsInAccessoryWidget: false, runsWithSiri: false, widgetFamily: null }, cfg.config || {}),
    args: Object.assign({ widgetParameter: null, queryParameters: {}, plainTexts: [], urls: [], shortcutParameter: null }, cfg.args || {}),
    console: { log: (...a) => dev.logs.push(a.join(' ')), warn: (...a) => dev.logs.push(a.join(' ')), error: (...a) => dev.logs.push(a.join(' ')) },
  };
  return sandbox;
}

/** Loads the script in a new context. Returns the API object (main is not run automatically). */
async function load(dev, cfg = {}) {
  const sandbox = makeSandbox(dev, cfg);
  let api = null;
  sandbox.__ZEROLIFE_TEST_HOOK__ = (a) => { api = a; };
  const ctx = vm.createContext(sandbox);
  const fn = vm.runInContext('(async function () {\n' + CODE + '\n})', ctx, { filename: 'ZeroLife.js', lineOffset: -1 });
  await fn();
  if (!api) throw new Error('test hook not called');
  if (cfg.now) api._setClock(() => cfg.now);
  api.__sandbox = sandbox;
  return api;
}

/* ───────────────────────────── widget tree helpers ───────────────────────────── */

function walk(el, fn) { fn(el); (el._children || []).forEach((c) => walk(c, fn)); }
function texts(w) { const out = []; walk(w, (e) => { if (e._kind === 'text') out.push(e.text); }); return out; }
function urls(w) { const out = []; walk(w, (e) => { if (e._kind !== 'spacer' && e.url) out.push(e.url); }); return out; }
const allText = (w) => texts(w).join(' | ').replace(/ /g, '');

const LINE = 1.2;
function natH(el) {
  if (el._kind === 'text') return el.font.size * LINE * (el.lineLimit > 0 ? el.lineLimit : 1);
  if (el._kind === 'image') return el.imageSize ? el.imageSize.height : el.image.size.height / 3;
  if (el._kind === 'spacer') return 0;
  const pad = el._pad ? el._pad[0] + el._pad[2] : 0;
  const kids = el._children;
  if (el._layout === 'v') return pad + kids.reduce((s, c) => s + (c._kind === 'spacer' ? c.length || 0 : outerH(c)), 0);
  return pad + kids.reduce((m, c) => Math.max(m, c._kind === 'spacer' ? 0 : outerH(c)), 0);
}
function outerH(el) { return el._kind === 'stack' && el.size && el.size.height > 0 ? el.size.height : natH(el); }
function fixedW(el) {
  if (el._kind === 'image') return el.imageSize ? el.imageSize.width : 0;
  if (el._kind === 'spacer' || el._kind === 'text') return 0;
  if (el._kind === 'stack' && el.size && el.size.width > 0) return el.size.width;
  return innerFixedW(el);
}
function innerFixedW(el) {
  const pad = el._pad ? el._pad[1] + el._pad[3] : 0;
  if (el._layout === 'h') return pad + el._children.reduce((s, c) => s + (c._kind === 'spacer' ? c.length || 0 : fixedW(c)), 0);
  return pad + el._children.reduce((m, c) => Math.max(m, c._kind === 'spacer' ? 0 : fixedW(c)), 0);
}
/** Rough layout check: content heights and fixed widths must fit their containers. */
function layoutProblems(w, fam) {
  const S = { small: [158, 158], medium: [338, 158], large: [338, 354] }[fam];
  const probs = [];
  const h = natH(w);
  if (h > S[1] + 0.5) probs.push(`widget content ${h.toFixed(1)}pt > ${S[1]}pt`);
  const fw = innerFixedW(w);
  if (fw > S[0] + 0.5) probs.push(`widget fixed width ${fw.toFixed(1)}pt > ${S[0]}pt`);
  walk(w, (e) => {
    if (e._kind !== 'stack' || !e.size) return;
    if (e.size.height > 0) { const nh = natH(e); if (nh > e.size.height + 1) probs.push(`stack ${e.size.width}x${e.size.height}: content height ${nh.toFixed(1)}`); }
    if (e.size.width > 0) { const nw = innerFixedW(e); if (nw > e.size.width + 1) probs.push(`stack ${e.size.width}x${e.size.height}: fixed width ${nw.toFixed(1)}`); }
  });
  return { probs, height: h, avail: S[1] };
}

/* ───────────────────────────── fixtures ───────────────────────────── */

const DATE = '2026-12-15';
const NOW = Date.parse('2026-12-15T09:12:00Z'); // 14:42 IST
const PAIR = { u: 'https://abcdefghijklm.supabase.co', k: 'sb_publishable_TESTKEY_0123456789abcdef', a: 'https://zerolife.example.app', c: 'ABCD-EFGH' };
const TOKEN = 'zlw_' + 'ab'.repeat(32);
const SC_TOKEN = 'zlw_' + 'cd'.repeat(32); // a Shortcuts device token (same format, kind = shortcuts)
const SC_PAIR = { ...PAIR, c: 'SHRT-CUT2', t: 'shortcuts' };
const SNAP = 'zerolife_widget_snapshot_v2';
const VOCAB = ['missed_gym', 'repeat_missed_gym', 'gym_target_met', 'short_sleep', 'late_bedtime', 'missed_walk', 'missed_reading',
  'missed_cyber', 'missed_growth', 'over_budget', 'many_missed', 'all_done', 'long_streak', 'rest_day', 'goal_achieved', 'normal'];

const ROUTINE = [
  ['sleep8', 'Slept for at least 8 hours', 'Sleep 8h', 'Last night', 'moon', 'morning', 'sleep'],
  ['walk', 'Morning walk', 'Walk', 'Morning walk', 'walk', 'morning', 'walk'],
  ['read', 'Read', 'Read', 'Book time', 'book', 'morning', 'read'],
  ['growth', 'Speaking & skills', 'Grow', 'Speaking & skills', 'mic', 'morning', 'growth'],
  ['cyber', 'Security learning', 'Cyber', 'Security learning', 'shield', 'morning', 'cyber'],
  ['gym', 'Gym', 'Gym', 'Evening session', 'dumbbell', 'evening', 'gym'],
  ['explore', 'Explore', 'Explore', 'Chill & research', 'compass', 'evening', 'explore'],
  ['bedtime', 'Bed by 11:30', 'Bed 11:30', 'Tonight', 'bed', 'evening', 'bedtime'],
];
function makeSnap(statuses = {}, extra = {}) {
  const e = [], c = [];
  for (let i = 0; i < 400; i++) { e.push(i % 7 === 3 ? 7 : 8); c.push(i % 13 === 0 ? 4 : 7); }
  e.push(8); c.push(0); // today
  return {
    ok: true, server_time: '2026-12-15T09:12:00Z', tz: 'Asia/Kolkata', date: DATE, name: 'Het',
    device: { name: 'iPhone 15', expires_at: '2027-03-15T00:00:00Z' },
    routine: {
      vacation: false, office: { start: '10:30', end: '18:30', enabled: true }, streak_threshold: 0.75,
      activities: ROUTINE.map(([id, name, short, sub, icon, block, kind]) => ({ id, name, short, sub, icon, block, kind, status: statuses[id] || 'pending', reason: null })),
      history: { start: '2025-11-10', e, c }, last_op: null,
    },
    weight: { hidden: false, current_kg: 79.4, last_date: '2026-12-14', start_kg: 85.0, target_kg: 75.0, mode: 'loss' },
    expenses: { hidden: false, month_minor: 845000, budget_minor: 1500000, currency: 'INR' },
    reading: { title: 'Atomic Habits', author: 'James Clear', current_page: 130, total_pages: 320 },
    gym: { month_count: 18, month_target: 22 },
    quotes: { mode: 'mixed', categories: [], hidden: [] },
    ...extra,
  };
}
function makePack(n = 40) {
  const quotes = [];
  const cats = ['discipline', 'consistency', 'gym_fitness', 'self_improvement', 'life_purpose'];
  for (let i = 0; i < n; i++) quotes.push({ id: 'q:' + i, t: 'Quote number ' + i + ' about showing up.' + (i % 5 === 0 ? ' A much longer line that keeps going well past what a medium widget would like to show at once.' : ''), c: cats[i % cats.length] });
  const gita = [
    { id: 'g:2.47', t: 'You have a right to your work, not to its fruits. Act without clinging to results.', ref: 'Chapter 2 · Verse 47', cats: ['focus_on_actions', 'discipline'] },
    { id: 'g:6.5', t: 'Lift yourself by your own effort; you can be your own friend or your own foe.', ref: 'Chapter 6 · Verse 5', cats: ['self_control'] },
    { id: 'g:2.14', t: 'Heat and cold, pleasure and pain come and go. Bear them patiently.', ref: 'Chapter 2 · Verse 14', cats: ['equanimity'] },
  ];
  return { version: '2026.12.1', quotes, gita };
}
const b64url = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const pairString = (o = PAIR) => 'ZLPAIR1:' + b64url(JSON.stringify(o));
function pairDevice(dev) {
  dev.keychain.set('zerolife.v1.supabaseUrl', PAIR.u);
  dev.keychain.set('zerolife.v1.anonKey', PAIR.k);
  dev.keychain.set('zerolife.v1.appUrl', PAIR.a);
  dev.keychain.set('zerolife.v1.deviceToken', TOKEN);
}
/**
 * A server double implementing the widget RPCs over an in-memory snapshot, following
 * CONTRACTS §3 and V2_CONTRACTS §C/§D: set_status ops are recorded with prev/new status; undo
 * reverts exactly p_target_op_id when given (else the latest un-undone op for the date),
 * nothing_to_undo / conflict otherwise; last_op = latest un-undone op today; unpair revokes the
 * calling token (either kind). snapshot_v2 adds quotes.current / quotes.engine and records
 * p_shown_quote / p_shown_tags as the new current row; `v1Only` emulates an older backend
 * (PostgREST 404 PGRST202 for v2). Tokens have a kind: widget RPCs refuse a Shortcuts token and
 * shortcut RPCs a widget token (wrong_scope).
 */
function server(snap, opts = {}) {
  const state = {
    snap: JSON.parse(JSON.stringify(snap)), ops: new Map(), setOps: [], calls: [], bodies: [], pack: opts.pack || makePack(),
    tokens: new Set([TOKEN, SC_TOKEN]), revoked: new Set(), kinds: new Map([[TOKEN, 'widget'], [SC_TOKEN, 'shortcuts']]),
    now: NOW, current: opts.current === undefined ? null : opts.current, engine: opts.engine || { contextual: true, min_rotate_min: 45, max_rotate_min: 120 },
    v1Only: !!opts.v1Only, shownLog: [], scOps: new Map(), scLog: [], due: opts.due || [],
  };
  const lo0 = state.snap.routine && state.snap.routine.last_op;
  if (lo0) state.setOps.push({ op_id: lo0.op_id, d: state.snap.date, a: lo0.activity_id, prev: lo0.prev_status, next: lo0.new_status, undone: false });
  const lastOp = () => {
    const o = state.setOps.filter((x) => x.d === state.snap.date && !x.undone).at(-1);
    return o ? { op_id: o.op_id, activity_id: o.a, prev_status: o.prev, new_status: o.next, at: 'now' } : null;
  };
  state.handler = (req) => {
    if (req.url === PAIR.a + '/widget/quotes.json') { state.calls.push('pack'); return { body: state.pack }; }
    const m = /\/rest\/v1\/rpc\/(\w+)$/.exec(req.url);
    if (!m) return { status: 404, body: '{}' };
    const fn = m[1];
    const body = JSON.parse(req.body);
    state.calls.push(fn);
    state.bodies.push({ fn, body });
    const noFn = { status: 404, body: { code: 'PGRST202', message: 'Could not find the function public.' + fn + ' in the schema cache' } };
    if (fn === 'zerolife_widget_snapshot_v2' && state.v1Only) return noFn;
    if (fn === 'zerolife_widget_snapshot' && 'p_shown_tags' in body) return noFn; // v1 has no such parameter
    if (opts.v2Broken && fn === 'zerolife_widget_snapshot_v2') return { status: 500, body: { code: 'XX000', message: 'boom' } };
    if (opts.error) return { body: { ok: false, error: opts.error } };
    if (fn === 'zerolife_pair_device') {
      if (body.p_code === 'ABCD-EFGH') {
        const tok = opts.pairToken || TOKEN;
        state.tokens.add(tok); state.kinds.set(tok, 'widget');
        return { body: { ok: true, token: tok, device_id: 'd1', expires_at: 'x' } };
      }
      if (body.p_code === 'SHRT-CUT2') {
        const tok = opts.scPairToken || SC_TOKEN;
        state.tokens.add(tok); state.kinds.set(tok, 'shortcuts');
        return { body: { ok: true, token: tok, device_id: 'd2', expires_at: 'x' } };
      }
      return { body: { ok: false, error: 'invalid_code' } };
    }
    if (!state.tokens.has(body.p_token)) return { body: { ok: false, error: 'invalid_token' } };
    if (state.revoked.has(body.p_token)) return { body: { ok: false, error: 'revoked' } };
    if (fn === 'zerolife_widget_unpair') { state.revoked.add(body.p_token); return { body: { ok: true } }; }
    const kind = state.kinds.get(body.p_token);
    if ((/^zerolife_widget_/.test(fn) && kind !== 'widget') || (/^zerolife_shortcut_/.test(fn) && kind !== 'shortcuts')) return { body: { ok: false, error: 'wrong_scope' } };
    const shownOk = (id) => id === null || id === undefined || /^[A-Za-z0-9_.:-]{1,64}$/.test(id);
    if (fn === 'zerolife_widget_snapshot') {
      state.lastShown = body.p_shown_quote;
      if (!shownOk(body.p_shown_quote)) return { body: { ok: false, error: 'invalid_input' } };
      state.snap.routine.last_op = lastOp();
      return { body: state.snap };
    }
    if (fn === 'zerolife_widget_snapshot_v2') {
      state.lastShown = body.p_shown_quote;
      state.lastTags = body.p_shown_tags;
      const tags = body.p_shown_tags;
      if (!shownOk(body.p_shown_quote)) return { body: { ok: false, error: 'invalid_input' } };
      if (tags !== null && tags !== undefined && !(Array.isArray(tags) && tags.length <= 12 && tags.every((t) => VOCAB.includes(t)))) return { body: { ok: false, error: 'invalid_input' } };
      if (body.p_shown_quote) {
        state.shownLog.push({ id: body.p_shown_quote, tags: tags === undefined ? null : tags });
        state.current = { id: body.p_shown_quote, shown_at: new Date(state.now).toISOString(), tags: tags || [], source: 'widget' };
      }
      state.snap.routine.last_op = lastOp();
      return { body: { ...state.snap, data_version: 2, quotes: { ...state.snap.quotes, current: state.current, engine: state.engine } } };
    }
    if (fn === 'zerolife_shortcut_log') {
      if (state.scOps.has(body.p_op_id)) return { body: state.scOps.get(body.p_op_id) };
      if (!['weight', 'expense', 'reading', 'gym', 'cyber', 'growth', 'water', 'routine'].includes(body.p_action)) return { body: { ok: false, error: 'invalid_action' } };
      if (!body.p_payload || typeof body.p_payload !== 'object') return { body: { ok: false, error: 'invalid_payload' } };
      if (body.p_action === 'routine' && !state.snap.routine.activities.some((a) => a.id === body.p_payload.activity_id)) return { body: { ok: false, error: 'not_eligible' } };
      state.scLog.push({ op: body.p_op_id, action: body.p_action, payload: body.p_payload, date: body.p_local_date });
      const res = { ok: true, action: body.p_action, id: 'r' + state.scLog.length, summary: 'Logged ' + body.p_action + '.' };
      state.scOps.set(body.p_op_id, res);
      return { body: res };
    }
    if (fn === 'zerolife_shortcut_overview') return { body: { ok: true, text: 'Routine 3/8 \u00B7 9-day streak', routine: { c: 3, e: 8 }, streak: 9, weight: { hidden: true } } };
    if (fn === 'zerolife_shortcut_reminders') return { body: { ok: true, due: state.due } };
    if (state.ops.has(body.p_op_id)) return { body: state.ops.get(body.p_op_id) };
    const acts = state.snap.routine.activities;
    const day = () => ({ e: 8, c: acts.filter((x) => x.status === 'completed').length });
    if (fn === 'zerolife_widget_set_status') {
      const a = acts.find((x) => x.id === body.p_activity_id);
      if (!a) return { body: { ok: false, error: 'not_eligible' } };
      const prev = a.status; a.status = body.p_status;
      state.setOps.push({ op_id: body.p_op_id, d: body.p_local_date, a: a.id, prev, next: a.status, undone: false });
      const res = { ok: true, activity_id: a.id, status: a.status, prev_status: prev, day: day() };
      state.ops.set(body.p_op_id, res);
      return { body: res };
    }
    if (fn === 'zerolife_widget_undo') {
      const t = body.p_target_op_id;
      if (t !== undefined && t !== null && !/^[A-Za-z0-9_.:-]{1,120}$/.test(t)) return { body: { ok: false, error: 'invalid_input' } };
      const cand = state.setOps.filter((o) => o.d === body.p_local_date && !o.undone && (t === undefined || t === null || o.op_id === t));
      const o = cand.at(-1);
      if (!o) return { body: { ok: false, error: 'nothing_to_undo' } };
      const a = acts.find((x) => x.id === o.a);
      if (a.status !== o.next) return { body: { ok: false, error: 'conflict' } };
      a.status = o.prev; o.undone = true;
      const res = { ok: true, activity_id: a.id, status: a.status, day: day() };
      state.ops.set(body.p_op_id, res);
      return { body: res };
    }
    return { status: 404, body: { message: 'no such fn' } };
  };
  /** Another device's tap, straight on the server. */
  state.foreignTap = (opId, activity) => {
    const a = state.snap.routine.activities.find((x) => x.id === activity);
    state.setOps.push({ op_id: opId, d: state.snap.date, a: activity, prev: a.status, next: 'completed', undone: false });
    a.status = 'completed';
  };
  return state;
}
const LINK_KEY = 'zerolife.v1.linkKey';
/** Adds this install's link key, like a link the widget drew. */
const signed = (dev, qp) => ({ ...qp, k: dev.keychain.get(LINK_KEY) });
const qpOf = (link) => Object.fromEntries(new URL(link.replace('scriptable:///', 'https://x/')).searchParams);
const readFile = (dev, name) => { const f = dev.files.get('/var/mobile/Library/zerolife/' + name); return f ? JSON.parse(f.text) : null; };
const zNow = (min, iso = DATE) => ({ iso, min });

/* ═════════════════════════════════ tests ═════════════════════════════════ */

let api; // pure-logic API from one load

test('source hygiene: no eval / remote code / hard-coded secrets / logging', () => {
  assert.ok(!/\beval\s*\(/.test(CODE), 'eval');
  assert.ok(!/new\s+Function\s*\(/.test(CODE), 'new Function');
  assert.ok(!/importModule\s*\(/.test(CODE), 'importModule');
  assert.ok(!/supabase\.co/.test(CODE), 'hard-coded Supabase URL');
  assert.ok(!/eyJ[A-Za-z0-9_-]{10,}/.test(CODE), 'hard-coded JWT');
  assert.ok(!/zlw_[0-9a-f]{8,}/.test(CODE), 'hard-coded token');
  assert.ok(!/console\.(log|warn|error)\s*\(/.test(CODE), 'console logging');
  assert.ok(!/['"`]https?:\/\/[^'"`\s]+['"`]/.test(CODE), 'hard-coded URL literal');
});

test('two-card advancement: completing card 1 shifts the next cards in', () => {
  const s0 = makeSnap();
  const m0 = api.checklistModel(s0, zNow(9 * 60));
  eq(m0.cards.map((c) => c.id), ['sleep8', 'walk']);
  assert.equal(m0.state, 'active');
  const s1 = api.applySetStatus(s0, { a: 'sleep8', s: 'completed', op: 'w1abc', d: DATE });
  const m1 = api.checklistModel(s1, zNow(9 * 60));
  eq(m1.cards.map((c) => c.id), ['walk', 'read']);
  assert.equal(m1.c, 1);
  eq(plain(m1.lastOp), { op_id: 'w1abc', activity_id: 'sleep8', prev_status: 'pending', new_status: 'completed', at: null });
  const s2 = api.applyUndo(s1, DATE);
  eq(api.checklistModel(s2, zNow(9 * 60)).cards.map((c) => c.id), ['sleep8', 'walk']);
  assert.equal(api.checklistModel(s2, zNow(540)).lastOp, null);
  assert.equal(api.applySetStatus(s0, { a: 'sleep8', s: 'completed', op: 'x', d: '2026-12-14' }), s0, 'different date → unchanged');
});

test('skipped / not_applicable are not cards; n/a leaves the denominator', () => {
  const m = api.checklistModel(makeSnap({ sleep8: 'completed', walk: 'skipped', read: 'not_applicable', growth: 'completed' }), zNow(600));
  eq(m.cards.map((c) => c.id), ['cyber', 'gym']);
  assert.equal(m.e, 7);
  assert.equal(m.c, 2);
  assert.equal(m.skipped, 1);
  eq(m.dots.map((d) => d.status[0]).join(''), 'csncpppp');
});

test('evening cards are "later" before office end (18:30) and normal after', () => {
  const s = makeSnap({ sleep8: 'completed', walk: 'completed', read: 'completed', growth: 'completed', cyber: 'skipped' });
  const before = api.checklistModel(s, zNow(17 * 60));
  eq(before.cards.map((c) => [c.id, c.later]), [['gym', true], ['explore', true]]);
  assert.equal(before.cards[0].laterLabel, 'After 6:30 PM');
  const after = api.checklistModel(s, zNow(18 * 60 + 31));
  eq(after.cards.map((c) => c.later), [false, false]);
  const morning = api.checklistModel(makeSnap(), zNow(7 * 60));
  eq(morning.cards.map((c) => c.later), [false, false]);
  const yesterday = api.checklistModel(s, zNow(9 * 60, '2026-12-16'));
  assert.equal(yesterday.dayOffset, 1);
  eq(yesterday.cards.map((c) => c.later), [false, false], 'a past day is never "later"');
  const custom = api.checklistModel({ ...s, routine: { ...s.routine, office: { start: '09:00', end: '17:00' } } }, zNow(17 * 60 + 5));
  assert.equal(custom.cards[0].later, false);
});

test('one pending → placeholder; all done; wrapped; rest; vacation', () => {
  const allBut = Object.fromEntries(ROUTINE.slice(0, 7).map((r) => [r[0], 'completed']));
  const one = api.checklistModel(makeSnap(allBut), zNow(20 * 60));
  assert.equal(one.cards.length, 1);
  assert.equal(one.placeholder, true);
  const done = api.checklistModel(makeSnap({ ...allBut, bedtime: 'completed' }), zNow(23 * 60));
  assert.equal(done.state, 'done');
  assert.equal(done.pct, 1);
  const wrapped = api.checklistModel(makeSnap({ ...allBut, bedtime: 'skipped', gym: 'skipped' }), zNow(23 * 60));
  assert.equal(wrapped.state, 'wrapped');
  assert.equal(wrapped.qualifiesToday, true, '6/8 = 0.75 qualifies');
  const rest = api.checklistModel(makeSnap(Object.fromEntries(ROUTINE.map((r) => [r[0], 'not_applicable']))), zNow(600));
  assert.equal(rest.state, 'rest');
  assert.equal(rest.e, 0);
  const s = makeSnap();
  s.routine.vacation = true;
  const vac = api.checklistModel(s, zNow(600));
  assert.equal(vac.state, 'vacation');
  assert.equal(vac.cards.length, 0);
});

test('streak: pending today never breaks, e=0 skipped, threshold edge, first miss ends', () => {
  const h = { start: '2026-12-10', e: [8, 8, 0, 8, 8, 8], c: [6, 5, 0, 7, 8, 0] };
  assert.equal(api.computeStreak(h, 0.75, DATE, { e: 8, c: 0 }), 2, 'today pending, 12-14 + 12-13; 12-12 rest skipped; 12-11 5/8 breaks');
  assert.equal(api.computeStreak(h, 0.75, DATE, { e: 8, c: 6 }), 3, 'today qualifies at exactly 0.75');
  assert.equal(api.computeStreak(h, 0.75, DATE, { e: 0, c: 0 }), 2, 'rest today');
  assert.equal(api.computeStreak(h, 0.6, DATE, { e: 8, c: 0 }), 4, 'lower threshold: 5/8 qualifies too, then 12-10');
  assert.equal(api.computeStreak({ start: '2026-12-13', e: [0, 0, 8], c: [0, 0, 0] }, 0.75, DATE, { e: 8, c: 0 }), 0);
  assert.equal(api.computeStreak(null, 0.75, DATE, { e: 8, c: 7 }), 1, 'no history');
  assert.equal(api.computeStreak({ start: '2026-12-13', e: [8, 8], c: [8, 8] }, 0.75, DATE, { e: 8, c: 0 }), 2, 'history ending yesterday');
  assert.equal(api.computeStreak(h, undefined, DATE, { e: 8, c: 0 }), 2, 'default threshold');
  assert.equal(api.bestStreak({ start: '2026-12-08', e: [8, 8, 8, 8, 8, 8, 8, 8], c: [8, 8, 8, 1, 8, 8, 0, 0] }, 0.75, DATE, { e: 8, c: 0 }), 3);
  const m = api.checklistModel(makeSnap({ sleep8: 'completed' }), zNow(600));
  assert.ok(m.streak >= 1 && m.best >= m.streak);
});

test('weight §H loss: (start − cur) / (start − target), clamped; null when the span is ≤ 0', () => {
  const loss = api.weightMetric({ current_kg: 79.4, start_kg: 85, target_kg: 75, mode: 'loss' });
  assert.ok(Math.abs(loss.v - 0.56) < 1e-9);
  eq([loss.center, loss.value, loss.sub], ['56%', '79.4 kg', '−5.6 kg lost']);
  assert.equal(api.weightMetric({ current_kg: 90, start_kg: 85, target_kg: 75, mode: 'loss' }).v, 0);
  assert.equal(api.weightMetric({ current_kg: 70, start_kg: 85, target_kg: 75, mode: 'loss' }).v, 1);
  eq([api.weightProgress('loss', 80, 85, 75), api.weightProgress('loss', 80, 75, 80), api.weightProgress('loss', 80, 80, 80)], [0.5, null, null]);
  const degenerate = api.weightMetric({ current_kg: 80, start_kg: 75, target_kg: 80, mode: 'loss' });
  eq([degenerate.v, degenerate.center, degenerate.sub], [null, null, 'On target'], 'span ≤ 0 → no %, never "Set goal"');
  eq(api.weightMetric({ current_kg: 82, start_kg: 75, target_kg: 80, mode: 'loss' }).sub, '2.0 kg to goal');
});

test('weight §H gain: (cur − start) / (target − start), clamped; null when the span is ≤ 0', () => {
  const gain = api.weightMetric({ current_kg: 64, start_kg: 60, target_kg: 70, mode: 'gain' });
  assert.ok(Math.abs(gain.v - 0.4) < 1e-9);
  eq([gain.center, gain.sub], ['40%', '+4.0 kg gained']);
  eq([api.weightProgress('gain', 58, 60, 70), api.weightProgress('gain', 75, 60, 70), api.weightProgress('gain', 65, 70, 60)], [0, 1, null]);
  eq(api.weightMetric({ current_kg: 58, start_kg: 60, target_kg: 70, mode: 'gain' }).sub, '−2.0 kg');
});

test('weight §H maintain: 1 − |cur − target| / 2, clamped (±2 kg band, start not needed)', () => {
  const keep = api.weightMetric({ current_kg: 71, start_kg: null, target_kg: 70, mode: 'maintain' }); // D-05 probe: 50 %
  eq([keep.v, keep.center, keep.sub], [0.5, '50%', '±1.0 kg from goal']);
  eq([api.weightProgress('maintain', 70, null, 70), api.weightProgress('maintain', 68.5, 90, 70), api.weightProgress('maintain', 72, null, 70), api.weightProgress('maintain', 75, null, 70)], [1, 0.25, 0, 0]);
  eq(api.weightMetric({ current_kg: 72, target_kg: 72, mode: 'maintain' }).sub, 'On target');
  assert.ok(!/maintainBandKg|\/ 3\b/.test(CODE.slice(CODE.indexOf('function weightProgress'), CODE.indexOf('function weightMetric'))), 'no 3 kg band left');
});

test('weight: the snapshot\'s weight.progress wins when sent; "Set goal" only without a target; missing data', () => {
  const sent = api.weightMetric({ current_kg: 79.4, start_kg: 85, target_kg: 75, mode: 'loss', progress: 0.25 });
  eq([sent.v, sent.center, sent.sub], [0.25, '25%', '−5.6 kg lost']);
  const sentNull = api.weightMetric({ current_kg: 79.4, start_kg: null, target_kg: 75, mode: 'loss', progress: null });
  eq([sentNull.v, sentNull.center, sentNull.sub], [null, null, '4.4 kg to goal']);
  eq(api.weightMetric({ current_kg: 79.4, start_kg: 85, target_kg: 75, mode: 'loss', progress: 7 }).v, 1, 'clamped');
  // Older backend without the start fallback: no ring value and the distance to the goal, never "Set start weight".
  const noStart = api.weightMetric({ current_kg: 79.4, start_kg: null, target_kg: 75, mode: 'gain' });
  eq([noStart.v, noStart.sub], [null, '4.4 kg to goal']);
  assert.ok(!CODE.includes('Set start weight'));
  const noGoal = api.weightMetric({ current_kg: 79.4, start_kg: 85, target_kg: null, mode: 'loss', progress: null });
  eq([noGoal.v, noGoal.center, noGoal.value, noGoal.sub], [null, null, '79.4 kg', 'Set goal']);
  const noData = api.weightMetric({ current_kg: null, start_kg: 85, target_kg: 75, mode: 'loss' });
  eq([noData.v, noData.value, noData.sub], [null, '—', 'No log yet']);
  eq(api.weightMetric(null).value, '—');
  const hidden = api.weightMetric({ hidden: true, current_kg: null });
  eq([hidden.state, hidden.value, hidden.v, hidden.icon], ['hidden', 'Hidden', null, 'lock.fill']);
});

test('expenses: with / without / over budget, never savings', () => {
  const ok = api.expenseMetric({ month_minor: 845000, budget_minor: 1500000 });
  eq([ok.state, ok.center, ok.value, ok.sub], ['ok', '56%', '₹8,450', 'of ₹15,000']);
  const over = api.expenseMetric({ month_minor: 1600000, budget_minor: 1500000 });
  eq([over.state, over.v, over.center, over.sub], ['over', 1, 'Over', '₹1,000 over']);
  assert.equal(over.color, api.T.warn);
  const nb = api.expenseMetric({ month_minor: 845000, budget_minor: null });
  eq([nb.state, nb.v, nb.center, nb.value], ['nobudget', 0, null, '₹8,450']);
  const exact = api.expenseMetric({ month_minor: 1500000, budget_minor: 1500000 });
  eq([exact.state, exact.center], ['ok', '100%']);
  const hidden = api.expenseMetric({ hidden: true, month_minor: null, budget_minor: null });
  assert.equal(hidden.value, 'Hidden');
  for (const m of [ok, over, nb, exact]) assert.ok(!/sav/i.test(JSON.stringify(m)), 'no savings wording');
  eq(api.expenseMetric(null).value, '—');
});

test('INR formatting with Indian digit grouping', () => {
  assert.equal(api.formatINR(845000), '₹8,450');
  assert.equal(api.formatINR(12345678), '₹1,23,457', 'display rule: whole rupees, rounded half-up');
  assert.equal(api.formatINR(12345678, { paise: true }), '₹1,23,456.78');
  assert.equal(api.formatINR(845000, { paise: true }), '₹8,450');
  assert.equal(api.formatINR(0), '₹0');
  assert.equal(api.formatINR(50), '₹1');
  assert.equal(api.formatINR(49), '₹0');
  assert.equal(api.formatINR(100000000), '₹10,00,000');
  assert.equal(api.formatINR(99999999999), '₹1,00,00,00,000', '₹99,99,99,999.99 rounds up to the next crore');
  assert.equal(api.formatINR(-250000), '−₹2,500');
  assert.equal(api.formatINR(null), '—');
  assert.equal(api.groupIndian('1234567'), '12,34,567');
  assert.equal(api.groupIndian('123'), '123');
  assert.equal(api.formatINRCompact(845000), '₹8,450');
  assert.equal(api.formatINRCompact(12345678), '₹1.23L');
  assert.equal(api.formatINRCompact(2500000000), '₹2.5Cr');
});

test('reading / gym metrics and hidden', () => {
  const r = api.readingMetric({ title: 'Atomic Habits', current_page: 130, total_pages: 320 });
  eq([r.value, r.center, r.sub], ['130/320', '41%', 'Atomic Habits']);
  eq(api.readingMetric(null).value, 'Add book');
  eq(api.readingMetric({ title: null, current_page: 40, total_pages: null }).value, 'p. 40');
  eq(api.readingMetric({ title_hidden: true, title: null, author: null, current_page: 40, total_pages: 200 }).sub, 'Current book');
  const g = api.gymMetric({ month_count: 18, month_target: 22 });
  eq([g.value, g.center], ['18/22', '82%']);
  eq(api.gymMetric({ month_count: 3, month_target: 0 }).value, '3 days');
  eq(api.gymMetric({ hidden: true }).state, 'hidden');
  const om = api.overviewModel(makeSnap({}, { weight: { hidden: true, current_kg: null, start_kg: null, target_kg: null, mode: null }, expenses: { hidden: true } }));
  eq(om.metrics.map((m) => m.state), ['hidden', 'hidden', 'ok', 'ok']);
});

test('quote pool by mode, hidden excluded', () => {
  const pack = api.compactPack(makePack(20));
  const ids = (cfg) => api.buildQuotePool(pack, cfg).map((q) => q.id);
  assert.equal(ids({ mode: 'general' }).length, 20);
  eq(ids({ mode: 'gita' }), ['g:2.47', 'g:6.5', 'g:2.14']);
  assert.equal(ids({ mode: 'mixed' }).length, 23);
  const gd = api.buildQuotePool(pack, { mode: 'gym_discipline' });
  assert.ok(gd.every((q) => (q.kind === 'gita' ? ['g:2.47', 'g:6.5'].includes(q.id) : ['gym_fitness', 'discipline', 'consistency'].includes(q.c))));
  assert.ok(gd.some((q) => q.kind === 'gita') && gd.some((q) => q.kind === 'quote'));
  const custom = api.buildQuotePool(pack, { mode: 'custom', categories: ['life_purpose', 'gita'] });
  assert.ok(custom.every((q) => q.c === 'life_purpose' || q.kind === 'gita'));
  assert.equal(custom.filter((q) => q.kind === 'gita').length, 3);
  assert.ok(!ids({ mode: 'mixed', hidden: ['q:1', 'g:2.47'] }).some((id) => id === 'q:1' || id === 'g:2.47'));
  assert.equal(api.compactPack({ quotes: 'nope' }), null);
  eq(api.quoteCategoryLabel({ kind: 'gita' }).replace(/ /g, ''), 'ॐ  BHAGAVAD GITA');
  eq(api.quoteCategoryLabel({ kind: 'quote', c: 'gym_fitness' }), 'GYM & FITNESS');
  eq(api.gitaRef({ id: 'g:2.47' }), 'Chapter 2 · Verse 47');
});

test('custom quotes: sanitised, join general / mixed / custom like the app, hidden honoured', () => {
  const pack = api.compactPack(makePack(20));
  const custom = [
    { id: 'c_1', t: '  My own line.  ', c: 'custom' },
    { id: 'c_2', t: 'Discipline, my way.', c: 'discipline' },
    { id: null, t: 'No id quote.', c: null },
    { id: 42, t: 'Number id.', c: 'custom' },
    { id: 'c_1', t: 'Duplicate id.', c: 'custom' },
    { id: 'c_x', t: '   ', c: 'custom' },
    'junk', null,
  ];
  const n = api.normCustomQuotes(custom);
  eq(n.map((q) => [q.t, q.c, q.kind, q.local]), [
    ['My own line.', 'custom', 'custom', false], ['Discipline, my way.', 'discipline', 'custom', false], ['No id quote.', 'custom', 'custom', true],
    ['Number id.', 'custom', 'custom', false], ['Duplicate id.', 'custom', 'custom', true]]);
  eq(n.slice(0, 2).map((q) => q.id).concat([n[3].id]), ['c_1', 'c_2', '42']);
  assert.equal(new Set(n.map((q) => q.id)).size, 5, 'unique ids');
  eq(api.normCustomQuotes(custom).map((q) => q.id), n.map((q) => q.id), 'local ids are stable');
  assert.equal(api.normCustomQuotes(Array.from({ length: 250 }, (_, i) => ({ id: 'c' + i, t: 'Line ' + i, c: 'custom' }))).length, 200);
  assert.equal(api.normCustomQuotes(undefined).length, 0);
  const ids = (cfg) => api.buildQuotePool(pack, { custom, ...cfg }).map((q) => q.id);
  const own = n.map((q) => q.id);
  assert.equal(ids({ mode: 'general' }).length, 25);
  assert.equal(ids({ mode: 'mixed' }).length, 28);
  assert.ok(own.every((id) => ids({ mode: 'mixed' }).includes(id)));
  eq(ids({ mode: 'gita' }), ['g:2.47', 'g:6.5', 'g:2.14'], 'gita mode: no own quotes');
  assert.ok(!ids({ mode: 'gym_discipline' }).some((id) => own.includes(id)), 'gym mode: no own quotes');
  const cm = api.buildQuotePool(pack, { mode: 'custom', categories: ['life_purpose'], custom });
  assert.ok(cm.every((q) => q.c === 'life_purpose' || q.kind === 'custom') && cm.filter((q) => q.kind === 'custom').length === 5);
  eq(ids({ mode: 'custom', categories: [] }), own, 'custom mode with nothing selected → own quotes');
  assert.equal(api.buildQuotePool(pack, { mode: 'custom', categories: [] }).length, 20, 'nothing at all → general');
  assert.ok(!ids({ mode: 'mixed', hidden: ['c_2', '42'] }).some((id) => id === 'c_2' || id === '42'), 'hidden own quotes excluded');
  eq(api.buildQuotePool(null, { mode: 'mixed', custom }).map((q) => q.id), own, 'own quotes work without the pack');
  // the shuffle bag resets when the user edits their quotes
  const k1 = api.quotePoolKey({ mode: 'mixed', custom }, 'v1');
  assert.equal(api.quotePoolKey({ mode: 'mixed', custom: JSON.parse(JSON.stringify(custom)) }, 'v1'), k1);
  assert.notEqual(api.quotePoolKey({ mode: 'mixed', custom: custom.concat([{ id: 'c_9', t: 'New.', c: 'custom' }]) }, 'v1'), k1);
  assert.notEqual(api.quotePoolKey({ mode: 'mixed', custom: [{ ...custom[0], t: 'Edited.' }] }, 'v1'), api.quotePoolKey({ mode: 'mixed', custom: [custom[0]] }, 'v1'));
  eq(api.quoteCategoryLabel(n[0]), 'PERSONAL');
  eq(api.quoteCategoryLabel(n[1]), 'DISCIPLINE');
  assert.ok(api.validQuoteId('c_1') && api.validQuoteId('q_2iuffc') && api.validQuoteId('g:2.47') && !api.validQuoteId('my quote #1') && !api.validQuoteId('x'.repeat(65)));
});

test('ZeroWisdom rotation: fnv1a nextAt rule, current row vs own pick, v2 → v1 fallback decisions', () => {
  assert.equal(api.fnv1a32(''), 0x811c9dc5);
  assert.equal(api.fnv1a32('a'), 0xe40c292c); // standard FNV-1a 32 test vector
  const id = 'q_2iuffc';
  assert.equal(api.nextRotationAt(id, NOW, 45, 120), NOW + (45 + (api.fnv1a32(id) % 76)) * 60000);
  assert.equal(api.nextRotationAt(id, NOW, 60, 60), NOW + 60 * 60000, 'min = max → a fixed window');
  const span = new Set(Array.from({ length: 300 }, (_, i) => (api.nextRotationAt('q:' + i, 0, 45, 120) / 60000)));
  assert.ok([...span].every((m) => m >= 45 && m <= 120) && span.size > 50, 'spread over 45–120 minutes');
  eq(api.normEngine(undefined), { contextual: true, min: 45, max: 120 });
  eq(api.normEngine({ contextual: false, min_rotate_min: 30, max_rotate_min: 20 }), { contextual: false, min: 30, max: 30 });
  eq(api.normEngine({ min_rotate_min: 'x', max_rotate_min: 5000 }), { contextual: true, min: 45, max: 120 });
  eq(api.normCurrent({ id: 'q:1', shown_at: '2026-12-15T09:00:00Z', tags: ['missed_gym', 'bogus', 'missed_gym'], source: 'app' }),
    { id: 'q:1', at: Date.parse('2026-12-15T09:00:00Z'), tags: ['missed_gym'], source: 'app' });
  for (const bad of [null, {}, { id: 'bad id', shown_at: '2026-12-15T09:00:00Z' }, { id: 'q:1', shown_at: 'soon' }]) assert.equal(api.normCurrent(bad), null);
  eq(api.normTags(VOCAB.concat(['x', 'normal'])), VOCAB.slice(0, 12), 'vocabulary only, unique, at most 12');
  const server = { id: 'q:1', at: NOW - 30 * 60000, tags: ['normal'], source: 'app' };
  eq(api.effectiveCurrent({ id: 'q:2', at: NOW - 5 * 60000, tags: null }, server).id, 'q:2', 'own newer pick');
  eq(api.effectiveCurrent({ id: 'q:2', at: NOW - 60 * 60000 }, server).id, 'q:1', 'newer row from the app');
  eq(api.effectiveCurrent({ id: 'q:1', at: NOW - 50 * 60000 }, server).at, NOW - 50 * 60000, 'reporting a pick does not restart its window');
  assert.equal(api.effectiveCurrent(null, null), null);
  eq(api.pendingShownOf({ pendingShown: 'q:7' }), { id: 'q:7', tags: null }, 'old string format');
  eq(api.pendingShownOf({ pendingShown: { id: 'q:7', tags: ['normal', 'nope'] } }), { id: 'q:7', tags: ['normal'] });
  assert.equal(api.pendingShownOf({ pendingShown: { id: 'bad id' } }), null);
  assert.ok(api.snapshotV2Missing({ ok: false, error: 'bad_response', http: 404, code: 'PGRST202' }));
  assert.ok(api.snapshotV2Missing({ ok: false, error: 'bad_response', http: 400, code: '42883' }));
  assert.ok(!api.snapshotV2Missing({ ok: false, error: 'network', network: true }) && !api.snapshotV2Missing({ ok: false, error: 'revoked' }));
  assert.ok(api.snapshotV2Broken({ ok: false, error: 'server', http: 500, transient: true }));
  assert.ok(!api.snapshotV2Broken({ ok: false, error: 'revoked' }) && !api.snapshotV2Broken({ ok: false, error: 'http_auth', http: 401 }) && !api.snapshotV2Broken({ ok: false, error: 'network', network: true }));
  assert.equal(api.quoteLimit({ medium: NOW, large: NOW - 1000 }, 'large', NOW), 90, 'strictest active family');
  assert.equal(api.quoteLimit({ medium: NOW - 7 * 3600e3 }, 'large', NOW), 140);
});

test('ZeroWisdom selection: tagMap channels 70 / 20 / 10, empty channels redistribute, last 30 excluded, deterministic', () => {
  const tagMap = { missed_gym: { quote: ['gym_fitness', 'discipline'], gita: ['discipline'] }, normal: { quote: ['self_improvement'], gita: [] }, made_up: { quote: ['x'] } };
  const pack = api.compactPack({ ...makePack(40), tagMap });
  eq(Object.keys(pack.tagMap).sort(), ['missed_gym', 'normal'], 'vocabulary tags only');
  assert.equal(api.compactPack(makePack(5)).tagMap, null, 'a pack without tagMap still loads');
  const pool = api.buildQuotePool(pack, { mode: 'mixed' });
  const run = (o, n = 2000, seed = 7) => {
    const rng = api.mulberry32(seed);
    const c = { context: 0, gita: 0, random: 0 };
    const picks = [];
    for (let i = 0; i < n; i++) { const r = api.selectWisdom({ pool, tagMap: pack.tagMap, rng, ...o }); c[r.channel]++; picks.push(r); }
    return { c, picks, share: (k) => c[k] / n };
  };
  const a = run({ tags: ['missed_gym'] });
  assert.ok(Math.abs(a.share('context') - 0.7) < 0.04 && Math.abs(a.share('gita') - 0.2) < 0.03 && Math.abs(a.share('random') - 0.1) < 0.03, JSON.stringify(a.c));
  assert.ok(a.picks.filter((p) => p.channel === 'context').every((p) => ['gym_fitness', 'discipline'].includes(p.q.c)), 'context = tag map categories');
  assert.ok(a.picks.filter((p) => p.channel === 'gita').every((p) => p.q.id === 'g:2.47'), 'gita = verses in the tag\'s gita categories');
  eq(run({ tags: ['missed_gym'] }, 60, 3).picks.map((p) => p.q.id), run({ tags: ['missed_gym'] }, 60, 3).picks.map((p) => p.q.id), 'deterministic for a given rng');
  const n = run({ tags: ['normal'] }, 600);
  assert.equal(new Set(n.picks.filter((p) => p.channel === 'gita').map((p) => p.q.id)).size, 3, 'no matching verse → any verse');
  const g = run({ tags: ['missed_gym'], pool: api.buildQuotePool(pack, { mode: 'gita' }) });
  assert.ok(g.c.context === 0 && Math.abs(g.share('gita') - 2 / 3) < 0.04, 'empty context channel → its weight goes to the others ' + JSON.stringify(g.c));
  const gen = run({ tags: ['missed_gym'], pool: api.buildQuotePool(pack, { mode: 'general' }) });
  assert.ok(gen.c.gita === 0 && Math.abs(gen.share('context') - 7 / 8) < 0.03, 'no verses → context 70/80 ' + JSON.stringify(gen.c));
  const recent = pool.slice(0, 30).map((q) => q.id);
  assert.ok(run({ tags: ['missed_gym'], exclude: recent }, 400).picks.every((p) => !recent.includes(p.q.id)), 'the last 30 are skipped');
  const tiny = pool.slice(0, 3);
  const rng = api.mulberry32(1);
  for (let i = 0; i < 40; i++) assert.notEqual(api.selectWisdom({ pool: tiny, tags: [], tagMap: null, exclude: tiny.map((q) => q.id), rng }).q.id, tiny[2].id, 'tiny pool: only the last one is avoided');
  assert.ok(run({ tags: ['missed_gym'], limit: 40 }, 300).picks.filter((p) => p.channel === 'context').every((p) => p.q.t.length <= 40), 'short quotes preferred for small sizes');
  eq(run({ tags: ['missed_gym'], tagMap: null }, 300).c, { context: 0, gita: 0, random: 300 }, 'no tag map → uniform');
  eq(run({ tags: ['missed_gym'], engine: { contextual: false } }, 300).c, { context: 0, gita: 0, random: 300 }, 'contextual off → uniform');
  assert.equal(api.selectWisdom({ pool: [] }), null);
});

test('deep links, op ids, refresh hint, pairing string', () => {
  const u = api.buildRunUrl('Zero Life', { zl: 'done', a: 'sleep8', d: DATE, op: 'wabc123' });
  assert.equal(u, 'scriptable:///run/Zero%20Life?zl=done&a=sleep8&d=2026-12-15&op=wabc123');
  assert.equal(api.buildRunUrl('ZeroLife', {}), 'scriptable:///run/ZeroLife');
  const ops = new Set(Array.from({ length: 200 }, () => api.makeOpId(NOW)));
  assert.equal(ops.size, 200);
  for (const op of ops) { assert.match(op, /^w[0-9a-z]{8,}$/); assert.ok(op.length <= 20 && api.validOpId(op)); }
  const t = api.nextRefreshMs(NOW, { iso: DATE, min: 18 * 60 }, 18 * 60 + 30);
  assert.equal(t, NOW + 31 * 60000, 'refresh right after office end');
  assert.equal(api.nextRefreshMs(NOW, { iso: DATE, min: 14 * 60 }, 1110), NOW + 60 * 60000);
  assert.equal(api.nextRefreshMs(NOW, { iso: DATE, min: 23 * 60 + 40 }, 1110), NOW + 21 * 60000, 'just after midnight');
  const p = api.parsePairing('  ' + pairString() + '\n');
  eq(p, { ok: true, u: PAIR.u, k: PAIR.k, a: PAIR.a, c: 'ABCD-EFGH', t: 'widget' });
  eq(api.parsePairing(pairString(SC_PAIR)), { ok: true, u: PAIR.u, k: PAIR.k, a: PAIR.a, c: 'SHRT-CUT2', t: 'shortcuts' });
  assert.equal(api.parsePairing(pairString({ ...PAIR, t: 'widget' })).t, 'widget');
  assert.equal(api.parsePairing(pairString({ ...PAIR, t: 'admin' })).error, 'bad_kind');
  assert.equal(api.parsePairing('hello').error, 'not_found');
  assert.equal(api.parsePairing('ZLPAIR1:@@@').error, 'not_found');
  assert.equal(api.parsePairing(pairString({ ...PAIR, u: 'http://insecure.example' })).error, 'bad_url');
  assert.equal(api.parsePairing(pairString({ ...PAIR, c: 'ABCD-EFG1' })).error, 'bad_code');
  assert.equal(api.parsePairing('ZLPAIR1:' + b64url('not json')).error, 'bad_json');
  assert.equal(api.utf8Decode(api.b64urlToBytes(b64url('ॐ ₹ ✦'))), 'ॐ ₹ ✦');
});

test('Shortcuts: rupees → integer paise exactly; ≤ 2 decimals; float drift rounded; bad amounts refused', () => {
  eq([250, 99.5, 19.99, 0.01, '250', '₹1250.50', ' 49.9 ', 1e7].map(api.rupeesToPaise), [25000, 9950, 1999, 1, 25000, 125050, 4990, 1e9]);
  assert.equal(api.rupeesToPaise(0.1 + 0.2), 30, '0.30000000000000004 is drift, not a third decimal');
  assert.equal(api.rupeesToPaise(1.1 * 3), 330);
  for (let r = 1; r <= 20000; r++) {
    assert.equal(api.rupeesToPaise(r / 100), r, 'number ' + r / 100);
    assert.equal(api.rupeesToPaise((r / 100).toFixed(2)), r, 'text ' + (r / 100).toFixed(2));
  }
  for (const bad of [0, -5, 19.995, 1.005, 12.345, '1,250', '12.345', '1e3', '-1', '+1', 'abc', '', ' ', NaN, Infinity, null, undefined, {}, [], true, 1e7 + 0.01]) {
    assert.equal(api.rupeesToPaise(bad), null, 'refused: ' + String(bad));
  }
  eq([api.intParam(30, 1, 60), api.intParam('45', 1, 60), api.intParam(2.5, 1, 60), api.intParam(61, 1, 60), api.intParam('4x', 1, 60)], [30, 45, null, null, null]);
});

test('Shortcuts: parameter validation for every action, op for retries, dates; one clear line on refusal', () => {
  const P = (x) => api.parseShortcutParam(x, DATE);
  eq(P({ action: 'expense', amount: 250, category: 'cat_food' }),
    { ok: true, action: 'expense', fn: 'zerolife_shortcut_log', format: 'text', payload: { amount_minor: 25000, category_id: 'cat_food' }, op: null, date: null });
  eq(P({ action: 'Expense', amount: '99.50', payment_method: 'upi', merchant: '  Café  ' }).payload, { amount_minor: 9950, payment_method: 'upi', merchant: 'Café' });
  eq(P({ action: 'weight', kg: 79.45 }).payload, { kg: 79.45 });
  eq(P({ action: 'reading', pages: 12 }).payload, { pages: 12 });
  eq(P({ action: 'reading', page: 130 }).payload, { page: 130 });
  eq(P({ action: 'gym' }).payload, {});
  eq(P({ action: 'cyber', minutes: 45, topic: 'GRC' }).payload, { minutes: 45, topic: 'GRC' });
  eq(P({ action: 'growth', minutes: '30' }).payload, { minutes: 30 });
  eq(P({ action: 'water', ml: 500 }).payload, { ml: 500 });
  eq(P({ action: 'routine', activity_id: 'walk' }).payload, { activity_id: 'walk' });
  eq(P({ action: 'overview' }), { ok: true, action: 'overview', fn: 'zerolife_shortcut_overview', format: 'json' });
  eq(P('reminders'), { ok: true, action: 'reminders', fn: 'zerolife_shortcut_reminders', format: 'text' });
  eq(P('{"action":"overview","format":"text"}').format, 'text');
  eq(P({ action: 'gym', op: 'sc-2026-12-15-1' }).op, 'sc-2026-12-15-1');
  eq([P({ action: 'gym', date: 'yesterday' }).date, P({ action: 'gym', date: '2026-12-15' }).date, P({ action: 'gym', date: 'today' }).date], ['2026-12-14', '2026-12-15', null]);
  const bads = [null, 42, [], 'dance', {}, '{not json', { action: 'expense' }, { action: 'expense', amount: 12.345 }, { action: 'expense', amount: -5 },
    { action: 'expense', amount: '1,250' }, { action: 'expense', amount: 10, category: 'food & drink' }, { action: 'expense', amount: 10, payment_method: 'Card!' },
    { action: 'expense', amount: 10, merchant: 'x'.repeat(81) }, { action: 'weight', kg: 0 }, { action: 'weight', kg: 79.123 }, { action: 'reading' },
    { action: 'reading', pages: 3, page: 40 }, { action: 'reading', pages: 2.5 }, { action: 'cyber', minutes: 0 }, { action: 'cyber', minutes: 30, topic: 'a\nb' },
    { action: 'water', ml: 'lots' }, { action: 'routine' }, { action: 'routine', activity_id: 'bad id!' }, { action: 'gym', op: 'has space' }, { action: 'gym', date: 'tomorrow' }];
  for (const b of bads) {
    const r = P(b);
    assert.equal(r.ok, false, JSON.stringify(b));
    assert.match(r.message, /^Invalid input — [^\n]+\.$/, JSON.stringify(b));
  }
});

test('Shortcuts: neutral one-line results; reminders give no output when nothing is due', () => {
  for (const code of ['invalid_token', 'revoked', 'expired', 'wrong_scope', 'http_auth', 'rate_limited', 'invalid_payload', 'not_eligible', 'mystery']) {
    const t = api.shortcutErrorText(code, true);
    assert.ok(t && !t.includes('\n') && t.length < 120 && !/\d{3,}/.test(t), code + ': ' + t);
  }
  assert.match(api.shortcutErrorText('revoked', true), /revoked — pair again in Scriptable/);
  assert.match(api.shortcutErrorText('mystery', true), /^Not saved/);
  assert.equal(api.shortcutReminders({ ok: true, due: [] }, 'text'), null);
  eq(api.shortcutReminders({ ok: true, due: [] }, 'json'), { count: 0, due: [] });
  const due = [{ key: 'gym', title: 'Gym time', body: 'A short session still counts.' }, { key: 'read', title: 'Read\na page', body: '' }, 'junk'];
  assert.equal(api.shortcutReminders({ ok: true, due }, 'text'), 'Gym time: A short session still counts.\nRead a page');
  eq(api.shortcutReminders({ ok: true, due }, 'json').count, 2);
  eq(api.shortcutOverview({ ok: true, text: 'Routine 3/8', streak: 9 }, 'json'), { text: 'Routine 3/8', streak: 9 });
  eq(api.shortcutOverview({ ok: true, text: ' Routine\n3/8 ' }, 'text'), 'Routine 3/8');
});

test('sync status: fresh / stale / offline / re-pair / pending', () => {
  const base = { paired: true, now: NOW, tz: 'Asia/Kolkata', queueLen: 0 };
  eq(api.syncStatus({ ...base, fetchedAt: NOW - 5 * 60000, lastAttemptOk: true }), { kind: 'fresh', label: 'Synced 2:37 PM', color: api.T.gym, short: null });
  eq(api.syncStatus({ ...base, fetchedAt: NOW - 3.5 * 3600e3, lastAttemptOk: true }).label, 'Cached · 3h ago');
  eq(api.syncStatus({ ...base, fetchedAt: NOW - 3600e3, lastAttemptOk: false, lastError: 'network' }).label, 'Offline');
  eq(api.syncStatus({ ...base, fetchedAt: NOW - 5 * 3600e3, lastAttemptOk: false, lastError: 'network' }), { kind: 'stale', label: 'Offline · 5h ago', color: api.T.gold, short: '5h ago' });
  eq(api.syncStatus({ ...base, fetchedAt: NOW - 3600e3, lastAttemptOk: false, lastError: 'network' }).short, 'Offline');
  eq(api.syncStatus({ ...base, fetchedAt: NOW, authError: 'revoked' }).short, 'Re-pair');
  eq(api.syncStatus({ ...base, fetchedAt: NOW, queueLen: 2 }).short, '2 pending');
  eq(api.syncStatus({ ...base, fetchedAt: NOW, authError: 'revoked' }).kind, 'repair');
  eq(api.syncStatus({ ...base, fetchedAt: NOW, queueLen: 2 }).label, '2 pending sync');
  eq(api.syncStatus({ paired: false }).kind, 'unpaired');
});

test('op queue: prune stale ops, idempotent add, cancel queued tap on undo', () => {
  const q = [
    { kind: 'set', op: 'w1', a: 'walk', d: '2026-12-12', s: 'completed', at: NOW - 3 * 864e5 },
    { kind: 'set', op: 'w2', a: 'read', d: '2026-12-14', s: 'completed', at: NOW - 3600e3 },
    { kind: 'set', op: 'w3', a: 'gym', d: DATE, s: 'completed', at: NOW - 60e3 },
  ];
  const pr = api.pruneQueue(q, DATE, NOW);
  eq(pr.keep.map((x) => x.op), ['w2', 'w3']);
  eq(pr.dropped.map((x) => x.op), ['w1']);
  assert.equal(api.queueAdd(q, { op: 'w2' }).length, 3, 'same op id not queued twice');
  const c1 = api.cancelQueuedSet(pr.keep, 'w3');
  eq([c1.removed.op, c1.queue.map((x) => x.op)], ['w3', ['w2']]);
  assert.equal(api.cancelQueuedSet(pr.keep, 'zz').removed, null);
  assert.equal(api.cancelQueuedSet(pr.keep, null).removed, null);
  assert.equal(api.cancelQueuedSet([{ kind: 'undo', op: 'w3' }], 'w3').removed, null, 'only set ops are cancelled');
});

test('undo target: own tap first, then snapshot last_op, then the link, else omitted', () => {
  const snap = makeSnap({ walk: 'completed', read: 'completed' });
  snap.routine.last_op = { op_id: 'wPHONE2', activity_id: 'read', prev_status: 'pending', new_status: 'completed', at: 'x' };
  let taps = api.recordTap([], { op: 'wOWN1', d: DATE, a: 'walk', prev: 'pending', next: 'completed', at: NOW }, DATE);
  taps = api.recordTap(taps, { op: 'wOLD', d: '2026-12-10', a: 'gym', prev: 'pending', next: 'completed', at: NOW }, DATE); // too old → pruned on next record
  taps = api.recordTap(taps, { op: 'wOWN2', d: '2026-12-14', a: 'gym', prev: 'pending', next: 'completed', at: NOW }, DATE);
  eq(taps.map((t) => t.op), ['wOWN1', 'wOWN2']);
  eq(api.undoTarget(taps, snap, DATE, 'wLINK'), { op: 'wOWN1', a: 'walk', prev: 'pending', next: 'completed', src: 'own' }, "this device's newest tap for that date");
  eq(api.undoTarget(taps, snap, '2026-12-14', null).op, 'wOWN2');
  eq(api.undoTarget(api.forgetTap(taps, 'wOWN1'), snap, DATE, 'wLINK').op, 'wPHONE2', 'then the server last_op');
  eq(api.undoTarget([], { ...snap, date: '2026-12-16' }, DATE, 'wLINK').src, 'link', 'cache moved on → the op the widget showed');
  assert.equal(api.undoTarget([], null, DATE, ''), null);
  assert.equal(api.undoTarget([], null, DATE, 'bad id!'), null);
  // request body: target only when known
  eq(api.undoBody({ token: 'T' }, 'wU1', DATE, 'wOWN1'), { p_token: 'T', p_op_id: 'wU1', p_local_date: DATE, p_target_op_id: 'wOWN1' });
  eq(api.undoBody({ token: 'T' }, 'wU1', DATE, null), { p_token: 'T', p_op_id: 'wU1', p_local_date: DATE });
  assert.ok(api.validServerOpId('re:2026-12-15:walk') && !api.validServerOpId('x'.repeat(121)) && !api.validServerOpId(''));
  // optimistic targeted undo
  const u1 = api.applyUndo(snap, DATE, { op: 'wPHONE2' });
  eq([u1.routine.activities.find((a) => a.id === 'read').status, u1.routine.last_op], ['pending', null], 'target = last_op → revert + clear');
  const u2 = api.applyUndo(snap, DATE, { op: 'wOWN1', a: 'walk', prev: 'pending', next: 'completed' });
  eq([u2.routine.activities.find((a) => a.id === 'walk').status, u2.routine.last_op.op_id], ['pending', 'wPHONE2'], 'other target → last_op kept');
  const u3 = api.applyUndo(snap, DATE, { op: 'wLINK' });
  eq(u3.routine.activities.map((a) => a.status), snap.routine.activities.map((a) => a.status), 'unknown activity → no guess');
  eq(api.applyServerUndo(snap, DATE, 'walk', 'pending', 'wOWN1').routine.last_op.op_id, 'wPHONE2');
  assert.equal(api.applyServerUndo(snap, DATE, 'read', 'pending', 'wPHONE2').routine.last_op, null);
  assert.equal(api.unpairConfirmed({ ok: true }) && api.unpairConfirmed({ ok: false, error: 'revoked' }) && api.unpairConfirmed({ ok: false, error: 'invalid_token' }), true);
  assert.equal(api.unpairConfirmed({ ok: false, error: 'network', network: true }) || api.unpairConfirmed({ ok: false, error: 'rate_limited' }) || api.unpairConfirmed(null), false);
});

test('every app icon key maps to an allowed SF Symbol', () => {
  // Mirrors ACTIVITY_ICON_KEYS in src/ui/icons.tsx.
  const keys = ['moon', 'walk', 'book', 'mic', 'shield', 'dumbbell', 'compass', 'bed', 'heart', 'water', 'brain', 'pen', 'run', 'music', 'leaf', 'code', 'star',
    'coffee', 'sunrise', 'idea', 'feather', 'telescope', 'globe', 'briefcase', 'smile'];
  for (const k of keys) {
    assert.ok(api.ICONS[k], 'mapped: ' + k);
    assert.ok(KNOWN_SYMBOLS.has(api.iconFor(k)), 'allowed: ' + k);
  }
  assert.equal(api.iconFor('nope'), 'circle.fill');
});

test('ring geometry and colour maths', () => {
  const top = api.arcPoint(50, 50, 40, 0);
  assert.ok(Math.abs(top.x - 50) < 1e-9 && Math.abs(top.y - 10) < 1e-9, 'starts at 12 o\'clock');
  const q = api.arcPoint(50, 50, 40, 0.25);
  assert.ok(Math.abs(q.x - 90) < 1e-9 && Math.abs(q.y - 50) < 1e-9, 'clockwise (3 o\'clock at 25%)');
  const segs = api.ringSegments(0.5, 120);
  assert.equal(segs.length, 60);
  assert.equal(segs[0].t0, 0);
  assert.ok(Math.abs(segs[59].t1 - 0.5) < 1e-12);
  eq(api.ringSegments(0), []);
  assert.equal(api.mixHex('#000000', '#FFFFFF', 0.5), '#808080');
  assert.equal(api.mixHex('#BB9BE9', '#DCC08F', 0), '#BB9BE9');
  const g = api.dotGeometry(12, 120);
  assert.ok(g.w <= 120);
});

/* ── integration: full widget renders with mocks ── */

async function renderAll(label, snap, opts = {}) {
  const dev = createDevice();
  pairDevice(dev);
  const srv = server(snap);
  dev.net.handler = srv.handler;
  const out = [];
  for (const kind of ['checklist', 'overview']) {
    for (const fam of ['small', 'medium', 'large']) {
      const a = await load(dev, { now: opts.now || NOW, config: { runsInWidget: true, widgetFamily: fam }, args: { widgetParameter: kind } });
      dev.widgetsSet.length = 0;
      await a.main();
      const w = dev.widgetsSet[0];
      assert.ok(w, `${label}: ${kind}/${fam} rendered`);
      const lp = layoutProblems(w, fam);
      assert.deepEqual(lp.probs, [], `${label}: ${kind}/${fam} layout`);
      assert.ok(!allText(w).includes('Something went wrong'), `${label}: ${kind}/${fam} no error card: ${allText(w)}`);
      out.push({ kind, fam, w, h: lp.height, avail: lp.avail });
    }
  }
  return { dev, srv, out };
}
const layoutReport = [];

test('renders: active day — checklist + overview × small/medium/large', async () => {
  const r = await renderAll('active', makeSnap({ sleep8: 'completed', walk: 'skipped', read: 'not_applicable' }));
  for (const x of r.out) layoutReport.push(`${x.kind.padEnd(9)} ${x.fam.padEnd(6)} content ≈ ${x.h.toFixed(1)} / ${x.avail} pt`);
  const med = r.out.find((x) => x.kind === 'checklist' && x.fam === 'medium').w;
  const t = allText(med);
  assert.ok(t.includes('Grow') && t.includes('Cyber'), 'two next cards');
  assert.ok(t.includes('1/7'), 'c/e in ring');
  assert.ok(t.includes('TUE 15 DEC'), 'medium header: date (+ sync dot when fresh)');
  assert.ok(t.includes('Made with') && t.includes('by Het'));
  assert.ok(allText(r.out.find((x) => x.kind === 'checklist' && x.fam === 'large').w).includes('DAILY DISCIPLINE'));
  const cardUrls = urls(med).filter((u) => u.includes('zl=done'));
  assert.equal(cardUrls.length, 3, 'two cards + the free area, which completes the next activity');
  assert.ok(med.url.includes('zl=done') && med.url.includes('a=growth'), 'free-area tap completes the next activity');
  assert.ok(cardUrls[0].includes('a=growth') && cardUrls[0].includes('d=2026-12-15') && /op=w[0-9a-z]+/.test(cardUrls[0]));
  assert.ok(urls(med).some((u) => u.includes('zl=undo')) === false, 'no undo link without last_op');
  const small = r.out.find((x) => x.kind === 'checklist' && x.fam === 'small').w;
  assert.ok(small.url.includes('zl=done') && small.url.includes('a=growth'), 'small taps the next activity');
  const ov = r.out.find((x) => x.kind === 'overview' && x.fam === 'large').w;
  const ot = allText(ov);
  for (const s of ['79.4 kg', '₹8,450', '130/320', '18/22', '56%', 'Synced', 'Become 1% better every day']) assert.ok(ot.includes(s), 'overview large shows ' + s);
  assert.ok(urls(ov).some((u) => u.endsWith('zl=shuffle')));
  for (const x of r.out) for (const u of urls(x.w)) assert.ok(!u.includes('zlw_') && !u.includes(PAIR.k), 'no secrets in URLs');
  for (const s of r.dev.symbols) assert.ok(KNOWN_SYMBOLS.has(s), 'unexpected SF Symbol ' + s);
  assert.ok([...r.dev.fontsByName].filter((n) => !n.startsWith('system:')).every((n) => ['Georgia', 'Georgia-Italic', 'Georgia-Bold'].includes(n)));
  const heart = [];
  walk(med, (e) => { if (e._kind === 'image' && e.tintColor && e.tintColor.hex === 'FF4D6D') heart.push(e); });
  assert.equal(heart.length, 1, 'red heart');
});

test('renders: evening "later" cards, one-left placeholder, all-done, rest, vacation, hidden', async () => {
  const later = makeSnap({ sleep8: 'completed', walk: 'completed', read: 'completed', growth: 'completed', cyber: 'completed' });
  const r1 = await renderAll('later', later);
  const t1 = allText(r1.out.find((x) => x.kind === 'checklist' && x.fam === 'medium').w);
  assert.ok(t1.includes('After 6:30 PM') && t1.includes('LATER'));
  const allBut = Object.fromEntries(ROUTINE.slice(0, 7).map((x) => [x[0], 'completed']));
  const r2 = await renderAll('one-left', makeSnap(allBut), { now: Date.parse('2026-12-15T15:00:00Z') });
  assert.ok(allText(r2.out.find((x) => x.kind === 'checklist' && x.fam === 'medium').w).includes('Last one'));
  const done = makeSnap({ ...allBut, bedtime: 'completed' });
  done.routine.last_op = { op_id: 'wprev', activity_id: 'bedtime', prev_status: 'pending', new_status: 'completed', at: 'x' };
  const r3 = await renderAll('done', done);
  const med3 = r3.out.find((x) => x.kind === 'checklist' && x.fam === 'medium').w;
  assert.ok(allText(med3).includes('All done for today'));
  assert.ok(r3.dev.symbols.has('trophy.fill'));
  assert.ok(urls(med3).some((u) => u.includes('zl=undo') && u.includes('d=2026-12-15')), 'undo link when last_op exists');
  const r4 = await renderAll('rest', makeSnap(Object.fromEntries(ROUTINE.map((x) => [x[0], 'not_applicable']))));
  assert.ok(allText(r4.out.find((x) => x.kind === 'checklist' && x.fam === 'medium').w).includes('Rest day'));
  const vac = makeSnap();
  vac.routine.vacation = true;
  const r5 = await renderAll('vacation', vac);
  assert.ok(allText(r5.out.find((x) => x.kind === 'checklist' && x.fam === 'large').w).includes('On vacation'));
  const hid = makeSnap({}, { weight: { hidden: true, current_kg: null, start_kg: null, target_kg: null, mode: null }, expenses: { hidden: true, month_minor: null, budget_minor: null }, reading: null, gym: { month_count: 2, month_target: 0 } });
  const r6 = await renderAll('hidden', hid);
  const ot = allText(r6.out.find((x) => x.kind === 'overview' && x.fam === 'large').w);
  assert.ok(ot.includes('Hidden') && ot.includes('Add book') && ot.includes('2 days'));
  assert.ok(!ot.includes('kg') && !ot.includes('₹'), 'hidden values never rendered');
  const nb = makeSnap({}, { expenses: { hidden: false, month_minor: 845000, budget_minor: null }, weight: { hidden: false, current_kg: 79.4, start_kg: null, target_kg: null, mode: 'loss' } });
  const r7 = await renderAll('no-goals', nb);
  const t7 = allText(r7.out.find((x) => x.kind === 'overview' && x.fam === 'large').w);
  assert.ok(t7.includes('Set goal') && t7.includes('₹8,450') && t7.includes('This month'));
  const many = makeSnap();
  for (let i = 0; i < 4; i++) many.routine.activities.push({ id: 'c_' + i, name: 'Custom ' + i, short: 'Custom ' + i, sub: 'Extra', icon: 'star', block: 'anytime', kind: 'custom', status: 'pending', reason: null });
  await renderAll('12 activities', many);
});

/** Rough SF text width (pt) at scale 1: per-character em widths, +4 % for semibold. */
function emW(ch) {
  if (ch === ' ') return 0.28;
  if (ch === ' ') return 0.08;
  if ('.,:;\'!|'.includes(ch)) return 0.28;
  if (ch === '·') return 0.3;
  if (/[0-9₹]/.test(ch)) return 0.62;
  if (ch === '/') return 0.4;
  if (ch === '%') return 0.85;
  if (/[WM]/.test(ch)) return 0.9;
  if (ch === 'I') return 0.3;
  if (/[A-Z]/.test(ch)) return 0.68;
  if (/[mw]/.test(ch)) return 0.85;
  if (/[iljtfr]/.test(ch)) return 0.35;
  if (/[a-z]/.test(ch)) return 0.56;
  return 0.8;
}
const textW = (el) => [...el.text].reduce((s, ch) => s + emW(ch), 0) * el.font.size * 1.04;
const textsOf = (el) => { const out = []; walk(el, (e) => { if (e._kind === 'text') out.push(e); }); return out; };
const pick = (r, kind, fam) => r.out.find((x) => x.kind === kind && x.fam === fam).w;

test('UI floors: text ≥ 9 pt and values ≥ 10 pt in every family and state; all layouts fit', async () => {
  const variants = [
    ['active', makeSnap({ sleep8: 'completed', walk: 'skipped' })],
    ['later', makeSnap({ sleep8: 'completed', walk: 'completed', read: 'completed', growth: 'completed', cyber: 'completed' })],
    ['gita', makeSnap({}, { quotes: { mode: 'gita', categories: [], hidden: [] } })],
    ['over+hidden', makeSnap({}, {
      expenses: { hidden: false, month_minor: 2000000, budget_minor: 1500000, currency: 'INR' },
      weight: { hidden: true, current_kg: null, last_date: null, start_kg: null, target_kg: null, mode: null },
      reading: { title_hidden: true, title: null, author: null, current_page: 40, total_pages: 200 },
    })],
    ['done', makeSnap(Object.fromEntries(ROUTINE.map((x) => [x[0], 'completed'])))],
  ];
  const check = (label, w) => walk(w, (e) => {
    if (e._kind !== 'text' || e.text === '✦') return; // the wordmark's sparkle is a glyph, not text
    assert.ok(e.font.size >= 9, `${label}: "${e.text}" at ${e.font.size} pt`);
    if (e.font.name === 'system:semiboldRoundedSystemFont') assert.ok(e.font.size >= 10, `${label}: value "${e.text}" at ${e.font.size} pt`);
  });
  for (const [label, snap] of variants) {
    const r = await renderAll(label, snap); // renderAll also asserts every layout fits its family
    for (const x of r.out) check(`${label} ${x.kind}/${x.fam}`, x.w);
  }
  // setup, re-pair and error cards
  const dev = createDevice();
  for (const fam of ['small', 'medium', 'large']) {
    const a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: fam }, args: { widgetParameter: 'checklist' } });
    await a.main();
    check('setup ' + fam, dev.widgetsSet.at(-1));
    assert.deepEqual(layoutProblems(dev.widgetsSet.at(-1), fam).probs, []);
    const broken = a.buildWidget('checklist', fam, { paired: true, snap: makeSnap(), now: NOW, z: undefined, sync: { kind: 'fresh', label: '', color: '#AB93C4' }, scriptName: 'ZeroLife', meta: {} });
    check('error ' + fam, broken);
  }
});

test('medium overview metric row: same sizes for all four cells, short labels and values that fit unscaled', async () => {
  const r = await renderAll('row', makeSnap());
  const L = api.LAYOUT.overview.medium;
  const cells = [];
  walk(pick(r, 'overview', 'medium'), (e) => { if (e._kind === 'stack' && e.size && e.size.width === L.cellW && e.size.height === L.rowH) cells.push(e); });
  assert.equal(cells.length, 4);
  const lv = cells.map((c) => textsOf(c).slice(-2));
  eq(lv.map(([l, v]) => [l.text, v.text]), [['WEIGHT', '79.4kg'], ['SPENT', '₹8,450'], ['BOOK', 'p. 130'], ['GYM', '18/22']]);
  assert.equal(new Set(lv.map(([l]) => l.font.size)).size, 1, 'labels share one size');
  assert.equal(new Set(lv.map(([, v]) => v.font.size)).size, 1, 'values share one size');
  const colW = L.cellW - L.ring - L.cellPad;
  for (const t of lv.flat()) assert.ok(textW(t) <= colW, `"${t.text}" ≈ ${textW(t).toFixed(1)} pt > ${colW} pt column (would shrink)`);
  assert.equal(4 * L.cellW + 3 * L.cellGap, api.FAMILY.medium.w - L.pad[1] - L.pad[3], 'row fills the content width');
  // bigger amounts stay short
  eq([api.formatINRCompact(5600000), api.formatINRCompact(8450000), api.formatINRCompact(12345678)], ['₹56K', '₹84.5K', '₹1.23L']);
  // large keeps the full values
  const lt = allText(pick(r, 'overview', 'large'));
  assert.ok(lt.includes('130/320') && lt.includes('READING') && lt.includes('79.4 kg'));
});

test('tap targets: Undo is the whole 92 × 16 footer block; medium shuffle is a 14 pt row with a pill', async () => {
  const snap = makeSnap({ walk: 'completed' });
  snap.routine.last_op = { op_id: 'wprev1', activity_id: 'walk', prev_status: 'pending', new_status: 'completed', at: 'x' };
  const r = await renderAll('targets', snap);
  const undo = [];
  walk(pick(r, 'checklist', 'medium'), (e) => { if (e._kind === 'stack' && e.url && e.url.includes('zl=undo')) undo.push(e); });
  assert.equal(undo.length, 1, 'one undo target');
  eq([undo[0].size.width, undo[0].size.height], [92, 16]);
  assert.ok(textsOf(undo[0]).some((t) => t.text === 'Undo'));
  const shuffle = [];
  walk(pick(r, 'overview', 'medium'), (e) => { if (e._kind === 'stack' && e.url && e.url.endsWith('zl=shuffle')) shuffle.push(e); });
  assert.equal(shuffle.length, 1);
  assert.equal(shuffle[0].size.height, 14);
  assert.ok(textsOf(shuffle[0]).some((t) => t.text === 'Shuffle' && t.font.size >= 9), 'Shuffle pill');
});

test('layout details: large quote anchored under the header, at most one ✦, multicolour activity icons (V2 §G)', async () => {
  const r = await renderAll('details', makeSnap({ sleep8: 'completed' }));
  const kids = pick(r, 'overview', 'large')._children;
  assert.ok(kids[1]._kind === 'spacer' && kids[1].length === api.LAYOUT.overview.large.gap1, 'fixed gap after the header');
  assert.ok(kids[2]._kind === 'stack' && kids[2].url && kids[2].url.endsWith('zl=shuffle'), 'category row straight after it (no floating spacer)');
  for (const x of r.out) {
    let n = 0;
    walk(x.w, (e) => { if (e._kind === 'text' && e.text.includes('✦')) n++; });
    // The quote-first medium Overview has no header row, so no wordmark; everything else shows it once.
    assert.equal(n, x.kind === 'overview' && x.fam === 'medium' ? 0 : 1, `${x.kind}/${x.fam}: only the wordmark's ✦`);
  }
  eq(api.ACTIVITY_COLORS, { sleep: '#A8A5FF', walk: '#C5EC95', read: '#F8CF85', growth: '#F3A2D7', cyber: '#83C8FF', gym: '#82E3B1', explore: '#91DFE6', bedtime: '#C5A4FF' });
  assert.equal(api.activityColor('custom'), '#CBADFF');
  const want = { walk: 'C5EC95', read: 'F8CF85' };
  for (const fam of ['small', 'medium', 'large']) {
    const d = { small: api.LAYOUT.checklist.small.nextIcon, medium: api.LAYOUT.checklist.medium.icon, large: api.LAYOUT.checklist.large.icon }[fam];
    const bubbles = [];
    walk(pick(r, 'checklist', fam), (e) => { if (e._kind === 'stack' && e.size && e.size.width === d && e.size.height === d) bubbles.push(e); });
    assert.equal(bubbles.length, fam === 'small' ? 1 : 2, fam);
    bubbles.forEach((b, i) => {
      const img = b._children.find((c) => c._kind === 'image');
      const hex = Object.values(want)[i];
      eq([b.backgroundColor.hex, img.tintColor.hex, b.backgroundColor.alpha < 0.3], [hex, hex, true], fam + ': icon in its activity colour on a soft tint');
    });
  }
});

test('small overview: reduced view with date or sync state, Gita reference + Paraphrase, and the credit', async () => {
  const r = await renderAll('small', makeSnap());
  const t = allText(pick(r, 'overview', 'small'));
  assert.ok(t.includes('15 DEC') && t.includes('Made with') && t.includes('by Het'), t);
  const g = await renderAll('small-gita', makeSnap({}, { quotes: { mode: 'gita', categories: [], hidden: [] } }));
  const gt = allText(pick(g, 'overview', 'small'));
  assert.ok(gt.includes('GITA') && /CH \d+ · V \d+/.test(gt) && gt.includes('PARAPHRASE') && gt.includes('by Het'), gt);
  // stale: the header shows the sync colour + a short age instead of the date
  const dev = createDevice();
  pairDevice(dev);
  dev.net.handler = server(makeSnap()).handler;
  let a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'small' }, args: { widgetParameter: 'overview' } });
  await a.main();
  dev.net.handler = () => 'offline';
  a = await load(dev, { now: NOW + 4 * 3600e3, config: { runsInWidget: true, widgetFamily: 'small' }, args: { widgetParameter: 'overview' } });
  await a.main();
  const st = allText(dev.widgetsSet.at(-1));
  assert.ok(st.includes('4H AGO') && !st.includes('15 DEC'), st);
  a = await load(dev, { now: NOW + 4 * 3600e3, config: { runsInWidget: true, widgetFamily: 'small' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  assert.ok(allText(dev.widgetsSet.at(-1)).includes('4H AGO'), 'small checklist too');
});

test('small Checklist: the whole tile completes the next activity directly; legacy s=1 links still ask first', async () => {
  const dev = createDevice();
  pairDevice(dev);
  const srv = server(makeSnap());
  dev.net.handler = srv.handler;
  let a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'small' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  const direct = qpOf(dev.widgetsSet.at(-1).url);
  eq([direct.zl, direct.a, direct.s, direct.k], ['done', 'sleep8', undefined, dev.keychain.get(LINK_KEY)], 'small link completes directly and carries the link key');
  const qp = { ...direct, s: '1' }; // a link drawn by an older version
  a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  assert.ok(urls(dev.widgetsSet.at(-1)).filter((u) => u.includes('zl=done')).every((u) => !qpOf(u).s), 'medium cards complete directly');
  // Cancel
  const nNet = dev.net.log.length, meta0 = JSON.stringify(readFile(dev, 'meta.json')), snap0 = JSON.stringify(readFile(dev, 'snapshot.json'));
  dev.alertAnswers = [-1];
  a = await load(dev, { now: NOW + 60000, config: { runsInApp: true }, args: { queryParameters: qp } });
  await a.main();
  const ask = dev.alerts.at(-1);
  eq([ask.title, ask.message, ask.actions], ['Mark Sleep 8h done?', 'Tuesday, 15 December', ['Done', 'xCancel']]);
  eq([dev.net.log.length, dev.presented.length], [nNet, 0], 'Cancel: no request, no preview');
  eq([JSON.stringify(readFile(dev, 'meta.json')), JSON.stringify(readFile(dev, 'snapshot.json'))], [meta0, snap0], 'nothing marked locally');
  assert.equal(srv.snap.routine.activities[0].status, 'pending');
  // Done
  dev.alertAnswers = [0];
  a = await load(dev, { now: NOW + 70000, config: { runsInApp: true }, args: { queryParameters: qp } });
  await a.main();
  eq(srv.bodies.at(-1), { fn: 'zerolife_widget_set_status', body: { p_token: TOKEN, p_op_id: qp.op, p_local_date: DATE, p_activity_id: 'sleep8', p_status: 'completed' } });
  assert.equal(srv.snap.routine.activities[0].status, 'completed');
  assert.equal(dev.presented.at(-1).fn, 'presentMedium');
  // the same tile again before iOS redraws: nothing to confirm, nothing sent
  const nAlerts = dev.alerts.length, n2 = dev.net.log.length;
  a = await load(dev, { now: NOW + 80000, config: { runsInApp: true }, args: { queryParameters: qp } });
  await a.main();
  eq([dev.alerts.length, dev.net.log.length], [nAlerts, n2]);
  // s=1 does not get past the link-key check on its own
  a = await load(dev, { now: NOW + 90000, config: { runsInApp: true }, args: { queryParameters: { ...qp, k: undefined, op: 'wforged1' } } });
  await a.main();
  eq([dev.alerts.at(-1).message, dev.net.log.length], ["This link didn't come from your ZeroLife widget.", n2]);
});

test('unpaired: setup state, no network', async () => {
  const dev = createDevice();
  for (const fam of ['small', 'medium', 'large']) {
    const a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: fam }, args: { widgetParameter: 'overview' } });
    await a.main();
    const w = dev.widgetsSet.at(-1);
    assert.ok(allText(w).includes('Connect ZeroLife'));
    assert.ok(allText(w).includes('Open Scriptable and run ZeroLife'));
    assert.deepEqual(layoutProblems(w, fam).probs, []);
    assert.equal(w.url, 'scriptable:///run/ZeroLife');
  }
  assert.equal(dev.net.log.length, 0);
  assert.equal(dev.completed, 3);
});

test('network: one snapshot_v2 per refresh, token only in the body, 10-minute coalescing, own pick reported once', async () => {
  const dev = createDevice();
  pairDevice(dev);
  const srv = server(makeSnap());
  dev.net.handler = srv.handler;
  let a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  eq(srv.calls, [SNAP]);
  const req = dev.net.log[0];
  assert.equal(req.url, PAIR.u + '/rest/v1/rpc/' + SNAP);
  assert.equal(req.method, 'POST');
  eq(req.headers, { apikey: PAIR.k, Authorization: 'Bearer ' + PAIR.k, 'Content-Type': 'application/json', Accept: 'application/json' });
  assert.equal(req.timeout, 10);
  eq(JSON.parse(req.body), { p_token: TOKEN, p_shown_quote: null, p_shown_tags: null });
  assert.ok(!req.url.includes(TOKEN));
  // overview 5 minutes later: reuses the snapshot, downloads the quote pack once, picks (no current row yet)
  const t1 = NOW + 5 * 60000;
  a = await load(dev, { now: t1, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'overview' } });
  await a.main();
  eq(srv.calls, [SNAP, 'pack']);
  const shown = readFile(dev, 'quote_current.json');
  assert.ok(allText(dev.widgetsSet.at(-1)).includes(srv.pack.quotes.concat(srv.pack.gita).find((q) => q.id === shown.id).t));
  eq([shown.at, shown.src, shown.fresh], [t1, 'widget', true]);
  // 11 minutes later: new snapshot reports the pick (no tag map in this pack → no tags)
  srv.now = NOW + 16 * 60000;
  a = await load(dev, { now: NOW + 16 * 60000, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'overview' } });
  await a.main();
  eq(srv.calls, [SNAP, 'pack', SNAP]);
  eq([srv.lastShown, srv.lastTags], [shown.id, null]);
  eq(srv.current.id, shown.id, 'the server now has it as the current quote');
  // kept until nextAt = shown_at(first shown here) + (45 + fnv1a(id) % 76) min, then a new pick
  const nextAt = api.nextRotationAt(shown.id, t1, 45, 120);
  srv.now = nextAt - 60000;
  a = await load(dev, { now: nextAt - 60000, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'overview' } });
  await a.main();
  eq(readFile(dev, 'quote_current.json').id, shown.id, 'kept before nextAt');
  assert.equal(srv.bodies.filter((b) => b.body.p_shown_quote).length, 1, 'reported once, never again while it stays current');
  a = await load(dev, { now: nextAt, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'overview' } });
  await a.main();
  const next = readFile(dev, 'quote_current.json');
  assert.notEqual(next.id, shown.id, 'new pick at nextAt');
  assert.equal(readFile(dev, 'quote_state.json').recent.slice(-2).join(), [shown.id, next.id].join());
  assert.equal(srv.calls.filter((c) => c === 'pack').length, 1, 'pack cached for 7 days');
  const rad = dev.widgetsSet.at(-1).refreshAfterDate.getTime() - nextAt;
  assert.ok(rad > 0 && rad <= 60 * 60000);
  for (const l of dev.logs) assert.ok(!l.includes(TOKEN));
});

test('publishable (non-JWT) key rejected as Bearer → one retry with apikey only', async () => {
  const dev = createDevice();
  pairDevice(dev);
  const srv = server(makeSnap());
  dev.net.handler = (req) => (req.headers.Authorization ? { status: 401, body: { message: 'Invalid JWT' } } : srv.handler(req));
  const a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  assert.equal(dev.net.log.length, 2);
  assert.ok(dev.net.log[0].headers.Authorization && !dev.net.log[1].headers.Authorization);
  assert.equal(dev.net.log[1].headers.apikey, PAIR.k);
  assert.ok(allText(dev.widgetsSet.at(-1)).includes('TUE 15 DEC') && allText(dev.widgetsSet.at(-1)).includes('Sleep 8h'), 'snapshot loaded');
});

test('tap flow: zl=done advances the cache and previews; replaying the same op is a no-op', async () => {
  const dev = createDevice();
  pairDevice(dev);
  const srv = server(makeSnap());
  dev.net.handler = srv.handler;
  let a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  const link = urls(dev.widgetsSet.at(-1)).find((u) => u.includes('zl=done'));
  const qp = Object.fromEntries(new URL(link.replace('scriptable:///', 'https://x/')).searchParams);
  a = await load(dev, { now: NOW + 60000, config: { runsInApp: true }, args: { queryParameters: qp } });
  await a.main();
  const setCall = dev.net.log.at(-1);
  assert.ok(setCall.url.endsWith('/rpc/zerolife_widget_set_status'));
  eq(JSON.parse(setCall.body), { p_token: TOKEN, p_op_id: qp.op, p_local_date: DATE, p_activity_id: 'sleep8', p_status: 'completed' });
  assert.equal(dev.presented.at(-1).fn, 'presentMedium');
  const preview = allText(dev.presented.at(-1).widget);
  assert.ok(preview.includes('Walk') && preview.includes('Read') && !preview.includes('Sleep 8h'), 'preview shows the advanced cards: ' + preview);
  assert.ok(urls(dev.presented.at(-1).widget).some((u) => u.includes('zl=undo')), 'undo available after a tap');
  const calls = dev.net.log.length;
  a = await load(dev, { now: NOW + 70000, config: { runsInApp: true }, args: { queryParameters: qp } });
  await a.main();
  assert.equal(dev.net.log.length, calls, 'same op from the same render → no second request');
  // undo
  const undo = urls(dev.presented.at(-1).widget).find((u) => u.includes('zl=undo'));
  const uq = Object.fromEntries(new URL(undo.replace('scriptable:///', 'https://x/')).searchParams);
  a = await load(dev, { now: NOW + 80000, config: { runsInApp: true }, args: { queryParameters: uq } });
  await a.main();
  assert.equal(uq.t, qp.op, 'the Undo link names the tap it was drawn for');
  assert.ok(dev.net.log.at(-1).url.endsWith('/rpc/zerolife_widget_undo'));
  eq(JSON.parse(dev.net.log.at(-1).body), { p_token: TOKEN, p_op_id: uq.op, p_local_date: DATE, p_target_op_id: qp.op });
  assert.ok(allText(dev.presented.at(-1).widget).includes('Sleep 8h'), 'undo restores the card');
  assert.equal(srv.snap.routine.activities[0].status, 'pending');
  eq(readFile(dev, 'meta.json').taps, [], 'undone tap forgotten');
});

test('targeted undo: reverts this device\'s tap even after another device tapped later', async () => {
  const dev = createDevice();
  pairDevice(dev);
  const srv = server(makeSnap());
  dev.net.handler = srv.handler;
  let a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  const qp = qpOf(urls(dev.widgetsSet.at(-1)).find((u) => u.includes('zl=done')));
  a = await load(dev, { now: NOW + 60000, config: { runsInApp: true }, args: { queryParameters: qp } });
  await a.main();
  srv.foreignTap('wIPAD1', 'walk'); // the user's other widget device taps afterwards
  a = await load(dev, { now: NOW + 20 * 60000, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  const uq = qpOf(urls(dev.widgetsSet.at(-1)).find((u) => u.includes('zl=undo')));
  assert.equal(uq.t, 'wIPAD1', 'the widget shows the server last_op');
  a = await load(dev, { now: NOW + 21 * 60000, config: { runsInApp: true }, args: { queryParameters: uq } });
  await a.main();
  eq(srv.bodies.find((b) => b.body.p_op_id === uq.op).body.p_target_op_id, qp.op, "undo names this iPhone's tap, not the server's latest");
  eq(srv.snap.routine.activities.slice(0, 2).map((x) => x.status), ['pending', 'completed']);
  // nothing left of this device → next undo falls back to the server last_op
  a = await load(dev, { now: NOW + 22 * 60000, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  const uq2 = qpOf(urls(dev.widgetsSet.at(-1)).find((u) => u.includes('zl=undo')));
  a = await load(dev, { now: NOW + 23 * 60000, config: { runsInApp: true }, args: { queryParameters: uq2 } });
  await a.main();
  eq(srv.bodies.find((b) => b.body.p_op_id === uq2.op).body.p_target_op_id, 'wIPAD1');
  // undo again from a stale render → nothing_to_undo is handled gently
  const uq3 = { ...uq2, op: 'wstale1' };
  const alertsBefore = dev.alerts.length;
  a = await load(dev, { now: NOW + 24 * 60000, config: { runsInApp: true }, args: { queryParameters: uq3 } });
  await a.main();
  eq(srv.bodies.find((b) => b.body.p_op_id === 'wstale1').body.p_target_op_id, 'wIPAD1');
  const msg = dev.alerts.slice(alertsBefore).map((x) => x.message).join(' ');
  assert.ok(msg.includes('Nothing to undo') && !/went wrong/i.test(msg), msg);
  assert.ok(!(readFile(dev, 'meta.json').notice), 'no error notice');
  assert.equal(dev.presented.at(-1).fn, 'presentMedium');
  // old render without t and nothing known → target omitted
  dev.files.delete('/var/mobile/Library/zerolife/snapshot.json');
  a = await load(dev, { now: NOW + 25 * 60000, config: { runsInApp: true }, args: { queryParameters: signed(dev, { zl: 'undo', d: DATE, op: 'wnotarget' }) } });
  await a.main();
  assert.ok(!('p_target_op_id' in srv.bodies.find((b) => b.body.p_op_id === 'wnotarget').body));
});

test('offline tap + undo once back online: the tap is flushed first, then the undo names it', async () => {
  const dev = createDevice();
  pairDevice(dev);
  const srv = server(makeSnap());
  dev.net.handler = srv.handler;
  let a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  dev.net.handler = () => 'offline';
  a = await load(dev, { now: NOW + 60000, config: { runsInApp: true }, args: { queryParameters: signed(dev, { zl: 'done', a: 'walk', d: DATE, op: 'wofftap1' }) } });
  await a.main();
  srv.foreignTap('wIPAD9', 'read'); // meanwhile another device taps: the server's "latest" is now that one
  dev.net.handler = srv.handler;
  const n = srv.calls.length;
  a = await load(dev, { now: NOW + 120000, config: { runsInApp: true }, args: { queryParameters: signed(dev, { zl: 'undo', d: DATE, op: 'wundo1', t: 'wIPAD9' }) } });
  await a.main();
  eq(srv.calls.slice(n, n + 2), ['zerolife_widget_set_status', 'zerolife_widget_undo']);
  eq(srv.bodies.find((b) => b.body.p_op_id === 'wundo1').body.p_target_op_id, 'wofftap1');
  eq(srv.snap.routine.activities.slice(1, 3).map((x) => x.status), ['pending', 'completed'], 'walk reverted, the other device\'s read kept');
  eq(readFile(dev, 'queue.json'), []);
});

test('offline tap + offline undo: the queued tap is dropped and a targeted undo is queued', async () => {
  for (const reached of [false, true]) {
    const dev = createDevice();
    pairDevice(dev);
    const srv = server(makeSnap());
    dev.net.handler = srv.handler;
    let a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
    await a.main();
    // reached=true: the server applied the tap but the response was lost
    dev.net.handler = reached ? (req) => { srv.handler(req); return 'offline'; } : () => 'offline';
    a = await load(dev, { now: NOW + 60000, config: { runsInApp: true }, args: { queryParameters: signed(dev, { zl: 'done', a: 'walk', d: DATE, op: 'wofftap2' }) } });
    await a.main();
    eq(srv.snap.routine.activities[1].status, reached ? 'completed' : 'pending');
    dev.net.handler = () => 'offline';
    a = await load(dev, { now: NOW + 90000, config: { runsInApp: true }, args: { queryParameters: signed(dev, { zl: 'undo', d: DATE, op: 'wundo2' }) } });
    await a.main();
    assert.ok(dev.alerts.at(-1).message.includes('Saved offline'));
    const q = readFile(dev, 'queue.json');
    eq(q.map((x) => [x.kind, x.op, x.tgt && x.tgt.op]), [['undo', 'wundo2', 'wofftap2']], 'tap dropped, undo names it');
    assert.ok(allText(dev.presented.at(-1).widget).includes('Walk'), 'walk card back (optimistic)');
    srv.foreignTap('wIPAD3', 'read');
    dev.net.handler = srv.handler;
    a = await load(dev, { now: NOW + 30 * 60000, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
    await a.main();
    const undoReq = srv.bodies.find((b) => b.body.p_op_id === 'wundo2').body;
    eq(undoReq.p_target_op_id, 'wofftap2');
    eq(srv.snap.routine.activities.slice(1, 3).map((x) => x.status), ['pending', 'completed'], 'never reverts the other tap');
    eq(readFile(dev, 'queue.json'), []);
    assert.ok(!(readFile(dev, 'meta.json').notice), 'nothing_to_undo from a queued undo is not an error');
    assert.equal(srv.bodies.filter((b) => b.fn === 'zerolife_widget_set_status' && b.body.p_op_id === 'wofftap2').length, reached ? 1 : 0, 'dropped tap never replayed');
  }
});

test('offline tap is queued, shown optimistically, flushed before the next snapshot', async () => {
  const dev = createDevice();
  pairDevice(dev);
  const srv = server(makeSnap());
  dev.net.handler = srv.handler;
  let a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  dev.net.handler = () => 'offline';
  a = await load(dev, { now: NOW + 60000, config: { runsInApp: true }, args: { queryParameters: signed(dev, { zl: 'done', a: 'sleep8', d: DATE, op: 'woffline1' }) } });
  await a.main();
  assert.ok(dev.alerts.at(-1).message.includes('Saved offline'));
  const q = JSON.parse(dev.files.get('/var/mobile/Library/zerolife/queue.json').text);
  eq(q.map((x) => [x.op, x.a, x.s, x.d]), [['woffline1', 'sleep8', 'completed', DATE]]);
  assert.ok(!allText(dev.presented.at(-1).widget).includes('Sleep 8h'), 'optimistic');
  // widget refresh while still offline → cached view + pending indicator
  a = await load(dev, { now: NOW + 120000, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  const t = allText(dev.widgetsSet.at(-1));
  assert.ok(t.includes('1 PENDING') && t.includes('Walk'), t);
  // back online → flush first, then snapshot
  dev.net.handler = srv.handler;
  srv.calls.length = 0;
  a = await load(dev, { now: NOW + 180000, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  eq(srv.calls, ['zerolife_widget_set_status', SNAP]);
  eq(JSON.parse(dev.files.get('/var/mobile/Library/zerolife/queue.json').text), []);
  const t2 = allText(dev.widgetsSet.at(-1));
  assert.ok(t2.includes('TUE 15 DEC') && !t2.includes('PENDING'), t2);
});

test('stale offline ops (> 2 days) are dropped with a visible note', async () => {
  const dev = createDevice();
  pairDevice(dev);
  const srv = server(makeSnap());
  dev.net.handler = srv.handler;
  dev.files.set('/var/mobile/Library/zerolife', { dir: true });
  dev.files.set('/var/mobile/Library/zerolife/queue.json', { text: JSON.stringify([{ kind: 'set', op: 'wold', a: 'walk', d: '2026-12-11', s: 'completed', at: NOW - 4 * 864e5 }]) });
  const a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  eq(srv.calls, [SNAP], 'stale op never replayed');
  assert.ok(allText(dev.widgetsSet.at(-1)).includes('1 OFFLINE TAP EXPIRED'));
});

test('dead token (revoked / invalid_token / expired) → account cache wiped, only "Re-pair needed" shown', async () => {
  const quotes = { mode: 'custom', categories: [], hidden: [], custom: [{ id: 'c_secret', t: 'My private mantra.', c: 'custom' }] };
  for (const code of ['revoked', 'invalid_token', 'expired']) {
    const dev = createDevice();
    pairDevice(dev);
    const srv = server(makeSnap({ sleep8: 'completed' }, { quotes }));
    dev.net.handler = srv.handler;
    let a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'large' }, args: { widgetParameter: 'overview' } });
    await a.main();
    const before = allText(dev.widgetsSet.at(-1));
    assert.ok(before.includes('₹') && before.includes('My private mantra.'), 'data visible while paired');
    a = await load(dev, { now: NOW + 1000, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
    await a.main();
    a = await load(dev, { now: NOW + 2000, config: { runsInApp: true }, args: { queryParameters: qpOf(urls(dev.widgetsSet.at(-1)).find((u) => u.includes('zl=done'))) } });
    await a.main();
    assert.ok(readFile(dev, 'meta.json').taps.length === 1 && readFile(dev, 'snapshot.json'));
    dev.net.handler = server(makeSnap(), { error: code }).handler;
    a = await load(dev, { now: NOW + 20 * 60000, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
    await a.main();
    const t = allText(dev.widgetsSet.at(-1));
    assert.ok(t.includes('RE-PAIR NEEDED') && !t.includes('/8'), code + ': ' + t);
    for (const f of ['snapshot.json', 'quote_current.json', 'quote_state.json', 'quote_bag.json']) assert.equal(readFile(dev, f), null, code + ': ' + f + ' wiped');
    assert.ok(![...dev.files.keys()].some((k) => /\/zerolife\/img\/(ring|dots)_/.test(k)), code + ': rendered rings / day dots wiped (only data-free backgrounds are redrawn)');
    eq(readFile(dev, 'queue.json'), []);
    const meta = readFile(dev, 'meta.json');
    assert.ok(!meta.taps && !meta.undos && !meta.recentOps && meta.authError === code, code + ': ' + JSON.stringify(meta));
    a = await load(dev, { now: NOW + 21 * 60000, config: { runsInWidget: true, widgetFamily: 'large' }, args: { widgetParameter: 'overview' } });
    await a.main();
    const t2 = allText(dev.widgetsSet.at(-1));
    assert.ok(t2.includes('Re-pair needed') && !t2.includes('₹') && !t2.includes('79.4') && !t2.includes('mantra'), code + ': ' + t2);
    assert.equal(dev.keychain.get('zerolife.v1.deviceToken'), TOKEN, 'Keychain kept so the widget can say Re-pair needed');
  }
  // dead token discovered by a tap: same wipe, the preview shows no data
  const dev = createDevice();
  pairDevice(dev);
  dev.net.handler = server(makeSnap()).handler;
  let a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  const qp = qpOf(urls(dev.widgetsSet.at(-1)).find((u) => u.includes('zl=done')));
  const deadSrv = server(makeSnap(), { error: 'revoked' });
  dev.net.handler = deadSrv.handler;
  a = await load(dev, { now: NOW + 60000, config: { runsInApp: true }, args: { queryParameters: qp } });
  await a.main();
  eq(deadSrv.calls, ['zerolife_widget_set_status'], 'no extra snapshot call with a dead token');
  assert.equal(readFile(dev, 'snapshot.json'), null);
  const pv = allText(dev.presented.at(-1).widget);
  assert.ok(pv.includes('Re-pair needed') && !pv.includes('/8'), pv);
  // a rejected app key (http_auth) is not a dead token: cache stays visible, flagged
  const dev3 = createDevice();
  pairDevice(dev3);
  dev3.net.handler = server(makeSnap({ sleep8: 'completed' })).handler;
  a = await load(dev3, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  dev3.net.handler = () => ({ status: 401, body: { message: 'Invalid API key' } });
  a = await load(dev3, { now: NOW + 20 * 60000, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  const t3 = allText(dev3.widgetsSet.at(-1));
  assert.ok(t3.includes('RE-PAIR') && t3.includes('1/8'), t3);
  // offline for 5 h → gold "Offline · 5h ago"
  const dev2 = createDevice();
  pairDevice(dev2);
  dev2.net.handler = server(makeSnap()).handler;
  a = await load(dev2, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'overview' } });
  await a.main();
  dev2.net.handler = () => 'offline';
  a = await load(dev2, { now: NOW + 5 * 3600e3, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'overview' } });
  await a.main();
  assert.ok(allText(dev2.widgetsSet.at(-1)).includes('Offline · 5h ago'));
});

test('pairing from the clipboard stores Keychain values and never logs the token; unpair clears', async () => {
  const dev = createDevice();
  const srv = server(makeSnap());
  dev.net.handler = srv.handler;
  dev.pasteboard = 'Here is your code: ' + pairString();
  dev.alertAnswers = [0 /* menu: Pair device */, 0 /* Pair from clipboard */, 0 /* Paired ✓ OK */];
  let a = await load(dev, { now: NOW, config: { runsInApp: true }, args: { queryParameters: {} } });
  await a.main();
  const pairReq = dev.net.log.find((r) => r.url.endsWith('/rpc/zerolife_pair_device'));
  eq(JSON.parse(pairReq.body), { p_code: 'ABCD-EFGH', p_device_name: 'iPhone · Scriptable' });
  assert.equal(pairReq.headers.apikey, PAIR.k);
  assert.equal(dev.keychain.get('zerolife.v1.deviceToken'), TOKEN);
  assert.equal(dev.keychain.get('zerolife.v1.supabaseUrl'), PAIR.u);
  assert.equal(dev.keychain.get('zerolife.v1.appUrl'), PAIR.a);
  assert.ok(dev.alerts.some((x) => (x.title || '').startsWith('Paired')));
  assert.equal(dev.presented.at(-1).fn, 'presentMedium');
  assert.match(dev.keychain.get(LINK_KEY), /^[0-9a-f]{64}$/, 'link key created at pairing');
  assert.equal(dev.pasteboard, '', 'pairing string cleared from the clipboard');
  for (const al of dev.alerts) assert.ok(!(al.message || '').includes(TOKEN));
  for (const l of dev.logs) assert.ok(!l.includes(TOKEN));
  // bad code typed manually
  const dev2 = createDevice();
  dev2.net.handler = srv.handler;
  dev2.textField = pairString({ ...PAIR, c: 'ZZZZ-ZZZZ' });
  dev2.alertAnswers = [0, 0, 0];
  a = await load(dev2, { now: NOW, config: { runsInApp: true }, args: { queryParameters: {} } });
  await a.main();
  assert.ok(dev2.alerts.some((x) => x.title === 'Pairing failed' && x.message.includes('invalid')));
  assert.equal(dev2.keychain.size, 0);
  // unpair: menu index of "Unpair" for a paired device = 8 (after "Pair Shortcuts" and "About")
  dev.alertAnswers = [8, 0, 0];
  a = await load(dev, { now: NOW, config: { runsInApp: true }, args: { queryParameters: {} } });
  await a.main();
  assert.ok(dev.alerts.some((x) => x.actions.includes('!Unpair')));
  const un = dev.net.log.at(-1);
  assert.ok(un.url.endsWith('/rpc/zerolife_widget_unpair') && !un.url.includes(TOKEN));
  eq(JSON.parse(un.body), { p_token: TOKEN });
  assert.ok(srv.revoked.has(TOKEN), 'device revoked on the server');
  assert.equal(dev.alerts.at(-1).title, 'Unpaired');
  assert.equal(dev.keychain.size, 0);
  assert.ok(![...dev.files.keys()].some((k) => k.startsWith('/var/mobile/Library/zerolife/')), 'caches removed');
  for (const al of dev.alerts) assert.ok(!(al.message || '').includes(TOKEN));
});

test('unpair: offline / already revoked / not confirmed → always forgets locally, explains what is left', async () => {
  const cases = [
    { name: 'offline', handler: () => () => 'offline', title: 'Unpaired on this iPhone', revokeHint: true },
    { name: 'revoked', handler: () => server(makeSnap(), { error: 'revoked' }).handler, title: 'Unpaired', revokeHint: false },
    { name: 'invalid_token', handler: () => server(makeSnap(), { error: 'invalid_token' }).handler, title: 'Unpaired', revokeHint: false },
    { name: 'rate_limited', handler: () => server(makeSnap(), { error: 'rate_limited' }).handler, title: 'Unpaired on this iPhone', revokeHint: true },
    { name: 'cancel', handler: () => server(makeSnap()).handler, cancel: true },
  ];
  for (const c of cases) {
    const dev = createDevice();
    pairDevice(dev);
    dev.net.handler = server(makeSnap()).handler;
    let a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
    await a.main();
    dev.net.handler = c.handler();
    dev.net.log.length = 0;
    dev.alertAnswers = c.cancel ? [8, -1] : [8, 0, 0];
    a = await load(dev, { now: NOW + 60000, config: { runsInApp: true }, args: { queryParameters: {} } });
    await a.main();
    if (c.cancel) {
      assert.equal(dev.net.log.length, 0, 'cancel → no request');
      assert.equal(dev.keychain.size, 5, 'cancel → still paired (4 pairing values + link key)');
      continue;
    }
    eq(dev.net.log.map((r) => r.url.split('/').at(-1)), ['zerolife_widget_unpair'], c.name);
    assert.equal(dev.keychain.size, 0, c.name + ': keychain cleared');
    assert.ok(![...dev.files.keys()].some((k) => k.startsWith('/var/mobile/Library/zerolife/')), c.name + ': caches removed');
    const last = dev.alerts.at(-1);
    assert.equal(last.title, c.title, c.name);
    assert.equal(last.message.includes('Settings → Widgets'), c.revokeHint, c.name + ': ' + last.message);
    if (c.revokeHint) assert.ok(last.message.includes('“iPhone 15”'), 'names the device to revoke');
  }
});

test('re-pairing retires the previous device token', async () => {
  const dev = createDevice();
  pairDevice(dev);
  const TOKEN2 = 'zlw_' + 'ef'.repeat(32);
  const srv = server(makeSnap(), { pairToken: TOKEN2 });
  dev.net.handler = srv.handler;
  const oldKey = 'ab'.repeat(32);
  dev.keychain.set(LINK_KEY, oldKey);
  dev.pasteboard = pairString();
  dev.alertAnswers = [0 /* Re-pair device */, 0 /* Pair from clipboard */, 0 /* OK */];
  const a = await load(dev, { now: NOW, config: { runsInApp: true }, args: { queryParameters: {} } });
  await a.main();
  eq(srv.calls.slice(0, 3), ['zerolife_pair_device', 'zerolife_widget_unpair', SNAP]);
  eq(srv.bodies[1].body, { p_token: TOKEN });
  assert.ok(srv.revoked.has(TOKEN) && !srv.revoked.has(TOKEN2));
  assert.equal(dev.keychain.get('zerolife.v1.deviceToken'), TOKEN2);
  assert.ok(dev.keychain.get(LINK_KEY) !== oldKey && /^[0-9a-f]{64}$/.test(dev.keychain.get(LINK_KEY)), 'new pairing → new link key');
  const n = dev.net.log.length;
  const b = await load(dev, { now: NOW + 1000, config: { runsInApp: true }, args: { queryParameters: { zl: 'done', a: 'gym', d: DATE, op: 'wold123', k: oldKey } } });
  await b.main();
  assert.equal(dev.net.log.length, n, 'links drawn before re-pairing are refused');
  for (const al of dev.alerts) assert.ok(!(al.message || '').includes(TOKEN) && !(al.message || '').includes(TOKEN2));
  for (const l of dev.logs) assert.ok(!l.includes(TOKEN) && !l.includes(TOKEN2));
});

test('previews from the menu: overview medium + large, shuffle advances', async () => {
  const dev = createDevice();
  pairDevice(dev);
  const srv = server(makeSnap());
  dev.net.handler = srv.handler;
  dev.alertAnswers = [4]; // Preview Overview · Large
  let a = await load(dev, { now: NOW, config: { runsInApp: true }, args: { queryParameters: {} } });
  await a.main();
  assert.equal(dev.presented.at(-1).fn, 'presentLarge');
  const first = JSON.parse(dev.files.get('/var/mobile/Library/zerolife/quote_current.json').text).id;
  a = await load(dev, { now: NOW + 1000, config: { runsInApp: true }, args: { queryParameters: { zl: 'shuffle' } } });
  await a.main();
  assert.equal(dev.presented.at(-1).fn, 'presentMedium');
  assert.notEqual(JSON.parse(dev.files.get('/var/mobile/Library/zerolife/quote_current.json').text).id, first);
  a = await load(dev, { now: NOW + 2000, config: { runsInApp: true }, args: { queryParameters: { zl: 'open' } } });
  await a.main();
  eq(dev.safari, [PAIR.a]);
});

test('no quote pack → built-in fallback lines; gita quote shows reference + paraphrase', async () => {
  const dev = createDevice();
  pairDevice(dev);
  const srv = server(makeSnap({}, { quotes: { mode: 'gita', categories: [], hidden: [] } }));
  dev.net.handler = (req) => (req.url.endsWith('/widget/quotes.json') ? { status: 404, body: 'nope' } : srv.handler(req));
  let a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'overview' } });
  await a.main();
  const t = allText(dev.widgetsSet.at(-1));
  assert.ok(a.FALLBACK_QUOTES.some((q) => t.includes(q.t)), 'fallback quote shown');
  dev.net.handler = srv.handler;
  dev.files.delete('/var/mobile/Library/zerolife/quotes_meta.json');
  a = await load(dev, { now: NOW + 60 * 60000, config: { runsInWidget: true, widgetFamily: 'large' }, args: { widgetParameter: 'overview' } });
  await a.main();
  const t2 = allText(dev.widgetsSet.at(-1));
  assert.ok(t2.includes('BHAGAVAD GITA') && t2.includes('PARAPHRASE') && /Chapter \d+ · Verse \d+/.test(t2), t2);
});

test('link key: random, constant-time compare, link states for re-taps', () => {
  const k1 = api.newLinkKey(() => randomUUID(), Math.random);
  const k2 = api.newLinkKey(() => randomUUID(), Math.random);
  assert.match(k1, /^[0-9a-f]{64}$/);
  assert.notEqual(k1, k2);
  assert.ok(api.validLinkKey(k1) && !api.validLinkKey('abc') && !api.validLinkKey(k1.toUpperCase()));
  eq(api.newLinkKey(() => 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE', () => 0), 'aaaaaaaabbbb4ccc8dddeeeeeeeeeeee'.repeat(2), 'two UUIDs of hex');
  assert.equal(api.newLinkKey(() => '0'.repeat(32), () => 0.999), 'f'.repeat(64), 'each nibble also mixed with Math.random');
  assert.ok(api.safeEqual(k1, k1));
  for (const bad of [k1.slice(0, -1), k1 + '0', k1.slice(0, -1) + (k1.endsWith('0') ? '1' : '0'), '', undefined, null, 42]) assert.equal(api.safeEqual(bad, k1), false, String(bad));
  assert.equal(api.safeEqual('', ''), false, 'empty expected key never matches');
  // done links
  eq(api.doneLinkState({}, [], 'wA'), 'reuse');
  eq(api.doneLinkState({ recentOps: ['wA'], taps: [{ op: 'wA', d: DATE }] }, [], 'wA'), 'duplicate');
  eq(api.doneLinkState({}, [{ kind: 'set', op: 'wA' }], 'wA'), 'duplicate', 'queued offline');
  eq(api.doneLinkState({ recentOps: ['wA'], taps: [] }, [], 'wA'), 'fresh', 'sent, then undone');
  eq(api.doneLinkState({ recentOps: ['wA', 'wB'], taps: [{ op: 'wB', src: 'wA', d: DATE }] }, [], 'wA'), 'duplicate', 're-tap of a re-tap');
  // undo links
  eq(api.undoLinkState({}, [], 'wU', DATE), 'reuse');
  const m = { recentOps: ['wU'], undos: [{ op: 'wU', d: DATE, at: 100 }] };
  eq(api.undoLinkState({ ...m, taps: [] }, [], 'wU', DATE), 'duplicate');
  eq(api.undoLinkState({ ...m, taps: [{ op: 'wB', d: DATE, at: 50 }] }, [], 'wU', DATE), 'duplicate', 'older tap');
  eq(api.undoLinkState({ ...m, taps: [{ op: 'wB', d: DATE, at: 200 }] }, [], 'wU', DATE), 'fresh', 'a tap after this undo');
  eq(api.undoLinkState({ ...m, taps: [{ op: 'wB', d: '2026-12-14', at: 200 }] }, [], 'wU', DATE), 'duplicate', 'other day');
  eq(api.undoLinkState({ recentOps: ['wU'] }, [], 'wU', DATE), 'duplicate', 'used before this version');
});

test('forged tap links: done / undo need this install\'s key; refused with no data and no request', async () => {
  const dev = createDevice();
  pairDevice(dev); // an install from before link keys: none yet
  const snap = makeSnap({ walk: 'completed' });
  snap.routine.last_op = { op_id: 'wprev1', activity_id: 'walk', prev_status: 'pending', new_status: 'completed', at: 'x' };
  const srv = server(snap);
  dev.net.handler = srv.handler;
  assert.ok(!dev.keychain.has(LINK_KEY));
  let a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  const key = dev.keychain.get(LINK_KEY);
  assert.match(key, /^[0-9a-f]{64}$/, 'created lazily for a paired install');
  const links = urls(dev.widgetsSet.at(-1)).filter((u) => /zl=(done|undo)/.test(u));
  assert.ok(links.some((u) => u.includes('zl=undo')) && links.filter((u) => u.includes('zl=done')).length === 3);
  for (const u of links) assert.equal(qpOf(u).k, key, 'every done / undo link carries k');
  a = await load(dev, { now: NOW + 1000, config: { runsInWidget: true, widgetFamily: 'small' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  assert.equal(qpOf(dev.widgetsSet.at(-1).url).k, key, 'small widget tap link too');
  const good = qpOf(links.find((u) => u.includes('zl=done')));
  const flip = key.slice(0, -1) + (key.endsWith('0') ? '1' : '0');
  const forged = [
    { zl: 'done', a: 'gym', d: DATE, op: 'abcd' },
    { zl: 'undo', d: DATE, op: 'wabcd1' },
    { ...good, k: '' }, { ...good, k: flip }, { ...good, k: key.toUpperCase() }, { ...good, k: key + '0' }, { ...good, k: key.slice(0, 32) },
    { ...qpOf(links.find((u) => u.includes('zl=undo'))), k: flip },
    { ZL: 'x', zl: 'DONE', a: 'gym', d: DATE, op: 'abcd' },
  ];
  const json = () => JSON.stringify([...dev.files.entries()].filter(([k]) => k.endsWith('.json')).map(([k, v]) => [k, v.text]));
  for (const qp of forged) {
    const nLog = dev.net.log.length, nPres = dev.presented.length, nAlerts = dev.alerts.length, files = json();
    a = await load(dev, { now: NOW + 60000, config: { runsInApp: true }, args: { queryParameters: qp } });
    await a.main();
    assert.equal(dev.net.log.length, nLog, 'no request: ' + JSON.stringify(qp));
    assert.equal(dev.presented.length, nPres, 'no preview / data shown');
    eq(dev.alerts.slice(nAlerts).map((x) => [x.title, x.message]), [['ZeroLife', "This link didn't come from your ZeroLife widget."]]);
    assert.equal(json(), files, 'nothing changed locally');
  }
  eq(srv.snap.routine.activities.map((x) => x.status).slice(0, 2), ['pending', 'completed'], 'server untouched');
  // the genuine link still works; the key never leaves the phone
  a = await load(dev, { now: NOW + 120000, config: { runsInApp: true }, args: { queryParameters: good } });
  await a.main();
  assert.equal(srv.calls.at(-1), 'zerolife_widget_set_status');
  for (const r of dev.net.log) assert.ok(!JSON.stringify(r).includes(key), 'key never sent: ' + r.url);
  for (const al of dev.alerts) assert.ok(!(al.message || '').includes(key) && !(al.title || '').includes(key));
  for (const l of dev.logs) assert.ok(!l.includes(key));
  for (const [f, v] of dev.files) assert.ok(!(v.text || '').includes(key), 'key never cached in ' + f);
  // not paired (no key at all) → refused the same way
  const dev2 = createDevice();
  a = await load(dev2, { now: NOW, config: { runsInApp: true }, args: { queryParameters: { zl: 'done', a: 'gym', d: DATE, op: 'wabcd1', k: '0'.repeat(64) } } });
  await a.main();
  eq([dev2.net.log.length, dev2.presented.length, dev2.alerts.map((x) => x.message)], [0, 0, ["This link didn't come from your ZeroLife widget."]]);
  // a paired install without a key gets one from an in-app run too; the keyless link stays refused
  const dev4 = createDevice();
  pairDevice(dev4);
  dev4.net.handler = server(makeSnap()).handler;
  a = await load(dev4, { now: NOW, config: { runsInApp: true }, args: { queryParameters: { zl: 'done', a: 'gym', d: DATE, op: 'wlegacy1' } } });
  await a.main();
  eq([dev4.net.log.length, dev4.alerts.at(-1).message], [0, "This link didn't come from your ZeroLife widget."]);
  assert.match(dev4.keychain.get(LINK_KEY), /^[0-9a-f]{64}$/);
  // shuffle / open change nothing and stay keyless
  a = await load(dev, { now: NOW + 130000, config: { runsInApp: true }, args: { queryParameters: { zl: 'open' } } });
  await a.main();
  eq(dev.safari, [PAIR.a]);
});

test('re-tap after undo (before iOS redraws): completes again under a fresh op id; true duplicates stay idempotent', async () => {
  const dev = createDevice();
  pairDevice(dev);
  const srv = server(makeSnap());
  dev.net.handler = srv.handler;
  let a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  const qp = qpOf(urls(dev.widgetsSet.at(-1)).find((u) => u.includes('zl=done'))); // sleep8, drawn once
  const run = async (q, t) => { const l = await load(dev, { now: NOW + t * 1000, config: { runsInApp: true }, args: { queryParameters: q } }); await l.main(); };
  const sets = () => srv.bodies.filter((b) => b.fn === 'zerolife_widget_set_status').map((b) => b.body.p_op_id);
  const undos = () => srv.bodies.filter((b) => b.fn === 'zerolife_widget_undo').map((b) => b.body);
  const sleep8 = () => srv.snap.routine.activities[0].status;
  await run(qp, 10);
  await run(qp, 11); // double tap
  eq(sets(), [qp.op], 'duplicate tap is idempotent');
  const uq = qpOf(urls(dev.presented.at(-1).widget).find((u) => u.includes('zl=undo')));
  await run(uq, 20);
  assert.equal(sleep8(), 'pending');
  await run(qp, 30); // the stale card again: the user wants it done
  const s2 = sets();
  assert.equal(s2.length, 2);
  assert.notEqual(s2[1], qp.op, 'fresh op id, not a replay of the undone one');
  assert.match(s2[1], /^w[0-9a-z]{8,}$/);
  assert.equal(sleep8(), 'completed');
  assert.equal(readFile(dev, 'meta.json').taps.at(-1).src, qp.op);
  await run(qp, 31); // double tap of the re-tap
  eq(sets().length, 2, 're-tap duplicate stays idempotent');
  await run(uq, 40); // the stale Undo again, after a newer tap → undo that tap
  const u2 = undos();
  eq([u2.length, u2[1].p_target_op_id], [2, s2[1]]);
  assert.notEqual(u2[1].p_op_id, uq.op);
  assert.equal(sleep8(), 'pending');
  await run(uq, 41); // double tap on Undo
  eq(undos().length, 2, 'duplicate undo is idempotent');
  await run(qp, 50);
  eq([sets().length, sleep8()], [3, 'completed']);
  for (const id of sets()) assert.equal(sets().filter((x) => x === id).length, 1, 'every send uses a new op id');
});

test('pairing clears the clipboard only if it still holds the pairing string used', async () => {
  // clipboard replaced while pairing → left alone
  const dev = createDevice();
  const srv = server(makeSnap());
  dev.net.handler = (req) => { if (req.url.endsWith('/rpc/zerolife_pair_device')) dev.pasteboard = 'my shopping list'; return srv.handler(req); };
  dev.pasteboard = pairString();
  dev.alertAnswers = [0, 0, 0];
  let a = await load(dev, { now: NOW, config: { runsInApp: true }, args: { queryParameters: {} } });
  await a.main();
  assert.equal(dev.keychain.get('zerolife.v1.deviceToken'), TOKEN);
  assert.equal(dev.pasteboard, 'my shopping list');
  // code typed by hand while the clipboard holds a different pairing string → left alone
  const dev2 = createDevice();
  dev2.net.handler = srv.handler;
  const other = pairString({ ...PAIR, c: 'WXYZ-2345' });
  dev2.pasteboard = other;
  dev2.textField = pairString();
  dev2.alertAnswers = [0 /* Pair device */, 1 /* Paste a different code */, 0 /* Pair */, 0 /* OK */];
  a = await load(dev2, { now: NOW, config: { runsInApp: true }, args: { queryParameters: {} } });
  await a.main();
  assert.equal(dev2.keychain.get('zerolife.v1.deviceToken'), TOKEN);
  assert.equal(dev2.pasteboard, other);
  // failed pairing → left alone
  const dev3 = createDevice();
  dev3.net.handler = server(makeSnap(), { error: 'invalid_code' }).handler;
  dev3.pasteboard = pairString();
  dev3.alertAnswers = [0, 0, 0];
  a = await load(dev3, { now: NOW, config: { runsInApp: true }, args: { queryParameters: {} } });
  await a.main();
  assert.equal(dev3.pasteboard, pairString());
});

test('custom quotes on the widget: shown with PERSONAL, reported by id; odd ids never break the snapshot', async () => {
  const quotes = { mode: 'custom', categories: [], hidden: ['c_hidden'], custom: [
    { id: 'c_mine', t: 'My own words, kept short.', c: 'custom' },
    { id: 'c_hidden', t: 'This one is hidden.', c: 'custom' },
  ] };
  const dev = createDevice();
  pairDevice(dev);
  const srv = server(makeSnap({}, { quotes }));
  dev.net.handler = srv.handler;
  let a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'overview' } });
  await a.main();
  const t = allText(dev.widgetsSet.at(-1));
  assert.ok(t.includes('My own words, kept short.') && t.includes('PERSONAL') && !t.includes('This one is hidden'), t);
  for (const fam of ['small', 'large']) {
    a = await load(dev, { now: NOW + 1000, config: { runsInWidget: true, widgetFamily: fam }, args: { widgetParameter: 'overview' } });
    await a.main();
    assert.ok(allText(dev.widgetsSet.at(-1)).includes('My own words, kept short.'), fam);
    assert.deepEqual(layoutProblems(dev.widgetsSet.at(-1), fam).probs, [], fam);
  }
  a = await load(dev, { now: NOW + 16 * 60000, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'overview' } });
  await a.main();
  assert.equal(srv.lastShown, 'c_mine', 'own quote reported as shown');
  // ids the server would refuse as p_shown_quote, or local ids → never reported
  for (const custom of [[{ id: 'my quote #1', t: 'Odd id line.', c: 'custom' }], [{ id: null, t: 'No id line.', c: 'custom' }]]) {
    const d2 = createDevice();
    pairDevice(d2);
    const s2 = server(makeSnap({}, { quotes: { mode: 'custom', categories: [], hidden: [], custom } }));
    d2.net.handler = s2.handler;
    a = await load(d2, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'overview' } });
    await a.main();
    assert.ok(allText(d2.widgetsSet.at(-1)).includes(custom[0].t));
    a = await load(d2, { now: NOW + 16 * 60000, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'overview' } });
    await a.main();
    assert.equal(s2.lastShown, null);
    assert.ok(allText(d2.widgetsSet.at(-1)).includes('Synced'), 'snapshot still fine');
  }
  // no pack yet → own quotes mixed with the built-in lines
  const d3 = createDevice();
  pairDevice(d3);
  const s3 = server(makeSnap({}, { quotes: { mode: 'mixed', categories: [], hidden: [], custom: [{ id: 'c_only', t: 'Mine, even offline.', c: 'custom' }] } }));
  d3.net.handler = (req) => (req.url.endsWith('/widget/quotes.json') ? { status: 404, body: 'nope' } : s3.handler(req));
  a = await load(d3, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'overview' } });
  await a.main();
  const seen = new Set([readFile(d3, 'quote_current.json').id]);
  for (let i = 1; i < 8; i++) {
    a = await load(d3, { now: NOW + i * 1000, config: { runsInApp: true }, args: { queryParameters: { zl: 'shuffle' } } });
    await a.main();
    seen.add(readFile(d3, 'quote_current.json').id);
  }
  assert.ok(seen.has('c_only') && [...seen].some((id) => id.startsWith('f:')), [...seen].join(','));
});

test('error card instead of a red error screen; accessory fallback; Refresh now', async () => {
  const dev = createDevice();
  pairDevice(dev);
  const srv = server(makeSnap({ sleep8: 'completed' }));
  dev.net.handler = srv.handler;
  let a = await load(dev, { now: NOW });
  const broken = a.buildWidget('checklist', 'medium', { paired: true, snap: makeSnap(), now: NOW, z: undefined, sync: { kind: 'fresh', label: '', color: '#AB93C4' }, scriptName: 'ZeroLife', meta: {} });
  assert.ok(allText(broken).includes("Something went wrong"), allText(broken));
  assert.equal(broken.url, 'scriptable:///run/ZeroLife');
  assert.deepEqual(layoutProblems(broken, 'medium').probs, []);
  a = await load(dev, { now: NOW, config: { runsInWidget: true, runsInAccessoryWidget: true, widgetFamily: 'accessoryRectangular' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  assert.ok(allText(dev.widgetsSet.at(-1)).startsWith('ZeroLife 1/8'));
  dev.alertAnswers = [1]; // menu → Refresh now
  a = await load(dev, { now: NOW + 60000, config: { runsInApp: true }, args: { queryParameters: {} } });
  const before = srv.calls.length;
  await a.main();
  eq(srv.calls.slice(before), [SNAP], 'forced refresh ignores the 10-minute cache');
  assert.equal(dev.presented.at(-1).fn, 'presentMedium');
});

/* ── v2: snapshot fallback, ZeroWisdom rotation, Obsidian Glass, Shortcuts ── */

const TAGMAP = { missed_gym: { quote: ['gym_fitness', 'discipline'], gita: ['discipline'] }, normal: { quote: ['self_improvement', 'consistency'], gita: ['karma'] } };
const runWidget = async (dev, kind, fam, now) => {
  const a = await load(dev, { now, config: { runsInWidget: true, widgetFamily: fam }, args: { widgetParameter: kind } });
  await a.main();
  return dev.widgetsSet.at(-1);
};

test('snapshot v2 → v1 fallback: older backend (404 PGRST202) uses v1 for a day; a broken v2 falls back once; offline does not', async () => {
  const dev = createDevice();
  pairDevice(dev);
  const srv = server(makeSnap({ sleep8: 'completed' }), { v1Only: true });
  dev.net.handler = srv.handler;
  let w = await runWidget(dev, 'checklist', 'medium', NOW);
  eq(srv.calls, [SNAP, 'zerolife_widget_snapshot']);
  eq(srv.bodies[1].body, { p_token: TOKEN, p_shown_quote: null }, 'v1 body has no p_shown_tags');
  assert.ok(allText(w).includes('1/8'), 'rendered from v1');
  // overview on v1: no quotes.current → own pick, reported through v1 without tags
  w = await runWidget(dev, 'overview', 'medium', NOW + 60000);
  const pick1 = readFile(dev, 'quote_current.json');
  await runWidget(dev, 'checklist', 'medium', NOW + 12 * 60000);
  eq(srv.calls.slice(-1), ['zerolife_widget_snapshot'], 'v2 not retried within the day');
  eq(srv.bodies.at(-1).body, { p_token: TOKEN, p_shown_quote: pick1.id });
  srv.v1Only = false;
  srv.calls.length = 0;
  await runWidget(dev, 'checklist', 'medium', NOW + 25 * 3600e3);
  eq(srv.calls, [SNAP], 'after a day v2 is tried again (and used)');
  // v2 present but failing (HTTP 500): v1 in the same refresh, v2 again next time
  const dev2 = createDevice();
  pairDevice(dev2);
  const srv2 = server(makeSnap(), { v2Broken: true });
  dev2.net.handler = srv2.handler;
  await runWidget(dev2, 'checklist', 'medium', NOW);
  await runWidget(dev2, 'checklist', 'medium', NOW + 11 * 60000);
  eq(srv2.calls, [SNAP, 'zerolife_widget_snapshot', SNAP, 'zerolife_widget_snapshot']);
  assert.equal(readFile(dev2, 'meta.json').snapV1Until, undefined);
  // offline: one attempt only
  const dev3 = createDevice();
  pairDevice(dev3);
  dev3.net.handler = () => 'offline';
  await runWidget(dev3, 'checklist', 'medium', NOW);
  eq(dev3.net.log.map((r) => r.url.split('/').at(-1)), [SNAP]);
});

test('ZeroWisdom on the widget: keeps quotes.current until nextAt, follows the app, picks by tag map after, reports id + tags once', async () => {
  const pack = { ...makePack(40), tagMap: TAGMAP };
  const dev = createDevice();
  pairDevice(dev);
  // the app showed q:7 ten minutes ago, in a missed-gym context
  const cur = { id: 'q:7', shown_at: new Date(NOW - 10 * 60000).toISOString(), tags: ['missed_gym'], source: 'app' };
  const srv = server(makeSnap(), { pack, current: cur });
  dev.net.handler = srv.handler;
  let w = await runWidget(dev, 'overview', 'medium', NOW);
  assert.ok(allText(w).includes(pack.quotes[7].t), 'shows the current quote');
  eq(readFile(dev, 'quote_current.json').fresh, false);
  await runWidget(dev, 'overview', 'medium', NOW + 11 * 60000);
  assert.ok(srv.bodies.every((b) => !b.body.p_shown_quote), 'a quote the server already has is never reported');
  // the app moves on to q:12: the widget follows on its next snapshot
  srv.current = { id: 'q:12', shown_at: new Date(NOW + 15 * 60000).toISOString(), tags: ['missed_gym'], source: 'app' };
  w = await runWidget(dev, 'overview', 'medium', NOW + 22 * 60000);
  assert.ok(allText(w).includes(pack.quotes[12].t), 'follows the newer row');
  // after nextAt: a contextual pick from the tag map, reported with the tags on the next snapshot
  const nextAt = api.nextRotationAt('q:12', NOW + 15 * 60000, 45, 120);
  srv.now = nextAt;
  await runWidget(dev, 'overview', 'medium', nextAt);
  const pick = readFile(dev, 'quote_current.json');
  assert.ok(pick.id !== 'q:12' && pick.fresh && pick.src === 'widget');
  eq(pick.tags, ['missed_gym']);
  assert.ok(srv.pack.quotes.concat(srv.pack.gita).some((q) => q.id === pick.id));
  eq(readFile(dev, 'meta.json').pendingShown, { id: pick.id, tags: ['missed_gym'] });
  await runWidget(dev, 'checklist', 'medium', nextAt + 11 * 60000);
  eq([srv.lastShown, srv.lastTags], [pick.id, ['missed_gym']]);
  assert.equal(readFile(dev, 'meta.json').pendingShown, null);
  // shuffle always picks, and is reported without tags (manual)
  const b = await load(dev, { now: nextAt + 12 * 60000, config: { runsInApp: true }, args: { queryParameters: { zl: 'shuffle' } } });
  await b.main();
  const sh = readFile(dev, 'quote_current.json');
  assert.notEqual(sh.id, pick.id);
  eq(readFile(dev, 'meta.json').pendingShown, { id: sh.id, tags: null });
  // the last 30 shown here are avoided
  const recent = readFile(dev, 'quote_state.json').recent;
  assert.ok(recent.includes('q:7') && recent.includes('q:12') && recent.includes(pick.id) && recent.at(-1) === sh.id, recent.join());
});

test('ZeroWisdom on the widget: a hidden, unknown or out-of-mode current quote is replaced; no tag map → plain pick', async () => {
  const pack = makePack(20); // no tagMap (an older pack)
  const cur = (id) => ({ id, shown_at: new Date(NOW - 5 * 60000).toISOString(), tags: ['normal'], source: 'app' });
  for (const [label, current, quotes] of [
    ['hidden', cur('q:3'), { mode: 'mixed', categories: [], hidden: ['q:3'] }],
    ['unknown id', cur('q_not_in_pack'), { mode: 'mixed', categories: [], hidden: [] }],
    ['mode changed to gita', cur('q:4'), { mode: 'gita', categories: [], hidden: [] }],
  ]) {
    const dev = createDevice();
    pairDevice(dev);
    const srv = server(makeSnap({}, { quotes }), { pack, current });
    dev.net.handler = srv.handler;
    await runWidget(dev, 'overview', 'large', NOW);
    const q = readFile(dev, 'quote_current.json');
    assert.ok(q.id !== current.id && q.fresh, label);
    assert.equal(q.tags, null, label + ': no tag map → not contextual → reported without tags');
    if (label === 'mode changed to gita') assert.equal(q.kind, 'gita', label);
  }
  // an own quote kept by the server is matched by id
  const dev = createDevice();
  pairDevice(dev);
  const own = { mode: 'mixed', categories: [], hidden: [], custom: [{ id: 'c_mine', t: 'My line, kept.', c: 'custom' }] };
  dev.net.handler = server(makeSnap({}, { quotes: own }), { pack, current: cur('c_mine') }).handler;
  const w = await runWidget(dev, 'overview', 'medium', NOW);
  assert.ok(allText(w).includes('My line, kept.') && allText(w).includes('PERSONAL'));
});

test('Obsidian Glass: quote-first medium Overview with a champagne line; signature and metallic rings; neutral surfaces', async () => {
  eq([api.T.bg, api.T.surface], ['#101117', '#1D1E26']);
  eq(api.SIG.map((s) => s[1]), ['#8864F9', '#CBADFF', '#F3A6DC', '#FFE4AC']);
  const r = await renderAll('glass', makeSnap({ sleep8: 'completed', walk: 'completed' }));
  const med = pick(r, 'overview', 'medium');
  const L = api.LAYOUT.overview.medium;
  const kids = med._children.filter((c) => c._kind !== 'spacer');
  assert.ok(kids[0]._kind === 'stack' && kids[0].url.endsWith('zl=shuffle') && kids[0].size.height === L.catH, 'category row with shuffle first');
  assert.equal(kids[1]._kind, 'text', 'then the quote');
  assert.ok(textsOf(kids[0]).some((t) => t.text.replace(/ /g, '') === '15 DEC'), 'date in the category row');
  const line = kids.find((k) => k._kind === 'image');
  eq([line.imageSize.width, line.imageSize.height], [338 - 28, 1], 'thin full-width accent line');
  assert.ok(kids.indexOf(line) < kids.findIndex((k) => k._kind === 'stack' && k.size && k.size.height === L.rowH), 'line above the rings');
  const foot = allText(kids.at(-1));
  assert.ok(foot.includes('Synced') && foot.includes('by Het'), 'sync state + credit at the bottom: ' + foot);
  // champagne line in large too
  let lines = 0;
  walk(pick(r, 'overview', 'large'), (e) => { if (e._kind === 'image' && e.imageSize && e.imageSize.height === 1) lines++; });
  assert.equal(lines, 1);
  // ring images are cached per spec: signature routine ring (ticks) and metallic metric rings
  const rings = [...r.dev.files.keys()].filter((k) => /\/img\/ring_og1_/.test(k)).map((k) => k.split('/').at(-1));
  const sigHash = (n) => rings.some((k) => k.includes('_' + n + '_'));
  assert.ok(rings.some((k) => /^ring_og1_78_7\.5_100_[0-9a-f]{8}_0_60_8\.png$/.test(k)), 'medium routine ring: 2/8, signature by position, 60 ticks: ' + rings.join(' '));
  assert.ok(rings.some((k) => /^ring_og1_34_3\.6_\d+_[0-9a-f]{8}_1_0_8\.png$/.test(k)), 'compact metric rings: metallic, no ticks');
  assert.ok(sigHash(58), 'large metric rings');
  // multicolour status indicators: completed dots carry their activity colour in the cache key
  assert.ok([...r.dev.files.keys()].some((k) => /\/img\/dots_og1_/.test(k)));
});

const SCK = { url: 'zerolife.v1.shortcutSupabaseUrl', key: 'zerolife.v1.shortcutAnonKey', app: 'zerolife.v1.shortcutAppUrl', token: 'zerolife.v1.shortcutToken' };
function pairShortcutsDev(dev, token = SC_TOKEN) {
  dev.keychain.set(SCK.url, PAIR.u); dev.keychain.set(SCK.key, PAIR.k); dev.keychain.set(SCK.app, PAIR.a); dev.keychain.set(SCK.token, token);
}
/** Runs the script the way Shortcuts' "Run Script" does (Run In App off) and returns its output (undefined = none). */
async function runSC(dev, param, now = NOW) {
  dev.shortcutOutputs = [];
  const n = { alerts: dev.alerts.length, presented: dev.presented.length, done: dev.completed, widgets: dev.widgetsSet.length };
  const a = await load(dev, { now, config: { runsInApp: false }, args: { shortcutParameter: param } });
  await a.main();
  eq([dev.alerts.length, dev.presented.length, dev.widgetsSet.length], [n.alerts, n.presented, n.widgets], 'no UI in Shortcuts mode');
  assert.equal(dev.completed, n.done + 1, 'Script.complete()');
  assert.ok(dev.shortcutOutputs.length <= 1);
  return dev.shortcutOutputs[0];
}

test('Shortcuts mode: dispatches to the three RPCs with the Shortcuts token; fresh op per run, shortcut op for retries', async () => {
  const dev = createDevice();
  const srv = server(makeSnap());
  dev.net.handler = srv.handler;
  assert.equal(await runSC(dev, { action: 'overview' }), api.SC.notPaired);
  pairDevice(dev); // a paired widget is not enough: its token is never used here
  assert.equal(await runSC(dev, { action: 'expense', amount: 250 }), api.SC.notPaired);
  assert.equal(dev.net.log.length, 0);
  pairShortcutsDev(dev);
  assert.equal(await runSC(dev, { action: 'expense', amount: 250, category: 'cat_food' }), 'Logged expense.');
  const req = dev.net.log.at(-1);
  assert.ok(req.url === PAIR.u + '/rest/v1/rpc/zerolife_shortcut_log' && !req.url.includes(SC_TOKEN));
  eq(req.headers, { apikey: PAIR.k, Authorization: 'Bearer ' + PAIR.k, 'Content-Type': 'application/json', Accept: 'application/json' });
  const b1 = JSON.parse(req.body);
  assert.ok(api.validOpId(b1.p_op_id));
  eq({ ...b1, p_op_id: 'x' }, { p_token: SC_TOKEN, p_op_id: 'x', p_action: 'expense', p_payload: { amount_minor: 25000, category_id: 'cat_food' }, p_local_date: null });
  await runSC(dev, { action: 'expense', amount: 250 }, NOW + 1000);
  assert.notEqual(JSON.parse(dev.net.log.at(-1).body).p_op_id, b1.p_op_id, 'a fresh op id per run');
  const before = srv.scLog.length;
  assert.equal(await runSC(dev, { action: 'expense', amount: 99.99, op: 'retry-42' }), 'Logged expense.');
  assert.equal(await runSC(dev, { action: 'expense', amount: 99.99, op: 'retry-42' }), 'Logged expense.');
  eq([srv.scLog.length - before, srv.scLog.at(-1).op, srv.scLog.at(-1).payload.amount_minor], [1, 'retry-42', 9999], 'a retried op is applied once');
  const cases = [
    [{ action: 'weight', kg: 79.4 }, 'weight', { kg: 79.4 }], [{ action: 'reading', pages: 12 }, 'reading', { pages: 12 }], [{ action: 'gym' }, 'gym', {}],
    [{ action: 'cyber', minutes: 45, topic: 'GRC' }, 'cyber', { minutes: 45, topic: 'GRC' }], [{ action: 'growth', minutes: 20 }, 'growth', { minutes: 20 }],
    [{ action: 'water', ml: 500 }, 'water', { ml: 500 }], [{ action: 'routine', activity_id: 'walk', date: 'yesterday' }, 'routine', { activity_id: 'walk' }],
  ];
  for (const [param, action, payload] of cases) {
    assert.equal(await runSC(dev, param), 'Logged ' + action + '.');
    const body = JSON.parse(dev.net.log.at(-1).body);
    eq([body.p_action, body.p_payload], [action, payload], action);
  }
  eq(JSON.parse(dev.net.log.at(-1).body).p_local_date, '2026-12-14', 'date: yesterday');
  assert.equal(await runSC(dev, { action: 'routine', activity_id: 'nap' }), 'Not scheduled for that day — nothing saved.');
  eq(await runSC(dev, { action: 'overview' }), { text: 'Routine 3/8 · 9-day streak', routine: { c: 3, e: 8 }, streak: 9, weight: { hidden: true } });
  eq(JSON.parse(dev.net.log.at(-1).body), { p_token: SC_TOKEN });
  assert.equal(await runSC(dev, '{"action":"overview","format":"text"}'), 'Routine 3/8 · 9-day streak');
  assert.equal(await runSC(dev, 'reminders'), undefined, 'nothing due → no output at all');
  eq(dev.net.log.at(-1).url.split('/').at(-1), 'zerolife_shortcut_reminders');
  srv.due = [{ key: 'gym', title: 'Gym time', body: 'A short session still counts.' }, { key: 'read', title: 'Read a little', body: 'Ten pages is plenty.' }];
  assert.equal(await runSC(dev, { action: 'reminders' }), 'Gym time: A short session still counts.\nRead a little: Ten pages is plenty.');
  eq((await runSC(dev, { action: 'reminders', format: 'json' })).count, 2);
  const n = dev.net.log.length;
  assert.match(await runSC(dev, { action: 'expense', amount: 12.345 }), /^Invalid input — /);
  assert.equal(dev.net.log.length, n, 'invalid input → no request');
  for (const l of dev.logs) assert.ok(!l.includes(SC_TOKEN));
});

test('Shortcuts mode: offline never saves silently; errors are one clear line', async () => {
  const dev = createDevice();
  pairShortcutsDev(dev);
  dev.net.handler = () => 'offline';
  for (const p of [{ action: 'expense', amount: 250 }, { action: 'weight', kg: 80 }, { action: 'routine', activity_id: 'walk' }, { action: 'gym' }]) {
    assert.equal(await runSC(dev, p), 'Offline — not saved', p.action);
  }
  assert.equal(readFile(dev, 'queue.json'), null, 'nothing queued');
  assert.equal(await runSC(dev, { action: 'overview' }), api.SC.offlineRead);
  const srv = server(makeSnap());
  dev.net.handler = srv.handler;
  srv.revoked.add(SC_TOKEN);
  assert.equal(await runSC(dev, { action: 'gym' }), 'Shortcuts access was revoked — pair again in Scriptable (ZeroLife → Pair Shortcuts).');
  const d2 = createDevice();
  pairShortcutsDev(d2, TOKEN); // a widget token in the Shortcuts slot (cannot happen through Pair Shortcuts)
  d2.net.handler = server(makeSnap()).handler;
  assert.match(await runSC(d2, { action: 'overview' }), /^This is not a Shortcuts token — pair again/);
  d2.net.handler = server(makeSnap(), { error: 'rate_limited' }).handler;
  assert.equal(await runSC(d2, { action: 'gym' }), 'Too many requests — try again in a few minutes.');
  d2.net.handler = () => ({ status: 500, body: { message: 'boom' } });
  assert.equal(await runSC(d2, { action: 'gym' }), 'Not saved — ZeroLife could not save this right now. Try again.');
  d2.net.handler = () => { throw new Error('unexpected'); };
  assert.equal(await runSC(d2, { action: 'gym' }), 'Offline — not saved', 'transport exceptions are offline');
});

test('Pair Shortcuts: only a Shortcuts code; stored apart from the widget; unpairing one leaves the other', async () => {
  const dev = createDevice();
  pairDevice(dev);
  const srv = server(makeSnap());
  dev.net.handler = srv.handler;
  await runWidget(dev, 'checklist', 'medium', NOW);
  const linkKey = dev.keychain.get(LINK_KEY);
  // a widget code offered to "Pair Shortcuts" is refused before any request
  dev.pasteboard = pairString(PAIR);
  dev.alertAnswers = [6 /* menu: Pair Shortcuts */, 0 /* Pair from clipboard */, 0 /* OK */];
  let a = await load(dev, { now: NOW + 1000, config: { runsInApp: true }, args: { queryParameters: {} } });
  await a.main();
  assert.equal(dev.alerts.at(-1).title, 'This is a widget code');
  assert.ok(!srv.calls.includes('zerolife_pair_device') && !dev.keychain.has(SCK.token));
  // a Shortcuts code: stored in the Shortcuts slot only
  dev.pasteboard = pairString(SC_PAIR);
  dev.alertAnswers = [6, 0, 0];
  a = await load(dev, { now: NOW + 2000, config: { runsInApp: true }, args: { queryParameters: {} } });
  await a.main();
  eq(srv.bodies.find((b) => b.fn === 'zerolife_pair_device').body, { p_code: 'SHRT-CUT2', p_device_name: 'iPhone · Shortcuts' });
  eq([dev.keychain.get(SCK.token), dev.keychain.get('zerolife.v1.deviceToken'), dev.keychain.get(LINK_KEY)], [SC_TOKEN, TOKEN, linkKey], 'widget token and link key untouched');
  assert.ok(readFile(dev, 'snapshot.json'), 'widget cache kept');
  assert.equal(dev.pasteboard, '', 'clipboard cleared');
  assert.ok(dev.alerts.at(-1).title.startsWith('Shortcuts paired') && !dev.alerts.at(-1).message.includes(SC_TOKEN));
  assert.equal(await runSC(dev, { action: 'gym' }), 'Logged gym.');
  // a Shortcuts code offered to "Pair device" is refused too
  const d3 = createDevice();
  d3.net.handler = srv.handler;
  d3.pasteboard = pairString(SC_PAIR);
  d3.alertAnswers = [0 /* Pair device */, 0, 0];
  a = await load(d3, { now: NOW, config: { runsInApp: true }, args: { queryParameters: {} } });
  await a.main();
  eq([d3.alerts.at(-1).title, d3.net.log.length, d3.keychain.size], ['This is a Shortcuts code', 0, 0]);
  // unpair the widget (menu 8): the Shortcuts token stays and keeps working
  dev.alertAnswers = [8, 0, 0];
  a = await load(dev, { now: NOW + 3000, config: { runsInApp: true }, args: { queryParameters: {} } });
  await a.main();
  assert.ok(!dev.keychain.has('zerolife.v1.deviceToken') && dev.keychain.get(SCK.token) === SC_TOKEN);
  assert.ok(srv.revoked.has(TOKEN) && !srv.revoked.has(SC_TOKEN));
  assert.equal(await runSC(dev, { action: 'overview', format: 'text' }), 'Routine 3/8 · 9-day streak');
  // Unpair Shortcuts (menu for an unpaired widget: 0 Pair, 1–3 previews, 4 Re-pair Shortcuts, 5 About, 6 Unpair Shortcuts)
  dev.alertAnswers = [6, 0, 0];
  a = await load(dev, { now: NOW + 4000, config: { runsInApp: true }, args: { queryParameters: {} } });
  await a.main();
  eq(srv.bodies.at(-1), { fn: 'zerolife_widget_unpair', body: { p_token: SC_TOKEN } });
  assert.ok(srv.revoked.has(SC_TOKEN) && !Object.values(SCK).some((k) => dev.keychain.has(k)));
  assert.equal(dev.alerts.at(-1).title, 'Shortcuts unpaired');
  assert.equal(await runSC(dev, { action: 'gym' }), api.SC.notPaired);
  // not confirmed by the server → forgotten here anyway, with the way to finish in the app
  const d4 = createDevice();
  pairShortcutsDev(d4);
  d4.net.handler = server(makeSnap(), { error: 'wrong_scope' }).handler;
  d4.alertAnswers = [6 /* Unpair Shortcuts */, 0, 0];
  a = await load(d4, { now: NOW, config: { runsInApp: true }, args: { queryParameters: {} } });
  await a.main();
  assert.ok(!d4.keychain.has(SCK.token) && d4.alerts.at(-1).title === 'Unpaired on this iPhone' && d4.alerts.at(-1).message.includes('Paired devices'));
});

test('banner feedback (default): a tap shows "✓ … done" with progress, no preview; undo, offline, errors and fallback', async () => {
  const dev = createDevice({ tapFeedback: 'banner' });
  pairDevice(dev);
  const srv = server(makeSnap());
  dev.net.handler = srv.handler;
  let a = await load(dev, { now: NOW, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  const w = dev.widgetsSet.at(-1);
  const bg = qpOf(w.url);
  eq([bg.zl, bg.a], ['done', 'sleep8'], 'free area completes the next activity');
  // tap the free area
  const nAlerts = dev.alerts.length;
  a = await load(dev, { now: NOW + 60000, config: { runsInApp: true }, args: { queryParameters: bg } });
  await a.main();
  assert.equal(srv.snap.routine.activities[0].status, 'completed');
  eq(dev.notifications.at(-1).title, '✓ Sleep 8h done');
  assert.match(dev.notifications.at(-1).body, /^\d+ of \d+ done today/);
  eq([dev.presented.length, dev.alerts.length], [0, nAlerts], 'no preview, no alert');
  // the same link again before iOS redraws: "already done", nothing sent
  const nNet = dev.net.log.length;
  a = await load(dev, { now: NOW + 65000, config: { runsInApp: true }, args: { queryParameters: bg } });
  await a.main();
  eq([dev.net.log.length, dev.notifications.at(-1).title], [nNet, '✓ Sleep 8h already done']);
  // undo from a fresh render
  a = await load(dev, { now: NOW + 70000, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  const undo = qpOf(urls(dev.widgetsSet.at(-1)).find((u) => u.includes('zl=undo')));
  a = await load(dev, { now: NOW + 80000, config: { runsInApp: true }, args: { queryParameters: undo } });
  await a.main();
  eq(dev.notifications.at(-1).title, '↶ Undone: Sleep 8h');
  assert.equal(srv.snap.routine.activities[0].status, 'pending');
  eq(dev.presented.length, 0);
  // offline tap: still confirmed, says it will sync
  a = await load(dev, { now: NOW + 90000, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  const card = qpOf(urls(dev.widgetsSet.at(-1)).find((u) => u.includes('zl=done') && u.includes('a=walk')));
  dev.net.handler = () => 'offline';
  a = await load(dev, { now: NOW + 100000, config: { runsInApp: true }, args: { queryParameters: card } });
  await a.main();
  eq([dev.notifications.at(-1).title, dev.notifications.at(-1).body], ['✓ Walk done', 'Saved on this iPhone · syncs on the next refresh']);
  // a server error is an alert, not a banner
  dev.net.handler = srv.handler;
  srv.failNext = null;
  const nN = dev.notifications.length;
  a = await load(dev, { now: NOW + 110000, config: { runsInApp: true }, args: { queryParameters: { ...card, a: 'nosuchact', op: 'wnoact1' } } });
  dev.net.handler = (req) => (req.url.endsWith('/rpc/zerolife_widget_set_status') ? { status: 200, body: { ok: false, error: 'not_eligible' } } : srv.handler(req));
  await a.main();
  eq([dev.notifications.length, dev.alerts.at(-1).message], [nN, 'That activity is not scheduled for that day.']);
  // notifications not allowed → the same text as an alert
  dev.net.handler = srv.handler;
  dev.notificationsFail = true;
  a = await load(dev, { now: NOW + 120000, config: { runsInWidget: true, widgetFamily: 'medium' }, args: { widgetParameter: 'checklist' } });
  await a.main();
  const read = qpOf(urls(dev.widgetsSet.at(-1)).find((u) => u.includes('zl=done') && u.includes('a=read')));
  a = await load(dev, { now: NOW + 130000, config: { runsInApp: true }, args: { queryParameters: read } });
  await a.main();
  eq(dev.alerts.at(-1).title, '✓ Read done');
  eq(dev.presented.length, 0);
});

test('menu: Tap feedback switches between banner and preview (prefs.json)', async () => {
  const dev = createDevice({ tapFeedback: 'banner' });
  pairDevice(dev);
  dev.net.handler = server(makeSnap()).handler;
  let a = await load(dev, { now: NOW, config: { runsInApp: true } });
  dev.alertAnswers = [999]; // inspect the sheet only
  await a.main();
  const sheet = dev.alerts.at(-1).actions;
  const i = sheet.findIndex((t) => t.startsWith('Tap feedback: banner'));
  assert.ok(i >= 0, 'menu offers the switch: ' + sheet.join(' | '));
  dev.alertAnswers = [i];
  a = await load(dev, { now: NOW + 1000, config: { runsInApp: true } });
  await a.main();
  eq(readFile(dev, 'prefs.json'), { tapFeedback: 'preview' });
  dev.alertAnswers = [999];
  a = await load(dev, { now: NOW + 2000, config: { runsInApp: true } });
  await a.main();
  assert.ok(dev.alerts.at(-1).actions.some((t) => t.startsWith('Tap feedback: preview')));
});

test('re-pairing Shortcuts retires the previous Shortcuts token only', async () => {
  const dev = createDevice();
  pairDevice(dev);
  const NEW_SC = 'zlw_' + '12'.repeat(32);
  const srv = server(makeSnap(), { scPairToken: NEW_SC });
  dev.net.handler = srv.handler;
  pairShortcutsDev(dev);
  dev.pasteboard = pairString(SC_PAIR);
  dev.alertAnswers = [6 /* Re-pair Shortcuts */, 0, 0];
  const a = await load(dev, { now: NOW, config: { runsInApp: true }, args: { queryParameters: {} } });
  await a.main();
  eq(srv.calls.slice(0, 2), ['zerolife_pair_device', 'zerolife_widget_unpair']);
  eq(srv.bodies[1].body, { p_token: SC_TOKEN });
  eq([dev.keychain.get(SCK.token), dev.keychain.get('zerolife.v1.deviceToken')], [NEW_SC, TOKEN]);
  assert.ok(srv.revoked.has(SC_TOKEN) && !srv.revoked.has(TOKEN));
});

/* ───────────────────────────── run ───────────────────────────── */

(async () => {
  api = await load(createDevice(), { now: NOW });
  for (const t of queue) {
    try {
      await t.fn();
      results.push({ name: t.name, ok: true });
      console.log('  ✓ ' + t.name);
    } catch (e) {
      results.push({ name: t.name, ok: false, e });
      console.log('  ✗ ' + t.name + '\n      ' + String((e && e.stack) || e).split('\n').slice(0, 6).join('\n      '));
    }
  }
  if (layoutReport.length) console.log('\n  Layout (estimated natural content height incl. padding):\n    ' + layoutReport.join('\n    '));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n  ${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
