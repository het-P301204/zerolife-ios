/* Reading: champagne-gold digital bookshelf. Status shelves as a cover grid (user attachment, the
   user-chosen https cover URL, or a generated cover with a spine), progress, estimated finish,
   pages per day, the yearly count, a reading timer and a swipeable session history with undo.
   No cover is ever fetched automatically: attachments load through attachmentUrl (local blob
   first), and a cover URL is only one the user picked. */
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Plus, Search, Star, Timer, Trash2, Quote as QuoteIcon, Pause, Play, Pin, BookOpen, Camera, ImageOff } from 'lucide-react';
import { useTable, store } from '../../data/store';
import { useSettings, updateSettings, addBook, logReading, tz, remove, restore, reconcileAuto, autoComplete, isValidDate, getSettings } from '../../data/actions';
import { attachmentUrl } from '../../data/backend';
import { saveAttachment } from '../../data/files';
import { bookProgress, estimateFinish, pagesBetween, readingStreak, pagesOn, kindIds } from '../../domain/metrics';
import { useToday, useRoutineData } from '../../domain/hooks';
import { Card, Section, SubHeader, Field, Seg, Empty, BookCover, CountUp, sparkAt } from '../../ui/kit';
import { LuxRing } from '../../ui/ring';
import { GlassIcon } from '../../ui/glass';
import { StatusMark, HoldButton } from '../../ui/controls';
import { GradientBars, SegmentedProgress } from '../../ui/charts';
import { HistoryList, FilterChips, useAwaitingFirstSync } from '../../ui/history';
import { MODULE } from '../../ui/tokens';
import { Sheet, toast } from '../../ui/overlays';
import { back } from '../../ui/router';
import { ReadingForm } from '../forms';
import { addDays, fmtShortDate, startOfYear, fmtRelativeDay, todayISO, diffDays, weekdayLetter, dow } from '../../lib/date';
import { pct, uid, isHttpsUrl, cls, fmtDuration, fmtNum, haptic } from '../../lib/util';
import type { Book, BookStatus, ReadingSession } from '../../data/tables';
import '../../styles/screens-insights.css';

const STATUS: { id: BookStatus; label: string }[] = [
  { id: 'reading', label: 'Reading' },
  { id: 'want', label: 'Want to read' },
  { id: 'completed', label: 'Completed' },
  { id: 'paused', label: 'Paused' },
  { id: 'abandoned', label: 'Abandoned' },
];
const keyOfSession = (x: ReadingSession) => x.id;
const dateOfSession = (x: ReadingSession) => x.local_date;

/* ─── covers ─── */
const COVER_TONES = [
  ['#8a6a3a', '#2d2118'],
  ['#5b3f86', '#22192f'],
  ['#2f5f55', '#16232a'],
  ['#7d3d4f', '#2b1a24'],
  ['#3e4f86', '#1b2036'],
  ['#6b5a2a', '#24200f'],
];
/** Ref-counted attachment URLs so a cover shown in several places is read once and revoked when unused. */
const coverCache = new Map<string, { p: Promise<string | null>; n: number }>();
function useAttachmentUrl(id: string | null): string | null {
  const [s, setS] = useState<{ id: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!id) return;
    let e = coverCache.get(id);
    if (!e) {
      e = { p: attachmentUrl(id).catch(() => null), n: 0 };
      coverCache.set(id, e);
    }
    const entry = e;
    entry.n++;
    let alive = true;
    void entry.p.then((url) => alive && setS({ id, url }));
    return () => {
      alive = false;
      entry.n--;
      if (entry.n <= 0) {
        coverCache.delete(id);
        void entry.p.then((u) => u?.startsWith('blob:') && URL.revokeObjectURL(u));
      }
    };
  }, [id]);
  return id && s?.id === id ? s.url : null;
}
function ShelfCover({ book, className }: { book: Pick<Book, 'title' | 'author' | 'cover_url' | 'cover_attachment_id'>; className?: string }) {
  const att = useAttachmentUrl(book.cover_attachment_id);
  const [failed, setFailed] = useState<string | null>(null);
  const remote = book.cover_url && isHttpsUrl(book.cover_url) && failed !== book.cover_url ? book.cover_url : null;
  const url = att ?? remote;
  let h = 0;
  for (const ch of book.title) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const [c1, c2] = COVER_TONES[h % COVER_TONES.length];
  return (
    <div className={cls('rd-cover', className)} style={{ '--c1': c1, '--c2': c2 } as CSSProperties} aria-hidden>
      {url ? (
        <img src={url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => !att && setFailed(book.cover_url)} />
      ) : (
        <div className="rd-cover-gen">
          <span className="t">{book.title}</span>
          <span>
            <span className="rule" style={{ display: 'block' }} />
            {book.author && <span className="a" style={{ display: 'block' }}>{book.author}</span>}
          </span>
        </div>
      )}
    </div>
  );
}

export function ReadingScreen() {
  const s = useSettings();
  const today = useToday();
  const books = useTable('books');
  const sessions = useTable('reading_sessions');
  const { entries, versions } = useRoutineData();
  const syncing = useAwaitingFirstSync();
  const [tab, setTab] = useState<BookStatus | null>('reading');
  const [open, setOpen] = useState<Book | null>(null);
  const [adding, setAdding] = useState(false);
  const [logFor, setLogFor] = useState<string | null>(null);
  const [editS, setEditS] = useState<ReadingSession | null>(null);
  const [bookFilter, setBookFilter] = useState<string | null>(null);

  const readIds = useMemo(() => kindIds(versions, 'read'), [versions]); // D-23
  const stats = useMemo(() => {
    const yearStart = startOfYear(today);
    const yearDone = books.filter((b) => b.status === 'completed' && b.finish_date && b.finish_date >= yearStart && b.finish_date <= today).length;
    const target = s.reading.yearlyBooks;
    const dayOfYear = diffDays(today, yearStart) + 1;
    const expected = target ? (target * dayOfYear) / (Number(today.slice(0, 4)) % 4 === 0 ? 366 : 365) : null;
    return {
      todayPages: pagesOn(sessions, today),
      week: pagesBetween(sessions, addDays(today, -6), today),
      pace: pagesBetween(sessions, addDays(today, -13), today) / 14,
      streak: readingStreak(sessions, entries, today, readIds),
      yearDone,
      behind: expected !== null ? Math.floor(expected - yearDone) : null,
      series: Array.from({ length: 14 }, (_, i) => {
        const d = addDays(today, i - 13);
        return { d, v: pagesOn(sessions, d) };
      }),
    };
  }, [books, sessions, entries, today, readIds, s.reading.yearlyBooks]);
  const counts = useMemo(() => {
    const c = new Map<BookStatus, number>();
    for (const b of books) c.set(b.status, (c.get(b.status) ?? 0) + 1);
    return c;
  }, [books]);
  const reading = useMemo(
    () => books.filter((b) => b.status === 'reading').sort((a, b) => (a.id === s.reading.primaryBookId ? -1 : b.id === s.reading.primaryBookId ? 1 : a.sort - b.sort)),
    [books, s.reading.primaryBookId],
  );
  const shelf = useMemo(() => {
    const xs = books.filter((b) => tab === null || b.status === tab);
    if (tab === 'completed') return xs.sort((a, b) => ((a.finish_date ?? '') < (b.finish_date ?? '') ? 1 : -1));
    return xs.sort((a, b) => (a.status === b.status ? a.sort - b.sort : STATUS.findIndex((x) => x.id === a.status) - STATUS.findIndex((x) => x.id === b.status)));
  }, [books, tab]);
  const bookMap = useMemo(() => new Map(books.map((b) => [b.id, b])), [books]);
  const sessionBooks = useMemo(() => {
    const last = new Map<string, string>();
    const n = new Map<string, number>();
    for (const x of sessions) {
      if ((last.get(x.book_id) ?? '') < x.local_date) last.set(x.book_id, x.local_date);
      n.set(x.book_id, (n.get(x.book_id) ?? 0) + 1);
    }
    return [...last.entries()].sort((a, b) => (a[1] < b[1] ? 1 : -1)).map(([id]) => ({ id, label: bookMap.get(id)?.title ?? 'Removed book', count: n.get(id) }));
  }, [sessions, bookMap]);
  const history = useMemo(() => sessions.filter((x) => !bookFilter || x.book_id === bookFilter).sort((a, b) => (a.local_date === b.local_date ? (a.created_at < b.created_at ? 1 : -1) : a.local_date < b.local_date ? 1 : -1)), [sessions, bookFilter]);
  const daily = s.reading.dailyPages;

  return (
    <div className="screen sub">
      <SubHeader title="Reading" onBack={() => back()} right={<button className="icon-btn" onClick={() => setAdding(true)} aria-label="Add book"><Plus size={20} /></button>} />

      <Card lg accent="reading">
        <div className="w2-head" style={{ marginBottom: 14 }}>
          <GlassIcon icon={BookOpen} color="reading" size={34} />
          <span className="w2-eyebrow grow">Today</span>
          <StatusMark />
        </div>
        <div className="rd-hero">
          <LuxRing value={daily ? stats.todayPages / daily : null} tone={daily && stats.todayPages >= daily ? 'gold' : 'reading'} size={112} stroke={10} label={daily ? `${stats.todayPages} of ${daily} pages today` : `${stats.todayPages} pages today, no daily target`}>
            <div className="big-num" style={{ fontSize: 24 }}>
              <CountUp value={stats.todayPages} />
            </div>
            <div className="tiny muted">{daily ? `of ${daily} pages` : 'pages'}</div>
          </LuxRing>
          <dl className="w2-kv" style={{ margin: 0 }}>
            <div>
              <dt>Streak</dt>
              <dd>
                {stats.streak} <small>{stats.streak === 1 ? 'day' : 'days'}</small>
              </dd>
            </div>
            <div>
              <dt>Last 7 days</dt>
              <dd>
                {stats.week.toLocaleString('en-IN')} <small>pages</small>
              </dd>
            </div>
            <div>
              <dt>Pace</dt>
              <dd>{stats.pace > 0 ? <>{fmtNum(stats.pace, 1)} <small>pages/day</small></> : '—'}</dd>
            </div>
          </dl>
        </div>
        <div className="xp-chart">
          <GradientBars values={stats.series.map((x) => x.v)} labels={stats.series.map((x, i) => (i % 2 === 1 ? weekdayLetter(dow(x.d)) : ''))} from={MODULE.reading.deep} to={MODULE.reading.c2} height={58} format={(v) => `${v} pages`} />
          <div className="ins-trend-cap">
            <span>Pages · last 14 days</span>
            <span>Pace = 14-day average</span>
          </div>
        </div>
        {s.reading.yearlyBooks > 0 && (
          <div className="rd-year">
            <div className="rd-year-top">
              <span>
                <b className="num">{stats.yearDone}</b> of {s.reading.yearlyBooks} books in {today.slice(0, 4)}
              </span>
              <span>{stats.yearDone >= s.reading.yearlyBooks ? 'Goal reached' : stats.behind !== null && stats.behind > 0 ? `${stats.behind} behind pace` : 'On pace'}</span>
            </div>
            <SegmentedProgress value={stats.yearDone / s.reading.yearlyBooks} segments={Math.min(24, Math.max(4, s.reading.yearlyBooks))} label={`${stats.yearDone} of ${s.reading.yearlyBooks} books this year`} />
          </div>
        )}
      </Card>

      {reading.length > 0 && (
        <Section title="Currently reading">
          <div className="rd-now">
            {reading.slice(0, 3).map((b) => (
              <NowReading key={b.id} b={b} primary={s.reading.primaryBookId === b.id} sessions={sessions} today={today} onOpen={() => setOpen(b)} onLog={() => setLogFor(b.id)} />
            ))}
          </div>
        </Section>
      )}

      {reading.length > 0 && <ReadingTimer books={reading} />}

      <Section title="Bookshelf" action={<button className="link-btn" onClick={() => setAdding(true)}>+ Add book</button>}>
        <FilterChips value={tab} onChange={setTab} ariaLabel="Shelf" allLabel={`All ${books.length}`} options={STATUS.map((x) => ({ id: x.id, label: x.label, count: counts.get(x.id) ?? 0 }))} />
        {shelf.length === 0 ? (
          syncing ? (
            <div className="rd-shelf" aria-busy="true" aria-label="Loading books">
              {[0, 1, 2].map((k) => (
                <span key={k} className="skel" style={{ aspectRatio: '2 / 3', borderRadius: 8 }} />
              ))}
            </div>
          ) : (
            <Empty icon={<BookOpen />} title="Empty shelf" body={tab === 'reading' || tab === null ? 'Add the book you are reading now.' : 'Nothing on this shelf yet.'} action={tab === 'reading' || tab === null ? <button className="btn" onClick={() => setAdding(true)}>Add a book</button> : undefined} />
          )
        ) : (
          <div className="rd-shelf" key={tab ?? 'all'}>
            {shelf.map((b) => {
              const p = bookProgress(b);
              return (
                <button key={b.id} type="button" className="rd-cell" onClick={() => setOpen(b)}>
                  <ShelfCover book={b} className="sm" />
                  {(b.status === 'reading' || b.status === 'paused') && p !== null && (
                    <span className="rd-cover-progress" aria-hidden>
                      <i style={{ transform: `scaleX(${p})` }} />
                    </span>
                  )}
                  <span className="rd-cell-title">{b.title}</span>
                  <span className="rd-cell-sub">
                    {b.status === 'completed' ? (b.finish_date ? `Finished ${fmtShortDate(b.finish_date)}` : 'Finished') : (b.status === 'reading' || b.status === 'paused') && p !== null ? `${pct(p)} · p. ${b.current_page}` : (b.author ?? STATUS.find((x) => x.id === b.status)?.label)}
                  </span>
                  {b.status === 'completed' && b.rating ? (
                    <span className="rd-cell-stars">
                      <span className="sr-only">Rated {b.rating} of 5</span>
                      <span aria-hidden>{'★'.repeat(b.rating)}</span>
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        )}
      </Section>

      <Section title="Reading sessions">
        {sessionBooks.length > 1 && <FilterChips value={bookFilter} onChange={setBookFilter} options={sessionBooks} ariaLabel="Filter by book" />}
        <HistoryList
          items={history}
          keyOf={keyOfSession}
          dateOf={dateOfSession}
          today={today}
          loading={syncing}
          removeLabel="Session"
          onEdit={setEditS}
          onRemove={(x) => remove('reading_sessions', x.id)}
          onRestore={(x) => void restore('reading_sessions', x.id)}
          labelOf={(x) => `reading session, ${bookMap.get(x.book_id)?.title ?? 'book'}, ${fmtRelativeDay(x.local_date, today)}`}
          groupMeta={(xs) => {
            const n = xs.reduce((a, x) => a + x.pages, 0);
            return `${n.toLocaleString('en-IN')} ${n === 1 ? 'page' : 'pages'}`;
          }}
          renderRow={(x) => (
            <>
              <GlassIcon icon={BookOpen} color="reading" size={36} />
              <span className="hist-body">
                <span className="hist-title" style={{ display: 'block' }}>{bookMap.get(x.book_id)?.title ?? 'Removed book'}</span>
                <span className="hist-sub" style={{ display: 'block' }}>
                  {x.start_page !== null && x.end_page !== null ? `p. ${x.start_page} → ${x.end_page}` : `${x.pages} pages`}
                  {x.duration_min ? ` · ${fmtDuration(x.duration_min)}` : ''}
                  {x.note ? ` · ${x.note}` : ''}
                </span>
              </span>
              <span className="hist-val is-gold">{x.pages ? `+${x.pages}` : fmtDuration(x.duration_min)}</span>
            </>
          )}
          empty={<div className="card flat small muted">Reading sessions appear here. Checking “Read” in your routine confirms you read; page counts come only from what you record.</div>}
        />
        {history.length > 0 && <p className="w2-note">Removing a session keeps the book on its current page. Undo brings the session back.</p>}
      </Section>

      <BookSheet book={open} onClose={() => setOpen(null)} />
      <AddBookSheet open={adding} onClose={() => setAdding(false)} />
      <SessionEditSheet x={editS} today={today} onClose={() => setEditS(null)} />
      <Sheet open={Boolean(logFor)} onClose={() => setLogFor(null)} title="Update progress">
        {logFor && <ReadingForm bookId={logFor} onDone={() => setLogFor(null)} />}
      </Sheet>
    </div>
  );
}

function NowReading({ b, primary, sessions, today, onOpen, onLog }: { b: Book; primary: boolean; sessions: ReadingSession[]; today: string; onOpen: () => void; onLog: () => void }) {
  const p = bookProgress(b);
  const eta = estimateFinish(b, sessions, today);
  const pace = useMemo(() => pagesBetween(sessions.filter((x) => x.book_id === b.id), addDays(today, -13), today) / 14, [sessions, b.id, today]);
  return (
    <Card className="rd-book" accent="reading" spot={false}>
      <button type="button" className="rd-book-top" onClick={onOpen}>
        <ShelfCover book={b} className="sm" />
        <span style={{ minWidth: 0, display: 'block' }}>
          <span className="rd-book-title">
            {b.title}
            {primary && (
              <>
                {' '}
                <Pin size={13} color="var(--gold)" aria-hidden />
                <span className="sr-only">(shown on widget)</span>
              </>
            )}
          </span>
          <span className="small muted" style={{ display: 'block' }}>{b.author ?? 'Unknown author'}</span>
          <span className="rd-book-meta">
            <span className="num">
              p. {b.current_page}
              {b.total_pages ? ` / ${b.total_pages}` : ''}
            </span>
            {p !== null && <span className="pct num">{pct(p)}</span>}
          </span>
          <SegmentedProgress value={p} segments={16} height={6} label={`${b.title} progress`} />
          <span className="rd-book-eta" style={{ display: 'block' }}>
            {eta ? `Done around ${fmtShortDate(eta)} at ${fmtNum(pace, 1)} pages/day` : !b.total_pages ? 'Add the page count to see progress' : 'Log a session to estimate a finish date'}
          </span>
        </span>
      </button>
      <div className="rd-book-acts">
        {[5, 10].map((n) => (
          <button
            key={n}
            type="button"
            className="btn secondary sm"
            aria-label={`Add ${n} pages to ${b.title}`}
            onClick={(e) => {
              try {
                const r = logReading(b.id, { pages: n });
                if (r) {
                  const rect = e.currentTarget.getBoundingClientRect();
                  sparkAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
                  haptic('success');
                  toast(r.finished ? `Finished “${b.title}”` : `+${r.pages} pages`);
                } else toast('Already on the last page', { kind: 'info' });
              } catch (err) {
                toast(err instanceof Error ? err.message : 'Could not save', { kind: 'err' });
              }
            }}
          >
            +{n}
          </button>
        ))}
        <button type="button" className="btn secondary sm grow" onClick={onLog}>
          Update page
        </button>
      </div>
    </Card>
  );
}

/* Timestamp-based reading timer (survives Safari suspension). Ticks once a second only while a
   session is running and the app is visible. */
function ReadingTimer({ books }: { books: Book[] }) {
  const KEY = 'zerolife.readingTimer';
  const [state, setState] = useState<{ start: number; bookId: string } | null>(() => {
    try {
      return JSON.parse(localStorage.getItem(KEY) ?? 'null');
    } catch {
      return null;
    }
  });
  const [, tick] = useState(0);
  const [end, setEnd] = useState('');
  const [pick, setPick] = useState(books[0]?.id ?? '');
  useEffect(() => {
    if (!state) return;
    let t: number | undefined;
    const stop = () => {
      if (t !== undefined) window.clearInterval(t);
      t = undefined;
    };
    const run = () => {
      stop();
      if (document.visibilityState === 'visible') t = window.setInterval(() => tick((x) => x + 1), 1000);
    };
    const onVis = () => {
      tick((x) => x + 1);
      run();
    };
    run();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [state]);
  const elapsed = state ? Math.floor((Date.now() - state.start) / 1000) : 0;
  const book = books.find((b) => b.id === state?.bookId) ?? books[0];
  const sel = books.some((b) => b.id === pick) ? pick : (books[0]?.id ?? '');
  return (
    <Card className="mt-16">
      <div className="row between">
        <div className="row" style={{ minWidth: 0 }}>
          <GlassIcon icon={Timer} color="reading" size={36} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 650 }}>Reading timer</div>
            <div className="tiny muted" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{state ? book?.title : 'Start when you open your book'}</div>
          </div>
        </div>
        <div className="big-num" style={{ fontSize: 22 }} role="timer" aria-label={`${Math.floor(elapsed / 60)} minutes ${elapsed % 60} seconds`}>
          {String(Math.floor(elapsed / 60)).padStart(2, '0')}:{String(elapsed % 60).padStart(2, '0')}
        </div>
      </div>
      {state ? (
        <div className="rd-timer-row">
          <input className="input" inputMode="numeric" placeholder={`Now on page (${book?.current_page ?? 0}+)`} value={end} onChange={(e) => setEnd(e.target.value)} aria-label="Page you are on now" />
          <button
            className="btn"
            onClick={() => {
              const mins = Math.max(1, Math.round(elapsed / 60));
              let r: ReturnType<typeof logReading>;
              try {
                r = book ? logReading(book.id, { toPage: Number(end) > (book.current_page ?? 0) ? Number(end) : book.current_page, duration_min: mins }) : null;
              } catch (err) {
                toast(err instanceof Error ? err.message : 'Could not save', { kind: 'err' });
                return;
              }
              localStorage.removeItem(KEY);
              setState(null);
              setEnd('');
              toast(r ? `Session saved · ${mins} min${r.pages ? ` · +${r.pages} pages` : ''}` : 'Timer stopped');
            }}
          >
            <Pause size={16} /> Stop
          </button>
        </div>
      ) : (
        <div className="rd-timer-row">
          <select className="select" value={sel} onChange={(e) => setPick(e.target.value)} aria-label="Book to time">
            {books.map((b) => (
              <option key={b.id} value={b.id}>
                {b.title}
              </option>
            ))}
          </select>
          <button
            className="btn"
            disabled={!sel}
            onClick={() => {
              const st = { start: Date.now(), bookId: sel };
              localStorage.setItem(KEY, JSON.stringify(st));
              setState(st);
            }}
          >
            <Play size={16} /> Start
          </button>
        </div>
      )}
    </Card>
  );
}

/* ─── cover photo picker (private attachment, metadata stripped on-device) ─── */
function CoverPhotoButton({ onPicked, label }: { onPicked: (id: string) => void; label: string }) {
  return (
    <label className="btn secondary sm">
      <Camera size={16} aria-hidden /> {label}
      <input
        type="file"
        accept="image/*"
        hidden
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          try {
            onPicked(await saveAttachment(file, 'cover', null));
          } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not use this photo', { kind: 'err' });
          }
        }}
      />
    </label>
  );
}

function AddBookSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [pages, setPages] = useState('');
  const [genre, setGenre] = useState('');
  const [status, setStatus] = useState<BookStatus>('reading');
  const [cover, setCover] = useState<string | null>(null);
  const [coverAtt, setCoverAtt] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [results, setResults] = useState<{ title: string; author?: string; pages?: number; cover?: string }[]>([]);
  const [searching, setSearching] = useState(false);
  const search = async () => {
    if (!q.trim()) return;
    setSearching(true);
    try {
      // Optional, user-initiated public search (Open Library). Only the search text is sent.
      const res = await fetch(`https://openlibrary.org/search.json?limit=8&fields=title,author_name,number_of_pages_median,cover_i&q=${encodeURIComponent(q.trim())}`, { referrerPolicy: 'no-referrer' });
      const j = (await res.json()) as { docs: { title: string; author_name?: string[]; number_of_pages_median?: number; cover_i?: number }[] };
      setResults(j.docs.map((d) => ({ title: d.title, author: d.author_name?.[0], pages: d.number_of_pages_median, cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : undefined })));
      if (!j.docs.length) toast('No matches. Enter the details below.', { kind: 'info' });
    } catch {
      toast('Search unavailable offline — enter details manually', { kind: 'info' });
    } finally {
      setSearching(false);
    }
  };
  const reset = () => {
    setTitle('');
    setAuthor('');
    setPages('');
    setGenre('');
    setCover(null);
    setCoverAtt(null);
    setResults([]);
    setQ('');
  };
  return (
    <Sheet open={open} onClose={onClose} title="Add a book">
      <div className="row" style={{ marginBottom: 10 }}>
        <input className="input" placeholder="Search Open Library (optional)" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} aria-label="Search Open Library" />
        <button className="icon-btn" onClick={search} aria-label="Search" disabled={searching}>
          <Search size={18} />
        </button>
      </div>
      {results.length > 0 && (
        <div className="shelf" style={{ marginBottom: 10 }}>
          {results.map((r, i) => (
            <button
              key={i}
              style={{ background: 'none', border: 0, padding: 0, width: 72, textAlign: 'left' }}
              onClick={() => {
                setTitle(r.title);
                setAuthor(r.author ?? '');
                setPages(r.pages ? String(r.pages) : '');
                setCover(r.cover ?? null);
                setResults([]);
              }}
            >
              <BookCover title={r.title} author={r.author} url={r.cover} width={72} />
              <div className="tiny muted" style={{ marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.title}</div>
            </button>
          ))}
        </div>
      )}
      <Field label="Title">
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
      </Field>
      <div className="grid-2">
        <Field label="Author">
          <input className="input" value={author} onChange={(e) => setAuthor(e.target.value)} maxLength={120} />
        </Field>
        <Field label="Total pages">
          <input className="input" inputMode="numeric" value={pages} onChange={(e) => setPages(e.target.value)} />
        </Field>
      </div>
      <Field label="Genre">
        <input className="input" value={genre} onChange={(e) => setGenre(e.target.value)} maxLength={60} />
      </Field>
      <Field label="Shelf">
        <select className="select" value={status} onChange={(e) => setStatus(e.target.value as BookStatus)}>
          {STATUS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label}
            </option>
          ))}
        </select>
      </Field>
      <div className="rd-cover-pick">
        {(coverAtt || cover || title.trim()) && (
          <div style={{ width: 56 }}>
            <ShelfCover book={{ title: title.trim() || 'Untitled', author: author.trim() || null, cover_url: cover, cover_attachment_id: coverAtt }} className="sm" />
          </div>
        )}
        <div className="col" style={{ gap: 6, alignItems: 'flex-start' }}>
          <CoverPhotoButton label={coverAtt ? 'Replace cover photo' : 'Add cover photo'} onPicked={setCoverAtt} />
          <span className="tiny faint">Optional. Kept private; location data is removed.</span>
        </div>
      </div>
      <button
        className="btn block"
        disabled={!title.trim()}
        onClick={() => {
          const p = Math.round(Number(pages));
          addBook({ title: title.trim(), author: author.trim() || null, total_pages: p > 0 ? p : null, genre: genre.trim() || null, status, cover_url: isHttpsUrl(cover) ? cover : null, cover_attachment_id: coverAtt, start_date: status === 'reading' ? undefined : null });
          toast('Added to your shelf');
          reset();
          onClose();
        }}
      >
        Add book
      </button>
    </Sheet>
  );
}

function BookSheet({ book, onClose }: { book: Book | null; onClose: () => void }) {
  const s = useSettings();
  const [passage, setPassage] = useState('');
  const [pg, setPg] = useState('');
  const live = useTable('books').find((b) => b.id === book?.id) ?? null;
  if (!live) return <Sheet open={false} onClose={onClose}>{null}</Sheet>;
  const b = live;
  const patch = (p: Partial<Book>) => store.patch('books', b.id, p);
  return (
    <Sheet open onClose={onClose} title={b.title}>
      <div className="row" style={{ alignItems: 'flex-start', gap: 14, marginBottom: 14 }}>
        <div style={{ width: 90, flex: 'none' }}>
          <ShelfCover book={b} />
        </div>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="muted small">{b.author}</div>
          {b.genre && <span className="chip gold mt-8">{b.genre}</span>}
          <div className="row mt-8" style={{ gap: 0 }} role="group" aria-label="Rating">
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} onClick={() => patch({ rating: b.rating === n ? null : n })} style={{ background: 'none', border: 0, padding: 12, margin: -4 }} aria-label={`Rate ${n} of 5`} aria-pressed={(b.rating ?? 0) >= n}>
                <Star size={20} fill={(b.rating ?? 0) >= n ? 'var(--gold)' : 'none'} color="var(--gold)" aria-hidden />
              </button>
            ))}
          </div>
          {b.status === 'reading' && (
            <button className={cls('chip mt-8', s.reading.primaryBookId === b.id ? 'gold' : 'ghost')} style={{ minHeight: 36 }} onClick={() => updateSettings({ reading: { ...s.reading, primaryBookId: b.id } })}>
              <Pin size={13} aria-hidden /> {s.reading.primaryBookId === b.id ? 'Shown on widget' : 'Show on widget'}
            </button>
          )}
        </div>
      </div>
      <Field label="Shelf">
        <Seg
          value={b.status}
          onChange={(v) => patch({ status: v, ...(v === 'completed' && !b.finish_date ? { finish_date: todayISO(tz()), current_page: b.total_pages ?? b.current_page } : {}), ...(v === 'reading' && !b.start_date ? { start_date: todayISO(tz()) } : {}) })}
          options={STATUS.map((x) => ({ id: x.id, label: x.label.split(' ')[0] }))}
        />
      </Field>
      <div className="grid-2">
        <Field label="Current page">
          <input className="input" inputMode="numeric" defaultValue={b.current_page} onBlur={(e) => { const v = Math.round(Number(e.target.value)); if (v >= 0 && (!b.total_pages || v <= b.total_pages)) patch({ current_page: v }); }} />
        </Field>
        <Field label="Total pages">
          <input className="input" inputMode="numeric" defaultValue={b.total_pages ?? ''} onBlur={(e) => { const v = Math.round(Number(e.target.value)); patch({ total_pages: v > 0 ? v : null }); }} />
        </Field>
      </div>
      <div className="field">
        <label>Cover</label>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <CoverPhotoButton label={b.cover_attachment_id ? 'Replace photo' : 'Use a photo'} onPicked={(id) => patch({ cover_attachment_id: id })} />
          {b.cover_attachment_id && (
            <button type="button" className="btn ghost sm" onClick={() => patch({ cover_attachment_id: null })}>
              <ImageOff size={16} aria-hidden /> Remove photo
            </button>
          )}
        </div>
      </div>
      <Field label="Cover image URL (https)">
        <input className="input" defaultValue={b.cover_url ?? ''} placeholder="https://covers.openlibrary.org/…" onBlur={(e) => patch({ cover_url: isHttpsUrl(e.target.value.trim()) ? e.target.value.trim() : null })} />
      </Field>
      <Field label="Notes">
        <textarea className="textarea" defaultValue={b.notes ?? ''} onBlur={(e) => patch({ notes: e.target.value.trim() || null })} maxLength={10000} />
      </Field>
      <div className="field">
        <label>Favourite passages</label>
        {b.passages.map((p) => (
          <div key={p.id} className="card flat row" style={{ marginBottom: 6, alignItems: 'flex-start' }}>
            <QuoteIcon size={14} className="gold" style={{ flex: 'none', marginTop: 3 }} aria-hidden />
            <div className="grow serif" style={{ fontSize: 15 }}>
              {p.text}
              {p.page ? <span className="tiny faint"> · p.{p.page}</span> : null}
            </div>
            <button className="icon-btn sm" onClick={() => patch({ passages: b.passages.filter((x) => x.id !== p.id) })} aria-label="Remove passage">
              <Trash2 size={14} />
            </button>
          </div>
        ))}
        <textarea className="textarea" style={{ minHeight: 70 }} value={passage} onChange={(e) => setPassage(e.target.value)} placeholder="A line worth keeping…" maxLength={2000} aria-label="New passage" />
        <div className="row mt-8">
          <input className="input" inputMode="numeric" placeholder="Page" value={pg} onChange={(e) => setPg(e.target.value)} style={{ maxWidth: 110 }} aria-label="Passage page" />
          <button
            className="btn secondary grow"
            disabled={!passage.trim()}
            onClick={() => {
              patch({ passages: [...b.passages, { id: uid('p_'), text: passage.trim(), page: Number(pg) > 0 ? Math.round(Number(pg)) : null }] });
              setPassage('');
              setPg('');
            }}
          >
            Save passage
          </button>
        </div>
      </div>
      <HoldButton
        block
        ariaLabel={`Delete ${b.title}`}
        onConfirm={() => {
          remove('books', b.id);
          onClose();
          toast(`“${b.title}” deleted`, { action: { label: 'Undo', run: () => void restore('books', b.id) } });
        }}
      >
        <Trash2 size={16} aria-hidden /> Hold to delete book
      </HoldButton>
      <p className="tiny faint" style={{ textAlign: 'center' }}>Its reading sessions stay in your history.</p>
    </Sheet>
  );
}

/* ─── Edit a reading session ─── */
function SessionEditSheet({ x, today, onClose }: { x: ReadingSession | null; today: string; onClose: () => void }) {
  const [key, setKey] = useState<string | null>(null);
  const [date, setDate] = useState(today);
  const [pages, setPages] = useState('');
  const [mins, setMins] = useState('');
  const [note, setNote] = useState('');
  if (x && key !== x.id) {
    setKey(x.id);
    setDate(x.local_date);
    setPages(String(x.pages));
    setMins(x.duration_min ? String(x.duration_min) : '');
    setNote(x.note ?? '');
  }
  if (!x && key !== null) setKey(null);
  const pv = pages.trim() === '' ? 0 : Math.round(Number(pages));
  const mv = mins.trim() === '' ? 0 : Math.round(Number(mins));
  const dateOk = isValidDate(date, { notFuture: true });
  const pagesOk = Number.isFinite(pv) && pv >= 0 && pv <= 5000;
  const minsOk = Number.isFinite(mv) && mv >= 0 && mv <= 1440;
  const valid = dateOk && pagesOk && minsOk && (pv > 0 || mv > 0);
  const save = () => {
    if (!x || !valid) return;
    const end = x.start_page !== null ? x.start_page + pv : x.end_page;
    store.put('reading_sessions', { ...x, local_date: date, pages: pv, end_page: end, duration_min: mv > 0 ? mv : null, note: note.trim().slice(0, 300) || null });
    // The book's page moves with the session only when this session was its latest update.
    const b = store.get('books', x.book_id);
    if (b && x.end_page !== null && end !== null && b.current_page === x.end_page && end !== x.end_page) {
      store.patch('books', b.id, { current_page: Math.max(0, b.total_pages ? Math.min(end, b.total_pages) : end) });
    }
    // Keep the automatic "Read" completion in step with the pages on both days (D-09).
    reconcileAuto(x.local_date, 'read');
    if (date !== x.local_date) reconcileAuto(date, 'read');
    const target = getSettings().reading.dailyPages;
    if (target > 0 && pagesOn(store.all('reading_sessions'), date) >= target) autoComplete(date, 'read');
    haptic('success');
    toast('Session updated');
    onClose();
  };
  return (
    <Sheet open={Boolean(x)} onClose={onClose} title="Edit session">
      {x && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <div className="grid-2">
            <div className="field">
              <label htmlFor="rs-edit-pages">Pages</label>
              <input id="rs-edit-pages" className="input" inputMode="numeric" value={pages} onChange={(e) => setPages(e.target.value)} aria-invalid={!pagesOk} />
            </div>
            <div className="field">
              <label htmlFor="rs-edit-mins">Minutes</label>
              <input id="rs-edit-mins" className="input" inputMode="numeric" value={mins} onChange={(e) => setMins(e.target.value)} placeholder="Optional" aria-invalid={!minsOk} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="rs-edit-date">Date</label>
            <input id="rs-edit-date" className="input" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} aria-invalid={!dateOk} />
            {!dateOk && <div className="field-error" role="alert">Choose a date up to today</div>}
          </div>
          <Field label="Note">
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" maxLength={300} />
          </Field>
          {!(pv > 0 || mv > 0) && <p className="small" style={{ color: 'var(--warn)' }}>Enter pages or minutes.</p>}
          <p className="tiny faint">If this was your latest update for the book, its current page moves with the change.</p>
          <button className="btn block" disabled={!valid}>
            Save changes
          </button>
        </form>
      )}
    </Sheet>
  );
}
