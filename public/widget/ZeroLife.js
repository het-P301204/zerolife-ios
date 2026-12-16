// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-purple; icon-glyph: magic;

/*
 * ZeroLife — Become 1% better every day.
 * Scriptable home-screen widget · Made with ❤️ by Het
 *
 * One script, two widgets (long-press the widget → Edit Widget → Parameter):
 *   checklist → Daily Discipline                (small · medium · large)
 *   overview  → Personal Progress & Motivation  (small · medium · large)
 * plus a Shortcuts mode: run from the Shortcuts app ("Run Script" with a dictionary parameter)
 * it logs or reads data through the separate Shortcuts token and returns a short result.
 *
 * Contracts: docs/CONTRACTS.md §2–§4 and docs/V2_CONTRACTS.md §B–§D, §G. This file holds no
 * secrets and no URLs: the Supabase URL, anon key, app URL and tokens are written to the iOS
 * Keychain when you pair.
 *
 * Sections
 *   0. Constants & design tokens
 *   1. Pure logic — no Scriptable globals (unit-tested in Node: widget/test/widget.test.mjs)
 *   2. Storage & network (FileManager, Keychain, Request)
 *   3. Drawing (DrawContext: background, rings, dots) with an on-disk image cache
 *   4. Widgets (checklist / overview / messages)
 *   5. In-app actions (deep links) and the menu
 *   6. Entry point
 */
'use strict';

/* ═══════════════════════════ 0. Constants & design tokens ═══════════════════════════ */

const ZL = {
  version: '2.0.0',
  design: 'og1', // bump to invalidate cached background / ring images
  dir: 'zerolife',
  // Widget scope. Unpairing the widget removes exactly these.
  keys: {
    url: 'zerolife.v1.supabaseUrl',
    key: 'zerolife.v1.anonKey',
    app: 'zerolife.v1.appUrl',
    token: 'zerolife.v1.deviceToken',
    link: 'zerolife.v1.linkKey', // per-install secret carried by tap links (k=); never sent to the server
  },
  // Shortcuts scope (V2_CONTRACTS §D), kept apart so pairing or unpairing one never touches the other.
  shortcutKeys: {
    url: 'zerolife.v1.shortcutSupabaseUrl',
    key: 'zerolife.v1.shortcutAnonKey',
    app: 'zerolife.v1.shortcutAppUrl',
    token: 'zerolife.v1.shortcutToken',
  },
  coalesceMs: 10 * 60 * 1000, // reuse a cached snapshot younger than this
  staleMs: 3 * 60 * 60 * 1000, // "Cached · 3h ago"
  refreshMs: 60 * 60 * 1000, // refreshAfterDate (iOS decides the real time)
  rotateMinDefault: 45, // quote rotation window in minutes (V2 §A quotes.engine defaults)
  rotateMaxDefault: 120,
  recentQuotes: 30, // a new pick avoids the last 30 shown here (V2 §B)
  v1RetryMs: 24 * 60 * 60 * 1000, // backend without snapshot_v2: use v1, try v2 again after a day
  maxPaise: 1e9, // Shortcuts expense ceiling (₹1 crore) — keeps amounts exact integers
  packMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
  packRetryMs: 6 * 60 * 60 * 1000,
  packMaxChars: 4 * 1024 * 1024,
  opMaxAgeMs: 2 * 24 * 60 * 60 * 1000, // queued offline taps older than this are dropped
  timeoutS: 10,
  flushMax: 12,
  defaultThreshold: 0.75,
  defaultOfficeEnd: '18:30',
  defaultTz: 'Asia/Kolkata',
  imgCacheMax: 90,
};

// wrong_scope: a Shortcuts token in the widget slot (or the reverse) — re-pair, but nothing is wiped.
const AUTH_ERRORS = ['invalid_token', 'expired', 'revoked', 'http_auth', 'wrong_scope'];
/** The token itself is dead: the device counts as unpaired and its cached data is wiped. */
const DEAD_TOKEN = ['invalid_token', 'expired', 'revoked'];
const FOREIGN_LINK = "This link didn't come from your ZeroLife widget.";

/** Obsidian Glass (V2_CONTRACTS §G): neutral obsidian and graphite, colour only where it means something. */
const T = {
  bg: '#101117', // obsidian
  bgDeep: '#0C0D12',
  bgMid: '#13141B',
  surface: '#1D1E26', // graphite glass
  glassTop: '#272832',
  edge: '#FFFFFF', // hairlines, at low alpha
  lav: '#BB9BE9', // brand lavender: wordmark, Undo
  lavBright: '#CBADFF',
  gold: '#D6BD88', // champagne: caps labels, accent line
  text: '#F4F4F7',
  text2: '#9D9EAB', // neutral grey, ≈ 7:1 on obsidian
  weight: '#BD9DEB', // lavender
  expenses: '#E4AB96', // coral / peach
  reading: '#DDC18C', // champagne gold
  gym: '#92CDB0', // mint / emerald
  heart: '#FF4D6D',
  quote: '#F5EFDF', // warm ivory, quotes only
  warn: '#EE8A78', // over-budget tint (peach pushed towards red)
};

/** Signature routine-ring gradient, by position on the ring (0 = 12 o'clock, 1 = full). */
const SIG = [[0, '#8864F9'], [0.36, '#CBADFF'], [0.7, '#F3A6DC'], [1, '#FFE4AC']];

/** Metallic metric rings: deep → module colour → highlight, spread over the drawn arc. */
const METAL = {
  '#BD9DEB': [[0, '#8F78E0'], [0.55, '#BD9DEB'], [1, '#EDE2FF']],
  '#E4AB96': [[0, '#D5826A'], [0.55, '#E4AB96'], [1, '#FFE0D2']],
  '#DDC18C': [[0, '#BE9852'], [0.55, '#DDC18C'], [1, '#FFEBC0']],
  '#92CDB0': [[0, '#4DB386'], [0.55, '#92CDB0'], [1, '#D2F6E4']],
  '#EE8A78': [[0, '#D45A4A'], [0.55, '#EE8A78'], [1, '#FFB8AB']],
};

/** Routine activity colours (V2_CONTRACTS §G), by activity kind. Custom activities use lavender. */
const ACTIVITY_COLORS = {
  sleep: '#A8A5FF',
  walk: '#C5EC95',
  read: '#F8CF85',
  growth: '#F3A2D7',
  cyber: '#83C8FF',
  gym: '#82E3B1',
  explore: '#91DFE6',
  bedtime: '#C5A4FF',
};

const ICONS = {
  moon: 'moon.stars.fill',
  walk: 'figure.walk',
  book: 'book.fill',
  mic: 'mic.fill',
  shield: 'lock.shield.fill',
  dumbbell: 'dumbbell.fill',
  compass: 'safari.fill',
  bed: 'bed.double.fill',
  heart: 'heart.fill',
  water: 'drop.fill',
  brain: 'brain.head.profile',
  pen: 'pencil.line',
  run: 'figure.run',
  music: 'music.note',
  leaf: 'leaf.fill',
  code: 'chevron.left.forwardslash.chevron.right',
  star: 'star.fill',
  check: 'checkmark.circle.fill',
  // Extra keys the app's icon picker offers (src/ui/icons.tsx ACTIVITY_ICON_KEYS).
  coffee: 'cup.and.saucer.fill',
  sunrise: 'sunrise.fill',
  idea: 'lightbulb.fill',
  feather: 'pencil.tip',
  telescope: 'binoculars.fill',
  globe: 'globe',
  briefcase: 'briefcase.fill',
  smile: 'face.smiling',
};


const CATEGORY_LABELS = {
  discipline: 'Discipline',
  consistency: 'Consistency',
  gym_fitness: 'Gym & Fitness',
  confidence_courage: 'Confidence & Courage',
  life_purpose: 'Life & Purpose',
  mental_strength: 'Mental Strength',
  patience_resilience: 'Patience & Resilience',
  productivity_focus: 'Productivity & Focus',
  self_improvement: 'Self-Improvement',
  success_ambition: 'Success & Ambition',
  rest_balance: 'Rest & Balance',
  knowledge_learning: 'Knowledge & Learning',
  mindful_spending: 'Mindful Spending',
  gratitude: 'Gratitude',
  fresh_start: 'Fresh Starts',
  humility: 'Humility',
  custom: 'Personal',
};
const CUSTOM_MAX = 200; // CONTRACTS §3: snapshot quotes.custom holds at most 200 items

/** ZeroWisdom context tags (V2_CONTRACTS §B, fixed vocabulary). */
const WISDOM_TAGS = ['missed_gym', 'repeat_missed_gym', 'gym_target_met', 'short_sleep', 'late_bedtime', 'missed_walk', 'missed_reading',
  'missed_cyber', 'missed_growth', 'over_budget', 'many_missed', 'all_done', 'long_streak', 'rest_day', 'goal_achieved', 'normal'];
/** Channel weights for a widget pick. The widget has no 7-day tag history, so the app's pattern share joins context. */
const WISDOM_MIX = { context: 70, gita: 20, random: 10 };

const GYM_QUOTE_CATS = ['gym_fitness', 'discipline', 'consistency'];
const GYM_GITA_CATS = ['discipline', 'self_control', 'focus_on_actions'];

/** Used only when the quote pack has never been downloaded. Original lines. */
const FALLBACK_QUOTES = [
  { id: 'f:1', t: 'Small steps, taken daily, quietly become the life you wanted.', c: 'self_improvement', kind: 'quote' },
  { id: 'f:2', t: 'Show up on the ordinary days. That is where the change is made.', c: 'consistency', kind: 'quote' },
  { id: 'f:3', t: 'One percent today is invisible. One percent every day is unmistakable.', c: 'self_improvement', kind: 'quote' },
  { id: 'f:4', t: 'Finish the small thing in front of you. Momentum handles the rest.', c: 'productivity_focus', kind: 'quote' },
  { id: 'f:5', t: 'Be patient with the pace and strict with the practice.', c: 'discipline', kind: 'quote' },
  { id: 'f:6', t: 'The streak is not the goal. The person it builds is.', c: 'consistency', kind: 'quote' },
];

/** iPhone 15 widget sizes in points. */
const FAMILY = {
  small: { w: 158, h: 158 },
  medium: { w: 338, h: 158 },
  large: { w: 338, h: 354 },
};

/*
 * Every measurement used by the renderers. pad = [top, leading, bottom, trailing].
 * Heights add up inside the family height (checked by the Node test's layout estimator).
 */
/**
 * Layout per family (points). Floors (UI review): caps labels ≥ 9 pt, values ≥ 10 pt,
 * other secondary text ≥ 9 pt.
 */
const LAYOUT = {
  checklist: {
    small: {
      pad: [12, 12, 12, 12], word: 11, headH: 14, gap1: 6, ring: 78, lw: 7.5, num: 19, pct: 10, gap2: 7,
      nextH: 25, nextIcon: 20, nextSym: 10, nextCaps: 9, nextTitle: 11.5, sync: 9,
    },
    medium: {
      pad: [12, 14, 11, 14], word: 13, caps: 9, headH: 16, gap1: 5,
      bodyH: 90, ringCol: 84, ring: 78, lw: 7.5, num: 20, pct: 10, streak: 10, colGap: 10,
      cardW: 104, cardH: 90, cardGap: 8, cardPad: 9, icon: 28, iconSym: 13, check: 17, title: 13, sub: 9.5, later: 9,
      gap2: 6, footH: 16, footSide: 92, foot: 9,
    },
    large: {
      pad: [16, 16, 14, 16], word: 15, caps: 9, headH: 18, dateGap: 3, date: 10.5, dateH: 13, gap1: 10,
      heroH: 100, ring: 100, lw: 9.5, num: 28, pct: 11, heroGap: 14, gap2: 10,
      cardW: 148, cardH: 98, cardGap: 10, cardPad: 11, icon: 32, iconSym: 15, check: 20, title: 15, sub: 11, later: 9,
      gap3: 10, chipH: 16, chipGap: 5, chipSym: 10, chipText: 9.5, footH: 14, footSide: 100, foot: 9,
    },
  },
  overview: {
    small: {
      pad: [14, 14, 13, 14], word: 11, headH: 14, caps: 9, gap1: 6, catH: 11, cat: 9, gap2: 4,
      quote: 12.5, lines: 5, linesGita: 4, scale: 0.88, tagGap: 3, tagH: 14, tag: 9, footH: 11, foot: 9, maxLen: 80,
    },
    medium: {
      // Quote first: category row (date + shuffle) → quote → champagne line → four rings → sync + credit.
      pad: [12, 14, 10, 14], catH: 14, cat: 9, date: 9, gap2: 4,
      quote: 13.5, lines: 3, scale: 0.85, ref: 9, refH: 14, tag: 9, lineGap: 6,
      rowH: 34, ring: 34, lw: 3.6, cellW: 76, cellGap: 2, cellPad: 4, label: 9, value: 10.5, center: 10,
      gap3: 6, footH: 11, foot: 9, maxLen: 90,
    },
    large: {
      pad: [16, 16, 14, 16], word: 15, headH: 30, tag: 9, date: 10, gap1: 8, catH: 16, cat: 9, gap2: 8,
      quote: 16.5, lines: 5, scale: 0.85, gap3: 6, refH: 14, ref: 10,
      rowH: 100, ring: 58, lw: 6, ringGap: 5, cellW: 72, cellGap: 6, label: 9, value: 11.5, sub: 9, center: 12.5,
      gap4: 12, gap5: 10, footH: 12, foot: 9, maxLen: 140,
    },
  },
};

/* ═══════════════════════════ 1. Pure logic ═══════════════════════════ */

let __clock = function () { return Date.now(); };
function nowMs() { return __clock(); }

function clamp01(x) { return !(x > 0) ? 0 : x > 1 ? 1 : x; }
function pad2(n) { return (n < 10 ? '0' : '') + n; }
function isNum(x) { return typeof x === 'number' && isFinite(x); }
function numOrNull(x) {
  if (x === null || x === undefined || x === '') return null;
  const n = typeof x === 'number' ? x : Number(x);
  return isFinite(n) ? n : null;
}
function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }

/* ── dates (ISO yyyy-mm-dd strings, tz-safe arithmetic on UTC midnights) ── */

const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function isoValid(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s); }
function isoToMs(iso) { return Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)); }
function msToIso(ms) {
  const d = new Date(ms);
  return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
}
function isoAddDays(iso, n) { return msToIso(isoToMs(iso) + n * DAY_MS); }
function isoDiffDays(a, b) { return Math.round((isoToMs(b) - isoToMs(a)) / DAY_MS); }
function isoDow(iso) { return new Date(isoToMs(iso)).getUTCDay(); }
function fmtDateBadge(iso) { return parseInt(iso.slice(8, 10), 10) + ' ' + MONTHS[+iso.slice(5, 7) - 1].slice(0, 3).toUpperCase(); }
function fmtLongDate(iso) { return WEEKDAYS[isoDow(iso)] + ', ' + parseInt(iso.slice(8, 10), 10) + ' ' + MONTHS[+iso.slice(5, 7) - 1]; }

function parseHM(s, def) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(s || ''));
  if (!m) return def;
  const v = +m[1] * 60 + +m[2];
  return v >= 0 && v < 24 * 60 ? v : def;
}
/** 1110 → "6:30 PM" */
function fmt12(min) {
  let h = Math.floor(min / 60) % 24;
  const m = min % 60;
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return h + ':' + pad2(m) + ' ' + ap;
}

const TZ_OFFSETS = { 'Asia/Kolkata': 330, 'Asia/Calcutta': 330, UTC: 0, 'Etc/UTC': 0, GMT: 0 };
const __tzFormatters = {};
/** Local date + minute-of-day in an IANA zone. Intl first, then a fixed-offset table, then device time. */
function zonedNow(ms, tz) {
  tz = tz || ZL.defaultTz;
  try {
    let f = __tzFormatters[tz];
    if (!f) {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
      });
      __tzFormatters[tz] = f;
    }
    const p = {};
    f.formatToParts(new Date(ms)).forEach(function (x) { p[x.type] = x.value; });
    if (p.year && p.month && p.day && p.hour !== undefined) {
      return { iso: p.year + '-' + p.month + '-' + p.day, min: (+p.hour % 24) * 60 + +p.minute };
    }
  } catch (e) { /* fall through */ }
  const off = TZ_OFFSETS[tz];
  if (off !== undefined) {
    const d = new Date(ms + off * 60000);
    return { iso: msToIso(d.getTime()), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
  }
  const l = new Date(ms);
  return { iso: l.getFullYear() + '-' + pad2(l.getMonth() + 1) + '-' + pad2(l.getDate()), min: l.getHours() * 60 + l.getMinutes() };
}
function fmtTimeInTz(ms, tz) { return fmt12(zonedNow(ms, tz).min); }

function fmtAgo(ms) {
  if (!(ms >= 0)) return 'never';
  const m = Math.floor(ms / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + 'm ago';
  const h = Math.floor(m / 60);
  if (h < 48) return h + 'h ago';
  return Math.floor(h / 24) + 'd ago';
}

/* ── money (Indian digit grouping, implemented by hand — no Intl) ── */

function groupIndian(digits) {
  digits = String(digits);
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  let rest = digits.slice(0, -3);
  const parts = [];
  while (rest.length > 2) { parts.unshift(rest.slice(-2)); rest = rest.slice(0, -2); }
  if (rest) parts.unshift(rest);
  return parts.join(',') + ',' + last3;
}
/**
 * Paise → "₹8,450". Display rule: whole rupees, rounded half-up, unless opts.paise
 * (then "₹1,23,456.78"; ".00" is omitted).
 */
function formatINR(minor, opts) {
  const n = numOrNull(minor);
  if (n === null) return '—';
  const neg = n < 0;
  const abs = Math.round(Math.abs(n));
  let s;
  if (opts && opts.paise) {
    const r = Math.floor(abs / 100);
    const p = abs % 100;
    s = groupIndian(String(r)) + (p ? '.' + pad2(p) : '');
  } else {
    s = groupIndian(String(Math.round(abs / 100)));
  }
  return (neg ? '\u2212' : '') + '\u20B9' + s;
}
function trimZeros(s) { return s.indexOf('.') >= 0 ? s.replace(/\.?0+$/, '') : s; }
/** Short form for tight spaces: ₹8,450 · ₹56K · ₹84.5K · ₹1.23L · ₹2.5Cr */
function formatINRCompact(minor) {
  const n = numOrNull(minor);
  if (n === null) return '—';
  const r = Math.abs(n) / 100;
  const sign = n < 0 ? '\u2212' : '';
  if (r >= 1e7) return sign + '\u20B9' + trimZeros((r / 1e7).toFixed(r >= 1e8 ? 1 : 2)) + 'Cr';
  if (r >= 1e5) return sign + '\u20B9' + trimZeros((r / 1e5).toFixed(2)) + 'L';
  if (r >= 1e4) return sign + '\u20B9' + trimZeros((r / 1e3).toFixed(1)) + 'K'; // ₹84.5K: fits the 76 pt medium cell
  return formatINR(n);
}

/* ── routine, cards and streak (CONTRACTS §2) ── */

const STATUSES = ['pending', 'completed', 'skipped', 'not_applicable'];
function normStatus(s) { return STATUSES.indexOf(s) >= 0 ? s : 'pending'; }

function daySummary(acts, vacation) {
  const out = { e: 0, c: 0, pending: 0, skipped: 0, na: 0, total: 0 };
  (acts || []).forEach(function (a) {
    out.total++;
    const s = normStatus(a && a.status);
    if (s === 'not_applicable') { out.na++; return; }
    out.e++;
    if (s === 'completed') out.c++;
    else if (s === 'skipped') out.skipped++;
    else out.pending++;
  });
  if (vacation) { out.e = 0; out.c = 0; out.pending = 0; out.skipped = 0; }
  return out;
}

function qualifies(e, c, th) { return e > 0 && c / e >= th - 1e-9; }
function thresholdOf(x) { return isNum(x) && x > 0 && x <= 1 ? x : ZL.defaultThreshold; }

function historyOk(h) { return !!(h && isoValid(h.start) && Array.isArray(h.e) && Array.isArray(h.c)); }

/**
 * Current streak (CONTRACTS §2): walk back from today; today counts only if it already
 * qualifies (a pending today never breaks it); e = 0 days are skipped; the first
 * non-qualifying past day ends the streak. `today` = live {e, c} override for todayIso.
 */
function computeStreak(history, threshold, todayIso, today) {
  const th = thresholdOf(threshold);
  if (!historyOk(history)) return today && qualifies(today.e, today.c, th) ? 1 : 0;
  const n = Math.min(history.e.length, history.c.length);
  const ti = isoValid(todayIso) ? isoDiffDays(history.start, todayIso) : n - 1;
  let te = 0, tc = 0;
  if (today) { te = today.e; tc = today.c; } else if (ti >= 0 && ti < n) { te = +history.e[ti] || 0; tc = +history.c[ti] || 0; }
  let streak = qualifies(te, tc, th) ? 1 : 0;
  for (let i = Math.min(ti - 1, n - 1); i >= 0; i--) {
    const e = +history.e[i] || 0;
    const c = +history.c[i] || 0;
    if (e <= 0) continue;
    if (qualifies(e, c, th)) streak++;
    else break;
  }
  return streak;
}

/** Longest run in the history window, same rules (today never breaks a run). */
function bestStreak(history, threshold, todayIso, today) {
  const th = thresholdOf(threshold);
  const cur = computeStreak(history, th, todayIso, today);
  if (!historyOk(history)) return cur;
  const n = Math.min(history.e.length, history.c.length);
  const ti = isoValid(todayIso) ? isoDiffDays(history.start, todayIso) : n - 1;
  let run = 0, best = 0;
  for (let i = 0; i < n && i <= ti; i++) {
    let e = +history.e[i] || 0, c = +history.c[i] || 0;
    if (i === ti && today) { e = today.e; c = today.c; }
    if (e <= 0) continue;
    if (qualifies(e, c, th)) { run++; if (run > best) best = run; } else if (i !== ti) run = 0;
  }
  return Math.max(best, cur);
}

/**
 * Everything the Daily Discipline widget shows, derived from a snapshot.
 * now = zonedNow(...) in the snapshot's tz.
 */
function checklistModel(snap, now) {
  const r = (snap && snap.routine) || {};
  const acts = (Array.isArray(r.activities) ? r.activities : []).filter(function (a) { return a && a.id; });
  const date = isoValid(snap && snap.date) ? snap.date : now.iso;
  const sum = daySummary(acts, !!r.vacation);
  const th = thresholdOf(r.streak_threshold);
  const live = { e: sum.e, c: sum.c };
  const streak = computeStreak(r.history, th, date, live);
  const best = bestStreak(r.history, th, date, live);
  const officeEnd = parseHM(r.office && r.office.end, parseHM(ZL.defaultOfficeEnd, 1110));
  const dayOffset = isoDiffDays(date, now.iso); // > 0: snapshot is from an earlier day
  const beforeOfficeEnd = dayOffset <= 0 && now.min < officeEnd;
  const pending = r.vacation ? [] : acts.filter(function (a) { return normStatus(a.status) === 'pending'; });
  const cards = pending.slice(0, 2).map(function (a) {
    return {
      id: String(a.id), short: a.short || a.name || a.id, sub: a.sub || '', icon: a.icon || '', kind: a.kind || 'custom', block: a.block || 'anytime',
      later: beforeOfficeEnd && a.block === 'evening',
      laterLabel: 'After ' + fmt12(officeEnd),
    };
  });
  let state = 'active';
  if (r.vacation) state = 'vacation';
  else if (sum.e === 0) state = 'rest';
  else if (sum.pending === 0) state = sum.c === sum.e ? 'done' : 'wrapped';
  return {
    state: state,
    date: date,
    dayOffset: dayOffset,
    c: sum.c, e: sum.e, pending: sum.pending, skipped: sum.skipped, na: sum.na,
    pct: sum.e ? sum.c / sum.e : 0,
    qualifiesToday: qualifies(sum.e, sum.c, th),
    streak: streak, best: best, threshold: th,
    cards: cards,
    placeholder: state === 'active' && cards.length === 1,
    next: cards[0] || null,
    dots: acts.map(function (a) { return { id: a.id, short: a.short || a.name || a.id, status: normStatus(a.status), kind: a.kind || 'custom' }; }),
    lastOp: r.last_op || null,
    officeEnd: officeEnd,
  };
}

/* ── optimistic updates (applied to the cached snapshot after a tap) ── */

function findActivity(snap, id) {
  const acts = snap && snap.routine && Array.isArray(snap.routine.activities) ? snap.routine.activities : [];
  for (let i = 0; i < acts.length; i++) if (acts[i] && acts[i].id === id) return acts[i];
  return null;
}
/** op = { a, s, op, d, at, prev? } */
function applySetStatus(snap, op) {
  if (!snap || !snap.routine || snap.date !== op.d || !findActivity(snap, op.a)) return snap;
  const out = clone(snap);
  const act = findActivity(out, op.a);
  const prev = op.prev ? normStatus(op.prev) : normStatus(act.status);
  act.status = normStatus(op.s);
  out.routine.last_op = { op_id: op.op, activity_id: op.a, prev_status: prev, new_status: act.status, at: op.at || null };
  return out;
}
/** Undo target descriptor from a snapshot's last_op. */
function targetFromLastOp(lo) {
  return lo && lo.op_id ? { op: String(lo.op_id), a: lo.activity_id || null, prev: lo.prev_status || null, next: lo.new_status || null } : null;
}
/**
 * Optimistic undo. tgt = { op, a?, prev?, next? } (the tap being undone) or null (= whatever
 * the snapshot's last_op is, which is what the server reverts when no target is sent).
 */
function applyUndo(snap, d, tgt) {
  if (!snap || !snap.routine || snap.date !== d) return snap;
  const lo = snap.routine.last_op || null;
  let t = tgt && tgt.op ? tgt : targetFromLastOp(lo);
  if (!t) return snap;
  const out = clone(snap);
  if (lo && lo.op_id === t.op) {
    t = targetFromLastOp(lo);
    out.routine.last_op = null;
  }
  const act = t.a ? findActivity(out, t.a) : null;
  if (act && t.prev && normStatus(act.status) === normStatus(t.next || 'completed')) act.status = normStatus(t.prev);
  return out;
}
/** Server-confirmed undo: set the reverted activity's status; clear last_op if it was that op. */
function applyServerUndo(snap, d, activityId, status, targetOp) {
  if (!snap || !snap.routine || snap.date !== d) return snap;
  const out = clone(snap);
  const act = findActivity(out, activityId);
  if (act && status) act.status = normStatus(status);
  const lo = out.routine.last_op;
  if (!targetOp || (lo && lo.op_id === targetOp)) out.routine.last_op = null;
  return out;
}
/** Re-applies not-yet-sent queued taps on top of a fresh snapshot. */
function applyQueue(snap, queue) {
  let s = snap;
  (queue || []).forEach(function (q) {
    if (q.kind === 'undo') s = applyUndo(s, q.d, q.tgt || null);
    else s = applySetStatus(s, { a: q.a, s: q.s, op: q.op, d: q.d, at: q.atIso });
  });
  return s;
}

/* ── this device's own taps (so an undo can name the tap it reverts) ── */

/** taps = [{ op, d, a, prev, next, at }] newest last; keeps today/yesterday only, ≤ 30. */
function recordTap(taps, tap, todayIso) {
  const minDate = isoAddDays(todayIso, -1);
  return (taps || []).filter(function (t) { return t && t.op !== tap.op && isoValid(t.d) && t.d >= minDate; }).concat([tap]).slice(-30);
}
function forgetTap(taps, op) { return (taps || []).filter(function (t) { return t && t.op !== op; }); }
/**
 * Which set_status op an undo for date d should revert:
 * 1. the newest tap this device made for d that is not undone yet (incl. queued / flushed offline taps),
 * 2. else the snapshot's last_op for d (the server's latest un-undone tap, any device),
 * 3. else the op id the widget showed when it rendered the Undo link (`t`),
 * 4. else null → the request omits p_target_op_id (server reverts the latest op).
 */
function undoTarget(taps, snap, d, hint) {
  const own = (taps || []).filter(function (t) { return t && t.d === d && validServerOpId(t.op); });
  if (own.length) { const t = own[own.length - 1]; return { op: t.op, a: t.a || null, prev: t.prev || null, next: t.next || 'completed', src: 'own' }; }
  const lo = snap && snap.routine && snap.date === d ? snap.routine.last_op : null;
  if (lo && validServerOpId(lo.op_id)) return Object.assign(targetFromLastOp(lo), { src: 'snapshot' });
  if (validServerOpId(hint)) return { op: hint, a: null, prev: null, next: null, src: 'link' };
  return null;
}

/* ── offline op queue ── */

/** Drops ops the server would refuse (date before yesterday) or older than 2 days. */
function pruneQueue(queue, todayIso, now) {
  const minDate = isoAddDays(todayIso, -1);
  const keep = [], dropped = [];
  (queue || []).forEach(function (q) {
    if (!q || !isoValid(q.d) || q.d < minDate || !(now - (q.at || 0) <= ZL.opMaxAgeMs)) dropped.push(q);
    else keep.push(q);
  });
  return { keep: keep, dropped: dropped };
}
function queueAdd(queue, op) {
  queue = queue || [];
  if (queue.some(function (q) { return q.op === op.op; })) return queue;
  return queue.concat([op]).slice(-50);
}
/**
 * Undo of a tap that is still queued (not confirmed by the server): remove it from the queue.
 * → { queue, removed } — `removed.tried` means the tap may already have reached the server, so
 * the caller still queues an undo that targets it (the server answers nothing_to_undo if not).
 */
function cancelQueuedSet(queue, targetOp) {
  const idx = targetOp ? (queue || []).findIndex(function (q) { return q.kind === 'set' && q.op === targetOp; }) : -1;
  if (idx < 0) return { queue: queue || [], removed: null };
  return { queue: queue.slice(0, idx).concat(queue.slice(idx + 1)), removed: queue[idx] };
}

/* ── links & ids ── */

function buildRunUrl(scriptName, params) {
  let u = 'scriptable:///run/' + encodeURIComponent(scriptName || 'ZeroLife');
  const keys = Object.keys(params || {}).filter(function (k) { return params[k] !== undefined && params[k] !== null; });
  if (keys.length) u += '?' + keys.map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(String(params[k])); }).join('&');
  return u;
}
/** Short random op id: "w" + base36 time + 6 random base36 chars. Never derived from the token. */
function makeOpId(now, rnd) {
  rnd = rnd || Math.random;
  let r = '';
  for (let i = 0; i < 6; i++) r += Math.floor(rnd() * 36).toString(36);
  return 'w' + Math.floor(now).toString(36) + r;
}
function validOpId(s) { return typeof s === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(s); }
/** Server-side op id format (CONTRACTS §3): ids from other devices / the snapshot. */
function validServerOpId(s) { return typeof s === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(s); }
/** p_shown_quote format (CONTRACTS §3); anything else would make the snapshot call fail. */
function validQuoteId(s) { return typeof s === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(s); }

/* ── tap-link authenticity (k=) ── */

/**
 * New per-install link key: 64 lower-case hex chars from two UUID.string() values (Foundation
 * UUIDs, ≈ 244 random bits), each nibble also XOR-ed with Math.random as defence in depth.
 * `uuid` / `rnd` are injected so the logic is testable.
 */
function newLinkKey(uuid, rnd) {
  const hex = (String(uuid()) + String(uuid())).toLowerCase().replace(/[^0-9a-f]/g, '');
  let out = '';
  for (let i = 0; i < hex.length && out.length < 64; i++) out += (parseInt(hex[i], 16) ^ Math.floor(rnd() * 16)).toString(16);
  return out;
}
function validLinkKey(k) { return typeof k === 'string' && /^[0-9a-f]{32,128}$/.test(k); }
/** Constant-time string comparison (time depends only on the expected length). */
function safeEqual(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string' || !expected.length) return false;
  let diff = given.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) diff |= (given.charCodeAt(i) | 0) ^ expected.charCodeAt(i);
  return diff === 0;
}

/**
 * A done link's op id is fixed when the widget is drawn, and iOS may not redraw for a while.
 * → 'duplicate' (the same tap again: idempotent, nothing sent), 'reuse' (never used: send it),
 * 'fresh' (used before but that tap was undone since: send under a new op id, else the server
 * would just replay the old, undone result).
 */
function doneLinkState(meta, queue, op) {
  meta = meta || {};
  const own = function (x) { return x && (x.op === op || x.src === op); };
  if ((meta.taps || []).some(own)) return 'duplicate';
  if ((queue || []).some(function (x) { return x && x.kind === 'set' && own(x); })) return 'duplicate';
  return (meta.recentOps || []).indexOf(op) >= 0 ? 'fresh' : 'reuse';
}
/**
 * Same for an undo link: 'duplicate' if it already ran and no tap was made for that day since,
 * 'fresh' if a newer tap exists (the user wants to undo that one), else 'reuse'.
 */
function undoLinkState(meta, queue, op, d) {
  meta = meta || {};
  const recs = (meta.undos || []).filter(function (u) { return u && (u.op === op || u.src === op); });
  const used = recs.length > 0 || (meta.recentOps || []).indexOf(op) >= 0 || (queue || []).some(function (x) { return x && x.op === op; });
  if (!used) return 'reuse';
  const since = recs.length ? recs[recs.length - 1].at : Infinity;
  return (meta.taps || []).some(function (t) { return t && t.d === d && t.at > since; }) ? 'fresh' : 'duplicate';
}
function recordUndo(undos, u) {
  return (undos || []).filter(function (x) { return x && x.op !== u.op; }).concat([u]).slice(-30);
}
function validActivityId(s) { return typeof s === 'string' && /^[A-Za-z0-9_:.-]{1,120}$/.test(s); }

/* ── sync indicator ── */

/**
 * o = { paired, fetchedAt, lastAttemptOk, lastError, authError, queueLen, notice, now, tz }
 * → { kind, label, color }
 */
function syncStatus(o) {
  // `short` = compact form for small headers (dot colour + this); null when fresh.
  if (!o.paired) return { kind: 'unpaired', label: 'Not paired', color: T.text2, short: 'Setup' };
  if (o.authError) return { kind: 'repair', label: 'Re-pair needed', color: T.expenses, short: 'Re-pair' };
  if (o.queueLen > 0) return { kind: 'pending', label: o.queueLen + ' pending sync', color: T.gold, short: o.queueLen + ' pending' };
  if (!o.fetchedAt) return { kind: 'offline', label: 'Offline', color: T.text2, short: 'Offline' };
  const age = o.now - o.fetchedAt;
  const stale = age > ZL.staleMs;
  if (o.lastAttemptOk === false) {
    const word = o.lastError && o.lastError !== 'network' && o.lastError !== 'server' ? 'Sync issue' : 'Offline';
    return stale ? { kind: 'stale', label: word + ' \u00B7 ' + fmtAgo(age), color: T.gold, short: fmtAgo(age) } : { kind: 'offline', label: word, color: T.text2, short: word };
  }
  if (stale) return { kind: 'stale', label: 'Cached \u00B7 ' + fmtAgo(age), color: T.gold, short: fmtAgo(age) };
  if (o.notice && o.notice.text && o.notice.until > o.now) return { kind: 'notice', label: o.notice.text, color: T.gold, short: 'Notice' };
  return { kind: 'fresh', label: 'Synced ' + fmtTimeInTz(o.fetchedAt, o.tz), color: T.gym, short: null };
}

/* ── metrics (overview) ── */

function fmtKg(x) { return x.toFixed(1) + ' kg'; }
function pctLabel(p) { return (p >= 1 ? 100 : Math.min(99, Math.round(p * 100))) + '%'; }

function baseMetric(key, label, short, color, icon) {
  return { key: key, label: label, short: short, color: color, icon: icon, state: 'empty', v: null, center: null, value: '\u2014', valueCompact: null, sub: '' };
}
function hiddenMetric(m) {
  m.state = 'hidden'; m.v = null; m.center = null; m.value = 'Hidden'; m.sub = 'Private'; m.icon = 'lock.fill';
  return m;
}

/**
 * Weight progress, V2_CONTRACTS §H — the one rule shared with the app and the snapshot's
 * weight.progress: loss (start − cur) / (start − target), gain (cur − start) / (target − start),
 * both clamped to 0–1 and null when the span is ≤ 0 or a value is missing; maintain
 * 1 − |cur − target| / 2, clamped (a ±2 kg band; start is not used).
 */
function weightProgress(mode, cur, start, target) {
  if (cur === null || target === null) return null;
  if (mode === 'maintain') return clamp01(1 - Math.abs(cur - target) / 2);
  if (start === null) return null;
  const span = mode === 'gain' ? target - start : start - target;
  if (!(span > 0)) return null;
  return clamp01((mode === 'gain' ? cur - start : start - cur) / span);
}
/**
 * Weight cell. Progress = the snapshot's weight.progress when the field is sent (number or null),
 * else weightProgress() on the same inputs (start_kg already falls back to the earliest weigh-in
 * server-side). "Set goal" only when there is no target; a target without a usable span shows the
 * distance to it.
 */
function weightMetric(w) {
  const m = baseMetric('weight', 'Weight', 'Weight', T.weight, 'scalemass.fill');
  if (w && w.hidden) return hiddenMetric(m);
  const cur = numOrNull(w && w.current_kg);
  const start = numOrNull(w && w.start_kg);
  const target = numOrNull(w && w.target_kg);
  const mode = w && (w.mode === 'gain' || w.mode === 'maintain') ? w.mode : 'loss';
  if (cur === null) { m.sub = target === null ? 'Set goal' : 'No log yet'; return m; }
  m.value = fmtKg(cur);
  m.valueCompact = cur.toFixed(1) + 'kg';
  if (target === null) { m.state = 'nogoal'; m.sub = 'Set goal'; return m; }
  const sent = Object.prototype.hasOwnProperty.call(w, 'progress') ? w.progress : undefined;
  const p = isNum(sent) ? clamp01(sent) : sent === null ? null : weightProgress(mode, cur, start, target);
  const toGoal = Math.abs(cur - target);
  const span = start === null ? null : mode === 'gain' ? target - start : start - target;
  if (mode === 'maintain') {
    m.sub = toGoal < 0.05 ? 'On target' : '\u00B1' + toGoal.toFixed(1) + ' kg from goal';
  } else if (span !== null && span > 0) {
    const delta = mode === 'gain' ? cur - start : start - cur;
    m.sub = mode === 'gain'
      ? (delta >= 0 ? '+' + delta.toFixed(1) + ' kg gained' : '\u2212' + (-delta).toFixed(1) + ' kg')
      : (delta >= 0 ? '\u2212' + delta.toFixed(1) + ' kg lost' : '+' + (-delta).toFixed(1) + ' kg');
  } else {
    m.sub = toGoal < 0.05 ? 'On target' : toGoal.toFixed(1) + ' kg to goal';
  }
  if (p === null) { m.state = 'nogoal'; return m; } // no ring value; the line above says where you stand
  m.state = 'ok'; m.v = p; m.center = pctLabel(p);
  return m;
}

/** Expenses: % of budget used; over budget → full warning ring + "Over"; no budget → spend only. Never savings. */
function expenseMetric(x) {
  const m = baseMetric('expenses', 'Expenses', 'Spent', T.expenses, 'indianrupeesign');
  if (x && x.hidden) return hiddenMetric(m);
  const spent = numOrNull(x && x.month_minor);
  const budget = numOrNull(x && x.budget_minor);
  if (spent === null) { m.sub = 'This month'; return m; }
  m.value = formatINR(spent);
  m.valueCompact = formatINRCompact(spent);
  if (budget !== null && budget > 0) {
    if (spent > budget) {
      m.state = 'over'; m.v = 1; m.center = 'Over'; m.color = T.warn;
      m.sub = formatINR(spent - budget) + ' over';
    } else {
      m.state = 'ok'; m.v = clamp01(spent / budget); m.center = pctLabel(m.v);
      m.sub = 'of ' + formatINR(budget);
    }
  } else {
    m.state = 'nobudget'; m.v = 0; m.center = null; m.sub = 'This month';
  }
  return m;
}

function readingMetric(r) {
  const m = baseMetric('reading', 'Reading', 'Book', T.reading, 'book.fill'); // short label: the medium row is 4 × 76 pt
  if (r && r.hidden) return hiddenMetric(m);
  if (!r) { m.value = 'Add book'; m.v = 0; return m; }
  const cur = numOrNull(r.current_page);
  const total = numOrNull(r.total_pages);
  if (cur === null) { m.value = 'Add book'; m.v = 0; return m; }
  m.valueCompact = 'p. ' + Math.round(cur); // "130/320" would shrink and make the row uneven
  m.sub = r.title ? String(r.title) : r.title_hidden ? 'Current book' : 'pages'; // hideReadingTitle → "Current book" (app wording)
  if (total !== null && total > 0) {
    m.state = 'ok'; m.v = clamp01(cur / total); m.center = pctLabel(m.v);
    m.value = Math.round(cur) + '/' + Math.round(total);
  } else {
    m.state = 'nogoal'; m.value = 'p. ' + Math.round(cur);
  }
  return m;
}

function gymMetric(g) {
  const m = baseMetric('gym', 'Gym', 'Gym', T.gym, 'dumbbell.fill');
  if (g && g.hidden) return hiddenMetric(m);
  const count = numOrNull(g && g.month_count);
  const target = numOrNull(g && g.month_target);
  if (count === null) { m.sub = 'This month'; return m; }
  m.sub = 'this month';
  if (target !== null && target > 0) {
    m.state = 'ok'; m.v = clamp01(count / target); m.center = pctLabel(m.v);
    m.value = Math.round(count) + '/' + Math.round(target);
  } else {
    m.state = 'nogoal'; m.value = Math.round(count) + (count === 1 ? ' day' : ' days');
  }
  return m;
}

function overviewModel(snap) {
  snap = snap || {};
  return { metrics: [weightMetric(snap.weight), expenseMetric(snap.expenses), readingMetric(snap.reading), gymMetric(snap.gym)] };
}

/* ── quotes: pool and ZeroWisdom selection (V2_CONTRACTS §B) ── */

/** 32-bit FNV-1a over UTF-16 code units (V2_CONTRACTS §B; same as the app's wisdomEngine.fnv1a). */
function fnv1a32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
/** The same hash as 8 hex chars (local ids and cache keys). */
function fnv1a(str) { return ('0000000' + fnv1a32(str).toString(16)).slice(-8); }
function mulberry32(a) {
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Validates a downloaded pack and keeps only the fields the widget needs. */
function compactPack(p) {
  if (!p || typeof p !== 'object') return null;
  const okItem = function (q) { return q && typeof q.id === 'string' && q.id && typeof q.t === 'string' && q.t.trim(); };
  const quotes = (Array.isArray(p.quotes) ? p.quotes : []).filter(okItem).map(function (q) {
    return { id: q.id, t: q.t.trim(), c: typeof q.c === 'string' ? q.c : '' };
  });
  const gita = (Array.isArray(p.gita) ? p.gita : []).filter(okItem).map(function (g) {
    return { id: g.id, t: g.t.trim(), ref: typeof g.ref === 'string' ? g.ref : '', cats: Array.isArray(g.cats) ? g.cats.filter(function (c) { return typeof c === 'string'; }) : [] };
  });
  if (!quotes.length && !gita.length) return null;
  return { version: String(p.version || ''), quotes: quotes, gita: gita, tagMap: normTagMap(p.tagMap) };
}

/**
 * The user's own quotes from snapshot.quotes.custom ([{ id, t, c }], ≤ 200, already sanitised
 * by the server; re-checked here). `id` is the user's id (so `hidden` applies); a quote with no
 * usable id gets a local one derived from its text (`local: true`, never reported to the server).
 */
function normCustomQuotes(list) {
  const out = [];
  const used = {};
  (Array.isArray(list) ? list : []).forEach(function (q) {
    if (out.length >= CUSTOM_MAX || !q || typeof q !== 'object' || typeof q.t !== 'string' || !q.t.trim()) return;
    const t = q.t.trim().slice(0, 280);
    let id = typeof q.id === 'string' || (typeof q.id === 'number' && isFinite(q.id)) ? String(q.id).slice(0, 64) : '';
    let local = false;
    if (!id || used[id]) { id = 'cq:' + fnv1a(t); local = true; }
    for (let n = 2; used[id]; n++) id = 'cq:' + fnv1a(t) + ':' + n;
    used[id] = true;
    out.push({ id: id, t: t, c: typeof q.c === 'string' && q.c ? q.c.slice(0, 32) : 'custom', kind: 'custom', local: local });
  });
  return out;
}

/**
 * Pool by quotes.mode (CONTRACTS §3 snapshot.quotes), hidden ids excluded. Mirrors the app's
 * buildPool (src/domain/quotes.ts): the user's own quotes join `general`, `mixed` and `custom`
 * (custom = selected categories, Gita if selected, plus own quotes; nothing selected and no own
 * quotes → general).
 */
function buildQuotePool(pack, cfg) {
  cfg = cfg || {};
  const mode = cfg.mode || 'mixed';
  const hidden = {};
  (Array.isArray(cfg.hidden) ? cfg.hidden : []).forEach(function (id) { hidden[id] = true; });
  const cats = Array.isArray(cfg.categories) ? cfg.categories : [];
  const Q = pack && Array.isArray(pack.quotes) ? pack.quotes : [];
  const G = pack && Array.isArray(pack.gita) ? pack.gita : [];
  const pool = [];
  const seen = {};
  const addQ = function (filter) {
    Q.forEach(function (q) {
      if (!q || hidden[q.id] || seen[q.id] || !q.t || (filter && !filter(q))) return;
      seen[q.id] = true;
      pool.push({ id: q.id, t: q.t, c: q.c || '', kind: 'quote' });
    });
  };
  const addG = function (filter) {
    G.forEach(function (g) {
      if (!g || hidden[g.id] || seen[g.id] || !g.t || (filter && !filter(g))) return;
      seen[g.id] = true;
      pool.push({ id: g.id, t: g.t, c: 'gita', ref: g.ref || '', cats: Array.isArray(g.cats) ? g.cats : [], kind: 'gita' });
    });
  };
  const addC = function () {
    normCustomQuotes(cfg.custom).forEach(function (q) {
      if (hidden[q.id] || seen[q.id]) return;
      seen[q.id] = true;
      pool.push(q);
    });
  };
  if (mode === 'general') { addQ(); addC(); }
  else if (mode === 'gita') addG();
  else if (mode === 'gym_discipline') {
    addQ(function (q) { return GYM_QUOTE_CATS.indexOf(q.c) >= 0; });
    addG(function (g) { return (g.cats || []).some(function (c) { return GYM_GITA_CATS.indexOf(c) >= 0; }); });
  } else if (mode === 'custom') {
    addQ(function (q) { return cats.indexOf(q.c) >= 0; });
    if (cats.indexOf('gita') >= 0) addG();
    addC();
    if (!pool.length) addQ();
  } else { addQ(); addG(); addC(); }
  return pool;
}

function quotePoolKey(cfg, packVersion) {
  cfg = cfg || {};
  const own = normCustomQuotes(cfg.custom);
  const parts = [
    cfg.mode || 'mixed',
    (Array.isArray(cfg.categories) ? cfg.categories.slice().sort() : []).join(','),
    (Array.isArray(cfg.hidden) ? cfg.hidden.slice().sort() : []).join(','),
    packVersion || 'fallback',
    own.length ? own.length + ':' + fnv1a(own.map(function (q) { return q.id + '\u0001' + q.t + '\u0001' + q.c; }).join('\u0002')) : '',
  ];
  return fnv1a(parts.join('|'));
}

/** Strictest length limit among overview families seen in the last 6 hours. */
function quoteLimit(fams, family, now) {
  const lim = { small: LAYOUT.overview.small.maxLen, medium: LAYOUT.overview.medium.maxLen, large: LAYOUT.overview.large.maxLen };
  let best = lim[family] || lim.medium;
  Object.keys(fams || {}).forEach(function (f) { if (lim[f] && now - fams[f] < 6 * 3600 * 1000) best = Math.min(best, lim[f]); });
  return best;
}
function gitaRef(q) {
  if (q.ref) return q.ref;
  const m = /^g:(\d+)\.(\d+)/.exec(q.id || '');
  return m ? 'Chapter ' + m[1] + ' \u00B7 Verse ' + m[2] : '';
}
function quoteCategoryLabel(q) {
  if (q.kind === 'gita') return '\u0950  BHAGAVAD GITA';
  const c = String(q.c || '');
  return (CATEGORY_LABELS[c] || (c ? c.replace(/_/g, ' ') : 'Wisdom')).toUpperCase();
}

/* ── ZeroWisdom (V2_CONTRACTS §B): keep the current quote until nextAt, then a weighted pick ── */

/** Context tags: vocabulary strings only, no duplicates, at most 12. */
function normTags(list) {
  const out = [];
  (Array.isArray(list) ? list : []).forEach(function (t) {
    if (typeof t === 'string' && WISDOM_TAGS.indexOf(t) >= 0 && out.indexOf(t) < 0 && out.length < 12) out.push(t);
  });
  return out;
}
/** snapshot.quotes.engine → { contextual, min, max } in whole minutes (defaults 45 / 120; max ≥ min). */
function normEngine(e) {
  e = e && typeof e === 'object' ? e : {};
  const int = function (x, d) { return isNum(x) && x >= 1 && x <= 1440 ? Math.round(x) : d; };
  const min = int(e.min_rotate_min, ZL.rotateMinDefault);
  return { contextual: e.contextual !== false, min: min, max: Math.max(min, int(e.max_rotate_min, ZL.rotateMaxDefault)) };
}
/** nextAt = shown_at + (min + fnv1a(quote_id) % (max − min + 1)) minutes. Same as the app's nextRotationAt. */
function nextRotationAt(quoteId, shownAtMs, min, max) {
  const span = Math.max(0, max - min);
  return shownAtMs + (min + (fnv1a32(String(quoteId)) % (span + 1))) * 60000;
}
/** snapshot.quotes.current → { id, at (ms), tags, source } or null. */
function normCurrent(c) {
  if (!c || typeof c !== 'object' || !validQuoteId(c.id)) return null;
  const at = typeof c.shown_at === 'string' ? Date.parse(c.shown_at) : NaN;
  if (!isFinite(at)) return null;
  return { id: c.id, at: at, tags: normTags(c.tags), source: typeof c.source === 'string' ? c.source.slice(0, 16) : '' };
}
/**
 * The quote that counts as "current": the server's row or this widget's own newer pick (still
 * waiting to be reported). For the same quote the earlier time wins, so reporting a pick does not
 * restart its window.
 */
function effectiveCurrent(local, server) {
  const l = local && validQuoteId(local.id) && isNum(local.at) ? { id: local.id, at: local.at, tags: normTags(local.tags), source: 'widget' } : null;
  if (!server) return l;
  if (!l) return server;
  if (l.id === server.id) return { id: server.id, at: Math.min(l.at, server.at), tags: server.tags.length ? server.tags : l.tags, source: server.source };
  return l.at > server.at ? l : server;
}
/** pack.tagMap → { tag: { quote: [cats], gita: [cats] } } (vocabulary tags only), or null when absent / unusable. */
function normTagMap(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const list = function (a) { return (Array.isArray(a) ? a : []).filter(function (c) { return typeof c === 'string' && c && c.length <= 40; }).slice(0, 40); };
  const out = {};
  let n = 0;
  WISDOM_TAGS.forEach(function (t) {
    const e = m[t];
    if (!e || typeof e !== 'object' || Array.isArray(e)) return;
    out[t] = { quote: list(e.quote), gita: list(e.gita) };
    n++;
  });
  return n ? out : null;
}
function tagCats(tagMap, tags, field) {
  const out = {};
  tags.forEach(function (t) { const e = tagMap && tagMap[t]; (e ? e[field] : []).forEach(function (c) { out[c] = true; }); });
  return out;
}
/**
 * A new pick (V2_CONTRACTS §B, widget side). o = { pool, tags, tagMap, engine, exclude, limit, rng }.
 * Channels: context 70 (pool quotes in the categories the tag map lists for the tags), gita 20
 * (verses in the tags' gita categories, any verse if none match), random 10 (the whole pool).
 * Empty channels give their weight to the others. The ids in `exclude` (the last 30 shown) are
 * skipped; only if that leaves nothing is it relaxed to "not the last one". Within a channel,
 * quotes short enough for every overview size in use are preferred. Without a tag map, or with
 * the engine's contextual switch off, every quote in the pool is equally likely.
 * Deterministic for a given rng. → { q, channel, contextual } or null for an empty pool.
 */
function selectWisdom(o) {
  const pool = (o && o.pool) || [];
  if (!pool.length) return null;
  const rng = o.rng || Math.random;
  const tags = normTags(o.tags);
  const contextual = !!o.tagMap && !(o.engine && o.engine.contextual === false);
  const qc = tagCats(o.tagMap, tags, 'quote');
  const gc = tagCats(o.tagMap, tags, 'gita');
  const build = function (ex) {
    const all = pool.filter(function (q) { return !ex[q.id]; });
    if (!contextual) return [['random', 1, all]];
    const verses = all.filter(function (q) { return q.kind === 'gita'; });
    const matched = verses.filter(function (q) { return (q.cats || []).some(function (c) { return gc[c]; }); });
    return [
      ['context', WISDOM_MIX.context, all.filter(function (q) { return q.kind !== 'gita' && qc[q.c]; })],
      ['gita', WISDOM_MIX.gita, matched.length ? matched : verses],
      ['random', WISDOM_MIX.random, all],
    ];
  };
  const toSet = function (ids) { const m = {}; ids.forEach(function (id) { m[id] = true; }); return m; };
  const exclude = Array.isArray(o.exclude) ? o.exclude : [];
  const any = function (ch) { return ch.some(function (c) { return c[2].length; }); };
  let chans = build(toSet(exclude));
  if (!any(chans)) chans = build(toSet(exclude.slice(-1)));
  if (!any(chans)) chans = build({});
  const live = chans.filter(function (c) { return c[2].length; });
  const total = live.reduce(function (sum, c) { return sum + c[1]; }, 0);
  let r = rng() * total, ch = live[live.length - 1];
  for (let i = 0; i < live.length; i++) { if (r < live[i][1]) { ch = live[i]; break; } r -= live[i][1]; }
  const fits = isNum(o.limit) ? ch[2].filter(function (q) { return q.t.length <= o.limit; }) : [];
  const items = fits.length ? fits : ch[2];
  return { q: items[Math.min(items.length - 1, Math.floor(rng() * items.length))], channel: ch[0], contextual: contextual };
}

/* ── pairing string: ZLPAIR1: + base64url(JSON {u, k, a, c[, t]}) ── */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function b64urlToBytes(s) {
  s = String(s || '').replace(/[\s=]+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]*$/.test(s) || s.length % 4 === 1) return null;
  const out = [];
  let buf = 0, bits = 0;
  for (let i = 0; i < s.length; i++) {
    buf = ((buf << 6) | B64.indexOf(s[i])) & 0xffffff;
    bits += 6;
    if (bits >= 8) { bits -= 8; out.push((buf >> bits) & 0xff); }
  }
  return out;
}
function utf8Decode(b) {
  let s = '', i = 0;
  while (i < b.length) {
    const c = b[i++];
    if (c < 0x80) s += String.fromCharCode(c);
    else if (c >= 0xc0 && c < 0xe0) s += String.fromCharCode(((c & 0x1f) << 6) | (b[i++] & 0x3f));
    else if (c >= 0xe0 && c < 0xf0) s += String.fromCharCode(((c & 0x0f) << 12) | ((b[i++] & 0x3f) << 6) | (b[i++] & 0x3f));
    else if (c >= 0xf0 && c < 0xf8) s += String.fromCodePoint(((c & 0x07) << 18) | ((b[i++] & 0x3f) << 12) | ((b[i++] & 0x3f) << 6) | (b[i++] & 0x3f));
    else s += '\uFFFD';
  }
  return s;
}
function cleanHttpsUrl(s) {
  s = String(s || '').trim().replace(/\/+$/, '');
  return /^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[^\s?#]*)?$/.test(s) ? s : '';
}
function parsePairing(raw) {
  const m = /ZLPAIR1:([A-Za-z0-9_\-+/=]+)/.exec(String(raw || ''));
  if (!m) return { ok: false, error: 'not_found' };
  const bytes = b64urlToBytes(m[1]);
  if (!bytes || !bytes.length) return { ok: false, error: 'bad_encoding' };
  let o;
  try { o = JSON.parse(utf8Decode(bytes)); } catch (e) { return { ok: false, error: 'bad_json' }; }
  if (!o || typeof o !== 'object') return { ok: false, error: 'bad_json' };
  const u = cleanHttpsUrl(o.u);
  const a = o.a ? cleanHttpsUrl(o.a) : '';
  const k = typeof o.k === 'string' ? o.k.trim() : '';
  const c = String(o.c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!u) return { ok: false, error: 'bad_url' };
  if (o.a && !a) return { ok: false, error: 'bad_app_url' };
  if (!/^[A-Za-z0-9._-]{20,4096}$/.test(k)) return { ok: false, error: 'bad_key' };
  if (!/^[A-HJ-NP-Z2-9]{8}$/.test(c)) return { ok: false, error: 'bad_code' };
  // V2_CONTRACTS §D: "t": "shortcuts" marks a Shortcuts code; absent means a widget code.
  let t = 'widget';
  if (o.t !== undefined && o.t !== null && o.t !== 'widget') {
    if (o.t !== 'shortcuts') return { ok: false, error: 'bad_kind' };
    t = 'shortcuts';
  }
  return { ok: true, u: u, k: k, a: a, c: c.slice(0, 4) + '-' + c.slice(4), t: t };
}

/* ── Shortcuts mode (V2_CONTRACTS §D): dictionary parameter → one RPC → one short result ── */

const SHORTCUT_LOG_ACTIONS = ['weight', 'expense', 'reading', 'gym', 'cyber', 'growth', 'water', 'routine'];
const SC = {
  notPaired: 'Not paired — in Scriptable run ZeroLife → Pair Shortcuts.',
  offlineWrite: 'Offline — not saved',
  offlineRead: 'Offline — ZeroLife could not be reached.',
  repair: ' — pair again in Scriptable (ZeroLife → Pair Shortcuts).',
};

/**
 * A value with at most 2 decimals → integer hundredths, or null. Text is read digit by digit
 * ("19.99" → 1999, never 1998.99…). A number is scaled and rounded, but only if it is within
 * 1e-6 of a 2-decimal value: binary drift such as 0.1 + 0.2 = 0.30000000000000004 rounds to 30,
 * while a real third decimal (19.995) is refused. No exponents, commas, signs or blanks.
 */
function hundredths(v) {
  if (typeof v === 'number') {
    if (!isFinite(v) || v < 0 || v > 1e10) return null;
    const x = v * 100, r = Math.round(x);
    return Math.abs(x - r) < 1e-6 ? r : null;
  }
  if (typeof v !== 'string') return null;
  const m = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(v.trim().replace(/^₹\s*/, ''));
  if (!m) return null;
  return parseInt(m[1], 10) * 100 + (m[2] ? parseInt((m[2] + '0').slice(0, 2), 10) : 0);
}
/** Rupees → integer paise (> 0, ≤ ₹1 crore), or null. */
function rupeesToPaise(v) {
  const h = hundredths(v);
  return h !== null && h > 0 && h <= ZL.maxPaise ? h : null;
}
/** Whole number in [min, max] (a number, or digits as text), or null. */
function intParam(v, min, max) {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d{1,9}\s*$/.test(v) ? parseInt(v, 10) : NaN;
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}
/** Optional free text: undefined when absent, null when unusable, else trimmed (≤ max, no control characters). */
function optText(v, max) {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t && t.length <= max && !/[\u0000-\u001F\u007F]/.test(t) ? t : t ? null : undefined;
}
function firstDefined() { for (let i = 0; i < arguments.length; i++) if (arguments[i] !== undefined && arguments[i] !== null && arguments[i] !== '') return arguments[i]; return undefined; }
/** One neutral line: control characters and runs of spaces collapsed, cut to max. */
function oneLine(s, max) { return typeof s === 'string' ? s.replace(/[\u0000-\u001F\u007F\s]+/g, ' ').trim().slice(0, max) : ''; }

/**
 * args.shortcutParameter → { ok, action, fn, payload, op, date, format } or { ok:false, message }.
 * Accepts a dictionary (Shortcuts passes it as an object), its JSON text, or a bare action name.
 * todayIso is only used to resolve "date": "yesterday".
 */
function parseShortcutParam(param, todayIso) {
  const bad = function (why) { return { ok: false, message: 'Invalid input — ' + why + '.' }; };
  let p = param;
  if (typeof p === 'string') {
    const s = p.trim();
    if (s.charAt(0) === '{') { try { p = JSON.parse(s); } catch (e) { return bad('the parameter is not a valid dictionary'); } }
    else p = { action: s };
  }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return bad('pass a dictionary such as {"action": "overview"}');
  const action = typeof p.action === 'string' ? p.action.trim().toLowerCase() : '';
  const fmt = p.format === 'json' || p.format === 'text' ? p.format : action === 'overview' ? 'json' : 'text';
  if (action === 'overview' || action === 'reminders') return { ok: true, action: action, fn: 'zerolife_shortcut_' + action, format: fmt };
  if (SHORTCUT_LOG_ACTIONS.indexOf(action) < 0) return bad(action ? 'unknown action "' + oneLine(action, 20) + '"' : 'missing "action"');
  const out = { ok: true, action: action, fn: 'zerolife_shortcut_log', format: 'text', payload: {}, op: null, date: null };
  const op = firstDefined(p.op);
  if (op !== undefined) {
    if ((typeof op !== 'string' && typeof op !== 'number') || !validServerOpId(String(op))) return bad('"op" must be 1–120 letters, digits or _ . : -');
    out.op = String(op);
  }
  const date = firstDefined(p.date);
  if (date !== undefined && date !== 'today') {
    if (date === 'yesterday') out.date = isoAddDays(todayIso, -1);
    else if (isoValid(date)) out.date = date;
    else return bad('"date" must be "today", "yesterday" or YYYY-MM-DD');
  }
  const pl = out.payload;
  if (action === 'weight') {
    const h = hundredths(firstDefined(p.kg, p.weight));
    if (h === null || h < 2000 || h > 40000) return bad('"kg" must be a weight from 20 to 400, such as 79.4, with at most 2 decimals');
    pl.kg = h / 100;
  } else if (action === 'expense') {
    const minor = rupeesToPaise(firstDefined(p.amount, p.rupees));
    if (minor === null) return bad('"amount" must be rupees above 0 with at most 2 decimals, e.g. 250 or 99.5');
    pl.amount_minor = minor;
    const cat = firstDefined(p.category, p.category_id);
    if (cat !== undefined) { if (typeof cat !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(cat)) return bad('"category" must be a category id such as cat_food'); pl.category_id = cat; }
    const pm = firstDefined(p.payment_method, p.method);
    if (pm !== undefined) { if (typeof pm !== 'string' || !/^[a-z_]{1,24}$/.test(pm)) return bad('"payment_method" must be upi, cash, debit, credit, bank or other'); pl.payment_method = pm; }
    const merchant = optText(p.merchant, 80);
    if (merchant === null) return bad('"merchant" must be text up to 80 characters');
    if (merchant !== undefined) pl.merchant = merchant;
  } else if (action === 'reading') {
    const hasPages = firstDefined(p.pages) !== undefined, hasPage = firstDefined(p.page) !== undefined;
    if (hasPages === hasPage) return bad('give either "pages" (pages read) or "page" (the page you are on)');
    if (hasPages) { const n = intParam(p.pages, 1, 2000); if (n === null) return bad('"pages" must be a whole number from 1 to 2000'); pl.pages = n; }
    else { const n = intParam(p.page, 1, 100000); if (n === null) return bad('"page" must be a whole number from 1'); pl.page = n; }
  } else if (action === 'cyber' || action === 'growth') {
    const n = intParam(firstDefined(p.minutes, p.min), 1, 1440);
    if (n === null) return bad('"minutes" must be a whole number from 1 to 1440');
    pl.minutes = n;
    const topic = optText(p.topic, 64);
    if (topic === null) return bad('"topic" must be text up to 64 characters');
    if (topic !== undefined) pl.topic = topic;
  } else if (action === 'water') {
    const n = intParam(p.ml, 1, 5000);
    if (n === null) return bad('"ml" must be a whole number from 1 to 5000');
    pl.ml = n;
  } else if (action === 'routine') {
    const id = firstDefined(p.activity_id, p.activity);
    if (typeof id !== 'string' || !validActivityId(id)) return bad('"activity_id" must be a routine activity id such as walk');
    pl.activity_id = id;
  }
  return out;
}
/** Server / transport failure → one line. Never includes values or the token. */
function shortcutErrorText(code, write) {
  const map = {
    invalid_token: 'Shortcuts token not recognised' + SC.repair,
    revoked: 'Shortcuts access was revoked' + SC.repair,
    expired: 'Shortcuts access expired after 90 days unused' + SC.repair,
    wrong_scope: 'This is not a Shortcuts token' + SC.repair,
    http_auth: 'The server rejected the app key' + SC.repair,
    rate_limited: 'Too many requests — try again in a few minutes.',
    invalid_action: 'Invalid input — ZeroLife does not know that action.',
    invalid_payload: 'Invalid input — ZeroLife rejected those values.',
    invalid_input: 'Invalid input — ZeroLife rejected those values.',
    invalid_activity: 'Invalid input — that activity is not in your routine.',
    not_eligible: 'Not scheduled for that day — nothing saved.',
  };
  return map[code] || (write ? 'Not saved — ZeroLife could not save this right now. Try again.' : 'ZeroLife could not load this right now — try again.');
}
/** zerolife_shortcut_reminders → text (one line per reminder; null = no output when none is due) or a dictionary. */
function shortcutReminders(res, format) {
  const due = (Array.isArray(res && res.due) ? res.due : []).filter(function (d) { return d && typeof d === 'object'; }).slice(0, 12)
    .map(function (d) { return { key: oneLine(d.key, 40), title: oneLine(d.title, 80), body: oneLine(d.body, 160) }; })
    .filter(function (d) { return d.title || d.body; });
  if (format === 'json') return { count: due.length, due: due };
  if (!due.length) return null;
  return due.map(function (d) { return d.title && d.body ? d.title + ': ' + d.body : d.title || d.body; }).join('\n');
}
/** zerolife_shortcut_overview → its dictionary (privacy already applied server-side) or its text line. */
function shortcutOverview(res, format) {
  if (format === 'text') return oneLine(res && res.text, 240) || 'Nothing to show yet.';
  const o = clone(res) || {};
  delete o.ok;
  return o;
}

/* ── small helpers shared with the renderers ── */

/** Letter-spacing for caps labels (Scriptable has no kerning API): hair spaces between glyphs. */
function track(s) { return Array.from(String(s)).join('\u200A'); }
function iconFor(key) { return ICONS[key] || 'circle.fill'; }
function activityColor(kind) { return ACTIVITY_COLORS[kind] || T.lavBright; }
function fmtShortDay(iso) { return WEEKDAYS[isoDow(iso)].slice(0, 3) + ' ' + fmtDateBadge(iso); }

function hexToRgb(h) { h = h.replace('#', ''); return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]; }
function mixHex(a, b, t) {
  t = clamp01(t);
  const x = hexToRgb(a), y = hexToRgb(b);
  return '#' + [0, 1, 2].map(function (i) { return ('0' + Math.round(x[i] + (y[i] - x[i]) * t).toString(16)).slice(-2); }).join('').toUpperCase();
}
function gradientAt(stops, t) {
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) return mixHex(stops[i - 1][1], stops[i][1], (t - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]));
  }
  return stops[stops.length - 1][1];
}
/** Point on a circle; frac 0 = 12 o'clock, increasing clockwise (screen coordinates, y down). */
function arcPoint(cx, cy, r, frac) {
  const a = -Math.PI / 2 + frac * 2 * Math.PI;
  return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
}
/** Splits progress v (0..1) into short segments (fractions of a full turn) for a gradient arc. */
function ringSegments(v, maxSeg) {
  v = clamp01(v);
  if (v <= 0) return [];
  const n = Math.max(2, Math.ceil(v * (maxSeg || 120)));
  const out = [];
  for (let i = 0; i < n; i++) out.push({ t0: (v * i) / n, t1: (v * (i + 1)) / n, mid: (v * (i + 0.5)) / n });
  return out;
}
/** Dot row geometry that always fits maxW. */
function dotGeometry(n, maxW) {
  let d = 7, gap = 4.5;
  if (n * d + (n - 1) * gap > maxW) { d = 5.5; gap = 3.5; }
  if (n * d + (n - 1) * gap > maxW) { d = Math.max(3, (maxW - (n - 1) * 2) / n); gap = 2; }
  return { d: d, gap: gap, w: n * d + Math.max(0, n - 1) * gap };
}
/** Refresh hint: ≈60 min, earlier when office end (evening cards un-dim) or midnight is closer. */
function nextRefreshMs(now, z, officeEndMin) {
  let t = now + ZL.refreshMs;
  if (z && isNum(officeEndMin) && z.min < officeEndMin) t = Math.min(t, now + (officeEndMin - z.min + 1) * 60000);
  if (z) t = Math.min(t, now + (24 * 60 - z.min + 1) * 60000);
  return Math.max(t, now + 5 * 60000);
}
function normFamily(f) {
  if (f === 'small' || f === 'medium' || f === 'large') return f;
  if (f === 'extraLarge' || f === 'extraLargePortrait') return 'large';
  return 'medium';
}
function normKind(p) {
  const s = String(p || '').trim().toLowerCase();
  if (['overview', 'progress', 'motivation', 'quote', 'quotes'].indexOf(s) >= 0) return 'overview';
  return 'checklist';
}
function isValidSnapshot(s) {
  return !!(s && typeof s === 'object' && s.ok !== false && isoValid(s.date) && s.routine && Array.isArray(s.routine.activities));
}

/* ═══════════════════════════ 2. Storage & network ═══════════════════════════ */

let __fm = null, __dir = null, __imgWrites = 0;
function fm() { if (!__fm) __fm = FileManager.local(); return __fm; }
function zdir(sub) {
  const f = fm();
  if (!__dir) {
    __dir = f.joinPath(f.libraryDirectory(), ZL.dir); // not visible in the Files app
    if (!f.fileExists(__dir)) f.createDirectory(__dir, true);
  }
  if (!sub) return __dir;
  const p = f.joinPath(__dir, sub);
  if (!f.fileExists(p)) f.createDirectory(p, true);
  return p;
}
function readJSON(name) {
  try {
    const p = fm().joinPath(zdir(), name);
    if (!fm().fileExists(p)) return null;
    return JSON.parse(fm().readString(p));
  } catch (e) { return null; }
}
function writeJSON(name, obj) {
  try { fm().writeString(fm().joinPath(zdir(), name), JSON.stringify(obj)); } catch (e) { /* cache only */ }
}
/** Cached snapshot ({ data, fetchedAt }) or null when missing / malformed. */
function readCache() {
  const c = readJSON('snapshot.json');
  return c && isValidSnapshot(c.data) ? c : null;
}
function wipeLocalData() {
  try { const d = zdir(); fm().remove(d); } catch (e) { /* nothing to remove */ }
  __dir = null;
}

function readCreds() {
  const k = ZL.keys;
  if (!Keychain.contains(k.token) || !Keychain.contains(k.url) || !Keychain.contains(k.key)) return null;
  return {
    url: Keychain.get(k.url),
    key: Keychain.get(k.key),
    appUrl: Keychain.contains(k.app) ? Keychain.get(k.app) : '',
    token: Keychain.get(k.token),
  };
}
function clearCreds() {
  Object.keys(ZL.keys).forEach(function (n) { const k = ZL.keys[n]; if (Keychain.contains(k)) Keychain.remove(k); });
}
/** Shortcuts scope: its own token (and project URL / key), never the widget's. */
function readShortcutCreds() {
  const k = ZL.shortcutKeys;
  if (!Keychain.contains(k.token) || !Keychain.contains(k.url) || !Keychain.contains(k.key)) return null;
  return { url: Keychain.get(k.url), key: Keychain.get(k.key), appUrl: Keychain.contains(k.app) ? Keychain.get(k.app) : '', token: Keychain.get(k.token) };
}
function clearShortcutCreds() {
  Object.keys(ZL.shortcutKeys).forEach(function (n) { const k = ZL.shortcutKeys[n]; if (Keychain.contains(k)) Keychain.remove(k); });
}

/* Link key (k=): proves a done / undo link was drawn by this install's widget. Keychain only. */
function readLinkKey() {
  try { const k = Keychain.contains(ZL.keys.link) ? Keychain.get(ZL.keys.link) : null; return validLinkKey(k) ? k : null; } catch (e) { return null; }
}
function rotateLinkKey() {
  try {
    const k = newLinkKey(function () { return UUID.string(); }, Math.random);
    if (!validLinkKey(k) || k.length < 64) return null;
    Keychain.set(ZL.keys.link, k);
    return k;
  } catch (e) { return null; }
}
/** Existing key, or a new one for a paired install that has none yet (e.g. after an update). */
function ensureLinkKey() { return readLinkKey() || rotateLinkKey(); }

function removeCacheFile(name) {
  try { const p = fm().joinPath(zdir(), name); if (fm().fileExists(p)) fm().remove(p); } catch (e) { /* nothing to remove */ }
}
/**
 * The device token is dead (revoked / invalid_token / expired): wipe every account-specific
 * cache (snapshot with weight / spending / name, queued taps, the user's own quotes, rendered
 * rings) and the tap / undo bookkeeping. Keychain entries stay so the widget can say
 * "Re-pair needed"; the public quote pack stays too.
 */
function forgetAccountCache(meta) {
  ['snapshot.json', 'queue.json', 'quote_current.json', 'quote_state.json', 'quote_bag.json', 'img'].forEach(removeCacheFile);
  ['taps', 'undos', 'recentOps', 'pendingShown', 'lastReportedQuote', 'notice'].forEach(function (k) { delete meta[k]; });
}

/**
 * POST <supabaseUrl>/rest/v1/rpc/<fn>. The token travels only in the JSON body.
 * Never throws; network problems → { ok:false, error:'network', network:true }.
 */
async function rpc(creds, fn, body) {
  let r = await rpcOnce(creds, fn, body, true);
  // New-style publishable keys (sb_publishable_…) are not JWTs. If the gateway rejects one as a
  // Bearer token, retry once with the apikey header alone (it still maps to the anon role).
  if (r.http === 401 && !/^eyJ/.test(String(creds.key))) r = await rpcOnce(creds, fn, body, false);
  return r;
}
async function rpcOnce(creds, fn, body, bearer) {
  const req = new Request(String(creds.url).replace(/\/+$/, '') + '/rest/v1/rpc/' + fn);
  req.method = 'POST';
  req.timeoutInterval = ZL.timeoutS;
  const headers = { apikey: creds.key, 'Content-Type': 'application/json', Accept: 'application/json' };
  if (bearer) headers.Authorization = 'Bearer ' + creds.key;
  req.headers = headers;
  req.body = JSON.stringify(body || {});
  let raw;
  try { raw = await req.loadString(); } catch (e) { return { ok: false, error: 'network', network: true }; }
  const status = (req.response && req.response.statusCode) || 0;
  let json = null;
  try { json = JSON.parse(raw); } catch (e) { json = null; }
  if (json && typeof json === 'object' && !Array.isArray(json) && typeof json.ok === 'boolean' && status < 400) return json;
  // PostgREST error bodies carry a code (PGRST202 = no such function, 42883 = undefined function).
  const code = json && typeof json === 'object' && typeof json.code === 'string' ? json.code.slice(0, 16) : undefined;
  if (status === 401 || status === 403) return { ok: false, error: 'http_auth', http: status };
  if (status >= 500 || status === 0) return { ok: false, error: 'server', http: status, code: code, transient: true };
  return { ok: false, error: 'bad_response', http: status, code: code };
}
/** zerolife_widget_snapshot_v2 is not on this backend (an older deployment): use v1. */
function snapshotV2Missing(res) {
  return !!res && !res.ok && (res.http === 404 || res.code === 'PGRST202' || res.code === '42883');
}
/** v2 failed at the HTTP level (not offline, not a contract error, not the key): worth one v1 try. */
function snapshotV2Broken(res) {
  return !!res && !res.ok && !res.network && res.error !== 'http_auth' && (res.error === 'bad_response' || res.error === 'server');
}
/** meta.pendingShown: { id, tags } (older versions stored just the id). */
function pendingShownOf(meta) {
  const p = meta && meta.pendingShown;
  if (typeof p === 'string') return validQuoteId(p) ? { id: p, tags: null } : null;
  if (!p || typeof p !== 'object' || !validQuoteId(p.id)) return null;
  const tags = normTags(p.tags);
  return { id: p.id, tags: tags.length ? tags : null };
}
/**
 * One snapshot call: v2 (V2_CONTRACTS §C) with this widget's last pick (p_shown_quote /
 * p_shown_tags), else v1 when the backend has no v2 (remembered for a day) or v2 errors out.
 */
async function fetchSnapshot(creds, meta, now) {
  const pend = pendingShownOf(meta);
  const shown = pend ? pend.id : null;
  if (!(meta.snapV1Until > now)) {
    const res = await rpc(creds, 'zerolife_widget_snapshot_v2', { p_token: creds.token, p_shown_quote: shown, p_shown_tags: pend ? pend.tags : null });
    if (snapshotV2Missing(res)) meta.snapV1Until = now + ZL.v1RetryMs;
    else if (!snapshotV2Broken(res)) return { res: res, shown: shown, v: 2 };
  }
  // v1 has no p_shown_tags parameter: sending it would make PostgREST look for a different function.
  return { res: await rpc(creds, 'zerolife_widget_snapshot', { p_token: creds.token, p_shown_quote: shown }), shown: shown, v: 1 };
}

function rememberOp(meta, op) { meta.recentOps = (meta.recentOps || []).filter(function (x) { return x !== op; }).concat([op]).slice(-40); }

/** Sends queued offline taps in order. Stops at the first network / auth / rate-limit failure. */
async function flushQueue(creds, queue, todayIso, now, meta) {
  const pr = pruneQueue(queue, todayIso, now);
  if (pr.dropped.length) {
    meta.notice = { text: pr.dropped.length + ' offline ' + (pr.dropped.length === 1 ? 'tap' : 'taps') + ' expired', until: now + DAY_MS };
    pr.dropped.forEach(function (op) { if (op) meta.taps = forgetTap(meta.taps, op.op); });
  }
  const q = pr.keep;
  let i = 0;
  for (; i < q.length && i < ZL.flushMax; i++) {
    const op = q[i];
    const res = op.kind === 'undo'
      ? await rpc(creds, 'zerolife_widget_undo', undoBody(creds, op.op, op.d, op.tgt && op.tgt.op))
      : await rpc(creds, 'zerolife_widget_set_status', { p_token: creds.token, p_op_id: op.op, p_local_date: op.d, p_activity_id: op.a, p_status: op.s });
    if (res.network || res.transient || res.error === 'rate_limited') break;
    if (AUTH_ERRORS.indexOf(res.error) >= 0) { meta.authError = res.error; break; }
    rememberOp(meta, op.op);
    if (op.kind !== 'undo' && !res.ok) meta.taps = forgetTap(meta.taps, op.op); // never applied → nothing to undo later
    // nothing_to_undo for a queued undo = the tap it targeted never reached the server: fine.
    if (!res.ok && res.error !== 'nothing_to_undo') meta.notice = { text: 'An offline ' + (op.kind === 'undo' ? 'undo' : 'tap') + ' was not applied', until: now + DAY_MS };
  }
  return { queue: q.slice(i), sent: i, dropped: pr.dropped.length };
}
/** zerolife_widget_undo body; p_target_op_id only when the tap being undone is known. */
function undoBody(creds, op, d, targetOp) {
  const b = { p_token: creds.token, p_op_id: op, p_local_date: d };
  if (validServerOpId(targetOp)) b.p_target_op_id = targetOp;
  return b;
}

/**
 * Loads credentials, cache and (when allowed) a fresh snapshot.
 * One snapshot request per refresh; a snapshot younger than 10 minutes is reused so two
 * widgets refreshing together share it.
 */
async function loadContext(opts) {
  opts = opts || {};
  const now = nowMs();
  const creds = readCreds();
  const meta = readJSON('meta.json') || {};
  let cache = readCache();
  let queue = readJSON('queue.json') || [];
  let tz = (cache && cache.data.tz) || ZL.defaultTz;
  let z = zonedNow(now, tz);
  let attempted = false;
  if (creds && opts.network !== false) {
    const age = cache ? now - (cache.fetchedAt || 0) : Infinity;
    const rolled = !!(cache && cache.data.date < z.iso);
    if (opts.force || !cache || !(age < ZL.coalesceMs) || rolled || meta.authError || queue.length) {
      attempted = true;
      const fr = await flushQueue(creds, queue, z.iso, now, meta);
      queue = fr.queue;
      const fs = await fetchSnapshot(creds, meta, now);
      const res = fs.res, shown = fs.shown;
      meta.lastAttemptAt = now;
      if (res.ok && isValidSnapshot(res)) {
        cache = { data: applyQueue(res, queue), fetchedAt: now };
        writeJSON('snapshot.json', cache);
        meta.lastAttemptOk = true; meta.lastError = null; meta.authError = null;
        if (shown) { meta.lastReportedQuote = shown; meta.pendingShown = null; }
      } else {
        meta.lastAttemptOk = false;
        meta.lastError = res.network ? 'network' : res.error || 'bad_response';
        if (AUTH_ERRORS.indexOf(res.error) >= 0) meta.authError = res.error;
      }
      // Dead token → unpaired in effect: nothing of the account may stay visible.
      if (DEAD_TOKEN.indexOf(meta.authError) >= 0) { forgetAccountCache(meta); cache = null; queue = []; }
      writeJSON('queue.json', queue);
      writeJSON('meta.json', meta);
    }
  }
  if (cache) { tz = cache.data.tz || tz; z = zonedNow(now, tz); }
  const sync = syncStatus({
    paired: !!creds, fetchedAt: cache ? cache.fetchedAt : 0, lastAttemptOk: meta.lastAttemptOk, lastError: meta.lastError,
    authError: meta.authError, queueLen: queue.length, notice: meta.notice, now: now, tz: tz,
  });
  return {
    now: now, z: z, tz: tz, creds: creds, paired: !!creds, snap: cache ? cache.data : null, fetchedAt: cache ? cache.fetchedAt : 0,
    meta: meta, queue: queue, sync: sync, attempted: attempted, scriptName: Script.name(),
    linkKey: creds ? ensureLinkKey() : null,
  };
}

async function downloadPack(appUrl) {
  const req = new Request(String(appUrl).replace(/\/+$/, '') + '/widget/quotes.json');
  req.method = 'GET';
  req.timeoutInterval = ZL.timeoutS;
  req.headers = { Accept: 'application/json' };
  let raw;
  try { raw = await req.loadString(); } catch (e) { return null; }
  const st = req.response && req.response.statusCode;
  if ((st && st !== 200) || !raw || raw.length > ZL.packMaxChars) return null;
  try { return compactPack(JSON.parse(raw)); } catch (e) { return null; }
}

/**
 * The quote for the overview widget (V2_CONTRACTS §B). The current quote — the snapshot's
 * quotes.current or this widget's own newer pick — stays until its nextAt; then (or on a shuffle)
 * selectWisdom picks a new one. The pack is parsed only when the quote changes or the pool
 * changed; otherwise quote_current.json is reused (keeps widget memory low).
 * quote_current.json = the quote + { at, tags, src, key, fresh }; quote_state.json = { recent, fams }.
 */
async function resolveQuote(ctx, family, opts) {
  opts = opts || {};
  const now = ctx.now;
  const sq = (ctx.snap && ctx.snap.quotes) || {};
  const cfg = { mode: sq.mode || 'mixed', categories: sq.categories || [], hidden: sq.hidden || [], custom: sq.custom || [] };
  let qmeta = readJSON('quotes_meta.json');
  const canNet = opts.network !== false && ctx.creds && ctx.creds.appUrl;
  const due = !qmeta || !(now - qmeta.fetchedAt < ZL.packMaxAgeMs);
  const backoff = qmeta && qmeta.failedAt && now - qmeta.failedAt < ZL.packRetryMs;
  if (canNet && due && !backoff) {
    const pack = await downloadPack(ctx.creds.appUrl);
    if (pack) {
      writeJSON('quotes_pack.json', pack);
      qmeta = { version: pack.version, fetchedAt: now, count: pack.quotes.length + pack.gita.length };
    } else {
      qmeta = Object.assign({}, qmeta || {}, { failedAt: now });
    }
    writeJSON('quotes_meta.json', qmeta);
  }
  const hasPack = !!(qmeta && qmeta.fetchedAt);
  const key = quotePoolKey(cfg, hasPack ? qmeta.version + ':' + qmeta.fetchedAt : 'fallback');
  const engine = normEngine(sq.engine);
  const server = normCurrent(sq.current);
  const hidden = {};
  (Array.isArray(cfg.hidden) ? cfg.hidden : []).forEach(function (id) { hidden[id] = true; });
  const st = readJSON('quote_state.json') || {};
  const fams = Object.assign({}, st.fams || {});
  fams[family] = now;
  const recent = (Array.isArray(st.recent) ? st.recent : []).filter(validQuoteId).slice(-ZL.recentQuotes);
  const saveState = function (cur) {
    if (cur && recent[recent.length - 1] !== cur.id) recent.push(cur.id);
    writeJSON('quote_state.json', { recent: recent.slice(-ZL.recentQuotes), fams: fams });
  };
  const local = readJSON('quote_current.json');
  const eff = effectiveCurrent(local, server);
  const keep = !opts.advance && !!eff && !hidden[eff.id] && now < nextRotationAt(eff.id, eff.at, engine.min, engine.max);
  // Fast path: the quote on screen is still current and the pool is unchanged.
  if (keep && local && local.id === eff.id && local.key === key) {
    if (local.at !== eff.at || local.fresh) { local.at = eff.at; local.fresh = false; writeJSON('quote_current.json', local); }
    saveState(null);
    return local;
  }
  const pack = hasPack ? readJSON('quotes_pack.json') : null;
  // The user's own quotes come with the snapshot, so they work even before the pack is downloaded.
  let pool = buildQuotePool(pack, cfg);
  if (!pool.length && pack) pool = buildQuotePool(pack, { mode: 'mixed', hidden: cfg.hidden, custom: cfg.custom });
  if (!pack) pool = pool.concat(FALLBACK_QUOTES);
  if (!pool.length) pool = FALLBACK_QUOTES.slice();
  const byId = {};
  pool.forEach(function (q) { byId[q.id] = q; });
  let cur;
  if (keep && byId[eff.id]) {
    // Still current (possibly picked by the app or another widget): show it.
    cur = Object.assign({}, byId[eff.id], { at: eff.at, tags: eff.tags, src: eff.source || 'server', key: key, fresh: false });
  } else {
    // nextAt passed, a shuffle, or the current quote is not in this pool (hidden, mode changed, unknown id).
    const known = server && server.tags.length ? server.tags : local && isNum(local.at) && now - local.at < DAY_MS ? normTags(local.tags) : [];
    const tags = known.length ? known : ['normal']; // §B: no detected context = "normal"
    const pick = selectWisdom({
      pool: pool, tags: tags, tagMap: pack && pack.tagMap, engine: engine,
      exclude: recent.concat(eff ? [eff.id] : []), limit: quoteLimit(fams, family, now),
      rng: mulberry32((now ^ fnv1a32(key + ':' + recent.length)) >>> 0),
    });
    // Manual picks are reported without tags (§B: tags = null for manual picks).
    cur = Object.assign({}, pick.q, { at: now, tags: opts.advance || !pick.contextual ? null : tags, src: 'widget', key: key, fresh: true });
  }
  writeJSON('quote_current.json', cur);
  saveState(cur);
  return cur;
}
/** A new pick made here is reported on the next snapshot call (p_shown_quote / p_shown_tags). */
function noteShownQuote(ctx, q) {
  if (!q || !q.fresh || q.local || !validQuoteId(q.id) || /^f:/.test(q.id)) return;
  const meta = readJSON('meta.json') || {};
  meta.pendingShown = { id: q.id, tags: normTags(q.tags).length ? normTags(q.tags) : null };
  writeJSON('meta.json', meta);
}

/* ═══════════════════════════ 3. Drawing ═══════════════════════════ */

function C(hex, a) { return new Color(hex, a === undefined ? 1 : a); }

function pruneImageCache() {
  try {
    const f = fm(), d = zdir('img');
    const names = f.listContents(d);
    if (names.length <= ZL.imgCacheMax) return;
    const items = names.map(function (n) { const p = f.joinPath(d, n); return { p: p, t: +f.modificationDate(p) || 0 }; });
    items.sort(function (a, b) { return a.t - b.t; });
    items.slice(0, names.length - Math.floor(ZL.imgCacheMax * 0.66)).forEach(function (it) { f.remove(it.p); });
  } catch (e) { /* best effort */ }
}
function cachedImage(key, draw) {
  const f = fm();
  const p = f.joinPath(zdir('img'), key.replace(/[^A-Za-z0-9_.-]/g, '') + '.png');
  if (f.fileExists(p)) {
    try { const img = f.readImage(p); if (img) return img; } catch (e) { /* redraw */ }
  }
  const img = draw();
  try {
    f.writeImage(p, img);
    if (++__imgWrites === 1) pruneImageCache();
  } catch (e) { /* cache is optional */ }
  return img;
}

function newContext(w, h, opaque) {
  const ctx = new DrawContext();
  ctx.size = new Size(w, h);
  ctx.opaque = !!opaque;
  ctx.respectScreenScale = false;
  return ctx;
}
/** Soft radial-ish glow: concentric low-alpha ellipses (alpha chosen so the centre reaches `peak`). */
function drawGlow(ctx, cx, cy, rx, ry, hex, peak, steps) {
  const a = 1 - Math.pow(1 - peak, 1 / steps);
  ctx.setFillColor(C(hex, a));
  for (let i = 0; i < steps; i++) {
    const f = 1 - i / steps;
    ctx.fillEllipse(new Rect(cx - rx * f, cy - ry * f, 2 * rx * f, 2 * ry * f));
  }
}
function strokeArc(ctx, cx, cy, r, from, to, color, width) {
  const p = new Path();
  const n = Math.max(8, Math.ceil((to - from) * 160));
  for (let i = 0; i <= n; i++) {
    const pt = arcPoint(cx, cy, r, from + ((to - from) * i) / n);
    if (i === 0) p.move(new Point(pt.x, pt.y)); else p.addLine(new Point(pt.x, pt.y));
  }
  ctx.addPath(p);
  ctx.setStrokeColor(color);
  ctx.setLineWidth(width);
  ctx.strokePath();
}

/** Obsidian background: near-black vertical gradient, two faint warm / cool glows, hairline geometry (+ quote marks for overview). */
function drawBackground(fam, kind) {
  const S = FAMILY[fam] || FAMILY.medium;
  const k = 2;
  const W = S.w * k, H = S.h * k;
  const ctx = newContext(W, H, true);
  const stops = [[0, T.bgDeep], [0.5, T.bg], [1, T.bgMid]];
  for (let y = 0; y < H; y += 2) {
    ctx.setFillColor(C(gradientAt(stops, y / H)));
    ctx.fillRect(new Rect(0, y, W, 2));
  }
  drawGlow(ctx, W * 0.92, H * 0.0, W * 0.5, H * 0.9, T.lavBright, 0.06, 20); // a hint of the signature violet
  drawGlow(ctx, W * 0.05, H * 1.05, W * 0.45, H * 0.7, T.gold, 0.04, 16); // champagne warmth
  drawGlow(ctx, W * 0.5, H * 0.42, W * 0.75, H * 0.62, T.edge, 0.018, 10); // glass lift
  const R = Math.max(W, H) * 0.42;
  ctx.setLineWidth(0.7 * k);
  ctx.setStrokeColor(C(T.edge, 0.04));
  ctx.strokeEllipse(new Rect(W * 0.9 - R, -H * 0.12 - R, 2 * R, 2 * R));
  ctx.setStrokeColor(C(T.edge, 0.022));
  ctx.strokeEllipse(new Rect(W * 0.9 - R - 14 * k, -H * 0.12 - R - 14 * k, 2 * R + 28 * k, 2 * R + 28 * k));
  strokeArc(ctx, 0, H, Math.min(W, H) * 0.55, 0.02, 0.23, C(T.gold, 0.06), 0.7 * k);
  if (kind === 'quote') {
    // [x, y, size, closing?] — the opening mark sits just behind the first quote line
    const pos = { small: [4, 36, 50, 0], medium: [4, 28, 60, 1], large: [4, 68, 84, 1] }[fam] || [4, 28, 60, 1];
    ctx.setFont(new Font('Georgia-Bold', pos[2] * k));
    ctx.setTextColor(C(T.edge, 0.07));
    ctx.drawText('“', new Point(pos[0] * k, pos[1] * k));
    if (pos[3]) {
      ctx.setFont(new Font('Georgia-Bold', pos[2] * 0.7 * k));
      ctx.setTextColor(C(T.edge, 0.045));
      ctx.drawText('”', new Point(W - pos[2] * 0.62 * k, (fam === 'large' ? 150 : 56) * k));
    }
  }
  return ctx.getImage();
}
function backgroundImage(fam, kind) {
  return cachedImage(['bg', ZL.design, fam, kind].join('_'), function () { return drawBackground(fam, kind); });
}

/** Metallic gradient for a module colour: deeper shade → colour → highlight. */
function metalStops(hex) {
  return METAL[hex] || [[0, mixHex(hex, '#000000', 0.2)], [0.55, hex], [1, mixHex(hex, '#FFFFFF', 0.6)]];
}
/** Precision ticks just inside the ring: 60 marks, every 5th longer; marks inside the progress are lit. */
function drawTicks(ctx, c, rOut, n, v, k) {
  const major = n % 12 === 0 ? n / 12 : 0;
  [[true, 0.42], [false, 0.12]].forEach(function (pass) {
    const p = new Path();
    let any = false;
    for (let i = 0; i < n; i++) {
      const f = i / n;
      if ((v > 0 && f <= v) !== pass[0]) continue;
      const len = (major && i % major === 0 ? 2.6 : 1.4) * k;
      const a = arcPoint(c, c, rOut, f), b = arcPoint(c, c, rOut - len, f);
      p.move(new Point(a.x, a.y));
      p.addLine(new Point(b.x, b.y));
      any = true;
    }
    if (!any) return;
    ctx.addPath(p);
    ctx.setStrokeColor(C(T.edge, pass[1]));
    ctx.setLineWidth(0.55 * k);
    ctx.strokePath();
  });
}
/**
 * Metallic progress ring at 3×: neutral track, optional precision ticks, a soft static glow
 * under the arc, the gradient arc from 12 o'clock clockwise (short filled annular segments,
 * slightly overlapped to hide seams), a thin specular band, round caps, a shadow under the end
 * cap near 100 %, and a small luminous dot at the end. v = 0 draws only the neutral track and
 * ticks (the empty state). spec = { d, lw, v, stops, rel, ticks, trackA }: `rel` spreads the
 * gradient over the drawn arc; otherwise colour follows the position on the full ring.
 */
function drawRing(spec) {
  const k = 3, D = spec.d * k, lw = spec.lw * k;
  const ctx = newContext(D, D, false);
  const c = D / 2;
  const r = (D - lw) / 2 - Math.max(0.5 * k, lw * 0.3);
  const v = clamp01(spec.v || 0);
  const colorAt = function (t) { return gradientAt(spec.stops, spec.rel ? (v > 0 ? clamp01(t / v) : 0) : clamp01(t)); };
  ctx.setStrokeColor(C(T.edge, spec.trackA));
  ctx.setLineWidth(lw);
  ctx.strokeEllipse(new Rect(c - r, c - r, 2 * r, 2 * r));
  if (spec.ticks) drawTicks(ctx, c, r - lw / 2 - 1.6 * k, spec.ticks, v, k);
  if (v > 0) {
    const gl = Math.max(4, Math.ceil(v * 36));
    for (let i = 0; i < gl; i++) {
      const t0 = (v * i) / gl, t1 = (v * (i + 1)) / gl;
      strokeArc(ctx, c, c, r, t0, Math.min(v, t1 + 0.002), C(colorAt((t0 + t1) / 2), 0.1), lw * 1.75);
    }
    const segs = ringSegments(v, 120);
    const ro = r + lw / 2, ri = r - lw / 2;
    segs.forEach(function (sg, i) {
      const t1 = i === segs.length - 1 ? sg.t1 : sg.t1 + 0.0015;
      const a = arcPoint(c, c, ro, sg.t0), b = arcPoint(c, c, ro, t1), e = arcPoint(c, c, ri, t1), f = arcPoint(c, c, ri, sg.t0);
      const p = new Path();
      p.move(new Point(a.x, a.y));
      p.addLine(new Point(b.x, b.y));
      p.addLine(new Point(e.x, e.y));
      p.addLine(new Point(f.x, f.y));
      p.closeSubpath();
      ctx.addPath(p);
      ctx.setFillColor(C(colorAt(sg.mid)));
      ctx.fillPath();
    });
    strokeArc(ctx, c, c, r + lw * 0.2, 0, v, C('#FFFFFF', 0.16), lw * 0.22); // specular band
    const st = arcPoint(c, c, r, 0);
    ctx.setFillColor(C(colorAt(0)));
    ctx.fillEllipse(new Rect(st.x - lw / 2, st.y - lw / 2, lw, lw));
    const en = arcPoint(c, c, r, v);
    if (v >= 0.9) {
      const sh = arcPoint(c, c, r, v + 0.008);
      ctx.setFillColor(new Color('#000000', 0.25));
      ctx.fillEllipse(new Rect(sh.x - lw * 0.55, sh.y - lw * 0.55, lw * 1.1, lw * 1.1));
    }
    ctx.setFillColor(C(colorAt(v)));
    ctx.fillEllipse(new Rect(en.x - lw / 2, en.y - lw / 2, lw, lw));
    drawGlow(ctx, en.x, en.y, lw * 0.8, lw * 0.8, '#FFFFFF', 0.3, 6);
    const dot = lw * 0.4;
    ctx.setFillColor(C('#FFFFFF', 0.95));
    ctx.fillEllipse(new Rect(en.x - dot / 2, en.y - dot / 2, dot, dot));
  }
  return ctx.getImage();
}
/** Cached by everything that changes the pixels (size, value, gradient, ticks, track). */
function ringImage(spec) {
  const s = { d: spec.d, lw: spec.lw, v: clamp01(spec.v || 0), stops: spec.stops || SIG, rel: !!spec.rel, ticks: spec.ticks || 0, trackA: spec.trackA || 0.08 };
  const key = ['ring', ZL.design, s.d, s.lw, Math.round(s.v * 400), fnv1a(JSON.stringify(s.stops)), s.rel ? 1 : 0, s.ticks, Math.round(s.trackA * 100)].join('_');
  return cachedImage(key, function () { return drawRing(s); });
}

/**
 * Status indicators, one per activity: completed = filled in the activity's colour · pending =
 * neutral outline · skipped = muted with a cross · n/a = faint outline.
 * items = [{ status, color }].
 */
function dotsImage(items, maxW) {
  const g = dotGeometry(items.length, maxW);
  const sig = items.map(function (d) { return d.status[0] + (d.status === 'completed' ? d.color.replace('#', '') : ''); }).join('');
  const key = ['dots', ZL.design, Math.round(g.d * 10), items.length, fnv1a(sig)].join('_');
  const img = cachedImage(key, function () {
    const k = 3, d = g.d * k, gap = g.gap * k;
    const ctx = newContext(Math.max(1, g.w * k), d, false);
    items.forEach(function (it, i) {
      const x = i * (d + gap);
      const s = it.status;
      const lw = (s === 'pending' ? 1.1 : 0.8) * k;
      const inner = new Rect(x + lw / 2, lw / 2, d - lw, d - lw);
      if (s === 'completed') {
        ctx.setFillColor(C(it.color));
        ctx.fillEllipse(new Rect(x, 0, d, d));
      } else if (s === 'skipped') {
        ctx.setFillColor(C(T.edge, 0.14));
        ctx.fillEllipse(new Rect(x, 0, d, d));
        const p = new Path();
        const m = d * 0.32;
        p.move(new Point(x + m, m)); p.addLine(new Point(x + d - m, d - m));
        p.move(new Point(x + d - m, m)); p.addLine(new Point(x + m, d - m));
        ctx.addPath(p);
        ctx.setStrokeColor(C(T.text2, 0.85));
        ctx.setLineWidth(0.8 * k);
        ctx.strokePath();
      } else {
        ctx.setStrokeColor(C(T.edge, s === 'not_applicable' ? 0.16 : 0.4));
        ctx.setLineWidth(lw);
        ctx.strokeEllipse(inner);
      }
    });
    return ctx.getImage();
  });
  return { img: img, w: g.w, h: g.d };
}
/** Thin champagne accent line (1 pt) with softly faded ends. */
function accentLineImage(w) {
  return cachedImage(['line', ZL.design, Math.round(w)].join('_'), function () {
    const k = 3, W = Math.round(w * k), n = 40;
    const ctx = newContext(W, k, false);
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      ctx.setFillColor(C(T.gold, 0.62 * Math.min(1, t / 0.2, (1 - t) / 0.2)));
      ctx.fillRect(new Rect(Math.floor((W * i) / n), 0, Math.ceil(W / n) + 1, k));
    }
    return ctx.getImage();
  });
}

/* ═══════════════════════════ 4. Widgets ═══════════════════════════ */

const F = {
  word: function (s) { return Font.semiboldRoundedSystemFont(s); },
  num: function (s) { return Font.semiboldRoundedSystemFont(s); },
  numBold: function (s) { return Font.boldRoundedSystemFont(s); },
  bold: function (s) { return Font.boldSystemFont(s); },
  semi: function (s) { return Font.semiboldSystemFont(s); },
  med: function (s) { return Font.mediumSystemFont(s); },
  reg: function (s) { return Font.regularSystemFont(s); },
  // Georgia ships with iOS; New York is not addressable by name, so it is not used.
  serif: function (s, italic) { return new Font(italic ? 'Georgia-Italic' : 'Georgia', s); },
};

function txt(parent, s, font, color, o) {
  const t = parent.addText(String(s));
  t.font = font;
  t.textColor = color;
  if (o) {
    if (o.lines) t.lineLimit = o.lines;
    if (o.scale) t.minimumScaleFactor = o.scale;
    if (o.opacity !== undefined && o.opacity !== 1) t.textOpacity = o.opacity;
    if (o.url) t.url = o.url;
    if (o.shadow) { t.shadowColor = o.shadow; t.shadowRadius = o.shadowRadius || 2; t.shadowOffset = new Point(0, 0); }
  }
  return t;
}
/** Text pinned to the leading edge (stack cross-axis alignment is not documented for vertical stacks). */
function ltxt(parent, s, font, color, o) {
  const r = parent.addStack();
  r.layoutHorizontally();
  const t = txt(r, s, font, color, o);
  r.addSpacer();
  return t;
}
function hstack(parent, h, w) {
  const s = parent.addStack();
  s.layoutHorizontally();
  if (h || w) s.size = new Size(w || 0, h || 0);
  return s;
}
function vstack(parent, h, w) {
  const s = parent.addStack();
  s.layoutVertically();
  if (h || w) s.size = new Size(w || 0, h || 0);
  return s;
}
/** Horizontally centred row inside a vertical container. */
function centred(parent, fill, h) {
  const r = hstack(parent, h);
  r.centerAlignContent();
  r.addSpacer();
  fill(r);
  r.addSpacer();
  return r;
}
function symbolImage(name, size, weight) {
  let sf = SFSymbol.named(name);
  if (!sf) sf = SFSymbol.named('circle.fill');
  if (!sf) return null;
  sf.applyFont(weight === 'bold' ? Font.boldSystemFont(size) : weight === 'semibold' ? Font.semiboldSystemFont(size) : weight === 'medium' ? Font.mediumSystemFont(size) : Font.regularSystemFont(size));
  return sf.image;
}
function addSym(parent, name, size, color, o) {
  o = o || {};
  const im = symbolImage(name, size, o.weight);
  if (!im) return null;
  const wi = parent.addImage(im);
  wi.imageSize = new Size(size, size);
  wi.tintColor = color;
  if (o.opacity !== undefined && o.opacity !== 1) wi.imageOpacity = o.opacity;
  return wi;
}
/** Graphite glass card: neutral gradient and a faint white hairline. */
function glass(s, o) {
  o = o || {};
  const g = new LinearGradient();
  g.colors = [C(T.glassTop, o.dim ? 0.5 : 0.86), C(T.surface, o.dim ? 0.38 : 0.72)];
  g.locations = [0, 1];
  g.startPoint = new Point(0, 0);
  g.endPoint = new Point(1, 1);
  s.backgroundGradient = g;
  s.cornerRadius = o.r || 15;
  s.borderWidth = 1;
  s.borderColor = C(T.edge, o.dim ? 0.05 : 0.09);
}
function iconBubble(parent, symbol, tint, d, sym, opacity, symTint) {
  const b = hstack(parent, d, d);
  b.cornerRadius = d / 2;
  b.backgroundColor = C(tint, 0.16 * (opacity === undefined ? 1 : opacity));
  b.borderWidth = 1;
  b.borderColor = C(tint, 0.22 * (opacity === undefined ? 1 : opacity));
  b.centerAlignContent();
  b.addSpacer();
  addSym(b, symbol, sym, C(symTint || tint), { weight: 'semibold', opacity: opacity });
  b.addSpacer();
  return b;
}
function wordmark(parent, size) {
  const s = hstack(parent);
  s.topAlignContent();
  txt(s, 'Zero', F.word(size), C(T.text));
  txt(s, 'Life', F.word(size), C(T.lavBright), { shadow: C(T.lavBright, 0.35), shadowRadius: 5 });
  s.addSpacer(1.5);
  txt(s, '\u2726', F.semi(size * 0.5), C(T.gold));
  return s;
}
function capsLabel(parent, s, size, color, o) {
  return txt(parent, track(String(s).toUpperCase()), F.semi(size), C(color, (o && o.alpha) || 1), { lines: 1, scale: 0.8 });
}
/** Activity icon in its semantic colour (V2_CONTRACTS §G: Sleep, Walk, Read, Growth, Cyber, Gym, Explore, Bedtime). */
function activityBubble(parent, kind, icon, d, sym, opacity) {
  return iconBubble(parent, iconFor(icon), activityColor(kind), d, sym, opacity);
}
/** Small headers: nothing when fresh; otherwise the sync colour as a dot plus a short state / age. */
function syncBadge(parent, sync, size) {
  if (!sync || sync.kind === 'fresh' || !sync.short) return null;
  const p = hstack(parent);
  p.centerAlignContent();
  addSym(p, 'circle.fill', size * 0.6, C(sync.color));
  p.addSpacer(3);
  capsLabel(p, sync.short, size, sync.color === T.text2 ? T.text2 : sync.color);
  return p;
}
function statusPill(parent, sync, size, prefix) {
  const p = hstack(parent);
  p.centerAlignContent();
  addSym(p, 'circle.fill', size * 0.6, C(sync.color));
  p.addSpacer(4);
  capsLabel(p, (prefix || '') + sync.label, size, sync.color === T.text2 ? T.text2 : sync.color);
  return p;
}
function credit(parent, size) {
  const s = hstack(parent);
  s.centerAlignContent();
  txt(s, 'Made with ', F.med(size), C(T.text2));
  addSym(s, 'heart.fill', size * 0.9, C(T.heart));
  txt(s, ' by Het', F.med(size), C(T.text2));
  return s;
}
function streakInline(parent, streak, size, o) {
  o = o || {};
  const s = hstack(parent);
  s.centerAlignContent();
  if (streak > 0) {
    addSym(s, 'flame.fill', size, C(T.gold), { weight: 'semibold' });
    s.addSpacer(3);
    txt(s, o.short ? String(streak) : streak + (streak === 1 ? ' day' : ' days'), F.num(size), C(T.text), { lines: 1, scale: 0.85 });
  } else {
    addSym(s, 'flame', size, C(T.text2), { opacity: 0.8 });
    s.addSpacer(3);
    txt(s, o.short ? '0' : 'Start a streak', F.med(size), C(T.text2), { lines: 1, scale: 0.85 });
  }
  return s;
}
function ringStack(parent, d, img, fill) {
  const s = vstack(parent, d, d);
  s.backgroundImage = img;
  s.centerAlignContent();
  s.addSpacer();
  fill(s);
  s.addSpacer();
  return s;
}

/* ── Daily Discipline ── */

/** Routine ring: the signature gradient by position (violet → lavender → rose → champagne at 100 %). */
function checklistRingSpec(m, d, lw) {
  const ticks = d >= 50 ? 60 : 0;
  const v = m.state === 'rest' || m.state === 'vacation' ? 0 : m.state === 'done' ? 1 : m.pct;
  return { d: d, lw: lw, v: v, stops: SIG, rel: false, ticks: ticks, trackA: 0.08 };
}
function checklistRing(parent, m, d, lw, numSize, pctSize) {
  return ringStack(parent, d, ringImage(checklistRingSpec(m, d, lw)), function (s) {
    if (m.state === 'rest' || m.state === 'vacation') {
      centred(s, function (r) { addSym(r, m.state === 'vacation' ? 'airplane' : 'leaf.fill', numSize * 0.9, C(m.state === 'vacation' ? T.gold : T.gym), { weight: 'semibold' }); });
      s.addSpacer(2);
      centred(s, function (r) { txt(r, m.state === 'vacation' ? 'Away' : 'Rest', F.semi(pctSize), C(T.text2)); });
      return;
    }
    centred(s, function (r) { txt(r, m.c + '/' + m.e, F.num(numSize), C(T.text), { lines: 1, scale: 0.7 }); });
    centred(s, function (r) {
      if (m.state === 'done') addSym(r, 'trophy.fill', pctSize * 1.15, C(T.gold), { weight: 'semibold' });
      else txt(r, pctLabel(m.pct), F.semi(pctSize), C(T.text2), { lines: 1 });
    });
  });
}
function attachChecklistUrls(m, ctx) {
  const now = ctx.now;
  const k = ctx.linkKey || undefined; // proves the link came from this widget (checked before any action)
  m.cards.forEach(function (c) { c.url = buildRunUrl(ctx.scriptName, { zl: 'done', a: c.id, d: m.date, op: makeOpId(now), k: k }); });
  // A tap on any free area (and the whole small tile) completes the next activity, like a card.
  // Links drawn by older versions may still carry s=1; those keep asking first (see actDone).
  if (m.next) m.next.doneUrl = m.next.smallUrl = buildRunUrl(ctx.scriptName, { zl: 'done', a: m.next.id, d: m.date, op: makeOpId(now), k: k });
  // t = the tap this Undo was drawn for (used only when the cache no longer knows a better target).
  m.undoUrl = m.lastOp ? buildRunUrl(ctx.scriptName, { zl: 'undo', d: m.date, op: makeOpId(now), t: validServerOpId(m.lastOp.op_id) ? m.lastOp.op_id : undefined, k: k }) : null;
  m.openUrl = buildRunUrl(ctx.scriptName, { zl: 'open' });
}
function headerRight(h, ctx, m, label, size) {
  if (ctx.sync.kind === 'fresh' && !(m && m.dayOffset > 0)) capsLabel(h, label, size, T.gold, { alpha: 0.92 });
  else statusPill(h, ctx.sync, size, m && m.dayOffset > 0 ? 'Yesterday \u00B7 ' : '');
}
/** Medium header: the date (or "Yesterday"), then the sync state: a mint dot when fresh, a notice in full, else dot + short label. */
function headerDateSync(h, ctx, m, size) {
  capsLabel(h, m.dayOffset > 0 ? 'Yesterday' : fmtShortDay(m.date), size, m.dayOffset > 0 ? T.gold : T.text2);
  h.addSpacer(6);
  if (ctx.sync.kind === 'notice') statusPill(h, ctx.sync, size); // e.g. "1 offline tap expired": the words matter
  else if (!syncBadge(h, ctx.sync, size)) addSym(h, 'circle.fill', size * 0.6, C(ctx.sync.color));
}
function laterBadge(parent, size) {
  const p = hstack(parent);
  p.centerAlignContent();
  p.setPadding(2, 4, 2, 5);
  p.cornerRadius = 8;
  p.backgroundColor = C(T.gold, 0.14);
  addSym(p, 'clock.fill', size, C(T.gold), { weight: 'semibold' });
  p.addSpacer(3);
  txt(p, track('LATER'), F.semi(size), C(T.gold), { lines: 1 });
  return p;
}
function activityCard(parent, card, L) {
  const c = vstack(parent, L.cardH, L.cardW);
  c.setPadding(L.cardPad, L.cardPad, L.cardPad, L.cardPad);
  glass(c, { dim: card.later });
  c.url = card.url;
  const top = hstack(c);
  top.centerAlignContent();
  activityBubble(top, card.kind, card.icon, L.icon, L.iconSym, card.later ? 0.55 : 1);
  top.addSpacer();
  if (card.later) laterBadge(top, L.later);
  else addSym(top, 'checkmark.circle', L.check, C(activityColor(card.kind), 0.75), { weight: 'medium' });
  c.addSpacer();
  ltxt(c, card.short, F.bold(L.title), C(T.text), { lines: 1, scale: 0.8, opacity: card.later ? 0.62 : 1 });
  c.addSpacer(1);
  if (card.later) ltxt(c, card.laterLabel, F.semi(L.sub), C(T.gold), { lines: 1, scale: 0.85, opacity: 0.9 });
  else ltxt(c, card.sub, F.med(L.sub), C(T.text2), { lines: 1, scale: 0.85 });
  return c;
}
function placeholderCard(parent, L, url) {
  const c = vstack(parent, L.cardH, L.cardW);
  c.setPadding(L.cardPad, L.cardPad, L.cardPad, L.cardPad);
  glass(c, { dim: true });
  if (url) c.url = url;
  const top = hstack(c);
  top.centerAlignContent();
  iconBubble(top, 'sparkles', T.gold, L.icon, L.iconSym, 0.8);
  top.addSpacer();
  c.addSpacer();
  ltxt(c, 'Last one', F.bold(L.title), C(T.text), { lines: 1, scale: 0.8, opacity: 0.85 });
  c.addSpacer(1);
  ltxt(c, 'Finish strong', F.med(L.sub), C(T.gold), { lines: 1, scale: 0.85, opacity: 0.9 });
  return c;
}
function stateCopy(m) {
  if (m.state === 'done') return { icon: 'trophy.fill', tint: T.gold, title: 'All done for today', body: m.c + ' of ' + m.e + ' complete. Discipline compounds.' };
  if (m.state === 'wrapped') {
    return {
      icon: 'checkmark.seal.fill', tint: T.lav, title: 'Day wrapped',
      body: m.c + ' of ' + m.e + (m.qualifiesToday ? ' \u2014 counts toward your streak.' : '. Tomorrow is a fresh start.'),
    };
  }
  if (m.state === 'vacation') return { icon: 'airplane', tint: T.gold, title: 'On vacation', body: 'Enjoy the break. Your streak is paused, not lost.' };
  return { icon: 'leaf.fill', tint: T.gym, title: 'Rest day', body: 'Nothing scheduled. Recharge \u2014 your streak is safe.' };
}
function stateCard(parent, m, w, h, o) {
  o = o || {};
  const s = stateCopy(m);
  const c = hstack(parent, h, w);
  c.setPadding(o.pad || 10, o.pad || 12, o.pad || 10, o.pad || 12);
  c.centerAlignContent();
  glass(c);
  iconBubble(c, s.icon, s.tint, o.icon || 36, o.sym || 17);
  c.addSpacer(o.gap || 10);
  const col = vstack(c);
  ltxt(col, s.title, F.bold(o.title || 14), C(T.text), { lines: 1, scale: 0.85 });
  col.addSpacer(2);
  ltxt(col, s.body, F.med(o.body || 10), C(T.text2), { lines: 2, scale: 0.9 });
  if (m.streak > 0 && m.state !== 'rest' && m.state !== 'vacation') {
    col.addSpacer(4);
    const r = hstack(col);
    r.centerAlignContent();
    addSym(r, 'flame.fill', (o.body || 10) - 0.5, C(T.gold), { weight: 'semibold' });
    r.addSpacer(3);
    txt(r, m.streak + '-day streak' + (m.best > m.streak ? ' \u00B7 best ' + m.best : ''), F.semi((o.body || 10) - 0.5), C(T.gold), { lines: 1, scale: 0.85 });
    r.addSpacer();
  }
  c.addSpacer();
  return c;
}
function undoItem(parent, m, size) {
  const u = hstack(parent);
  u.centerAlignContent();
  const on = !!m.undoUrl;
  addSym(u, 'arrow.uturn.backward', size, C(T.lavBright), { weight: 'semibold', opacity: on ? 1 : 0.35 });
  u.addSpacer(3);
  txt(u, 'Undo', F.med(size + 1), C(T.lavBright), { opacity: on ? 1 : 0.35 });
  return u;
}
function checklistFooter(w, m, L, contentW) {
  const f = hstack(w, L.footH);
  f.centerAlignContent();
  const left = hstack(f, L.footH, L.footSide);
  left.centerAlignContent();
  if (m.undoUrl) left.url = m.undoUrl; // the whole footSide × footH block is the Undo target
  undoItem(left, m, L.foot);
  left.addSpacer();
  f.addSpacer();
  if (m.dots.length) {
    const dots = dotsImage(m.dots.map(function (d) { return { status: d.status, color: activityColor(d.kind) }; }), contentW - 2 * L.footSide - 8);
    const di = f.addImage(dots.img);
    di.imageSize = new Size(dots.w, dots.h);
  }
  f.addSpacer();
  const right = hstack(f, L.footH, L.footSide);
  right.centerAlignContent();
  right.addSpacer();
  credit(right, L.foot);
}

function checklistSmall(w, ctx, m) {
  const L = LAYOUT.checklist.small;
  w.setPadding(L.pad[0], L.pad[1], L.pad[2], L.pad[3]);
  const h = hstack(w, L.headH);
  h.centerAlignContent();
  wordmark(h, L.word);
  h.addSpacer();
  if (ctx.sync.kind === 'fresh' || ctx.sync.kind === 'notice') streakInline(h, m.streak, 10, { short: true });
  else syncBadge(h, ctx.sync, L.sync);
  w.addSpacer(L.gap1);
  centred(w, function (r) { checklistRing(r, m, L.ring, L.lw, L.num, L.pct); });
  w.addSpacer(L.gap2);
  const next = m.next;
  centred(w, function (r) {
    if (next) {
      activityBubble(r, next.kind, next.icon, L.nextIcon, L.nextSym, next.later ? 0.6 : 1);
      r.addSpacer(6);
      const col = vstack(r);
      capsLabel(col, next.later ? 'Next \u00B7 later' : 'Next', L.nextCaps, T.gold);
      txt(col, next.short, F.bold(L.nextTitle), C(T.text), { lines: 1, scale: 0.8, opacity: next.later ? 0.7 : 1 });
    } else {
      txt(r, stateCopy(m).title, F.semi(11), C(T.text), { lines: 1, scale: 0.8 });
    }
  }, L.nextH);
  w.url = next ? next.smallUrl : m.openUrl;
}

function checklistMedium(w, ctx, m) {
  const L = LAYOUT.checklist.medium;
  const contentW = FAMILY.medium.w - L.pad[1] - L.pad[3];
  w.setPadding(L.pad[0], L.pad[1], L.pad[2], L.pad[3]);
  const h = hstack(w, L.headH);
  h.centerAlignContent();
  wordmark(h, L.word);
  h.addSpacer();
  headerDateSync(h, ctx, m, L.caps);
  w.addSpacer(L.gap1);
  const body = hstack(w, L.bodyH);
  body.topAlignContent();
  const col = vstack(body, L.bodyH, L.ringCol);
  centred(col, function (r) { checklistRing(r, m, L.ring, L.lw, L.num, L.pct); });
  col.addSpacer();
  centred(col, function (r) { streakInline(r, m.streak, L.streak); });
  body.addSpacer(L.colGap);
  if (m.state === 'active') {
    activityCard(body, m.cards[0], L);
    body.addSpacer(L.cardGap);
    if (m.cards[1]) activityCard(body, m.cards[1], L);
    else placeholderCard(body, L, m.openUrl);
  } else {
    stateCard(body, m, 2 * L.cardW + L.cardGap, L.bodyH);
  }
  w.addSpacer(L.gap2);
  checklistFooter(w, m, L, contentW);
  w.url = m.next && m.next.doneUrl ? m.next.doneUrl : m.openUrl;
}

function chipGrid(w, m, L, contentW) {
  const n = m.dots.length;
  if (!n) return 0;
  const perRow = n <= 8 ? 4 : n <= 10 ? 5 : 6;
  const max = perRow * 2;
  const items = n > max ? m.dots.slice(0, max - 1) : m.dots;
  const extra = n - items.length;
  const gap = 6;
  const chipW = (contentW - (perRow - 1) * gap) / perRow;
  let rows = 0;
  for (let r = 0; r < 2; r++) {
    const rowItems = items.slice(r * perRow, (r + 1) * perRow);
    if (!rowItems.length) break;
    if (r) w.addSpacer(L.chipGap);
    const row = hstack(w, L.chipH);
    row.centerAlignContent();
    rowItems.forEach(function (d, i) {
      if (i) row.addSpacer(gap);
      const chip = hstack(row, L.chipH, chipW);
      chip.centerAlignContent();
      const st = d.status;
      const symName = st === 'completed' ? 'checkmark.circle.fill' : st === 'skipped' ? 'xmark.circle' : st === 'not_applicable' ? 'circle.dashed' : 'circle';
      const symCol = st === 'completed' ? C(activityColor(d.kind)) : st === 'pending' ? C(T.text2, 0.85) : C(T.text2, st === 'skipped' ? 0.75 : 0.4);
      addSym(chip, symName, L.chipSym, symCol, { weight: 'semibold' });
      chip.addSpacer(4);
      const op = st === 'completed' ? 1 : st === 'pending' ? 0.9 : st === 'skipped' ? 0.6 : 0.4;
      txt(chip, d.short, F.med(L.chipText), C(st === 'completed' ? T.text : T.text2), { lines: 1, scale: 0.8, opacity: op });
      chip.addSpacer();
    });
    if (r === 1 && extra > 0) { row.addSpacer(gap); txt(row, '+' + extra, F.semi(L.chipText), C(T.text2)); }
    row.addSpacer();
    rows++;
  }
  return rows;
}

function checklistLarge(w, ctx, m) {
  const L = LAYOUT.checklist.large;
  const contentW = FAMILY.large.w - L.pad[1] - L.pad[3];
  w.setPadding(L.pad[0], L.pad[1], L.pad[2], L.pad[3]);
  const h = hstack(w, L.headH);
  h.centerAlignContent();
  wordmark(h, L.word);
  h.addSpacer();
  headerRight(h, ctx, m, 'Daily Discipline', L.caps);
  w.addSpacer(L.dateGap);
  const dl = hstack(w, L.dateH);
  txt(dl, fmtLongDate(m.date), F.med(L.date), C(T.text2), { lines: 1 });
  dl.addSpacer();
  w.addSpacer(L.gap1);
  // hero: ring + summary
  const hero = hstack(w, L.heroH);
  hero.centerAlignContent();
  checklistRing(hero, m, L.ring, L.lw, L.num, L.pct);
  hero.addSpacer(L.heroGap);
  const col = vstack(hero, L.heroH);
  col.addSpacer(4);
  const tl = hstack(col);
  capsLabel(tl, m.dayOffset > 0 ? 'Yesterday' : 'Today', L.caps, T.gold);
  tl.addSpacer();
  col.addSpacer(3);
  if (m.state === 'rest' || m.state === 'vacation') {
    ltxt(col, stateCopy(m).title, F.num(20), C(T.text), { lines: 1, scale: 0.8 });
    col.addSpacer(2);
    ltxt(col, 'Nothing counts against you today', F.med(11), C(T.text2), { lines: 1, scale: 0.85 });
  } else {
    ltxt(col, m.c + ' of ' + m.e + ' done', F.num(20), C(T.text), { lines: 1, scale: 0.8 });
    col.addSpacer(2);
    ltxt(col, (m.pending ? m.pending + ' remaining \u00B7 ' : 'Day complete \u00B7 ') + pctLabel(m.pct), F.med(11), C(T.text2), { lines: 1, scale: 0.85 });
  }
  col.addSpacer();
  const sr = hstack(col);
  sr.centerAlignContent();
  streakInline(sr, m.streak, 11);
  if (m.best > m.streak) { sr.addSpacer(6); txt(sr, 'best ' + m.best, F.med(10), C(T.text2), { lines: 1 }); }
  sr.addSpacer();
  col.addSpacer(3);
  ltxt(col, 'Counts at \u2265 ' + Math.round(m.threshold * 100) + '% of today', F.med(9), C(T.text2), { lines: 1, opacity: 0.75 });
  col.addSpacer(4);
  w.addSpacer(L.gap2);
  // two cards
  const cards = hstack(w, L.cardH);
  if (m.state === 'active') {
    activityCard(cards, m.cards[0], L);
    cards.addSpacer(L.cardGap);
    if (m.cards[1]) activityCard(cards, m.cards[1], L);
    else placeholderCard(cards, L, m.openUrl);
  } else {
    stateCard(cards, m, contentW, L.cardH, { pad: 14, icon: 44, sym: 20, title: 16, body: 11, gap: 14 });
  }
  w.addSpacer(L.gap3);
  chipGrid(w, m, L, contentW);
  w.addSpacer();
  const f = hstack(w, L.footH);
  f.centerAlignContent();
  undoItem(f, m, L.foot);
  f.addSpacer();
  credit(f, L.foot);
  w.url = m.next && m.next.doneUrl ? m.next.doneUrl : m.openUrl;
}

function renderChecklist(w, fam, ctx) {
  const m = checklistModel(ctx.snap, ctx.z);
  attachChecklistUrls(m, ctx);
  if (fam === 'small') checklistSmall(w, ctx, m);
  else if (fam === 'large') checklistLarge(w, ctx, m);
  else checklistMedium(w, ctx, m);
  return m;
}

/* ── Personal Progress & Motivation ── */

function dateBadge(parent, iso, size) {
  const s = hstack(parent);
  s.centerAlignContent();
  txt(s, track(fmtDateBadge(iso)), F.semi(size), C(T.text2), { lines: 1 }); // no ✦: the wordmark has one
  return s;
}
function categoryRow(w, q, L, shuffleUrl, pill, dateIso) {
  const row = hstack(w, L.catH);
  row.centerAlignContent();
  row.url = shuffleUrl;
  capsLabel(row, quoteCategoryLabel(q), L.cat, T.gold);
  row.addSpacer();
  if (dateIso) { dateBadge(row, dateIso, L.date || L.cat); row.addSpacer(8); }
  if (pill) {
    // "⇄ Shuffle" pill; the whole row is the tap target (row.url).
    const vp = Math.max(1, (L.catH - L.cat * 1.2) / 2);
    const p = hstack(row);
    p.centerAlignContent();
    p.setPadding(vp, 7, vp, 8);
    p.cornerRadius = 8;
    p.backgroundColor = C(T.surface, 0.8);
    p.borderWidth = 1;
    p.borderColor = C(T.edge, 0.1);
    addSym(p, 'shuffle', L.cat, C(T.text2), { weight: 'semibold' });
    p.addSpacer(4);
    txt(p, 'Shuffle', F.semi(L.cat), C(T.text2), { lines: 1 });
  } else {
    addSym(row, 'shuffle', L.cat + 1, C(T.text2), { weight: 'semibold', opacity: 0.85 });
  }
  return row;
}
function quoteText(parent, q, size, lines, scale) {
  return txt(parent, q.t, F.serif(size, q.kind === 'gita'), C(T.quote), { lines: lines, scale: scale, shadow: new Color('#000000', 0.35), shadowRadius: 2 });
}
function paraphraseTag(parent, size) {
  const p = hstack(parent);
  p.setPadding(1.5, 4, 1.5, 4);
  p.cornerRadius = 4;
  p.borderWidth = 1;
  p.borderColor = C(T.gold, 0.35);
  txt(p, track('PARAPHRASE'), F.semi(size), C(T.gold), { lines: 1, opacity: 0.9 });
  return p;
}
function syncIndicator(parent, sync, size) {
  const s = hstack(parent);
  s.centerAlignContent();
  addSym(s, 'circle.fill', size * 0.6, C(sync.color));
  s.addSpacer(4);
  txt(s, sync.label, F.med(size), C(sync.kind === 'fresh' ? T.text2 : sync.color), { lines: 1, scale: 0.85, opacity: sync.kind === 'offline' ? 0.75 : 1 });
  return s;
}
function overviewFooter(w, ctx, L) {
  const f = hstack(w, L.footH);
  f.centerAlignContent();
  syncIndicator(f, ctx.sync, L.foot);
  f.addSpacer();
  credit(f, L.foot);
}
/** Metric ring in its module colour (metallic gradient); empty and hidden states stay neutral. */
function metricRing(parent, mm, d, lw, cs) {
  const color = mm.state === 'over' ? T.warn : mm.color;
  const img = ringImage({ d: d, lw: lw, v: mm.v || 0, stops: metalStops(color), rel: true, ticks: d >= 50 ? 60 : 0, trackA: mm.state === 'hidden' ? 0.05 : 0.08 });
  return ringStack(parent, d, img, function (s) {
    centred(s, function (r) {
      if (mm.state === 'hidden') addSym(r, 'lock.fill', cs, C(T.text2), { weight: 'semibold' });
      else if (mm.center) txt(r, mm.center, F.num(cs), C(mm.state === 'over' ? T.warn : T.text), { lines: 1, scale: 0.8 });
      else addSym(r, mm.icon, cs * 1.05, mm.state === 'empty' ? C(T.text2, 0.7) : C(color, 0.9), { weight: 'semibold' });
    });
  });
}
/**
 * Medium metric cell: ring + short label + compact value. Labels (WEIGHT / SPENT / BOOK / GYM)
 * and values (79.4kg / ₹8,450 / p. 130 / 18/22) are short enough for the 38 pt column, so all
 * four render at the same size; the scale factor is only a safety net for rare long values.
 */
function metricCompact(row, mm, L) {
  const cell = hstack(row, L.rowH, L.cellW);
  cell.centerAlignContent();
  metricRing(cell, mm, L.ring, L.lw, L.center);
  cell.addSpacer(L.cellPad);
  const col = vstack(cell);
  ltxt(col, mm.short.toUpperCase(), F.semi(L.label), C(T.text2), { lines: 1, scale: 0.9 });
  col.addSpacer(1);
  ltxt(col, mm.valueCompact || mm.value, F.num(L.value), C(mm.state === 'hidden' || mm.state === 'empty' ? T.text2 : T.text), { lines: 1, scale: 0.9 });
  cell.addSpacer();
  return cell;
}
function metricLarge(row, mm, L) {
  const col = vstack(row, L.rowH, L.cellW);
  centred(col, function (r) { metricRing(r, mm, L.ring, L.lw, L.center); });
  col.addSpacer(L.ringGap);
  centred(col, function (r) { capsLabel(r, mm.label, L.label, T.text2); });
  col.addSpacer(1);
  centred(col, function (r) { txt(r, mm.value, F.num(L.value), C(mm.state === 'hidden' || mm.state === 'empty' ? T.text2 : T.text), { lines: 1, scale: 0.75 }); });
  centred(col, function (r) {
    txt(r, mm.sub || ' ', F.med(L.sub), C(mm.state === 'over' ? T.warn : T.text2), { lines: 1, scale: 0.8, opacity: mm.state === 'over' ? 1 : 0.85 });
  });
  return col;
}

/**
 * Small overview = a reduced view: the quote with its category (and Gita reference +
 * Paraphrase), the date or sync state, and the credit. Four metric rings would leave no room
 * for a readable quote or for labels at ≥ 9 pt, so the rings live in medium / large.
 */
function overviewSmall(w, ctx, q) {
  const L = LAYOUT.overview.small;
  w.setPadding(L.pad[0], L.pad[1], L.pad[2], L.pad[3]);
  const h = hstack(w, L.headH);
  h.centerAlignContent();
  wordmark(h, L.word);
  h.addSpacer();
  if (!syncBadge(h, ctx.sync, L.caps)) dateBadge(h, ctx.snap ? ctx.snap.date : ctx.z.iso, L.caps);
  w.addSpacer(L.gap1);
  const gita = q.kind === 'gita';
  const c = hstack(w, L.catH);
  c.centerAlignContent();
  capsLabel(c, gita ? '\u0950  Gita' : quoteCategoryLabel(q), L.cat, T.gold);
  c.addSpacer();
  if (gita) capsLabel(c, gitaRef(q).replace('Chapter ', 'Ch ').replace('Verse ', 'V '), L.cat, T.text2);
  w.addSpacer(L.gap2);
  quoteText(w, q, L.quote, gita ? L.linesGita : L.lines, L.scale);
  if (gita) {
    w.addSpacer(L.tagGap);
    const t = hstack(w, L.tagH);
    t.centerAlignContent();
    paraphraseTag(t, L.tag);
    t.addSpacer();
  }
  w.addSpacer();
  const f = hstack(w, L.footH);
  f.centerAlignContent();
  f.addSpacer();
  credit(f, L.foot);
  f.addSpacer();
  w.url = buildRunUrl(ctx.scriptName, { zl: 'shuffle' });
}

/**
 * Medium overview, quote first: category row (with the date and the ⇄ Shuffle pill) → quote →
 * thin champagne line → four metallic rings → sync state and credit.
 */
function overviewMedium(w, ctx, q, om) {
  const L = LAYOUT.overview.medium;
  const contentW = FAMILY.medium.w - L.pad[1] - L.pad[3];
  w.setPadding(L.pad[0], L.pad[1], L.pad[2], L.pad[3]);
  categoryRow(w, q, L, buildRunUrl(ctx.scriptName, { zl: 'shuffle' }), true, ctx.snap ? ctx.snap.date : ctx.z.iso);
  w.addSpacer(L.gap2);
  const gita = q.kind === 'gita';
  quoteText(w, q, L.quote, gita ? 2 : L.lines, L.scale);
  if (gita) {
    w.addSpacer(2);
    const r = hstack(w, L.refH);
    r.centerAlignContent();
    txt(r, gitaRef(q), F.med(L.ref), C(T.text2), { lines: 1 });
    r.addSpacer(6);
    paraphraseTag(r, L.tag);
    r.addSpacer();
  }
  w.addSpacer();
  w.addSpacer(L.lineGap);
  accentLine(w, contentW);
  w.addSpacer(L.lineGap);
  const row = hstack(w, L.rowH);
  row.centerAlignContent();
  om.metrics.forEach(function (mm, i) { if (i) row.addSpacer(L.cellGap); metricCompact(row, mm, L); });
  w.addSpacer(L.gap3);
  overviewFooter(w, ctx, L);
  w.url = buildRunUrl(ctx.scriptName, { zl: 'open' });
}
function accentLine(w, width) {
  const im = w.addImage(accentLineImage(width));
  im.imageSize = new Size(width, 1);
  return im;
}

function overviewLarge(w, ctx, q, om) {
  const L = LAYOUT.overview.large;
  const contentW = FAMILY.large.w - L.pad[1] - L.pad[3];
  w.setPadding(L.pad[0], L.pad[1], L.pad[2], L.pad[3]);
  const h = hstack(w, L.headH);
  h.topAlignContent();
  const hl = vstack(h, 0, 196);
  const wr = hstack(hl);
  wordmark(wr, L.word);
  wr.addSpacer();
  hl.addSpacer(1);
  ltxt(hl, 'Become 1% better every day', F.med(L.tag), C(T.text2), { lines: 1 });
  h.addSpacer();
  const hr = vstack(h);
  hr.addSpacer(3);
  dateBadge(hr, ctx.snap ? ctx.snap.date : ctx.z.iso, L.date);
  w.addSpacer(L.gap1); // the quote block sits right under the header; free space goes above the metrics
  categoryRow(w, q, L, buildRunUrl(ctx.scriptName, { zl: 'shuffle' }), true);
  w.addSpacer(L.gap2);
  quoteText(w, q, L.quote, L.lines, L.scale);
  w.addSpacer(L.gap3);
  const a = hstack(w, L.refH);
  a.centerAlignContent();
  const line = hstack(a, 1, 18);
  line.backgroundColor = C(T.gold, 0.6);
  a.addSpacer(7);
  if (q.kind === 'gita') {
    txt(a, gitaRef(q), F.med(L.ref), C(T.text2), { lines: 1 });
    a.addSpacer(7);
    paraphraseTag(a, L.tag);
  } else {
    txt(a, 'On ' + (CATEGORY_LABELS[q.c] || 'living well').toLowerCase(), F.med(L.ref), C(T.text2), { lines: 1 });
  }
  a.addSpacer();
  w.addSpacer();
  accentLine(w, contentW);
  w.addSpacer(L.gap4);
  const row = hstack(w, L.rowH);
  row.topAlignContent();
  om.metrics.forEach(function (mm, i) { if (i) row.addSpacer(L.cellGap); metricLarge(row, mm, L); });
  w.addSpacer(L.gap5);
  overviewFooter(w, ctx, L);
  w.url = buildRunUrl(ctx.scriptName, { zl: 'open' });
}

function renderOverview(w, fam, ctx, q) {
  const om = overviewModel(ctx.snap);
  if (fam === 'small') overviewSmall(w, ctx, q);
  else if (fam === 'large') overviewLarge(w, ctx, q, om);
  else overviewMedium(w, ctx, q, om);
  return om;
}

/* ── setup / waiting / error states ── */

function messageFor(ctx) {
  if (!ctx.paired) {
    return {
      label: 'Setup', icon: 'link.circle.fill', tint: T.lav, title: 'Connect ZeroLife',
      body: 'Open Scriptable and run ZeroLife to pair this iPhone.',
      steps: 'Settings \u2192 Widgets \u2192 Create pairing code', // in the ZeroLife app; fits at 9 pt beside the credit
    };
  }
  if (ctx.meta && ctx.meta.authError) {
    return {
      label: 'Re-pair needed', icon: 'exclamationmark.triangle.fill', tint: T.expenses, title: 'Re-pair needed',
      body: 'This device was ' + (ctx.meta.authError === 'revoked' ? 'revoked' : ctx.meta.authError === 'expired' ? 'inactive for 90 days' : ctx.meta.authError === 'wrong_scope' ? 'paired with a Shortcuts code' : 'not recognised') + '. Run ZeroLife in Scriptable to pair again.',
      steps: 'Scriptable \u2192 ZeroLife \u2192 Re-pair device',
    };
  }
  return {
    label: ctx.sync.label, icon: 'icloud.slash', tint: T.gold, title: 'Waiting for first sync',
    body: 'ZeroLife will appear here once this iPhone can reach the server.',
    steps: 'Tap to open ZeroLife and refresh',
  };
}
function renderMessage(w, fam, ctx, msg) {
  const open = buildRunUrl(ctx.scriptName, {});
  const pad = fam === 'small' ? 14 : 16;
  w.setPadding(pad, pad, pad - 2, pad);
  const word = fam === 'large' ? 15 : fam === 'small' ? 11 : 13;
  const h = hstack(w, Math.ceil(word * 1.25));
  h.centerAlignContent();
  wordmark(h, word);
  h.addSpacer();
  if (fam !== 'small') capsLabel(h, msg.label, 9, msg.tint);
  w.addSpacer();
  if (fam === 'small') {
    iconBubble(hstack(w), msg.icon, msg.tint, 26, 13);
    w.addSpacer(6);
    txt(w, msg.title, F.bold(13), C(T.text), { lines: 1, scale: 0.8 });
    w.addSpacer(3);
    txt(w, msg.body, F.med(10), C(T.text2), { lines: 3, scale: 0.85 });
  } else {
    const row = hstack(w);
    row.centerAlignContent();
    iconBubble(row, msg.icon, msg.tint, fam === 'large' ? 52 : 42, fam === 'large' ? 24 : 19);
    row.addSpacer(14);
    const col = vstack(row);
    ltxt(col, msg.title, F.bold(fam === 'large' ? 19 : 16), C(T.text), { lines: 1, scale: 0.85 });
    col.addSpacer(3);
    ltxt(col, msg.body, F.med(fam === 'large' ? 12.5 : 11), C(T.text2), { lines: 3, scale: 0.9 });
    row.addSpacer();
    if (fam === 'large') {
      w.addSpacer(18);
      txt(w, 'Become 1% better every day', F.serif(15, true), C(T.quote), { lines: 1 });
    }
  }
  w.addSpacer();
  const f = hstack(w, 12);
  f.centerAlignContent();
  if (fam !== 'small') { txt(f, msg.steps, F.semi(9), C(T.gold), { lines: 1, scale: 0.9 }); f.addSpacer(); }
  else f.addSpacer();
  credit(f, 9);
  if (fam === 'small') f.addSpacer();
  w.url = open;
}
function renderError(w, fam, ctx, err) {
  w.setPadding(14, 16, 12, 16);
  const h = hstack(w, 17);
  wordmark(h, 13);
  h.addSpacer();
  w.addSpacer();
  txt(w, 'Something went wrong', F.bold(14), C(T.text), { lines: 1 });
  w.addSpacer(3);
  txt(w, String((err && err.message) || err).slice(0, 140), F.med(10), C(T.text2), { lines: fam === 'small' ? 4 : 3, scale: 0.85 });
  w.addSpacer();
  const f = hstack(w, 12);
  txt(f, 'Tap to open ZeroLife', F.semi(9), C(T.gold), { lines: 1 });
  f.addSpacer();
  if (fam !== 'small') credit(f, 9);
  w.url = buildRunUrl((ctx && ctx.scriptName) || 'ZeroLife', {});
}
function renderAccessory(w, ctx) {
  const m = ctx.snap ? checklistModel(ctx.snap, ctx.z) : null;
  txt(w, m ? 'ZeroLife ' + m.c + '/' + m.e + (m.streak ? ' \u00B7 ' + m.streak + 'd' : '') : 'ZeroLife', F.semi(13), Color.white(), { lines: 1, scale: 0.8 });
}

/**
 * Builds a widget. `q` (quote) is required for overview. Never throws: any error renders
 * an error card instead of Scriptable's red error screen.
 */
function buildWidget(kind, family, ctx, q) {
  const fam = normFamily(family);
  const w = new ListWidget();
  const bgKind = kind === 'overview' && ctx.paired && ctx.snap ? 'quote' : 'plain';
  try { w.backgroundImage = backgroundImage(fam, bgKind); } catch (e) {
    const g = new LinearGradient();
    g.colors = [C(T.bgDeep), C(T.bgMid), C(T.bg)];
    g.locations = [0, 0.55, 1];
    g.startPoint = new Point(0, 0);
    g.endPoint = new Point(1, 1);
    w.backgroundGradient = g;
  }
  let officeEnd = null;
  try {
    if (!ctx.paired || !ctx.snap) renderMessage(w, fam, ctx, messageFor(ctx));
    else if (kind === 'overview') renderOverview(w, fam, ctx, q || FALLBACK_QUOTES[0]);
    else officeEnd = renderChecklist(w, fam, ctx).officeEnd;
  } catch (e) {
    const w2 = new ListWidget();
    w2.backgroundColor = C(T.bg);
    renderError(w2, fam, ctx, e);
    w2.refreshAfterDate = new Date(ctx.now + 15 * 60000);
    return w2;
  }
  w.refreshAfterDate = new Date(nextRefreshMs(ctx.now, ctx.z, officeEnd));
  return w;
}

/** Loads context (+ quote for overview) and builds the widget. */
async function makeWidget(kind, family, opts) {
  opts = opts || {};
  const ctx = await loadContext({ network: opts.network, force: opts.force });
  let q = null;
  if (kind === 'overview' && ctx.paired && ctx.snap) {
    try { q = await resolveQuote(ctx, normFamily(family), { advance: opts.advance, network: opts.network }); } catch (e) { q = FALLBACK_QUOTES[0]; }
  }
  const w = buildWidget(kind, family, ctx, q);
  if (q && ctx.paired && ctx.snap) noteShownQuote(ctx, q);
  return { widget: w, ctx: ctx, quote: q };
}

/* ═══════════════════════════ 5. In-app actions & menu ═══════════════════════════ */

async function info(title, message) {
  const a = new Alert();
  a.title = title;
  a.message = message;
  a.addAction('OK');
  await a.presentAlert();
}
async function confirm(title, message, okTitle, destructive) {
  const a = new Alert();
  a.title = title;
  a.message = message;
  if (destructive) a.addDestructiveAction(okTitle); else a.addAction(okTitle);
  a.addCancelAction('Cancel');
  return (await a.presentAlert()) === 0;
}
/**
 * How a done / undo tap confirms itself. 'banner' (default): a notification such as
 * "\u2713 Walk done" with today's progress, no preview screen. 'preview': the updated widget, as
 * before. Stored in prefs.json (menu \u2192 Tap feedback).
 */
function tapFeedbackMode() {
  const p = readJSON('prefs.json') || {};
  return p.tapFeedback === 'preview' ? 'preview' : 'banner';
}
async function notify(title, body) {
  try {
    const n = new Notification();
    n.title = title;
    n.body = body || '';
    n.threadIdentifier = 'zerolife';
    await n.schedule();
    return true;
  } catch (e) { return false; }
}
/** "4 of 8 done today \u00B7 5-day streak", from the cached snapshot of day d (or ''). */
function progressLine(cache, d) {
  if (!cache || !cache.data || cache.data.date !== d) return '';
  const m = checklistModel(cache.data, zonedNow(nowMs(), cache.data.tz || ZL.defaultTz));
  if (!m.e) return '';
  return m.c + ' of ' + m.e + ' done today' + (m.streak > 0 ? ' \u00B7 ' + m.streak + '-day streak' : '');
}
async function tapResult(title, body, previewOpts) {
  if (tapFeedbackMode() === 'preview') { await present('checklist', 'medium', previewOpts); return; }
  if (!(await notify(title, body))) await info(title, body);
}
function activityName(cache, d, a) {
  const act = cache && cache.data && cache.data.date === d ? findActivity(cache.data, a) : null;
  return act ? String(act.short || act.name || a) : a;
}

async function present(kind, family, opts) {
  const r = await makeWidget(kind, family, opts);
  if (family === 'large') await r.widget.presentLarge();
  else if (family === 'small') await r.widget.presentSmall();
  else await r.widget.presentMedium();
  return r;
}

function errorText(code) {
  const map = {
    invalid_token: 'This iPhone is no longer recognised. Pair again from the menu.',
    expired: 'This iPhone was inactive for 90 days. Pair again from the menu.',
    revoked: 'This iPhone was revoked in ZeroLife. Pair again from the menu.',
    http_auth: 'The server rejected the app key. Pair again from the menu.',
    rate_limited: 'Too many requests. Try again in a few minutes.',
    not_eligible: 'That activity is not scheduled for that day.',
    invalid_input: 'That link looks incomplete. Refresh the widget and try again.',
    conflict: 'It was changed elsewhere, so nothing was undone. The widget has been refreshed.',
    nothing_to_undo: 'Nothing to undo for that day.',
    invalid_code: 'That pairing code is invalid, used or expired. Create a new one in ZeroLife \u2192 Settings \u2192 Widgets \u2192 Create pairing code.',
  };
  return map[code] || 'Something went wrong (' + code + ').';
}

async function actDone(q) {
  const a = String(q.a || ''), d = String(q.d || ''), op = String(q.op || '');
  if (!validActivityId(a) || !isoValid(d) || !validOpId(op)) { await info('ZeroLife', errorText('invalid_input')); return; }
  const creds = readCreds();
  if (!creds) { await info('ZeroLife', 'This iPhone is not paired yet.'); await appMenu(); return; }
  const meta = readJSON('meta.json') || {};
  let queue = readJSON('queue.json') || [];
  let cache = readCache();
  const linkState = doneLinkState(meta, queue, op);
  // s=1: the tap came from the small widget, where the whole tile is the link and there is no
  // Undo. Ask before sending anything; Cancel leaves everything as it was.
  if (linkState !== 'duplicate' && String(q.s || '') === '1') {
    const act = cache && cache.data.date === d ? findActivity(cache.data, a) : null;
    const name = act ? String(act.short || act.name || a) : a;
    if (!(await confirm('Mark ' + name + ' done?', fmtLongDate(d), 'Done', false))) return;
  }
  let note = null, dead = false, outcome = 'duplicate';
  if (linkState !== 'duplicate') {
    const now = nowMs();
    const nowIso = new Date(now).toISOString();
    // Re-tapping a card whose earlier tap was undone (before iOS redrew the widget) is a new tap.
    const opId = linkState === 'fresh' ? makeOpId(now) : op;
    const src = opId !== op ? op : undefined;
    const z = zonedNow(now, (cache && cache.data && cache.data.tz) || ZL.defaultTz);
    const cachedAct = cache && cache.data.date === d ? findActivity(cache.data, a) : null;
    const prevCached = cachedAct ? normStatus(cachedAct.status) : null;
    queue = (await flushQueue(creds, queue, z.iso, now, meta)).queue;
    const res = await rpc(creds, 'zerolife_widget_set_status', { p_token: creds.token, p_op_id: opId, p_local_date: d, p_activity_id: a, p_status: 'completed' });
    if (res.ok) {
      rememberOp(meta, opId);
      meta.taps = recordTap(meta.taps, { op: opId, src: src, d: d, a: a, prev: res.prev_status || prevCached, next: res.status || 'completed', at: now }, z.iso);
      if (cache) cache.data = applySetStatus(cache.data, { a: a, s: res.status || 'completed', op: opId, d: d, at: nowIso, prev: res.prev_status });
      meta.lastAttemptOk = true; meta.authError = null;
      outcome = 'ok';
    } else if (res.network || res.transient) {
      queue = queueAdd(queue, { kind: 'set', op: opId, src: src, a: a, d: d, s: 'completed', at: now, atIso: nowIso, tried: true });
      meta.taps = recordTap(meta.taps, { op: opId, src: src, d: d, a: a, prev: prevCached, next: 'completed', at: now }, z.iso);
      if (cache) cache.data = applySetStatus(cache.data, { a: a, s: 'completed', op: opId, d: d, at: nowIso });
      note = 'Saved offline. It will sync on the next refresh.';
      outcome = 'offline';
    } else {
      if (AUTH_ERRORS.indexOf(res.error) >= 0) meta.authError = res.error;
      note = errorText(res.error);
      outcome = 'error';
    }
    dead = DEAD_TOKEN.indexOf(meta.authError) >= 0;
    if (dead) { forgetAccountCache(meta); cache = null; queue = []; }
    else if (cache) writeJSON('snapshot.json', cache);
    writeJSON('queue.json', queue);
    writeJSON('meta.json', meta);
  }
  const previewOpts = { network: !dead && (!cache || cache.data.date !== d) };
  if (tapFeedbackMode() === 'preview') {
    if (note) await info('ZeroLife', note);
    await present('checklist', 'medium', previewOpts);
    return;
  }
  const name = activityName(cache, d, a);
  if (outcome === 'error') { await info('ZeroLife', note); return; }
  if (outcome === 'offline') { await tapResult('\u2713 ' + name + ' done', 'Saved on this iPhone \u00B7 syncs on the next refresh', previewOpts); return; }
  await tapResult('\u2713 ' + name + (outcome === 'duplicate' ? ' already done' : ' done'), progressLine(cache, d), previewOpts);
}

/**
 * Undo always names the tap it reverts (p_target_op_id, see undoTarget), so a late or
 * offline-queued undo can never revert some other, newer tap.
 */
async function actUndo(q) {
  const d = String(q.d || ''), op = String(q.op || ''), hint = q.t === undefined || q.t === null ? '' : String(q.t);
  if (!isoValid(d) || !validOpId(op) || (hint && !validServerOpId(hint))) { await info('ZeroLife', errorText('invalid_input')); return; }
  const creds = readCreds();
  if (!creds) { await info('ZeroLife', 'This iPhone is not paired yet.'); await appMenu(); return; }
  const meta = readJSON('meta.json') || {};
  let queue = readJSON('queue.json') || [];
  let cache = readCache();
  const linkState = undoLinkState(meta, queue, op, d);
  let note = null, forceRefresh = false, dead = false, undone = null, offline = false;
  if (linkState !== 'duplicate') {
    const now = nowMs();
    const nowIso = new Date(now).toISOString();
    // The same Undo link tapped again after a newer tap: a new undo (of that newer tap).
    const opId = linkState === 'fresh' ? makeOpId(now) : op;
    const src = opId !== op ? op : undefined;
    const used = function () { meta.undos = recordUndo(meta.undos, { op: opId, src: src, d: d, at: now }); };
    const z = zonedNow(now, (cache && cache.data && cache.data.tz) || ZL.defaultTz);
    const tgt = undoTarget(meta.taps, cache && cache.data, d, hint);
    // Send queued taps first (in order), so the tap being undone reaches the server before its undo.
    queue = (await flushQueue(creds, queue, z.iso, now, meta)).queue;
    const local = cancelQueuedSet(queue, tgt && tgt.op);
    if (local.removed) {
      // Still offline and the tap is still queued: drop it. If it was attempted it may have
      // reached the server anyway, so also queue an undo that names it (nothing_to_undo if not).
      queue = local.queue;
      meta.taps = forgetTap(meta.taps, tgt.op);
      rememberOp(meta, tgt.op); // its op id may exist on the server: a re-tap of that card gets a new one
      if (local.removed.tried) {
        queue = queueAdd(queue, { kind: 'undo', op: opId, d: d, tgt: tgt, at: now, atIso: nowIso, tried: true });
        note = 'Saved offline. The undo will sync on the next refresh.';
        offline = true;
      } else {
        rememberOp(meta, opId);
      }
      undone = tgt && tgt.a ? tgt.a : null;
      used();
      if (cache) cache.data = applyUndo(cache.data, d, tgt);
    } else {
      const res = await rpc(creds, 'zerolife_widget_undo', undoBody(creds, opId, d, tgt && tgt.op));
      if (res.ok) {
        rememberOp(meta, opId);
        used();
        if (tgt) meta.taps = forgetTap(meta.taps, tgt.op);
        if (cache) cache.data = applyServerUndo(cache.data, d, res.activity_id, res.status, tgt && tgt.op);
        meta.lastAttemptOk = true; meta.authError = null;
        undone = res.activity_id || (tgt && tgt.a) || '';
      } else if (res.network || res.transient) {
        queue = queueAdd(queue, { kind: 'undo', op: opId, d: d, tgt: tgt, at: now, atIso: nowIso, tried: true });
        used();
        if (tgt) meta.taps = forgetTap(meta.taps, tgt.op);
        if (cache) cache.data = applyUndo(cache.data, d, tgt);
        note = 'Saved offline. The undo will sync on the next refresh.';
        undone = (tgt && tgt.a) || '';
        offline = true;
      } else if (res.error === 'nothing_to_undo') {
        // Already undone (here or on another device) or never applied: not an error.
        if (tgt) meta.taps = forgetTap(meta.taps, tgt.op);
        if (cache && cache.data.date === d && cache.data.routine.last_op && (!tgt || cache.data.routine.last_op.op_id === tgt.op)) {
          cache.data = clone(cache.data);
          cache.data.routine.last_op = null;
        }
        forceRefresh = true;
        note = 'Nothing to undo \u2014 that tap was already undone or never reached ZeroLife.';
      } else {
        if (AUTH_ERRORS.indexOf(res.error) >= 0) meta.authError = res.error;
        if (res.error === 'conflict') { forceRefresh = true; if (tgt) meta.taps = forgetTap(meta.taps, tgt.op); }
        note = errorText(res.error);
      }
    }
    dead = DEAD_TOKEN.indexOf(meta.authError) >= 0;
    if (dead) { forgetAccountCache(meta); cache = null; queue = []; forceRefresh = false; }
    else if (cache) writeJSON('snapshot.json', cache);
    writeJSON('queue.json', queue);
    writeJSON('meta.json', meta);
  }
  const previewOpts = { network: !dead && (forceRefresh || !cache), force: forceRefresh };
  if (tapFeedbackMode() === 'preview') {
    if (note) await info('ZeroLife', note);
    await present('checklist', 'medium', previewOpts);
    return;
  }
  if (undone === null) { await info('ZeroLife', note || 'Nothing to undo for that day.'); return; }
  const what = undone ? activityName(cache, d, undone) : 'last tap';
  await tapResult('\u21B6 Undone: ' + what, offline ? 'Saved on this iPhone \u00B7 syncs on the next refresh' : progressLine(cache, d), previewOpts);
}

async function actShuffle() {
  await present('overview', 'medium', { network: false, advance: true });
}

async function actOpen() {
  const creds = readCreds();
  if (creds && creds.appUrl) Safari.open(creds.appUrl);
  else await appMenu();
}

/** Where the PWA makes a Shortcuts pairing code (shown in messages; one place to change). */
const SC_CODE_PATH = 'ZeroLife → Settings → Widgets → Shortcuts';

/**
 * Pairs the widget (kind 'widget') or Shortcuts (kind 'shortcuts'). The pairing string says which
 * it is ("t": "shortcuts", V2_CONTRACTS §D); a string of the other kind is refused before any
 * request, so a widget token can never be stored as the Shortcuts token or the other way round.
 */
async function pairFlow(kind) {
  const sc = kind === 'shortcuts';
  let raw = null;
  const clip = Pasteboard.pasteString();
  if (clip && clip.indexOf('ZLPAIR1:') >= 0) {
    const a = new Alert();
    a.title = sc ? 'Pair Shortcuts?' : 'Pair this iPhone?';
    a.message = 'A ZeroLife pairing code was found on the clipboard.';
    a.addAction('Pair');
    a.addAction('Paste a different code');
    a.addCancelAction('Cancel');
    const i = await a.presentAlert();
    if (i === -1) return;
    if (i === 0) raw = clip;
  }
  if (!raw) {
    const a = new Alert();
    a.title = sc ? 'Pair Shortcuts' : 'Pair ZeroLife';
    a.message = sc
      ? 'In ' + SC_CODE_PATH + ' create a Shortcuts pairing code, copy it, then paste it here.'
      : 'In ZeroLife open Settings → Widgets → Create pairing code, copy the code, then paste it here.';
    a.addTextField('ZLPAIR1:…', '');
    a.addAction('Pair');
    a.addCancelAction('Cancel');
    if ((await a.presentAlert()) === -1) return;
    raw = a.textFieldValue(0);
  }
  const p = parsePairing(raw);
  if (!p.ok) {
    await info('Pairing code not recognised', p.error === 'bad_code' ? 'The code inside looks wrong. Copy a fresh one from ZeroLife.' : 'Copy the full text that starts with ZLPAIR1: from ZeroLife.');
    return;
  }
  if (p.t !== (sc ? 'shortcuts' : 'widget')) {
    await info(sc ? 'This is a widget code' : 'This is a Shortcuts code', sc
      ? 'Pair Shortcuts needs a Shortcuts pairing code. Create one in ' + SC_CODE_PATH + '.'
      : 'Use “Pair Shortcuts” for this code. For the widget, create a code in ZeroLife → Settings → Widgets → Create pairing code.');
    return;
  }
  const name = (String(Device.name() || 'iPhone') + (sc ? ' · Shortcuts' : ' · Scriptable')).slice(0, 60);
  const res = await rpc({ url: p.u, key: p.k }, 'zerolife_pair_device', { p_code: p.c, p_device_name: name });
  const tokenOk = typeof res.token === 'string' && (sc ? /^zl[a-z]_[0-9a-fA-F]{64}$/ : /^zlw_[0-9a-fA-F]{64}$/).test(res.token);
  if (!res.ok || !tokenOk) {
    await info('Pairing failed', res.network || res.transient ? 'Could not reach ZeroLife. Check your connection and try again.' : errorText(res.error || 'bad_response'));
    return;
  }
  // The server says which kind it issued; never store a token in the other kind's Keychain items.
  if (typeof res.kind === 'string' && res.kind !== (sc ? 'shortcuts' : 'widget')) {
    await rpc({ url: p.u, key: p.k }, 'zerolife_widget_unpair', { p_token: res.token });
    await info('Pairing failed', sc ? 'That code was made for a widget. Create a Shortcuts code in ' + SC_CODE_PATH + '.' : 'That code was made for Shortcuts. Use “Pair Shortcuts” for it.');
    return;
  }
  // Re-pairing: retire the previous token of the same kind (best effort) so it does not linger.
  const old = sc ? readShortcutCreds() : readCreds();
  if (old && old.token !== res.token) await rpc(old, 'zerolife_widget_unpair', { p_token: old.token });
  const keys = sc ? ZL.shortcutKeys : ZL.keys;
  if (!sc) wipeLocalData(); // never mix caches from another account
  Keychain.set(keys.url, p.u);
  Keychain.set(keys.key, p.k);
  Keychain.set(keys.app, p.a || '');
  Keychain.set(keys.token, res.token);
  if (!sc) rotateLinkKey(); // new pairing → new link key (links drawn before stop working)
  // Don't leave the pairing string (project key + one-time code) on the clipboard, but only
  // clear it if it still holds the string that was just used.
  try {
    const cb = parsePairing(Pasteboard.pasteString() || '');
    if (cb.ok && cb.u === p.u && cb.k === p.k && cb.a === p.a && cb.c === p.c && cb.t === p.t) Pasteboard.copyString('');
  } catch (e) { /* clipboard not readable: leave it */ }
  if (sc) {
    await info('Shortcuts paired ✦', 'In the Shortcuts app add Scriptable’s “Run Script” action, choose ZeroLife, and pass a dictionary such as {"action": "overview"}. The token stays in the Keychain; it is never part of a shortcut.');
    return;
  }
  const ctx = await loadContext({ force: true });
  await info('Paired ✦', (ctx.snap ? 'Hi ' + (ctx.snap.name || 'there') + '! ' : '') +
    'Add widgets: long-press the Home Screen → + → Scriptable. Choose ZeroLife as the script and set Parameter to "checklist" or "overview".');
  await present('checklist', 'medium', { network: false });
}

async function refreshNow() {
  const r = await present('checklist', 'medium', { force: true });
  if (r.ctx.sync.kind !== 'fresh') await info('ZeroLife', 'Status: ' + r.ctx.sync.label);
}

/**
 * Result of zerolife_widget_unpair \u2192 was the device removed from the account?
 * revoked / invalid_token: the token is already dead (CONTRACTS \u00a73); expired: it can never be
 * used again either. Anything else (offline, rate limited, server or key error) \u2192 not confirmed.
 */
function unpairConfirmed(res) {
  return !!(res && (res.ok === true || res.error === 'revoked' || res.error === 'invalid_token' || res.error === 'expired'));
}
async function unpair() {
  const ok = await confirm('Unpair this iPhone?', 'Removes this iPhone from your ZeroLife account and deletes the device token and all cached ZeroLife data here.', 'Unpair', true);
  if (!ok) return;
  const creds = readCreds();
  const cache = readCache();
  const devName = cache && cache.data.device && typeof cache.data.device.name === 'string' && cache.data.device.name ? cache.data.device.name : null;
  const res = creds ? await rpc(creds, 'zerolife_widget_unpair', { p_token: creds.token }) : null;
  // Forget locally whatever the server said.
  clearCreds();
  wipeLocalData();
  if (unpairConfirmed(res)) {
    await info('Unpaired', 'This iPhone was removed from ZeroLife. Widgets will show the setup screen on their next refresh.');
  } else {
    await info('Unpaired on this iPhone',
      (res && (res.network || res.transient) ? 'ZeroLife could not be reached, so ' : 'ZeroLife did not confirm it, so ') +
      'the device may still be listed in your account. To finish, open ZeroLife \u2192 Settings \u2192 Widgets and revoke ' +
      (devName ? '\u201c' + devName + '\u201d.' : 'this iPhone.'));
  }
}

/** Revokes the Shortcuts token on the server (best effort), then forgets it here. The widget stays paired. */
async function unpairShortcuts() {
  const ok = await confirm('Unpair Shortcuts?', 'Revokes the Shortcuts token in ZeroLife and removes it from this iPhone. Your widgets stay paired.', 'Unpair', true);
  if (!ok) return;
  const creds = readShortcutCreds();
  const res = creds ? await rpc(creds, 'zerolife_widget_unpair', { p_token: creds.token }) : null;
  clearShortcutCreds();
  if (unpairConfirmed(res)) {
    await info('Shortcuts unpaired', 'Shortcuts that run ZeroLife now answer “Not paired”.');
  } else {
    await info('Unpaired on this iPhone', (res && (res.network || res.transient) ? 'ZeroLife could not be reached, so ' : 'ZeroLife did not confirm it, so ') +
      'the Shortcuts token may still be listed. To finish, open ZeroLife → Settings → Widgets → Paired devices and revoke the “· Shortcuts” entry.');
  }
}

/**
 * Shortcuts mode (V2_CONTRACTS §D): validates the parameter, calls one zerolife_shortcut_* RPC with
 * the Shortcuts token, and returns what the shortcut receives (text, a dictionary, or null for no
 * output). Never shows UI. Writes are never queued: offline → "Offline — not saved".
 */
async function runShortcut(param) {
  const now = nowMs();
  const cache = readCache(); // only for the time zone of "date": "yesterday"
  const req = parseShortcutParam(param, zonedNow(now, (cache && cache.data.tz) || ZL.defaultTz).iso);
  if (!req.ok) return req.message;
  const creds = readShortcutCreds();
  if (!creds) return SC.notPaired;
  const write = req.fn === 'zerolife_shortcut_log';
  const body = { p_token: creds.token };
  if (write) {
    body.p_op_id = req.op || makeOpId(now); // a fresh id per run; a shortcut may pass its own "op" to retry safely
    body.p_action = req.action;
    body.p_payload = req.payload;
    body.p_local_date = req.date;
  }
  const res = await rpc(creds, req.fn, body);
  if (res.network) return write ? SC.offlineWrite : SC.offlineRead;
  if (!res.ok) return shortcutErrorText(res.error, write);
  if (write) return oneLine(res.summary, 160) || 'Saved.';
  return req.action === 'overview' ? shortcutOverview(res, req.format) : shortcutReminders(res, req.format);
}

async function about() {
  await info('ZeroLife ' + ZL.version, 'Become 1% better every day.\nMade with \u2764\uFE0F by Het\n\n' +
    'Privacy: the widget and Shortcuts tokens live separately in the iOS Keychain; a snapshot of today\u2019s data is cached only on this iPhone. Hidden metrics are removed by the server before they reach the widget.\n\n' +
    'Taps open Scriptable to apply the change; the widget updates on its next refresh (iOS decides when, roughly hourly).');
}

async function appMenu() {
  const creds = readCreds();
  const meta = readJSON('meta.json') || {};
  const cache = readCache();
  const queue = readJSON('queue.json') || [];
  const now = nowMs();
  const tz = (cache && cache.data && cache.data.tz) || ZL.defaultTz;
  const st = syncStatus({
    paired: !!creds, fetchedAt: cache ? cache.fetchedAt : 0, lastAttemptOk: meta.lastAttemptOk, lastError: meta.lastError,
    authError: meta.authError, queueLen: queue.length, notice: meta.notice, now: now, tz: tz,
  });
  const a = new Alert();
  a.title = 'ZeroLife \u2726';
  const scPaired = !!readShortcutCreds();
  a.message = (creds ? 'Widget paired \u00B7 ' + st.label : 'Not paired yet. In ZeroLife open Settings \u2192 Widgets \u2192 Create pairing code and copy it, then tap Pair device.') +
    '\nShortcuts: ' + (scPaired ? 'paired' : 'not paired') +
    (meta.notice && meta.notice.until > now ? '\n' + meta.notice.text : '');
  const items = [];
  const add = function (title, fn, destructive) { if (destructive) a.addDestructiveAction(title); else a.addAction(title); items.push(fn); };
  add(creds ? 'Re-pair device' : 'Pair device', function () { return pairFlow('widget'); });
  if (creds) add('Refresh now', refreshNow);
  add('Preview Daily Discipline', function () { return present('checklist', 'medium', {}); });
  add('Preview Overview \u00B7 Medium', function () { return present('overview', 'medium', {}); });
  add('Preview Overview \u00B7 Large', function () { return present('overview', 'large', {}); });
  if (creds) add('Shuffle quote', actShuffle);
  add(scPaired ? 'Re-pair Shortcuts' : 'Pair Shortcuts', function () { return pairFlow('shortcuts'); });
  add('About', about);
  if (creds) add('Unpair', unpair, true);
  if (scPaired) add('Unpair Shortcuts', unpairShortcuts, true);
  add(tapFeedbackMode() === 'banner' ? 'Tap feedback: banner (switch to preview)' : 'Tap feedback: preview (switch to banner)', function () {
    const p = readJSON('prefs.json') || {};
    p.tapFeedback = tapFeedbackMode() === 'banner' ? 'preview' : 'banner';
    writeJSON('prefs.json', p);
  });
  a.addCancelAction('Close');
  const i = await a.presentSheet();
  if (i >= 0 && items[i]) await items[i]();
}

/**
 * done / undo change data, so they only run from links this widget drew: k must equal this
 * install's link key (constant-time compare). Anything else (a link from Messages, Notes, a QR
 * code or a web page, or one drawn before the key existed) is refused before any data is read
 * or any request is made.
 */
function linkAuthorized(q) {
  const key = readLinkKey();
  return !!key && safeEqual(typeof q.k === 'string' ? q.k : '', key);
}
async function handleAction(q) {
  const zl = String(q.zl || '').toLowerCase();
  if ((zl === 'done' || zl === 'undo') && !linkAuthorized(q)) { await info('ZeroLife', FOREIGN_LINK); return; }
  if (zl === 'done') return actDone(q);
  if (zl === 'undo') return actUndo(q);
  if (zl === 'shuffle') return actShuffle();
  if (zl === 'open') return actOpen();
  return appMenu();
}

/* ═══════════════════════════ 6. Entry point ═══════════════════════════ */

async function main() {
  // Run from the Shortcuts app ("Run Script" with a parameter): answer through the shortcut, no UI.
  const sp = args.shortcutParameter;
  if (sp !== undefined && sp !== null && !config.runsInWidget && !config.runsInAccessoryWidget) {
    let out;
    try { out = await runShortcut(sp); } catch (e) { out = 'ZeroLife could not run this \u2014 try again.'; }
    if (out !== null && out !== undefined) Script.setShortcutOutput(out);
    Script.complete();
    return;
  }
  if (config.runsInWidget || config.runsInAccessoryWidget) {
    const fam = config.widgetFamily;
    if (config.runsInAccessoryWidget || /^accessory/.test(String(fam || ''))) {
      const ctx = await loadContext({});
      const w = new ListWidget();
      renderAccessory(w, ctx);
      Script.setWidget(w);
    } else {
      const kind = normKind(args.widgetParameter);
      const r = await makeWidget(kind, fam, {});
      Script.setWidget(r.widget);
    }
    Script.complete();
    return;
  }
  const qp = args.queryParameters || {};
  // A paired install from before link keys gets one on any in-app run too (not only on a widget
  // refresh), so its next redraw has valid links. Does not make the current link valid.
  if (readCreds()) ensureLinkKey();
  if (qp.zl) await handleAction(qp);
  else if (config.runsInApp) await appMenu();
  Script.complete();
}

const __ZL_API = {
  ZL: ZL, T: T, LAYOUT: LAYOUT, FAMILY: FAMILY, ICONS: ICONS, FALLBACK_QUOTES: FALLBACK_QUOTES,
  clamp01: clamp01, isoAddDays: isoAddDays, isoDiffDays: isoDiffDays, zonedNow: zonedNow, parseHM: parseHM, fmt12: fmt12,
  fmtDateBadge: fmtDateBadge, fmtLongDate: fmtLongDate, fmtAgo: fmtAgo,
  groupIndian: groupIndian, formatINR: formatINR, formatINRCompact: formatINRCompact,
  normStatus: normStatus, daySummary: daySummary, computeStreak: computeStreak, bestStreak: bestStreak, checklistModel: checklistModel,
  applySetStatus: applySetStatus, applyUndo: applyUndo, applyServerUndo: applyServerUndo, applyQueue: applyQueue,
  pruneQueue: pruneQueue, queueAdd: queueAdd, cancelQueuedSet: cancelQueuedSet,
  recordTap: recordTap, forgetTap: forgetTap, undoTarget: undoTarget, undoBody: undoBody, unpairConfirmed: unpairConfirmed,
  validServerOpId: validServerOpId, validQuoteId: validQuoteId, normCustomQuotes: normCustomQuotes,
  fnv1a32: fnv1a32, normTags: normTags, normEngine: normEngine, nextRotationAt: nextRotationAt, normCurrent: normCurrent, effectiveCurrent: effectiveCurrent,
  normTagMap: normTagMap, selectWisdom: selectWisdom, pendingShownOf: pendingShownOf, snapshotV2Missing: snapshotV2Missing, snapshotV2Broken: snapshotV2Broken,
  hundredths: hundredths, rupeesToPaise: rupeesToPaise, intParam: intParam, parseShortcutParam: parseShortcutParam, shortcutErrorText: shortcutErrorText,
  shortcutReminders: shortcutReminders, shortcutOverview: shortcutOverview, oneLine: oneLine, runShortcut: runShortcut, SC: SC,
  weightProgress: weightProgress, activityColor: activityColor, ACTIVITY_COLORS: ACTIVITY_COLORS, SIG: SIG, metalStops: metalStops,
  newLinkKey: newLinkKey, validLinkKey: validLinkKey, safeEqual: safeEqual, doneLinkState: doneLinkState, undoLinkState: undoLinkState, recordUndo: recordUndo,
  buildRunUrl: buildRunUrl, makeOpId: makeOpId, validOpId: validOpId, syncStatus: syncStatus,
  weightMetric: weightMetric, expenseMetric: expenseMetric, readingMetric: readingMetric, gymMetric: gymMetric, overviewModel: overviewModel,
  compactPack: compactPack, buildQuotePool: buildQuotePool, quotePoolKey: quotePoolKey, mulberry32: mulberry32,
  quoteLimit: quoteLimit, gitaRef: gitaRef, quoteCategoryLabel: quoteCategoryLabel,
  b64urlToBytes: b64urlToBytes, utf8Decode: utf8Decode, parsePairing: parsePairing,
  track: track, iconFor: iconFor, mixHex: mixHex, arcPoint: arcPoint, ringSegments: ringSegments, dotGeometry: dotGeometry,
  nextRefreshMs: nextRefreshMs, normFamily: normFamily, normKind: normKind, isValidSnapshot: isValidSnapshot,
  main: main, buildWidget: buildWidget, makeWidget: makeWidget, loadContext: loadContext, resolveQuote: resolveQuote,
  rpc: rpc, flushQueue: flushQueue, ringImage: ringImage, dotsImage: dotsImage, backgroundImage: backgroundImage,
  _setClock: function (fn) { __clock = fn; },
};

if (typeof __ZEROLIFE_TEST_HOOK__ === 'function') {
  __ZEROLIFE_TEST_HOOK__(__ZL_API); // Node test harness only; never defined in Scriptable
} else {
  await main();
}
