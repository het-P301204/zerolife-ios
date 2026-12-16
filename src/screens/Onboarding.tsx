/* Three-step onboarding. Only the name is asked; every goal is optional and editable later. */
import { useState } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { ChevronRight, ListChecks, Gauge, Smartphone, Wallet } from 'lucide-react';
import { updateSettings, useSettings } from '../data/actions';
import { Wordmark, Field, Seg, GradientText } from '../ui/kit';
import { LuxRing } from '../ui/ring';
import { GlassIcon } from '../ui/glass';
import { backendConfigured } from '../data/backend';
import { parseINRToMinor, cls } from '../lib/util';
import { deviceTimezone } from '../lib/date';
import type { WeightMode } from '../data/tables';
import type { LucideIcon } from 'lucide-react';

const FEATURES: { Icon: LucideIcon; title: string; color: string }[] = [
  { Icon: ListChecks, title: 'Daily routine, around office hours', color: '#C5A4FF' },
  { Icon: Gauge, title: 'Progress from real records only', color: '#F3A6DC' },
  { Icon: Wallet, title: 'Weight, money, reading, gym', color: '#FF9F86' },
  { Icon: Smartphone, title: 'Home-screen widgets', color: '#83C8FF' },
];

export default function Onboarding() {
  const s = useSettings();
  const [step, setStep] = useState(0);
  const [name, setName] = useState(s.displayName);
  const [mode, setMode] = useState<WeightMode>(s.weightGoal.mode);
  const [target, setTarget] = useState('');
  const [gym, setGym] = useState(String(s.gym.monthlyTarget));
  const [budget, setBudget] = useState('');
  const t = Number(target);
  const g = Math.round(Number(gym));
  const targetErr = target.trim() !== '' && !(t >= 20 && t <= 400) ? '20–400 kg' : null;
  const gymErr = gym.trim() !== '' && !(g > 0 && g <= 31) ? '1–31' : null;
  const budgetErr = budget.trim() !== '' && !parseINRToMinor(budget) ? 'Enter an amount' : null;
  const invalid = step === 2 && Boolean(targetErr || gymErr || budgetErr);
  const finish = () => {
    if (invalid) return;
    updateSettings({
      displayName: name.trim(),
      timezone: deviceTimezone() ?? s.timezone,
      onboarded: true,
      weightGoal: { ...s.weightGoal, mode, targetKg: t >= 20 && t <= 400 ? t : s.weightGoal.targetKg },
      gym: { ...s.gym, monthlyTarget: g > 0 && g <= 31 ? g : s.gym.monthlyTarget },
      expenses: { monthlyBudgetMinor: budget.trim() ? parseINRToMinor(budget) : s.expenses.monthlyBudgetMinor },
    });
  };
  return (
    <m.div className="onboarding" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <div className="atmos" aria-hidden />
      <div className="app onboarding-inner">
        <div className="row between">
          <Wordmark size={24} />
          <div className="onb-steps" aria-label={`Step ${step + 1} of 3`}>
            {[0, 1, 2].map((i) => (
              <i key={i} className={cls(i === step && 'on', i < step && 'done')} />
            ))}
          </div>
        </div>
        <AnimatePresence mode="wait">
          <m.div key={step} className="grow onb-body" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ type: 'spring', stiffness: 380, damping: 34 }}>
            {step === 0 && (
              <div className="onb-hero">
                <div className="onb-ring" aria-hidden>
                  <LuxRing value={0.72} size={150} stroke={12} label="ZeroLife">
                    <span className="onb-ring-num">1%</span>
                  </LuxRing>
                </div>
                <h1 className="h-display onb-title">
                  Become <GradientText>1% better</GradientText> every day.
                </h1>
                <ul className="onb-features">
                  {FEATURES.map((f) => (
                    <li key={f.title}>
                      <GlassIcon icon={f.Icon} color={f.color} size={36} />
                      <span>{f.title}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {step === 1 && (
              <div className="onb-form">
                <h1 className="h-title">What should we call you?</h1>
                <Field label="Name">
                  <input className="input big" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="Your name" autoFocus />
                </Field>
              </div>
            )}
            {step === 2 && (
              <div className="onb-form">
                <h1 className="h-title">Optional goals</h1>
                <p className="neutral-note" style={{ margin: '0 0 14px' }}>All editable in Settings.</p>
                <Field label="Weight goal">
                  <Seg value={mode} onChange={setMode} options={[{ id: 'loss', label: 'Lose' }, { id: 'gain', label: 'Gain' }, { id: 'maintain', label: 'Maintain' }]} />
                </Field>
                <div className="field">
                  <label>Target weight (kg)</label>
                  <input className="input" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="Optional" aria-invalid={Boolean(targetErr)} />
                  {targetErr && <div className="field-error">{targetErr}</div>}
                </div>
                <div className="grid-2">
                  <div className="field">
                    <label>Gym / month</label>
                    <input className="input" inputMode="numeric" value={gym} onChange={(e) => setGym(e.target.value)} aria-invalid={Boolean(gymErr)} />
                    {gymErr && <div className="field-error">{gymErr}</div>}
                  </div>
                  <div className="field">
                    <label>Budget (₹ / month)</label>
                    <input className="input" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="Optional" aria-invalid={Boolean(budgetErr)} />
                    {budgetErr && <div className="field-error">{budgetErr}</div>}
                  </div>
                </div>
                {backendConfigured && <p className="neutral-note">Sign in later from Settings → Account to sync.</p>}
              </div>
            )}
          </m.div>
        </AnimatePresence>
        <div className="row onb-actions">
          {step > 0 && (
            <button type="button" className="btn ghost" onClick={() => setStep(step - 1)}>
              Back
            </button>
          )}
          <button type="button" className="btn grow" disabled={invalid} onClick={() => (step < 2 ? setStep(step + 1) : finish())}>
            {step < 2 ? 'Continue' : 'Start'} <ChevronRight size={18} />
          </button>
        </div>
      </div>
    </m.div>
  );
}
