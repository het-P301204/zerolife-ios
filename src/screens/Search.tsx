/* Global Search (glass sheet). Local-only: `searchAll()` runs over the on-device store and never calls a server.
   150 ms debounce, newest query wins (stale results are dropped). Recent searches stay on this device. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Search as SearchIcon, X, Clock, Receipt, Scale, Dumbbell, BookOpen, BookMarked, Tag, ShieldCheck, Mic, NotebookPen, Target, ListTodo, Repeat, Quote, type LucideIcon } from 'lucide-react';
import { Sheet } from '../ui/overlays';
import { GlassIcon } from '../ui/glass';
import { Sensitive } from '../ui/controls';
import { Skeleton } from '../ui/kit';
import { MODULE } from '../ui/tokens';
import { closeSearch, useSearchOpen } from '../ui/search-state';
import { go } from '../ui/router';
import { searchAll, type SearchKind, type SearchPage, type SearchResult } from '../domain/search';
import { useToday } from '../domain/hooks';
import { fmtShortDate, fmtDateYear } from '../lib/date';
import { cls } from '../lib/util';

const KIND_META: Record<SearchKind, { label: string; Icon: LucideIcon; color: string }> = {
  expense: { label: 'Expenses', Icon: Receipt, color: MODULE.expense.c },
  weight: { label: 'Weight', Icon: Scale, color: MODULE.weight.c },
  workout: { label: 'Workouts', Icon: Dumbbell, color: MODULE.fitness.c },
  book: { label: 'Books', Icon: BookMarked, color: MODULE.reading.c },
  reading: { label: 'Reading', Icon: BookOpen, color: MODULE.reading.c2 },
  topic: { label: 'Topics', Icon: Tag, color: MODULE.cyber.c2 },
  learning: { label: 'Cyber', Icon: ShieldCheck, color: MODULE.cyber.c },
  growth: { label: 'Growth', Icon: Mic, color: MODULE.growth.c },
  journal: { label: 'Journal', Icon: NotebookPen, color: MODULE.journal.c },
  goal: { label: 'Goals', Icon: Target, color: MODULE.goals.c },
  task: { label: 'Tasks', Icon: ListTodo, color: MODULE.tasks.c },
  habit: { label: 'Habits', Icon: Repeat, color: MODULE.habits.c },
  quote: { label: 'Quotes', Icon: Quote, color: MODULE.wisdom.c },
};
const KIND_ORDER = Object.keys(KIND_META) as SearchKind[];

/* ─── recent searches (device-only) ─── */
const RECENT_KEY = 'zerolife.search.recent';
const RECENT_CAP = 8;
function loadRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, RECENT_CAP) : [];
  } catch {
    return [];
  }
}
function saveRecent(list: string[]) {
  try {
    if (list.length) localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_CAP)));
    else localStorage.removeItem(RECENT_KEY);
  } catch {
    /* private mode / quota: recents are a convenience only */
  }
}

/** Title with highlighted match ranges (merged, clamped to the string). */
function Highlighted({ text, ranges }: { text: string; ranges: [number, number][] }) {
  const merged = [...ranges]
    .map(([a, b]) => [Math.max(0, Math.min(a, b)), Math.min(text.length, Math.max(a, b))] as [number, number])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0])
    .reduce<[number, number][]>((acc, r) => {
      const last = acc[acc.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else acc.push([...r]);
      return acc;
    }, []);
  const out: ReactNode[] = [];
  let i = 0;
  merged.forEach(([a, b], k) => {
    if (a > i) out.push(text.slice(i, a));
    out.push(<mark key={k}>{text.slice(a, b)}</mark>);
    i = b;
  });
  if (i < text.length) out.push(text.slice(i));
  return <>{out}</>;
}

export default function SearchSheet() {
  const open = useSearchOpen();
  const today = useToday();
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<SearchKind | 'all'>('all');
  const [page, setPage] = useState<SearchPage | null>(null);
  const [pending, setPending] = useState(false);
  const [recent, setRecent] = useState<string[]>(loadRecent);
  const seq = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const query = q.trim();
    const mine = ++seq.current; // any newer keystroke supersedes this run
    if (!query) {
      setPage(null);
      setPending(false);
      return;
    }
    setPending(true);
    const t = window.setTimeout(async () => {
      try {
        const res = await Promise.resolve(searchAll(query, { kinds: kind === 'all' ? undefined : [kind], limit: 60 }));
        if (mine === seq.current) setPage(res);
      } catch {
        if (mine === seq.current) setPage({ results: [], total: 0 });
      } finally {
        if (mine === seq.current) setPending(false);
      }
    }, 150);
    return () => window.clearTimeout(t);
  }, [q, kind]);

  useEffect(() => {
    if (open) {
      setRecent(loadRecent());
      const t = window.setTimeout(() => inputRef.current?.focus(), 60);
      return () => window.clearTimeout(t);
    }
  }, [open]);

  const remember = (term: string) => {
    const v = term.trim();
    if (v.length < 2) return;
    const next = [v, ...recent.filter((r) => r.toLowerCase() !== v.toLowerCase())].slice(0, RECENT_CAP);
    setRecent(next);
    saveRecent(next);
  };
  const choose = (r: SearchResult) => {
    remember(q);
    closeSearch();
    go(r.href);
  };

  const groups = useMemo(() => {
    const m = new Map<SearchKind, SearchResult[]>();
    for (const r of page?.results ?? []) {
      const g = m.get(r.kind);
      if (g) g.push(r);
      else m.set(r.kind, [r]);
    }
    return [...m.entries()];
  }, [page]);

  const year = today.slice(0, 4);
  const query = q.trim();
  return (
    <Sheet open={open} onClose={closeSearch} glass ariaLabel="Search" className="search-sheet">
      <form
        className="search-head"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          remember(q);
          inputRef.current?.blur();
        }}
      >
        <div className="search-field">
          <SearchIcon size={18} aria-hidden />
          <input ref={inputRef} className="input" type="search" enterKeyHint="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search everything" autoComplete="off" autoCorrect="off" spellCheck={false} maxLength={80} />
          {q && (
            <button type="button" className="search-clear" onClick={() => setQ('')} aria-label="Clear search">
              <X size={15} />
            </button>
          )}
        </div>
        <button type="button" className="link-btn" onClick={closeSearch}>
          Cancel
        </button>
      </form>

      <div className="pill-tabs search-filters" role="radiogroup" aria-label="Filter by module">
        <button type="button" role="radio" aria-checked={kind === 'all'} className={cls('chip', kind === 'all' ? 'on' : 'ghost')} onClick={() => setKind('all')}>
          All
        </button>
        {KIND_ORDER.map((k) => {
          const { label, Icon, color } = KIND_META[k];
          return (
            <button key={k} type="button" role="radio" aria-checked={kind === k} className={cls('chip', kind === k ? 'on' : 'ghost')} onClick={() => setKind(kind === k ? 'all' : k)}>
              <Icon size={13} color={kind === k ? undefined : color} aria-hidden /> {label}
            </button>
          );
        })}
      </div>

      <div className="search-results" aria-live="polite" aria-busy={pending}>
        {!query ? (
          recent.length > 0 ? (
            <section>
              <h3 className="h-section" style={{ marginTop: 14 }}>
                <span>Recent</span>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    setRecent([]);
                    saveRecent([]);
                  }}
                >
                  Clear
                </button>
              </h3>
              <div className="list">
                {recent.map((r) => (
                  <button key={r} type="button" className="list-item" onClick={() => setQ(r)}>
                    <Clock size={16} className="faint" aria-hidden />
                    <span className="grow">{r}</span>
                  </button>
                ))}
              </div>
            </section>
          ) : (
            <div className="search-empty">
              <GlassIcon icon={SearchIcon} color="#CBADFF" size={52} />
              <div>Search everything</div>
            </div>
          )
        ) : pending && !page ? (
          <div className="col" style={{ marginTop: 16, gap: 10 }}>
            <Skeleton h={52} r={16} />
            <Skeleton h={52} r={16} />
            <Skeleton h={52} r={16} />
          </div>
        ) : page && page.results.length === 0 ? (
          <div className="search-empty">
            <GlassIcon icon={SearchIcon} color="neutral" size={52} />
            <div>No matches</div>
            {kind !== 'all' && (
              <button type="button" className="chip ghost" onClick={() => setKind('all')}>
                Search all modules
              </button>
            )}
          </div>
        ) : (
          <>
            {groups.map(([k, rows]) => {
              const meta = KIND_META[k] ?? { label: k, Icon: SearchIcon, color: '#CBADFF' };
              return (
                <section key={k} className="search-group">
                  <h3 className="h-section">
                    <span>{meta.label}</span>
                    <span className="num">{rows.length}</span>
                  </h3>
                  <div className="list">
                    {rows.map((r) => (
                      <button key={`${r.kind}:${r.id}`} type="button" className="list-item search-row" onClick={() => choose(r)}>
                        <GlassIcon icon={meta.Icon} color={meta.color} size={34} />
                        <span className="grow">
                          <span className="title search-title">
                            {/* Weight titles are the value itself; mask them when "Mask numbers" is on. */}
                            {r.sensitive && r.kind === 'weight' ? (
                              <Sensitive passive label="Weight">
                                {r.title}
                              </Sensitive>
                            ) : (
                              <Highlighted text={r.title} ranges={r.match ?? []} />
                            )}
                          </span>
                          {r.subtitle && <span className="sub search-sub">{r.sensitive && r.kind !== 'weight' ? <Sensitive passive label="Amount">{r.subtitle}</Sensitive> : r.subtitle}</span>}
                        </span>
                        {r.date && <span className="tiny faint num">{r.date.slice(0, 4) === year ? fmtShortDate(r.date) : fmtDateYear(r.date)}</span>}
                      </button>
                    ))}
                  </div>
                </section>
              );
            })}
            {page && page.total > page.results.length && <p className="tiny faint" style={{ textAlign: 'center', margin: '12px 0 0' }}>{`${page.results.length} of ${page.total}`}</p>}
          </>
        )}
      </div>
    </Sheet>
  );
}
