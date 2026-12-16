/* Home cards fed by the intelligence layer: Life Score (signature ring + breakdown) and the Smart Daily Brief.
   Both handle empty/null states honestly: null score → "Not enough data", never 0 or 100. */
import { useState, type CSSProperties } from 'react';
import { Gauge, Sunrise, Sun, Sunset, Moon, ChevronRight } from 'lucide-react';
import { useLifeScore, type LifePeriod } from '../domain/lifeScore';
import { useDailyBrief, type BriefItem } from '../domain/brief';
import { useSettings } from '../data/actions';
import { BentoCard, GlassIcon } from '../ui/glass';
import { LuxRing } from '../ui/ring';
import { CountUp, Delta, Seg } from '../ui/kit';
import { STATUS } from '../ui/tokens';
import { go } from '../ui/router';
import { cls } from '../lib/util';

/* ─── Life Score ─── */
export function LifeScoreCard() {
  const s = useSettings();
  const [period, setPeriod] = useState<LifePeriod>('week');
  const { current, previous } = useLifeScore(period);
  if (!s.lifeScore.enabled) return null;
  const score = current.score;
  const prev = previous?.score ?? null;
  const delta = score !== null && prev !== null ? score - prev : null;
  const partial = score !== null && current.coverage < 0.995;
  const cats = current.categories;
  return (
    <BentoCard tone="signature" span={2} onOpen={() => go('/insights')} ariaLabel="Life Score — open insights" className="life-card">
      <div className="bento-head">
        <GlassIcon icon={Gauge} color="#CBADFF" size={34} />
        <span className="bento-title grow">
          <b>Life Score</b>
        </span>
      </div>
      <div className="life-seg">
        <Seg value={period} onChange={setPeriod} ariaLabel="Life Score period" options={[{ id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }]} />
      </div>
      <div className="life-main">
        <LuxRing value={score === null ? null : score / 100} size={116} stroke={10} label={score === null ? 'Life Score: not enough data' : `Life Score ${Math.round(score)} of 100`}>
          {score === null ? (
            <span className="life-na">
              Not enough
              <br />
              data
            </span>
          ) : (
            <>
              <span className="life-score">
                <CountUp value={score} />
              </span>
              <span className="tiny faint">of 100</span>
            </>
          )}
        </LuxRing>
        <div className="life-cats grow">
          {cats.length === 0 ? (
            <span className="neutral-note">Log a few days to see your score.</span>
          ) : (
            cats.map((c) => (
              <div key={c.key} className={cls('life-cat', c.score === null && 'is-na')} style={{ '--accent': c.color } as CSSProperties}>
                <span className="life-cat-label">{c.label}</span>
                <span className="life-cat-bar" aria-hidden>
                  <i style={{ transform: `scaleX(${c.score === null ? 0 : Math.max(0, Math.min(1, c.score / 100))})` }} />
                </span>
                <span className="life-cat-val num">{c.score === null ? '—' : Math.round(c.score)}</span>
              </div>
            ))
          )}
        </div>
      </div>
      {(delta !== null || partial) && (
        <div className="life-foot">
          {delta !== null && <Delta value={delta} dp={0} good="up" suffix={<span className="faint" style={{ fontWeight: 600 }}>&nbsp;vs last {period}</span>} />}
          {partial && <span className="neutral-note">Partial · {Math.round(current.coverage * 100)}% coverage</span>}
        </div>
      )}
    </BentoCard>
  );
}

/* ─── Smart Daily Brief ─── */
const PHASE = {
  morning: { label: 'Morning brief', Icon: Sunrise, color: '#F5C28E' },
  afternoon: { label: 'Afternoon brief', Icon: Sun, color: '#A5D2FF' },
  evening: { label: 'Evening brief', Icon: Sunset, color: '#EDA4D6' },
  night: { label: 'Night brief', Icon: Moon, color: '#C4A2FF' },
} as const;
const TONE: Record<BriefItem['tone'], string> = { good: STATUS.ok, pending: STATUS.warn, info: STATUS.info, neutral: '#CBADFF' };

export function DailyBriefCard() {
  const b = useDailyBrief();
  const items = b.items.slice(0, 5);
  if (!items.length) return null;
  const ph = PHASE[b.phase] ?? PHASE.morning;
  return (
    <section className="brief-card" aria-label={ph.label}>
      <div className="brief-head">
        <GlassIcon icon={ph.Icon} color={ph.color} size={30} />
        <span className="bento-title">
          <b>{ph.label}</b>
        </span>
      </div>
      <ul className="brief-list">
        {items.map((it) => {
          const body = (
            <>
              <GlassIcon name={it.icon} color={TONE[it.tone] ?? TONE.neutral} size={32} />
              <span className="brief-title grow">{it.title}</span>
              {it.value && <span className={cls('brief-value num', `is-${it.tone}`)}>{it.value}</span>}
              {it.href && <ChevronRight size={16} className="faint" aria-hidden />}
            </>
          );
          return (
            <li key={it.key}>
              {it.href ? (
                <button type="button" className="brief-row" onClick={() => go(it.href!)}>
                  {body}
                </button>
              ) : (
                <div className="brief-row">{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
