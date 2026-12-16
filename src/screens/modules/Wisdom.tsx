/* Minimal Zen wisdom (deep forest #101816 · surface #1C2C26 · sage #9AB49D · champagne #D6BD88 · ivory #F5EFDF).
   The quote hero is driven by useWisdom(today): rotation is event-driven (open, resume, record change, shuffle),
   never timed here. Prev / next / shuffle / favourite crossfade in ≤ 320 ms (instant with reduced motion or Saver).
   Everything shown comes from the bundled JSON (quotes, curated Gita, full Gita); nothing is generated. */
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { Heart, EyeOff, Eye, Plus, Trash2, Search, Dices, ChevronLeft, ChevronRight, Copy, Check, Quote as QuoteIcon, Award, Lock, ScrollText, Shuffle, Share2, BookOpen, Sparkles } from 'lucide-react';
import { useTable, store } from '../../data/store';
import { useSettings, updateSettings, getSettings } from '../../data/actions';
import { useToday } from '../../domain/hooks';
import { CATEGORY_LABEL, loadGita, loadQuotes, loadCurated, gitaToQuote, type Quote, type GitaBundle, type GitaCurated, type GitaVerse } from '../../domain/quotes';
import { useWisdom } from '../../domain/useWisdom';
import { useAchievements } from '../../domain/useAchievements';
import { Card, Section, SubHeader, Field, Seg, Empty, Skeleton, Toggle, StarBorder } from '../../ui/kit';
import { LuxRing } from '../../ui/ring';
import { GlassIcon } from '../../ui/glass';
import { Sheet, toast } from '../../ui/overlays';
import { useReducedMotionPref, usePerfMode } from '../../ui/perf';
import { MODULE } from '../../ui/tokens';
import { back, go } from '../../ui/router';
import { QUOTE_CATEGORIES, labelize } from '../../data/defaults';
import { cls, uid, fmtNum } from '../../lib/util';
import { fmtDateYear, instantToDate } from '../../lib/date';
import type { QuoteMode, GitaLang, TableMap } from '../../data/tables';
import '../../styles/screens-life.css';

/* ─── shared loaders ─── */
function useLibrary() {
  const [lib, setLib] = useState<{ general: Quote[]; curated: GitaCurated[] } | null>(null);
  useEffect(() => {
    let alive = true;
    Promise.all([loadQuotes(), loadCurated()]).then(([q, c]) => alive && setLib({ general: q.quotes, curated: c }));
    return () => {
      alive = false;
    };
  }, []);
  return lib;
}
function useGita() {
  const [g, setG] = useState<GitaBundle | null>(null);
  useEffect(() => {
    let alive = true;
    loadGita().then((b) => alive && setG(b));
    return () => {
      alive = false;
    };
  }, []);
  return g;
}
const copy = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied');
  } catch {
    toast('Copy not available', { kind: 'err' });
  }
};
/** Crossfade budget: 150 ms out + 150 ms in; instant when motion is reduced or in Saver. */
function useFade() {
  const reduced = useReducedMotionPref();
  const mode = usePerfMode();
  return { duration: reduced || mode === 'saver' ? 0 : 0.15, ease: [0.22, 1, 0.36, 1] as const };
}
const categoryLabel = (c: string) => (c === 'gita' ? 'Bhagavad Gita' : (CATEGORY_LABEL[c] ?? QUOTE_CATEGORIES.find((x) => x.id === c)?.label ?? labelize(c)));
function sourceOf(q: Quote): string {
  if (q.c === 'gita') return q.ref ? `Bhagavad Gita · ${q.ref}` : 'Bhagavad Gita';
  if (q.custom || q.c === 'custom') return 'Your quote';
  return 'ZeroLife';
}
/** Only encouraging context is named; setbacks are never spelled out (copy is never guilt-based). */
const KIND_TAG: Record<string, string> = {
  all_done: 'for a complete day',
  long_streak: 'for your streak',
  gym_target_met: 'for meeting your gym target',
  goal_achieved: 'for a goal achieved',
  rest_day: 'for a rest day',
};

/* ─── Zen hero ─── */
function ZenHero({ today }: { today: string }) {
  const w = useWisdom(today);
  const s = useSettings();
  const fade = useFade();
  const q = w.current;
  const g = w.curatedFor(q);
  const lang = s.quotes.gitaLang;
  const [pulse, setPulse] = useState(0);
  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;
  const text = q ? `“${q.t}” — ${sourceOf(q)}` : '';
  const kind = w.tags.map((t) => KIND_TAG[t]).find(Boolean);
  const hide = () => {
    if (!q) return;
    const id = q.id;
    w.hide();
    toast('Hidden from rotation', {
      action: {
        label: 'Undo',
        run: () => {
          const cur = getSettings().quotes;
          updateSettings({ quotes: { ...cur, hidden: cur.hidden.filter((x) => x !== id) } });
        },
      },
    });
  };
  return (
    <section className="lf-zen-hero" aria-label="Today's wisdom">
      <span className="lf-zen-mark" aria-hidden>
        “
      </span>
      <div className="lf-zen-stage" aria-live="polite" aria-atomic="true">
        {w.loading ? (
          <div className="lf-zen-skel">
            <Skeleton h={22} />
            <Skeleton h={22} w="84%" />
            <Skeleton h={22} w="56%" />
          </div>
        ) : (
          <AnimatePresence mode="wait" initial={false}>
            <m.div key={q?.id ?? 'none'} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={fade}>
              {q ? (
                <>
                  <blockquote className="lf-zen-quote">{q.t}</blockquote>
                  {g && (lang === 'hi' || lang === 'gu') && (
                    <p className={cls('lf-zen-interp', lang === 'hi' ? 'deva' : 'gu')}>
                      {g.interp[lang]}
                      <span className="lf-zen-tag">ZeroLife interpretation</span>
                    </p>
                  )}
                  <div className="lf-zen-rule" aria-hidden />
                  <div className="lf-zen-meta">
                    <span className="lf-zen-cat">{categoryLabel(q.c)}</span>
                    <span className="lf-zen-src">
                      {sourceOf(q)}
                      {q.paraphrase && <span className="lf-zen-tag">Paraphrase</span>}
                    </span>
                    {kind && <span className="lf-zen-why">Chosen {kind}</span>}
                  </div>
                </>
              ) : (
                <div className="lf-zen-empty">
                  <span>No quotes in this mix.</span>
                  <span className="tiny">Choose more categories under Quote mode below.</span>
                </div>
              )}
            </m.div>
          </AnimatePresence>
        )}
      </div>
      <div className="lf-zen-controls" role="toolbar" aria-label="Quote controls">
        <button type="button" className="lf-zen-btn" onClick={w.prev} disabled={!w.canPrev} aria-label="Previous quote">
          <ChevronLeft size={19} />
        </button>
        <button type="button" className="lf-zen-btn" onClick={w.canNext ? w.next : w.shuffle} disabled={!w.poolSize} aria-label={w.canNext ? 'Next quote' : 'New quote'}>
          <ChevronRight size={19} />
        </button>
        <button type="button" className="lf-zen-btn" onClick={w.shuffle} disabled={!w.poolSize} aria-label="Shuffle">
          <Shuffle size={17} />
        </button>
        <button
          type="button"
          className={cls('lf-zen-btn', w.isFav && 'is-fav')}
          onClick={() => {
            if (!w.isFav) setPulse((p) => p + 1);
            w.toggleFav();
          }}
          disabled={!q}
          aria-label={w.isFav ? 'Remove from favourites' : 'Add to favourites'}
          aria-pressed={w.isFav}
        >
          <Heart key={pulse} className={pulse ? 'lf-pop' : undefined} size={17} fill={w.isFav ? 'currentColor' : 'none'} />
        </button>
        <span className="grow" />
        <button type="button" className="lf-zen-btn" onClick={hide} disabled={!q || Boolean(q.custom)} aria-label="Hide this quote from rotation">
          <EyeOff size={17} />
        </button>
        <button
          type="button"
          className="lf-zen-btn"
          disabled={!q}
          aria-label={canShare ? 'Share quote' : 'Copy quote'}
          onClick={() => {
            if (canShare) navigator.share({ text }).catch(() => {});
            else void copy(text);
          }}
        >
          {canShare ? <Share2 size={17} /> : <Copy size={17} />}
        </button>
      </div>
      {q?.c === 'gita' && (
        <button type="button" className="lf-zen-link" onClick={() => go(`/m/gita/${q.id.slice(2)}`)}>
          <BookOpen size={15} aria-hidden /> Read the full verse
        </button>
      )}
    </section>
  );
}

/* ─── Wisdom screen ─── */
const MODES: { id: QuoteMode; label: string; sub: string }[] = [
  { id: 'mixed', label: 'Mixed', sub: 'Original quotes + Gita' },
  { id: 'general', label: 'Motivational', sub: 'Original quotes only' },
  { id: 'gita', label: 'Gita only', sub: '108 curated verses' },
  { id: 'gym_discipline', label: 'Gym & discipline', sub: 'Training, discipline, consistency' },
  { id: 'custom', label: 'Custom', sub: 'Pick categories + your own' },
];
type LibTab = 'browse' | 'favorites' | 'history' | 'mine' | 'hidden';
export function WisdomScreen() {
  const today = useToday();
  const s = useSettings();
  const lib = useLibrary();
  const history = useTable('quote_history');
  const [tab, setTab] = useState<LibTab>('browse');
  const [cat, setCat] = useState<string>('all');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(30);
  const [addOpen, setAddOpen] = useState(false);
  const all = useMemo(() => {
    if (!lib) return [] as Quote[];
    const custom: Quote[] = s.quotes.custom.map((c) => ({ id: c.id, t: c.t, c: c.c || 'custom', custom: true }));
    return [...lib.general, ...lib.curated.map(gitaToQuote), ...custom];
  }, [lib, s.quotes.custom]);
  const byId = useMemo(() => new Map(all.map((x) => [x.id, x])), [all]);
  const fav = useMemo(() => new Set(s.quotes.favorites), [s.quotes.favorites]);
  const hidden = useMemo(() => new Set(s.quotes.hidden), [s.quotes.hidden]);
  const list = useMemo(() => {
    const ql = q.trim().toLowerCase();
    let xs: Quote[];
    if (tab === 'favorites') xs = s.quotes.favorites.map((id) => byId.get(id)).filter((x): x is Quote => Boolean(x));
    else if (tab === 'history') {
      const seen = new Set<string>();
      xs = [];
      for (const h of [...history].sort((a, b) => (a.shown_at < b.shown_at ? 1 : -1))) {
        const x = byId.get(h.quote_id);
        if (x && !seen.has(x.id)) {
          seen.add(x.id);
          xs.push(x);
        }
      }
    } else if (tab === 'mine') xs = all.filter((x) => x.custom);
    else if (tab === 'hidden') xs = all.filter((x) => hidden.has(x.id));
    else xs = all.filter((x) => !hidden.has(x.id) && (cat === 'all' || x.c === cat));
    return ql ? xs.filter((x) => x.t.toLowerCase().includes(ql) || (x.ref ?? '').toLowerCase().includes(ql)) : xs;
  }, [tab, cat, q, all, byId, history, s.quotes.favorites, hidden]);
  const setQ2 = (patch: Partial<typeof s.quotes>) => updateSettings({ quotes: { ...getSettings().quotes, ...patch } });
  const toggleFav = (id: string) => {
    const cur = getSettings().quotes.favorites;
    setQ2({ favorites: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] });
  };
  const toggleHide = (id: string) => {
    const cur = getSettings().quotes.hidden;
    setQ2({ hidden: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] });
  };
  const removeMine = (id: string) => {
    const cur = getSettings().quotes.custom;
    const i = cur.findIndex((c) => c.id === id);
    if (i < 0) return;
    const item = cur[i];
    setQ2({ custom: cur.filter((c) => c.id !== id) });
    toast('Quote deleted', {
      action: {
        label: 'Undo',
        run: () => {
          const now = getSettings().quotes.custom;
          if (now.some((c) => c.id === id)) return;
          const next = now.slice();
          next.splice(Math.min(i, next.length), 0, item);
          setQ2({ custom: next });
        },
      },
    });
  };
  const QC = QUOTE_CATEGORIES.map((c) => c.id);
  const cats = ['all', ...QC, 'gita'];
  const tabs: [LibTab, string][] = [
    ['browse', 'Browse'],
    ['favorites', `Favourites${s.quotes.favorites.length ? ` ${s.quotes.favorites.length}` : ''}`],
    ['history', 'History'],
    ['mine', 'Mine'],
    ['hidden', 'Hidden'],
  ];
  return (
    <div className="screen sub lf-zen">
      <SubHeader
        title="Wisdom"
        onBack={() => back()}
        right={
          <button className="icon-btn lf-zen-iconbtn" onClick={() => setAddOpen(true)} aria-label="Add your own quote">
            <Plus size={20} />
          </button>
        }
      />
      <ZenHero today={today} />

      <button type="button" className="lf-zen-entry" onClick={() => go('/m/gita')}>
        <span className="lf-zen-entry-ico" aria-hidden>
          <ScrollText size={20} />
        </span>
        <span className="grow">
          <span className="lf-zen-entry-title">Bhagavad Gita</span>
          <span className="lf-zen-entry-sub">Chapters, verses, favourites and your reflections</span>
        </span>
        <ChevronRight size={18} aria-hidden />
      </button>

      <Section title="Quote mode">
        <div className="lf-zen-panel" role="radiogroup" aria-label="Quote mode">
          {MODES.map((mo) => (
            <button key={mo.id} type="button" role="radio" aria-checked={s.quotes.mode === mo.id} className={cls('lf-zen-opt', s.quotes.mode === mo.id && 'on')} onClick={() => setQ2({ mode: mo.id })}>
              <span className="grow">
                <span className="lf-zen-opt-title">{mo.label}</span>
                <span className="lf-zen-opt-sub">{mo.sub}</span>
              </span>
              <span className="lf-zen-radio" aria-hidden>
                {s.quotes.mode === mo.id && <Check size={14} strokeWidth={3} />}
              </span>
            </button>
          ))}
        </div>
        {s.quotes.mode === 'custom' && (
          <div className="pill-tabs mt-8 lf-wrap">
            {[...QC, 'gita'].map((c) => {
              const on = s.quotes.categories.includes(c);
              return (
                <button key={c} className={cls('chip lf-zen-chip', on && 'on')} aria-pressed={on} onClick={() => setQ2({ categories: on ? s.quotes.categories.filter((x) => x !== c) : [...s.quotes.categories, c] })}>
                  {categoryLabel(c)}
                </button>
              );
            })}
          </div>
        )}
      </Section>

      <Section title="Library">
        <div className="pill-tabs" role="tablist" aria-label="Library view">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              className={cls('chip lf-zen-chip', tab === id && 'on')}
              onClick={() => {
                setTab(id);
                setLimit(30);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {tab === 'browse' && (
          <div className="pill-tabs mt-8" aria-label="Category">
            {cats.map((c) => (
              <button
                key={c}
                className={cls('chip lf-zen-chip is-gold', cat === c && 'on')}
                aria-pressed={cat === c}
                onClick={() => {
                  setCat(c);
                  setLimit(30);
                }}
              >
                {c === 'all' ? 'All' : categoryLabel(c)}
              </button>
            ))}
          </div>
        )}
        <div className="input-icon mt-8 lf-zen-search">
          <Search size={16} aria-hidden />
          <input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={lib ? `Search ${all.length.toLocaleString('en-IN')} quotes` : 'Loading…'} aria-label="Search quotes" />
        </div>
        <div className="col mt-16 lf-gap-10">
          {!lib && [0, 1, 2].map((i) => <Skeleton key={i} h={72} r={18} />)}
          {lib && list.length === 0 && (
            <Empty
              icon={<QuoteIcon />}
              title={q.trim() ? 'No matches' : tab === 'favorites' ? 'No favourites yet' : tab === 'hidden' ? 'Nothing hidden' : tab === 'mine' ? 'No quotes of your own' : 'Nothing here yet'}
              action={tab === 'mine' ? <button className="btn secondary" onClick={() => setAddOpen(true)}>Add a quote</button> : undefined}
            />
          )}
          {list.slice(0, limit).map((x) => (
            <article key={x.id} className="lf-zq">
              <p className="lf-zq-text">{x.t}</p>
              <div className="lf-zq-foot">
                <span className="lf-zq-cat grow">{x.c === 'gita' ? `Gita ${x.ref ?? ''} · paraphrase` : x.custom ? 'Your quote' : categoryLabel(x.c)}</span>
                {x.c === 'gita' && (
                  <button className="lf-zq-btn lf-zq-link" onClick={() => go(`/m/gita/${x.id.slice(2)}`)} aria-label={`Read verse ${x.ref ?? ''}`}>
                    Verse
                  </button>
                )}
                <button className={cls('lf-zq-btn', fav.has(x.id) && 'is-fav')} onClick={() => toggleFav(x.id)} aria-label={fav.has(x.id) ? 'Remove favourite' : 'Favourite'} aria-pressed={fav.has(x.id)}>
                  <Heart size={16} fill={fav.has(x.id) ? 'currentColor' : 'none'} />
                </button>
                <button className="lf-zq-btn" onClick={() => copy(x.t)} aria-label="Copy quote">
                  <Copy size={16} />
                </button>
                {x.custom ? (
                  <button className="lf-zq-btn" aria-label="Delete my quote" onClick={() => removeMine(x.id)}>
                    <Trash2 size={16} />
                  </button>
                ) : (
                  <button className="lf-zq-btn" onClick={() => toggleHide(x.id)} aria-label={hidden.has(x.id) ? 'Show in rotation again' : 'Hide from rotation'} aria-pressed={hidden.has(x.id)}>
                    {hidden.has(x.id) ? <Eye size={16} /> : <EyeOff size={16} />}
                  </button>
                )}
              </div>
            </article>
          ))}
          {list.length > limit && (
            <button className="btn secondary block lf-zen-more" onClick={() => setLimit(limit + 40)}>
              Show more ({list.length - limit})
            </button>
          )}
        </div>
      </Section>
      <AddQuoteSheet open={addOpen} onClose={() => setAddOpen(false)} />
    </div>
  );
}
function AddQuoteSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [t, setT] = useState('');
  const [c, setC] = useState('custom');
  return (
    <Sheet open={open} onClose={onClose} title="Add your own quote">
      <Field label="Quote" hint="Your own words or a line you are allowed to reuse.">
        <textarea className="textarea lf-serif-input" value={t} onChange={(e) => setT(e.target.value)} maxLength={280} />
      </Field>
      <Field label="Category">
        <select className="select" value={c} onChange={(e) => setC(e.target.value)}>
          <option value="custom">My quotes</option>
          {QUOTE_CATEGORIES.map((k) => (
            <option key={k.id} value={k.id}>
              {k.label}
            </option>
          ))}
        </select>
      </Field>
      <div className="tiny faint lf-count">{t.trim().length}/280</div>
      <button
        className="btn block lf-zen-primary"
        disabled={t.trim().length < 3}
        onClick={() => {
          const q = getSettings().quotes;
          updateSettings({ quotes: { ...q, custom: [...q.custom, { id: uid('cq_'), t: t.trim(), c }] } });
          setT('');
          toast('Quote added');
          onClose();
        }}
      >
        Add quote
      </button>
    </Sheet>
  );
}

/* ─── Bhagavad Gita ─── */
export function GitaScreen({ sub }: { sub?: string }) {
  if (sub && /^\d{1,2}\.\d{1,3}$/.test(sub)) {
    const [ch, v] = sub.split('.').map(Number);
    return <VerseScreen key={sub} ch={ch} v={v} />;
  }
  if (sub && /^c\d{1,2}$/.test(sub)) return <ChapterScreen key={sub} ch={Number(sub.slice(1))} />;
  return <GitaHome />;
}
function GitaSettings() {
  const s = useSettings();
  return (
    <div className="lf-zen-panel lf-zen-pad">
      <Field label="Interpretation language" hint="English translation by Swami Sivananda. Hindi and Gujarati are ZeroLife interpretations of 108 curated verses, not translations.">
        <Seg value={s.quotes.gitaLang} onChange={(v: GitaLang) => updateSettings({ quotes: { ...getSettings().quotes, gitaLang: v } })} options={[{ id: 'en', label: 'English' }, { id: 'hi', label: 'हिन्दी' }, { id: 'gu', label: 'ગુજરાતી' }]} ariaLabel="Interpretation language" />
      </Field>
      <div className="row between">
        <span>Show Sanskrit</span>
        <Toggle on={s.quotes.showSanskrit} onChange={(v) => updateSettings({ quotes: { ...getSettings().quotes, showSanskrit: v } })} label="Show Sanskrit" />
      </div>
    </div>
  );
}
function GitaHome() {
  const g = useGita();
  const prog = useTable('gita_progress');
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<'chapters' | 'favorites' | 'search'>('chapters');
  const read = useMemo(() => new Set(prog.filter((p) => p.read_at).map((p) => `${p.ch}.${p.v}`)), [prog]);
  const favs = useMemo(() => prog.filter((p) => p.favorite).sort((a, b) => a.ch - b.ch || a.v - b.v), [prog]);
  const perChapter = useMemo(() => {
    const mp = new Map<number, number>();
    for (const k of read) {
      const ch = Number(k.split('.')[0]);
      mp.set(ch, (mp.get(ch) ?? 0) + 1);
    }
    return mp;
  }, [read]);
  const results = useMemo(() => {
    const ql = q.trim().toLowerCase();
    if (!g || ql.length < 2) return [] as GitaVerse[];
    const ref = ql.match(/^(\d{1,2})[.:](\d{1,3})$/);
    if (ref) return g.verses.filter((v) => v.ch === Number(ref[1]) && v.v === Number(ref[2]));
    return g.verses.filter((v) => v.en.toLowerCase().includes(ql) || v.tr.toLowerCase().includes(ql)).slice(0, 60);
  }, [g, q]);
  const random = () => {
    if (!g) return;
    const v = g.verses[Math.floor(Math.random() * g.verses.length)];
    go(`/m/gita/${v.ch}.${v.v}`);
  };
  const total = g?.verses.length ?? 0;
  return (
    <div className="screen sub lf-zen">
      <SubHeader
        title="Bhagavad Gita"
        onBack={() => back()}
        right={
          <button className="icon-btn lf-zen-iconbtn" onClick={random} aria-label="Random verse" disabled={!g}>
            <Dices size={20} />
          </button>
        }
      />
      <section className="lf-zen-hero lf-gita-hero" aria-label="Reading progress">
        <div className="lf-gita-row">
          <LuxRing value={g ? read.size / Math.max(1, total) : null} tone="gold" size={96} stroke={8} ticks={false} label={g ? `${read.size} of ${total} verses read` : 'Loading'}>
            <span className="lf-gita-num num">{read.size}</span>
            <span className="tiny lf-zen-dim">of {g ? total : '…'}</span>
          </LuxRing>
          <div className="grow">
            <div className="deva lf-gita-title">श्रीमद्भगवद्गीता</div>
            <div className="tiny lf-zen-dim">18 chapters · {g ? total : 701} verses as numbered in the source text (chapter 13 has 35).</div>
            <button className="btn sm lf-zen-primary mt-8" onClick={random} disabled={!g}>
              <Dices size={14} aria-hidden /> Random verse
            </button>
          </div>
        </div>
      </section>
      <div className="mt-16">
        <GitaSettings />
      </div>
      <div className="pill-tabs mt-16" role="tablist" aria-label="Gita view">
        {(
          [
            ['chapters', 'Chapters'],
            ['favorites', `Favourites${favs.length ? ` ${favs.length}` : ''}`],
            ['search', 'Search'],
          ] as const
        ).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={cls('chip lf-zen-chip', tab === id && 'on')} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'chapters' && (
        <div className="lf-zen-panel mt-8">
          {!g &&
            [0, 1, 2, 3].map((i) => (
              <div key={i} className="lf-zen-row">
                <Skeleton h={34} />
              </div>
            ))}
          {g?.chapters.map((c) => {
            const n = perChapter.get(c.ch) ?? 0;
            return (
              <button key={c.ch} className="lf-zen-row" onClick={() => go(`/m/gita/c${c.ch}`)} aria-label={`Chapter ${c.ch}, ${c.nameEn ?? ''}, ${n} of ${c.verses} verses read`}>
                <span className="lf-gita-ch num" aria-hidden>
                  {c.ch}
                </span>
                <span className="grow lf-min0">
                  <span className="lf-zen-row-title">{c.nameEn ?? `Chapter ${c.ch}`}</span>
                  <span className="lf-zen-row-sub">
                    <span className="deva">{c.name}</span> · {n}/{c.verses}
                  </span>
                  <span className="lf-gita-bar" aria-hidden>
                    <i style={{ transform: `scaleX(${c.verses ? n / c.verses : 0})` }} />
                  </span>
                </span>
                <ChevronRight size={16} className="lf-zen-dim" aria-hidden />
              </button>
            );
          })}
        </div>
      )}
      {tab === 'favorites' && (
        <div className="lf-zen-panel mt-8">
          {favs.length === 0 && <div className="lf-zen-row lf-zen-dim">Tap the heart on any verse to keep it here.</div>}
          {favs.map((p) => (
            <button key={p.id} className="lf-zen-row" onClick={() => go(`/m/gita/${p.ch}.${p.v}`)}>
              <Heart size={16} className="lf-heart" fill="currentColor" aria-hidden />
              <span className="grow lf-min0">
                <span className="lf-zen-row-title">
                  Chapter {p.ch} · Verse {p.v}
                </span>
                {p.reflection && <span className="lf-zen-row-sub lf-ellipsis">{p.reflection}</span>}
              </span>
              <ChevronRight size={16} className="lf-zen-dim" aria-hidden />
            </button>
          ))}
        </div>
      )}
      {tab === 'search' && (
        <>
          <div className="input-icon mt-8 lf-zen-search">
            <Search size={16} aria-hidden />
            <input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search English or transliteration, or 2.47" aria-label="Search verses" autoFocus />
          </div>
          <div className="lf-zen-panel mt-8">
            {q.trim().length >= 2 && results.length === 0 && g && <div className="lf-zen-row lf-zen-dim">No verses match.</div>}
            {q.trim().length < 2 && <div className="lf-zen-row lf-zen-dim">Type at least two letters, or a reference such as 2.47.</div>}
            {results.map((v) => (
              <button key={`${v.ch}.${v.v}`} className="lf-zen-row" onClick={() => go(`/m/gita/${v.ch}.${v.v}`)}>
                <span className="lf-gita-ref num">
                  {v.ch}.{v.v}
                </span>
                <span className="grow lf-zen-row-sub lf-clamp2">{v.en}</span>
              </button>
            ))}
          </div>
        </>
      )}
      <p className="tiny lf-zen-dim lf-credit">Sanskrit and transliteration from the gita/gita dataset (Unlicense). English translation by Swami Sivananda (public domain in India). Licensed Hindi and Gujarati translations are not included.</p>
    </div>
  );
}
function ChapterScreen({ ch }: { ch: number }) {
  const g = useGita();
  const prog = useTable('gita_progress');
  const read = useMemo(() => new Set(prog.filter((p) => p.read_at && p.ch === ch).map((p) => p.v)), [prog, ch]);
  const fav = useMemo(() => new Set(prog.filter((p) => p.favorite && p.ch === ch).map((p) => p.v)), [prog, ch]);
  const chapter = g?.chapters.find((c) => c.ch === ch);
  const verses = useMemo(() => g?.verses.filter((v) => v.ch === ch) ?? [], [g, ch]);
  const [limit, setLimit] = useState(40);
  if (g && !chapter) {
    return (
      <div className="screen sub lf-zen">
        <SubHeader title="Chapter" onBack={() => back('/m/gita')} />
        <Empty icon={<ScrollText />} title="Chapter not found" body={`The Gita has 18 chapters; there is no chapter ${ch}.`} />
      </div>
    );
  }
  return (
    <div className="screen sub lf-zen">
      <SubHeader title={`Chapter ${ch}`} onBack={() => back('/m/gita')} />
      {chapter ? (
        <section className="lf-zen-hero lf-chapter-hero">
          <div className="deva lf-chapter-name">{chapter.name}</div>
          <div className="lf-zen-dim small">
            {chapter.nameTr} · {chapter.nameEn}
          </div>
          <div className="lf-gita-bar lf-gita-bar-lg mt-16" role="progressbar" aria-label="Verses read" aria-valuemin={0} aria-valuemax={chapter.verses} aria-valuenow={read.size}>
            <i style={{ transform: `scaleX(${chapter.verses ? read.size / chapter.verses : 0})` }} />
          </div>
          <div className="tiny lf-zen-dim mt-8">
            {read.size}/{chapter.verses} verses read
          </div>
        </section>
      ) : (
        <Skeleton h={120} r={24} />
      )}
      <div className="lf-zen-panel mt-16">
        {!g && (
          <div className="lf-zen-row">
            <Skeleton h={40} />
          </div>
        )}
        {verses.slice(0, limit).map((v) => (
          <button key={v.v} className="lf-zen-row" onClick={() => go(`/m/gita/${ch}.${v.v}`)} aria-label={`Verse ${v.v}${read.has(v.v) ? ', read' : ''}${fav.has(v.v) ? ', favourite' : ''}`}>
            <span className={cls('lf-verse-num num', read.has(v.v) && 'is-read')} aria-hidden>
              {read.has(v.v) ? <Check size={14} strokeWidth={3} /> : v.v}
            </span>
            <span className="grow lf-zen-row-sub lf-clamp2">{v.en}</span>
            {fav.has(v.v) && <Heart size={14} className="lf-heart" fill="currentColor" aria-hidden />}
            {v.curated && (
              <span className="lf-curated" title="Curated verse" aria-hidden>
                <Sparkles size={12} />
              </span>
            )}
          </button>
        ))}
      </div>
      {verses.length > limit && (
        <button className="btn secondary block mt-8 lf-zen-more" onClick={() => setLimit(limit + 40)}>
          Show more ({verses.length - limit})
        </button>
      )}
    </div>
  );
}
function VerseScreen({ ch, v }: { ch: number; v: number }) {
  const g = useGita();
  const lib = useLibrary();
  const s = useSettings();
  const id = `gv:${ch}.${v}`;
  const p = useTable('gita_progress').find((x) => x.id === id);
  const verse = g?.verses.find((x) => x.ch === ch && x.v === v);
  const cur = lib?.curated.find((x) => x.ch === ch && x.v === v) ?? null;
  const idx = g ? g.verses.findIndex((x) => x.ch === ch && x.v === v) : -1;
  const prev = g && idx > 0 ? g.verses[idx - 1] : null;
  const next = g && idx >= 0 && idx < g.verses.length - 1 ? g.verses[idx + 1] : null;
  const [reflection, setReflection] = useState<string | null>(null);
  const lang = s.quotes.gitaLang;
  const upsert = (patch: Partial<TableMap['gita_progress']>) => {
    const now = store.get('gita_progress', id);
    store.put('gita_progress', { id, ch, v, read_at: now?.read_at ?? null, favorite: now?.favorite ?? false, reflection: now?.reflection ?? null, ...patch });
  };
  if (g && !verse) {
    return (
      <div className="screen sub lf-zen">
        <SubHeader title="Verse" onBack={() => back('/m/gita')} />
        <Empty icon={<ScrollText />} title="Verse not found" body={`Chapter ${ch} has no verse ${v} in this edition.`} />
      </div>
    );
  }
  const text = verse ? `${verse.en}\n— Bhagavad Gita ${ch}.${v} (tr. Swami Sivananda)` : '';
  return (
    <div className="screen sub lf-zen">
      <SubHeader title={`Gita ${ch}.${v}`} onBack={() => back(`/m/gita/c${ch}`)} />
      {!verse ? (
        <section className="lf-zen-hero">
          <Skeleton h={22} />
          <div style={{ height: 10 }} />
          <Skeleton h={80} />
        </section>
      ) : (
        <>
          {s.quotes.showSanskrit && (
            <section className="lf-zen-hero lf-sanskrit" aria-label="Sanskrit and transliteration">
              <p className="deva lf-sa" lang="sa">
                {verse.sa}
              </p>
              <div className="lf-zen-rule" aria-hidden />
              <p className="lf-tr" lang="sa-Latn">
                {verse.tr}
              </p>
            </section>
          )}
          <Section title="Translation">
            <div className="lf-zen-panel lf-zen-pad">
              <p className="lf-en">{verse.en}</p>
              <div className="tiny lf-zen-dim mt-8">Swami Sivananda · public domain in India</div>
            </div>
          </Section>
          {cur ? (
            <Section title="ZeroLife reflection">
              <div className="lf-zen-panel lf-zen-pad">
                <p className="lf-en lf-en-sm">{cur.essence}</p>
                <div className="tiny lf-zen-dim mt-8">Paraphrase · not a translation</div>
                {lang !== 'en' && (
                  <>
                    <p className={cls('lf-interp', lang === 'hi' ? 'deva' : 'gu')}>{cur.interp[lang]}</p>
                    <div className="tiny lf-zen-dim mt-8">ZeroLife interpretation in {lang === 'hi' ? 'Hindi' : 'Gujarati'} · not a licensed translation</div>
                  </>
                )}
                {lang === 'en' && <p className="small lf-zen-dim lf-interp-en">{cur.interp.en}</p>}
              </div>
            </Section>
          ) : (
            lang !== 'en' && (
              <p className="tiny lf-zen-dim lf-credit">
                {lang === 'hi' ? 'Hindi' : 'Gujarati'} translation not available for this verse; ZeroLife does not include an unlicensed translation.
              </p>
            )
          )}
          <div className="row mt-16 lf-gap-8">
            <button className={cls('btn grow', p?.read_at ? 'secondary lf-zen-done' : 'lf-zen-primary')} onClick={() => upsert({ read_at: p?.read_at ? null : new Date().toISOString() })} aria-pressed={Boolean(p?.read_at)}>
              <Check size={16} aria-hidden /> {p?.read_at ? 'Read' : 'Mark as read'}
            </button>
            <button className={cls('icon-btn lf-zen-iconbtn', p?.favorite && 'is-fav')} onClick={() => upsert({ favorite: !p?.favorite })} aria-label={p?.favorite ? 'Remove favourite' : 'Favourite'} aria-pressed={Boolean(p?.favorite)}>
              <Heart size={18} fill={p?.favorite ? 'currentColor' : 'none'} />
            </button>
            <button className="icon-btn lf-zen-iconbtn" onClick={() => copy(text)} aria-label="Copy verse">
              <Copy size={18} />
            </button>
          </div>
          <Section title="My reflection">
            <textarea
              className="textarea lf-serif-input"
              value={reflection ?? p?.reflection ?? ''}
              onChange={(e) => setReflection(e.target.value)}
              onBlur={() => {
                if (reflection !== null && reflection !== (p?.reflection ?? '')) {
                  upsert({ reflection: reflection.trim() || null });
                  toast('Reflection saved');
                }
              }}
              placeholder="What does this verse mean for you today?"
              maxLength={4000}
              aria-label="My reflection"
            />
          </Section>
          <div className="row between mt-16">
            <button className="btn secondary sm lf-zen-nav" disabled={!prev} onClick={() => prev && go(`/m/gita/${prev.ch}.${prev.v}`)} aria-label={prev ? `Previous verse ${prev.ch}.${prev.v}` : 'No previous verse'}>
              <ChevronLeft size={15} aria-hidden /> {prev ? `${prev.ch}.${prev.v}` : ''}
            </button>
            <button className="btn secondary sm lf-zen-nav" disabled={!next} onClick={() => next && go(`/m/gita/${next.ch}.${next.v}`)} aria-label={next ? `Next verse ${next.ch}.${next.v}` : 'No next verse'}>
              {next ? `${next.ch}.${next.v}` : ''} <ChevronRight size={15} aria-hidden />
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/* ─── Achievements (gold language, read-only) ─── */
// Unlocks are stored app-wide by useAchievementSync (D-19); this screen only reads progress.
export function AchievementsScreen() {
  const today = useToday();
  const s = useSettings();
  const states = useAchievements(today);
  const done = (a: (typeof states)[number]) => Boolean(a.unlockedAt) || a.current >= a.target;
  const earned = states.filter(done).sort((a, b) => (a.unlockedAt && b.unlockedAt ? (a.unlockedAt < b.unlockedAt ? 1 : -1) : a.unlockedAt ? -1 : 1));
  const open = states.filter((a) => !done(a)).sort((a, b) => b.progress - a.progress);
  const ratio = states.length ? earned.length / states.length : null;
  return (
    <div className="screen sub lf-ach-screen" style={{ '--accent': MODULE.gold.c } as CSSProperties}>
      <SubHeader title="Achievements" onBack={() => back()} />
      {!s.achievementsEnabled ? (
        <Card>
          <div className="row between">
            <div>
              <div className="lf-strong">Achievements are off</div>
              <div className="tiny muted">Turn on to track milestones.</div>
            </div>
            <Toggle on={false} onChange={() => updateSettings({ achievementsEnabled: true })} label="Enable achievements" />
          </div>
        </Card>
      ) : (
        <>
          <Card lg accent="gold" className="lf-ach-hero">
            <div className="row lf-gap-16">
              <LuxRing value={ratio} tone="gold" size={96} stroke={9} label={`${earned.length} of ${states.length} milestones earned`}>
                <Award size={18} className="lf-gold" aria-hidden />
                <span className="lf-ach-count num">
                  {earned.length}
                  <span className="faint">/{states.length}</span>
                </span>
              </LuxRing>
              <div className="grow">
                <div className="lf-strong">Milestones earned</div>
                <div className="tiny muted">Calculated from your own logs on this device. Rest days and vacations never count against you.</div>
              </div>
            </div>
          </Card>
          {earned.length > 0 && (
            <Section title={`Earned · ${earned.length}`}>
              <div className="lf-ach-grid">
                {earned.map((a) => {
                  const inner = (
                    <div className="lf-ach is-done" role="group" aria-label={`${a.title}: unlocked${a.unlockedAt ? ` ${fmtDateYear(instantToDate(a.unlockedAt, s.timezone))}` : ''}. ${a.desc}`}>
                      <GlassIcon name={a.icon} color="gold" size={52} variant="solid" />
                      <div className="lf-ach-title">{a.title}</div>
                      <div className="tiny muted lf-ach-desc">{a.desc}</div>
                      <div className="tiny num lf-gold lf-ach-foot">{a.unlockedAt ? `Unlocked ${fmtDateYear(instantToDate(a.unlockedAt, s.timezone))}` : 'Unlocked'}</div>
                    </div>
                  );
                  return s.celebrationAnimations ? <StarBorder key={a.key}>{inner}</StarBorder> : <div key={a.key}>{inner}</div>;
                })}
              </div>
            </Section>
          )}
          {open.length > 0 && (
            <Section title={`In progress · ${open.length}`}>
              <div className="lf-ach-grid">
                {open.map((a) => (
                  <div key={a.key} className="lf-ach" role="group" aria-label={`${a.title}: ${fmtNum(Math.min(a.current, a.target), 0)} of ${a.target}${a.unit ? ` ${a.unit}` : ''}. ${a.desc}`}>
                    <LuxRing value={a.progress} tone="neutral" stops={['#8A7A55', '#B8A06A']} size={52} stroke={4} ticks={false} dot={false} glow={false} shine={false} label={`${Math.round(a.progress * 100)} percent`}>
                      <Lock size={14} className="lf-ach-lock" aria-hidden />
                    </LuxRing>
                    <div className="lf-ach-title">{a.title}</div>
                    <div className="tiny muted lf-ach-desc">{a.desc}</div>
                    <div className="tiny num lf-ach-foot faint">
                      {fmtNum(Math.min(a.current, a.target), 0)} / {a.target}
                      {a.unit ? ` ${a.unit}` : ''}
                    </div>
                  </div>
                ))}
              </div>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
