/* Zen wisdom card: quote first in a premium serif, thin metallic divider, small category label and an
   accurate source (Gita reference or "ZeroLife"), paraphrases labelled. Prev / next / shuffle / favourite.
   Deep forest + sage + champagne + ivory palette. Short crossfade on change; nothing else moves. */
import { useState } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { ChevronLeft, ChevronRight, Shuffle, Heart, Share2, Copy } from 'lucide-react';
import { useWisdom } from '../domain/useWisdom';
import { CATEGORY_LABEL, type Quote } from '../domain/quotes';
import { QUOTE_CATEGORIES, labelize } from '../data/defaults';
import { Skeleton } from '../ui/kit';
import { toast } from '../ui/overlays';
import { go } from '../ui/router';
import { useSettings } from '../data/actions';
import { cls } from '../lib/util';

const categoryLabel = (c: string) => (c === 'gita' ? 'Bhagavad Gita' : (CATEGORY_LABEL[c] ?? QUOTE_CATEGORIES.find((x) => x.id === c)?.label ?? labelize(c)));
function sourceOf(q: Quote): string {
  if (q.c === 'gita') return q.ref ? `Bhagavad Gita · ${q.ref}` : 'Bhagavad Gita';
  if (q.custom || q.c === 'custom') return 'Your quote';
  return 'ZeroLife';
}

/** `inLibrary`: rendered on the Wisdom screen itself, where a "Library" link would go nowhere. */
export function WisdomCard({ today, inLibrary = false }: { today: string; inLibrary?: boolean }) {
  const w = useWisdom(today);
  const s = useSettings();
  const q = w.current;
  const g = w.curatedFor(q);
  const lang = s.quotes.gitaLang;
  const [pulse, setPulse] = useState(0);
  const text = q ? `“${q.t}” — ${sourceOf(q)}` : '';
  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;
  // Forward steps through recently shown quotes; at the newest one it picks a fresh quote.
  const next = w.canNext ? w.next : w.shuffle;
  return (
    <article className="zen-card" aria-label="Wisdom for today">
      <div className="zen-quote-wrap">
        {w.loading ? (
          <div style={{ paddingTop: 6 }}>
            <Skeleton h={20} />
            <div style={{ height: 10 }} />
            <Skeleton h={20} w="72%" />
          </div>
        ) : (
          <AnimatePresence mode="wait" initial={false}>
            <m.div key={q?.id ?? 'none'} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}>
              {q ? (
                <>
                  <blockquote className="zen-quote">{q.t}</blockquote>
                  <div className="zen-divider" aria-hidden />
                  <div className="zen-meta">
                    <span className="zen-cat">{categoryLabel(q.c)}</span>
                    <span className="zen-src">
                      {sourceOf(q)}
                      {q.paraphrase && <span className="zen-tag">Paraphrase</span>}
                    </span>
                  </div>
                  {g && (lang === 'hi' || lang === 'gu') && (
                    <p className={cls('zen-interp', lang === 'hi' ? 'deva' : 'gu')}>
                      {g.interp[lang]} <span className="zen-tag">ZeroLife interpretation</span>
                    </p>
                  )}
                </>
              ) : (
                <div className="zen-empty">
                  <span>No quotes in this mix</span>
                  <button type="button" className="link-btn" onClick={() => go('/settings/wisdom')}>
                    Choose categories
                  </button>
                </div>
              )}
            </m.div>
          </AnimatePresence>
        )}
      </div>
      <div className="zen-actions">
        <button type="button" className="zen-btn" onClick={w.prev} disabled={!w.canPrev} aria-label="Previous quote">
          <ChevronLeft size={18} />
        </button>
        <button type="button" className="zen-btn" onClick={next} disabled={!w.poolSize} aria-label="Next quote">
          <ChevronRight size={18} />
        </button>
        <button type="button" className="zen-btn" onClick={w.shuffle} disabled={!w.poolSize} aria-label="Shuffle quote">
          <Shuffle size={16} />
        </button>
        <button
          type="button"
          className={cls('zen-btn', w.isFav && 'is-fav')}
          onClick={() => {
            if (!w.isFav) setPulse((p) => p + 1);
            w.toggleFav();
          }}
          disabled={!q}
          aria-label={w.isFav ? 'Remove from favourites' : 'Add to favourites'}
          aria-pressed={w.isFav}
        >
          <Heart key={pulse} className={pulse ? 'pulse-heart' : undefined} size={16} fill={w.isFav ? 'var(--heart)' : 'none'} color={w.isFav ? 'var(--heart)' : 'currentColor'} />
        </button>
        <button
          type="button"
          className="zen-btn"
          disabled={!q}
          aria-label={canShare ? 'Share quote' : 'Copy quote'}
          onClick={async () => {
            if (canShare) {
              navigator.share({ text }).catch(() => {});
              return;
            }
            try {
              await navigator.clipboard.writeText(text);
              toast('Copied');
            } catch {
              toast('Copy unavailable', { kind: 'err' });
            }
          }}
        >
          {canShare ? <Share2 size={16} /> : <Copy size={16} />}
        </button>
        <span className="grow" />
        {(q?.c === 'gita' || !inLibrary) && (
          <button type="button" className="zen-link" onClick={() => go(q?.c === 'gita' ? `/m/gita/${q.id.slice(2)}` : '/m/wisdom')}>
            {q?.c === 'gita' ? 'Read verse' : 'Library'}
          </button>
        )}
      </div>
    </article>
  );
}
