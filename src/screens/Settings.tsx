/* Settings: every control here changes real behaviour; nothing is decorative. Copy stays short. */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  User, ListChecks, Target, Quote, Smartphone, Cloud, Gauge, Bell, Database, Info, ChevronRight, ChevronUp, ChevronDown, Plus, Trash2, Copy, RefreshCw, LogOut,
  Download, Upload, FileSpreadsheet, ShieldCheck, Check, Lock, Battery, Sparkles, Zap, CalendarPlus, Palette, EyeOff, KeyRound, Workflow, Minus, Sun,
} from 'lucide-react';
import { useSettings, updateSettings, saveRoutine, tz } from '../data/actions';
import { store, useSyncStatus } from '../data/store';
import { backendConfigured, signIn, signUp, signOutAndClear, syncNow, createPairingString, listDevices, revokeDevice, deleteServerData, accountEmail, clearDeviceExtras, APP_URL, type WidgetDevice } from '../data/backend';
import { deleteZL, storageEstimate } from '../data/db';
import { useToday, useRoutineData } from '../domain/hooks';
import { versionFor } from '../domain/routine';
import { LIFE_CATEGORIES } from '../domain/lifeScore';
import { dueRemindersNow } from '../domain/remindersStore';
import { REMINDER_COPY } from '../domain/reminders';
import { DEFAULT_ACTIVITIES } from '../data/defaults';
import { exportModule, exportReport, downloadBackup, validateBackup, restoreBackup, MODULE_LABELS, download, type ModuleKey, type Backup, type RestoreReport } from '../lib/exporter';
import { buildIcs, inQuietHours, type IcsReminder } from '../lib/ics';
import { copyFromUrl } from '../lib/clipboard';
import { SubHeader, Section, Card, Field, Seg, Toggle, Wordmark, MadeBy } from '../ui/kit';
import { GlassIcon } from '../ui/glass';
import { HoldButton, StatusMark, syncStateOf } from '../ui/controls';
import { activityColor, MODULE } from '../ui/tokens';
import { Sheet, toast, confirmDialog } from '../ui/overlays';
import { Icon, ACTIVITY_ICON_KEYS } from '../ui/icons';
import { back, go } from '../ui/router';
import { addDays, startOfMonth, endOfMonth, addMonths, startOfYear, fmtMonth, weekdayShort, fmtTimeHM } from '../lib/date';
import { cls, uid, formatINR, parseINRToMinor } from '../lib/util';
import type { ActivityDef, ActivityKind, RoutineBlock, PerformanceMode, WeightMode, LifeScoreWeights } from '../data/tables';
import type { LucideIcon } from 'lucide-react';

type SectionId = 'profile' | 'routine' | 'targets' | 'lifescore' | 'appearance' | 'wisdom' | 'reminders' | 'privacy' | 'security' | 'widgets' | 'account' | 'data' | 'about';
const SECTIONS: { id: SectionId; label: string; Icon: LucideIcon; color: string; group: string }[] = [
  { id: 'profile', label: 'Profile & day', Icon: User, color: MODULE.habits.c, group: 'You' },
  { id: 'routine', label: 'Daily routine', Icon: ListChecks, color: '#C5A4FF', group: 'You' },
  { id: 'targets', label: 'Goals & targets', Icon: Target, color: MODULE.goals.c, group: 'You' },
  { id: 'lifescore', label: 'Life Score', Icon: Gauge, color: '#F3A6DC', group: 'You' },
  { id: 'appearance', label: 'Appearance & performance', Icon: Palette, color: '#A5D2FF', group: 'Experience' },
  { id: 'wisdom', label: 'ZeroWisdom', Icon: Quote, color: MODULE.wisdom.c, group: 'Experience' },
  { id: 'reminders', label: 'Reminders', Icon: Bell, color: MODULE.focus.c, group: 'Experience' },
  { id: 'privacy', label: 'Privacy', Icon: EyeOff, color: MODULE.calendar.c, group: 'Privacy & devices' },
  { id: 'security', label: 'Security', Icon: KeyRound, color: MODULE.fitness.c, group: 'Privacy & devices' },
  { id: 'widgets', label: 'Widgets & Shortcuts', Icon: Smartphone, color: MODULE.cyber.c, group: 'Privacy & devices' },
  { id: 'account', label: 'Account & sync', Icon: Cloud, color: '#B9A0FF', group: 'Data' },
  { id: 'data', label: 'Backup & export', Icon: Database, color: MODULE.reading.c, group: 'Data' },
  { id: 'about', label: 'About', Icon: Info, color: MODULE.neutral.c2, group: 'Data' },
];
const GROUPS = ['You', 'Experience', 'Privacy & devices', 'Data'];
const MODE_LABEL: Record<PerformanceMode, string> = { saver: 'Battery Saver', balanced: 'Balanced', enhanced: 'Enhanced' };

export default function Settings({ path }: { path: string }) {
  const sec = path.split('/')[2];
  const meta = SECTIONS.find((s) => s.id === sec);
  if (!meta) return <SettingsHome />;
  const body: Record<SectionId, ReactNode> = {
    profile: <Profile />,
    routine: <RoutineEditor />,
    targets: <Targets />,
    lifescore: <LifeScorePrefs />,
    appearance: <Appearance />,
    wisdom: <WisdomPrefs />,
    reminders: <Reminders />,
    privacy: <Privacy />,
    security: <Security />,
    widgets: <Widgets />,
    account: <Account />,
    data: <DataSection />,
    about: <About />,
  };
  return (
    <div className="screen sub settings">
      <SubHeader title={meta.label} onBack={() => back('/settings')} />
      {body[meta.id]}
    </div>
  );
}

function SettingsHome() {
  const s = useSettings();
  const st = useSyncStatus();
  const email = accountEmail();
  const value: Partial<Record<SectionId, string>> = {
    appearance: MODE_LABEL[s.performanceMode],
    reminders: s.reminders.enabled ? 'On' : 'Off',
    privacy: s.privacy.maskInApp ? 'Masked' : undefined,
    lifescore: s.lifeScore.enabled ? undefined : 'Off',
    account: !backendConfigured ? 'On device' : st.signedIn ? undefined : 'Signed out',
  };
  return (
    <div className="screen sub settings">
      <SubHeader title="Settings" onBack={() => back('/more')} />
      <button type="button" className="card settings-profile" onClick={() => go('/settings/account')}>
        <span className="settings-avatar" aria-hidden>
          {(s.displayName || 'Z').slice(0, 1).toUpperCase()}
        </span>
        <span className="grow" style={{ minWidth: 0 }}>
          <span className="settings-name">{s.displayName || 'ZeroLife'}</span>
          <span className="tiny muted settings-email">{!backendConfigured ? 'On-device mode' : email ?? (st.signedIn ? 'Signed in' : 'Not signed in')}</span>
        </span>
        <StatusMark hideWhenLocal={false} />
      </button>
      {GROUPS.map((g) => (
        <section key={g}>
          <h2 className="h-section">{g}</h2>
          <div className="list">
            {SECTIONS.filter((x) => x.group === g).map((x) => (
              <button key={x.id} type="button" className="list-item" onClick={() => go(`/settings/${x.id}`)}>
                <GlassIcon icon={x.Icon} color={x.color} size={32} />
                <span className="grow title">{x.label}</span>
                {value[x.id] && <span className="small muted">{value[x.id]}</span>}
                <ChevronRight size={16} color="var(--text-3)" aria-hidden />
              </button>
            ))}
          </div>
        </section>
      ))}
      <div className="settings-foot">
        <Wordmark size={20} />
        <MadeBy />
      </div>
    </div>
  );
}

/* ─── Shared rows ─── */
function ToggleRow({ title, sub, on, onChange, disabled }: { title: string; sub?: ReactNode; on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className={cls('list-item', disabled && 'is-disabled')}>
      <span className="grow">
        <span className="title">{title}</span>
        {sub && <span className="sub">{sub}</span>}
      </span>
      <Toggle on={on} onChange={onChange} label={title} disabled={disabled} />
    </div>
  );
}
function InfoRow({ title, value }: { title: string; value: ReactNode }) {
  return (
    <div className="list-item">
      <span className="grow title">{title}</span>
      <span className="small muted num">{value}</span>
    </div>
  );
}
function Stepper({ value, onChange, min, max, label }: { value: number; onChange: (v: number) => void; min: number; max: number; label: string }) {
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" className="icon-btn sm" onClick={() => onChange(Math.max(min, value - 1))} disabled={value <= min} aria-label={`Decrease ${label}`}>
        <Minus size={15} />
      </button>
      <span className="stepper-val num" aria-live="polite">
        {value}
      </span>
      <button type="button" className="icon-btn sm" onClick={() => onChange(Math.min(max, value + 1))} disabled={value >= max} aria-label={`Increase ${label}`}>
        <Plus size={15} />
      </button>
    </div>
  );
}
const fmtWhen = (iso: string) => new Date(iso).toLocaleString('en-IN', { timeZone: tz(), dateStyle: 'medium', timeStyle: 'short' });

/* ─── Profile & day ─── */
const TIMEZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York', 'America/Los_Angeles', 'Australia/Sydney'];
function Profile() {
  const s = useSettings();
  const [name, setName] = useState(s.displayName);
  return (
    <>
      <Card>
        <Field label="Name">
          <input className="input" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name.trim() !== s.displayName && updateSettings({ displayName: name.trim() })} />
        </Field>
        <Field label="Timezone" hint="Your day resets at local midnight here">
          <select className="select" value={s.timezone} onChange={(e) => updateSettings({ timezone: e.target.value })}>
            {[...new Set([s.timezone, ...TIMEZONES])].map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Currency">
          <input className="input" value="INR (₹)" disabled />
        </Field>
      </Card>
      <Section title="Office hours">
        <div className="list">
          <ToggleRow title="Show office hours" sub="A separator on Routine · never counted" on={s.office.enabled} onChange={(v) => updateSettings({ office: { ...s.office, enabled: v } })} />
        </div>
        <div className="grid-2 mt-8">
          <Field label="Starts">
            <input className="input" type="time" value={s.office.start} onChange={(e) => e.target.value && updateSettings({ office: { ...s.office, start: e.target.value } })} />
          </Field>
          <Field label="Ends">
            <input className="input" type="time" value={s.office.end} onChange={(e) => e.target.value && updateSettings({ office: { ...s.office, end: e.target.value } })} />
          </Field>
        </div>
      </Section>
      <Section title="Streak rule">
        <Card>
          <Seg ariaLabel="Streak threshold" value={String(s.streakThreshold) as '0.75'} onChange={(v) => updateSettings({ streakThreshold: Number(v) })} options={[{ id: '0.5' as '0.75', label: '50%' }, { id: '0.75', label: '75%' }, { id: '0.85' as '0.75', label: '85%' }, { id: '1' as '0.75', label: '100%' }]} />
          <p className="neutral-note" style={{ margin: '10px 0 0' }}>Share of eligible activities. Rest, vacation and not-applicable are excluded.</p>
        </Card>
      </Section>
    </>
  );
}

/* ─── Routine editor ─── */
const KINDS: { id: ActivityKind; label: string }[] = [
  { id: 'custom', label: 'Custom' },
  { id: 'sleep', label: 'Sleep (auto from sleep log)' },
  { id: 'bedtime', label: 'Bedtime (asks actual time)' },
  { id: 'walk', label: 'Walk' },
  { id: 'read', label: 'Reading (auto from pages)' },
  { id: 'growth', label: 'Self-improvement (auto)' },
  { id: 'cyber', label: 'Cybersecurity (auto)' },
  { id: 'gym', label: 'Gym (linked to workouts)' },
  { id: 'explore', label: 'Explore' },
];
function RoutineEditor() {
  const today = useToday();
  const { sorted } = useRoutineData();
  const current = versionFor(today, sorted);
  const [acts, setActs] = useState<ActivityDef[] | null>(null);
  const list = acts ?? current?.activities ?? DEFAULT_ACTIVITIES;
  const [edit, setEdit] = useState<ActivityDef | null>(null);
  const dirty = acts !== null;
  const move = (i: number, d: -1 | 1) => {
    const next = [...list];
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    setActs(next);
  };
  const history = [...sorted].filter((v) => v.effective_from <= today).slice(0, 6);
  return (
    <>
      <p className="neutral-note" style={{ margin: '0 4px 4px' }}>Changes apply from today. Past days keep their schedule.</p>
      {(['morning', 'evening', 'anytime'] as RoutineBlock[]).map((block) => {
        const items = list.map((a, i) => ({ a, i })).filter(({ a }) => a.block === block);
        if (!items.length && block === 'anytime') return null;
        return (
          <Section key={block} title={block === 'morning' ? 'Morning' : block === 'evening' ? 'Evening' : 'Anytime'}>
            <div className="list">
              {items.map(({ a, i }) => (
                <div key={a.id} className="list-item">
                  <GlassIcon name={a.icon} color={activityColor(a.kind)} size={32} />
                  <button type="button" className="grow plain-btn" onClick={() => setEdit(a)}>
                    <span className="title">{a.short}</span>
                    <span className="sub">{a.days.length === 7 ? 'Every day' : [1, 2, 3, 4, 5, 6, 0].filter((d) => a.days.includes(d)).map(weekdayShort).join(' ')}</span>
                  </button>
                  <button type="button" className="icon-btn sm" onClick={() => move(i, -1)} aria-label={`Move ${a.short} up`} disabled={i === 0}>
                    <ChevronUp size={15} />
                  </button>
                  <button type="button" className="icon-btn sm" onClick={() => move(i, 1)} aria-label={`Move ${a.short} down`} disabled={i === list.length - 1}>
                    <ChevronDown size={15} />
                  </button>
                </div>
              ))}
              {!items.length && <div className="list-item neutral-note">No activities</div>}
            </div>
          </Section>
        );
      })}
      <div className="row mt-16">
        <button type="button" className="btn secondary grow" onClick={() => setEdit({ id: uid('c_'), name: '', short: '', sub: '', icon: 'star', block: 'morning', days: [0, 1, 2, 3, 4, 5, 6], kind: 'custom' })}>
          <Plus size={16} /> Add activity
        </button>
        <button
          type="button"
          className="btn grow"
          disabled={!dirty || list.length === 0}
          onClick={() => {
            saveRoutine(list);
            setActs(null);
            toast('Routine saved · from today');
          }}
        >
          <Check size={16} /> Save routine
        </button>
      </div>
      {dirty && (
        <button type="button" className="btn ghost block mt-8" onClick={() => setActs(null)}>
          Discard changes
        </button>
      )}
      <Section title="Schedule history">
        <div className="list">
          {history.map((v) => (
            <InfoRow key={v.id} title={v.id === 'rv:default' ? 'Default routine' : `From ${v.effective_from}`} value={`${v.activities.length} activities`} />
          ))}
        </div>
      </Section>
      <ActivityEditSheet
        act={edit}
        onClose={() => setEdit(null)}
        onSave={(a) => {
          const exists = list.some((x) => x.id === a.id);
          setActs(exists ? list.map((x) => (x.id === a.id ? a : x)) : [...list, a]);
          setEdit(null);
        }}
        onDelete={(id) => {
          setActs(list.filter((x) => x.id !== id));
          setEdit(null);
        }}
        isNew={edit ? !list.some((x) => x.id === edit.id) : false}
      />
    </>
  );
}
function ActivityEditSheet({ act, onClose, onSave, onDelete, isNew }: { act: ActivityDef | null; onClose: () => void; onSave: (a: ActivityDef) => void; onDelete: (id: string) => void; isNew: boolean }) {
  const [a, setA] = useState<ActivityDef | null>(null);
  if (act && (!a || a.id !== act.id)) setA(act);
  if (!act && a) setA(null);
  const set = (p: Partial<ActivityDef>) => a && setA({ ...a, ...p });
  return (
    <Sheet open={Boolean(act)} onClose={onClose} title={isNew ? 'New activity' : 'Edit activity'} glass>
      {a && (
        <>
          <Field label="Full name">
            <input className="input" value={a.name} onChange={(e) => set({ name: e.target.value })} maxLength={80} placeholder="Practised guitar for 20 minutes" />
          </Field>
          <div className="grid-2">
            <Field label="Card title">
              <input className="input" value={a.short} onChange={(e) => set({ short: e.target.value })} maxLength={14} placeholder="Guitar" />
            </Field>
            <Field label="Subtitle">
              <input className="input" value={a.sub} onChange={(e) => set({ sub: e.target.value })} maxLength={22} placeholder="20 minutes" />
            </Field>
          </div>
          <Field label="Icon">
            <div className="icon-grid">
              {ACTIVITY_ICON_KEYS.map((ic) => (
                <button key={ic} type="button" className={cls('icon-btn sm', a.icon === ic && 'accent')} onClick={() => set({ icon: ic })} aria-label={ic} aria-pressed={a.icon === ic}>
                  <Icon name={ic} size={17} />
                </button>
              ))}
            </div>
          </Field>
          <Field label="Block">
            <Seg value={a.block} onChange={(v) => set({ block: v })} options={[{ id: 'morning', label: 'Morning' }, { id: 'evening', label: 'Evening' }, { id: 'anytime', label: 'Anytime' }]} />
          </Field>
          <Field label="Days">
            <div className="row" style={{ gap: 6 }}>
              {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                <button key={d} type="button" className={cls('chip', a.days.includes(d) ? 'on' : 'ghost')} style={{ flex: 1, justifyContent: 'center', padding: '8px 0' }} aria-pressed={a.days.includes(d)} aria-label={weekdayShort(d)} onClick={() => set({ days: a.days.includes(d) ? a.days.filter((x) => x !== d) : [...a.days, d].sort() })}>
                  {weekdayShort(d)[0]}
                </button>
              ))}
            </div>
          </Field>
          <Field label="Type" hint="Linked types complete automatically">
            <select className="select" value={a.kind} onChange={(e) => set({ kind: e.target.value as ActivityKind })}>
              {KINDS.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.label}
                </option>
              ))}
            </select>
          </Field>
          <div className="row">
            {!isNew && (
              <HoldButton ariaLabel={`Hold to remove ${a.short}`} onConfirm={() => onDelete(a.id)}>
                <Trash2 size={16} />
              </HoldButton>
            )}
            <button type="button" className="btn grow" disabled={!a.short.trim() || !a.name.trim() || a.days.length === 0} onClick={() => onSave({ ...a, name: a.name.trim(), short: a.short.trim(), sub: a.sub.trim() })}>
              {isNew ? 'Add' : 'Update'}
            </button>
          </div>
          <p className="neutral-note" style={{ margin: '10px 0 0' }}>Then tap Save routine.</p>
        </>
      )}
    </Sheet>
  );
}

/* ─── Targets ─── */
function NumField({ label, value, onCommit, min, max, step = 1, hint }: { label: string; value: number | null; onCommit: (v: number | null) => void; min: number; max: number; step?: number; hint?: string }) {
  const [v, setV] = useState(value === null ? '' : String(value));
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="field">
      <label>{label}</label>
      <input
        className="input"
        inputMode="decimal"
        value={v}
        aria-invalid={Boolean(err)}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => {
          if (v.trim() === '') return onCommit(null);
          const n = Number(v);
          if (!Number.isFinite(n) || n < min || n > max) {
            setErr(`${min}–${max}`);
            return;
          }
          setErr(null);
          onCommit(Math.round(n / step) * step);
        }}
        step={step}
      />
      {err ? <div className="field-error">{err}</div> : hint ? <div className="hint">{hint}</div> : null}
    </div>
  );
}
function Targets() {
  const s = useSettings();
  const [budget, setBudget] = useState(s.expenses.monthlyBudgetMinor ? String(s.expenses.monthlyBudgetMinor / 100) : '');
  return (
    <>
      <Section title="Weight">
        <Card accent="weight">
          <Field label="Goal">
            <Seg value={s.weightGoal.mode} onChange={(v: WeightMode) => updateSettings({ weightGoal: { ...s.weightGoal, mode: v } })} options={[{ id: 'loss', label: 'Lose' }, { id: 'gain', label: 'Gain' }, { id: 'maintain', label: 'Maintain' }]} />
          </Field>
          <div className="grid-2">
            <NumField label="Start (kg)" value={s.weightGoal.startKg} min={20} max={400} step={0.1} onCommit={(v) => updateSettings({ weightGoal: { ...s.weightGoal, startKg: v } })} />
            <NumField label="Target (kg)" value={s.weightGoal.targetKg} min={20} max={400} step={0.1} onCommit={(v) => updateSettings({ weightGoal: { ...s.weightGoal, targetKg: v } })} />
          </div>
          <Field label="Target date">
            <input className="input" type="date" value={s.weightGoal.targetDate ?? ''} onChange={(e) => updateSettings({ weightGoal: { ...s.weightGoal, targetDate: e.target.value || null } })} />
          </Field>
        </Card>
      </Section>
      <Section title="Gym">
        <Card accent="fitness">
          <div className="grid-2">
            <NumField label="Sessions / week" value={s.gym.weeklyTarget} min={1} max={7} onCommit={(v) => v && updateSettings({ gym: { ...s.gym, weeklyTarget: v } })} />
            <NumField label="Sessions / month" value={s.gym.monthlyTarget} min={1} max={31} onCommit={(v) => v && updateSettings({ gym: { ...s.gym, monthlyTarget: v } })} />
          </div>
        </Card>
      </Section>
      <Section title="Reading">
        <Card accent="reading">
          <div className="grid-2">
            <NumField label="Pages / day" value={s.reading.dailyPages} min={1} max={500} onCommit={(v) => v && updateSettings({ reading: { ...s.reading, dailyPages: v } })} />
            <NumField label="Books / year" value={s.reading.yearlyBooks} min={1} max={365} onCommit={(v) => v && updateSettings({ reading: { ...s.reading, yearlyBooks: v } })} />
          </div>
        </Card>
      </Section>
      <Section title="Monthly budget">
        <Card accent="expense">
          <Field label="Budget (₹)" hint={s.expenses.monthlyBudgetMinor ? `Now ${formatINR(s.expenses.monthlyBudgetMinor)}` : 'No budget'}>
            <input
              className="input"
              inputMode="decimal"
              value={budget}
              placeholder="25000"
              onChange={(e) => setBudget(e.target.value)}
              onBlur={() => {
                if (!budget.trim()) return updateSettings({ expenses: { monthlyBudgetMinor: null } });
                const mm = parseINRToMinor(budget);
                if (mm !== null && mm > 0) updateSettings({ expenses: { monthlyBudgetMinor: mm } });
                else toast('Enter a valid amount', { kind: 'err' });
              }}
            />
          </Field>
        </Card>
      </Section>
      <Section title="Water, sleep & learning">
        <Card>
          <div className="grid-2">
            <NumField label="Water (ml / day)" value={s.water.dailyMl} min={500} max={8000} step={50} onCommit={(v) => v && updateSettings({ water: { dailyMl: v } })} />
            <NumField label="Sleep (hours)" value={s.sleep.targetHours} min={4} max={12} step={0.5} onCommit={(v) => v && updateSettings({ sleep: { ...s.sleep, targetHours: v } })} />
          </div>
          <div className="grid-2">
            <Field label="In bed by">
              <input className="input" type="time" value={s.sleep.bedtimeBy} onChange={(e) => e.target.value && updateSettings({ sleep: { ...s.sleep, bedtimeBy: e.target.value } })} />
            </Field>
            <NumField label="Cyber min / week" value={s.learning.cyberWeeklyMin ?? s.learning.weeklyMinutesGoal} min={10} max={5000} onCommit={(v) => updateSettings({ learning: { ...s.learning, cyberWeeklyMin: v } })} />
          </div>
          <div className="grid-2">
            <NumField label="Growth min / week" value={s.learning.growthWeeklyMin} min={10} max={5000} onCommit={(v) => updateSettings({ learning: { ...s.learning, growthWeeklyMin: v } })} />
          </div>
        </Card>
      </Section>
    </>
  );
}

/* ─── Life Score weights ─── */
function WeightInputs<K extends string>({ keys, values, onChange, labelOf, colorOf, max = 100 }: { keys: readonly K[]; values: Record<K, number>; onChange: (k: K, v: number) => void; labelOf: (k: K) => string; colorOf?: (k: K) => string; max?: number }) {
  const total = keys.reduce((a, k) => a + Math.max(0, values[k] || 0), 0);
  return (
    <div className="list">
      {keys.map((k) => {
        const v = Math.max(0, values[k] || 0);
        const share = total > 0 ? v / total : 0;
        return (
          <div key={k} className="list-item weight-input-row">
            {colorOf && <span className="legend-dot" style={{ background: colorOf(k) }} aria-hidden />}
            <span className="grow title">{labelOf(k)}</span>
            <span className="share num">{total > 0 ? `${Math.round(share * 100)}%` : '—'}</span>
            <input
              className="input weight-input num"
              inputMode="numeric"
              value={String(v)}
              aria-label={`${labelOf(k)} weight`}
              onChange={(e) => {
                const n = Math.round(Number(e.target.value.replace(/[^\d]/g, '') || 0));
                if (Number.isFinite(n)) onChange(k, Math.min(max, Math.max(0, n)));
              }}
            />
          </div>
        );
      })}
      {total === 0 && <div className="list-item field-error">At least one weight above 0</div>}
    </div>
  );
}
function LifeScorePrefs() {
  const s = useSettings();
  const keys = LIFE_CATEGORIES.map((c) => c.key) as (keyof LifeScoreWeights)[];
  const meta = Object.fromEntries(LIFE_CATEGORIES.map((c) => [c.key, c]));
  return (
    <>
      <div className="list">
        <ToggleRow title="Show Life Score" on={s.lifeScore.enabled} onChange={(v) => updateSettings({ lifeScore: { ...s.lifeScore, enabled: v } })} />
      </div>
      <Section title="Weights" action={<button type="button" className="link-btn" onClick={() => updateSettings({ lifeScore: { ...s.lifeScore, weights: { routine: 30, fitness: 20, cyber: 20, reading: 15, growth: 15 } } })}>Reset</button>}>
        <WeightInputs keys={keys} values={s.lifeScore.weights} labelOf={(k) => meta[k]?.label ?? k} colorOf={(k) => meta[k]?.color ?? '#CBADFF'} onChange={(k, v) => updateSettings({ lifeScore: { ...s.lifeScore, weights: { ...s.lifeScore.weights, [k]: v } } })} />
        <p className="neutral-note" style={{ margin: '8px 4px 0' }}>Shares are normalised. Categories without data are left out.</p>
      </Section>
    </>
  );
}

/* ─── Appearance & performance ─── */
function Appearance() {
  const s = useSettings();
  const modes: { id: PerformanceMode; title: string; sub: string; I: LucideIcon; color: string }[] = [
    { id: 'saver', title: 'Battery Saver', sub: 'Solid surfaces, minimal motion', I: Battery, color: MODULE.fitness.c },
    { id: 'balanced', title: 'Balanced', sub: 'Glass, static glow · recommended', I: Gauge, color: '#CBADFF' },
    { id: 'enhanced', title: 'Enhanced', sub: 'Spotlight and glare on touch', I: Zap, color: MODULE.goals.c },
  ];
  const saver = s.performanceMode === 'saver';
  return (
    <>
      <Section title="Performance">
        <div className="list" role="radiogroup" aria-label="Performance mode">
          {modes.map((mo) => (
            <button key={mo.id} type="button" role="radio" aria-checked={s.performanceMode === mo.id} className="list-item" onClick={() => updateSettings({ performanceMode: mo.id, ambientMotion: false })}>
              <GlassIcon icon={mo.I} color={mo.color} size={32} variant={s.performanceMode === mo.id ? 'solid' : 'soft'} />
              <span className="grow">
                <span className="title">{mo.title}</span>
                <span className="sub">{mo.sub}</span>
              </span>
              {s.performanceMode === mo.id && <Check size={18} color="var(--lav-bright)" aria-hidden />}
            </button>
          ))}
        </div>
      </Section>
      <Section title="Look & feel">
        <div className="list">
          <ToggleRow title="Adaptive atmosphere" sub={saver ? 'Off in Battery Saver' : 'Header tint follows the time of day'} on={s.atmosphere && !saver} disabled={saver} onChange={(v) => updateSettings({ atmosphere: v })} />
          <ToggleRow title="Completion effects" on={s.celebrationAnimations} onChange={(v) => updateSettings({ celebrationAnimations: v })} />
          <ToggleRow title="Achievements" on={s.achievementsEnabled} onChange={(v) => updateSettings({ achievementsEnabled: v })} />
        </div>
        <p className="neutral-note" style={{ margin: '8px 4px 0' }}>
          <Sun size={12} aria-hidden /> iOS Reduce Motion is always respected.
        </p>
      </Section>
    </>
  );
}

/* ─── ZeroWisdom ─── */
const MIX_LABEL = { context: 'Context', pattern: 'Patterns', gita: 'Gita', random: 'Random' } as const;
function WisdomPrefs() {
  const s = useSettings();
  const q = s.quotes;
  const eng = q.engine;
  const [minR, setMinR] = useState(String(eng.minRotateMin));
  const [maxR, setMaxR] = useState(String(eng.maxRotateMin));
  const minN = Math.round(Number(minR));
  const maxN = Math.round(Number(maxR));
  const rotErr = !Number.isFinite(minN) || !Number.isFinite(maxN) || minN < 15 || maxN > 1440 ? '15–1440 minutes' : minN > maxN ? 'Minimum is above maximum' : null;
  const commitRot = () => {
    if (!rotErr && (minN !== eng.minRotateMin || maxN !== eng.maxRotateMin)) updateSettings({ quotes: { ...q, engine: { ...eng, minRotateMin: minN, maxRotateMin: maxN } } });
  };
  return (
    <>
      <div className="list">
        <button type="button" className="list-item" onClick={() => go('/m/wisdom')}>
          <GlassIcon icon={Quote} color="wisdom" size={32} />
          <span className="grow">
            <span className="title">Library & favourites</span>
            <span className="sub num">
              {q.favorites.length} favourites · {q.custom.length} yours
            </span>
          </span>
          <ChevronRight size={16} color="var(--text-3)" aria-hidden />
        </button>
        <button type="button" className="list-item" onClick={() => go('/m/gita')}>
          <GlassIcon icon={Sparkles} color={MODULE.wisdom.c2} size={32} />
          <span className="grow title">Bhagavad Gita</span>
          <ChevronRight size={16} color="var(--text-3)" aria-hidden />
        </button>
      </div>
      <Section title="ZeroWisdom">
        <div className="list">
          <ToggleRow title="Contextual quotes" sub="Picked for your day" on={eng.contextual} onChange={(v) => updateSettings({ quotes: { ...q, engine: { ...eng, contextual: v } } })} />
        </div>
      </Section>
      {eng.contextual && (
        <Section title="Mix">
          <WeightInputs keys={['context', 'pattern', 'gita', 'random'] as const} values={eng.mix} labelOf={(k) => MIX_LABEL[k]} onChange={(k, v) => updateSettings({ quotes: { ...q, engine: { ...eng, mix: { ...eng.mix, [k]: v } } } })} />
        </Section>
      )}
      <Section title="Rotation">
        <Card>
          <div className="grid-2">
            <Field label="Min (minutes)">
              <input className="input num" inputMode="numeric" value={minR} onChange={(e) => setMinR(e.target.value)} onBlur={commitRot} aria-invalid={Boolean(rotErr)} />
            </Field>
            <Field label="Max (minutes)">
              <input className="input num" inputMode="numeric" value={maxR} onChange={(e) => setMaxR(e.target.value)} onBlur={commitRot} aria-invalid={Boolean(rotErr)} />
            </Field>
          </div>
          {rotErr ? <div className="field-error">{rotErr}</div> : <p className="neutral-note" style={{ margin: 0 }}>Checked when you open the app. No timers.</p>}
        </Card>
      </Section>
      <Section title="Gita language">
        <Card>
          <Seg ariaLabel="Gita language" value={q.gitaLang} onChange={(v) => updateSettings({ quotes: { ...q, gitaLang: v } })} options={[{ id: 'en', label: 'English' }, { id: 'hi', label: 'हिन्दी' }, { id: 'gu', label: 'ગુજરાતી' }]} />
          <div className="row mt-16" style={{ justifyContent: 'space-between' }}>
            <span>Show Sanskrit</span>
            <Toggle on={q.showSanskrit} onChange={(v) => updateSettings({ quotes: { ...q, showSanskrit: v } })} label="Show Sanskrit" />
          </div>
          <p className="neutral-note" style={{ margin: '10px 0 0' }}>Hindi and Gujarati are labelled ZeroLife interpretations.</p>
        </Card>
      </Section>
      {q.hidden.length > 0 && (
        <button type="button" className="btn secondary block mt-16" onClick={() => updateSettings({ quotes: { ...q, hidden: [] } })}>
          Restore {q.hidden.length} hidden quote{q.hidden.length > 1 ? 's' : ''}
        </button>
      )}
    </>
  );
}

/* ─── Privacy ─── */
function Privacy() {
  const s = useSettings();
  return (
    <>
      <Section title="In the app">
        <div className="list">
          <ToggleRow title="Mask numbers" sub="Weight, spending and goals · tap to reveal" on={s.privacy.maskInApp} onChange={(v) => updateSettings({ privacy: { maskInApp: v } })} />
        </div>
      </Section>
      <Section title="On widgets">
        <div className="list">
          <ToggleRow title="Hide weight" on={s.widget.hideWeight} onChange={(v) => updateSettings({ widget: { ...s.widget, hideWeight: v } })} />
          <ToggleRow title="Hide spending" on={s.widget.hideExpenses} onChange={(v) => updateSettings({ widget: { ...s.widget, hideExpenses: v } })} />
          <ToggleRow title="Hide book title" on={s.widget.hideReadingTitle} onChange={(v) => updateSettings({ widget: { ...s.widget, hideReadingTitle: v } })} />
        </div>
        <p className="neutral-note row" style={{ margin: '8px 4px 0', gap: 6 }}>
          <Lock size={12} aria-hidden /> Journal entries never leave the app for widgets or Shortcuts.
        </p>
      </Section>
      <Section title="Data">
        <div className="list">
          <InfoRow title="Analytics & ads" value="None" />
          <InfoRow title="Stored" value={backendConfigured ? 'Device + your account' : 'This device'} />
          <InfoRow title="Book search" value="Open Library, on search" />
        </div>
      </Section>
    </>
  );
}

/* ─── Devices (shared by Security and Widgets) ─── */
function useDevices(enabled: boolean) {
  const [devices, setDevices] = useState<WidgetDevice[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    listDevices()
      .then((d) => live && (setDevices(d), setErr(null)))
      .catch((e: Error) => live && setErr(e.message));
    return () => {
      live = false;
    };
  }, [enabled, tick]);
  return { devices, err, reload: () => setTick((t) => t + 1) };
}
function DeviceList({ devices, err, reload }: ReturnType<typeof useDevices>) {
  if (err)
    return (
      <div className="list">
        <div className="list-item">
          <span className="grow small" style={{ color: 'var(--warn)' }}>
            {err}
          </span>
          <button type="button" className="link-btn" onClick={reload}>
            Retry
          </button>
        </div>
      </div>
    );
  return (
    <div className="list">
      {devices === null && <div className="list-item"><span className="skel" style={{ height: 14, width: '60%', borderRadius: 7 }} /></div>}
      {devices?.length === 0 && <div className="list-item neutral-note">No paired devices</div>}
      {devices?.map((d) => {
        const kind = d.kind ?? 'widget';
        return (
          <div key={d.id} className={cls('list-item', d.revoked_at && 'is-disabled')}>
            <GlassIcon icon={kind === 'shortcuts' ? Workflow : Smartphone} color={d.revoked_at ? 'neutral' : kind === 'shortcuts' ? 'tasks' : 'cyber'} size={32} />
            <span className="grow" style={{ minWidth: 0 }}>
              <span className="title">
                {d.name} <span className={cls('chip device-kind', kind === 'shortcuts' ? 'peach' : 'ghost')}>{kind === 'shortcuts' ? 'Shortcuts' : 'Widget'}</span>
              </span>
              <span className="sub">{d.revoked_at ? 'Revoked' : d.last_seen_at ? `Last seen ${fmtWhen(d.last_seen_at)}` : 'Not used yet'}</span>
            </span>
            {!d.revoked_at && (
              <HoldButton
                sm
                ariaLabel={`Hold to revoke ${d.name}`}
                onConfirm={async () => {
                  try {
                    await revokeDevice(d.id);
                    toast(`${d.name} revoked`);
                    reload();
                  } catch (e) {
                    toast((e as Error).message, { kind: 'err' });
                  }
                }}
              >
                Revoke
              </HoldButton>
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ─── Security ─── */
function Security() {
  const st = useSyncStatus();
  const sync = syncStateOf(st);
  const canPair = backendConfigured && st.signedIn;
  const dev = useDevices(canPair);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  useEffect(() => {
    void navigator.storage?.persisted?.().then(setPersisted);
  }, []);
  return (
    <>
      <Section title="Session">
        <div className="list">
          <InfoRow title="Account" value={!backendConfigured ? 'On-device mode' : st.signedIn ? (accountEmail() ?? 'Signed in') : 'Not signed in'} />
          {backendConfigured && <InfoRow title="Sync" value={sync === 'expired' ? 'Session expired' : sync === 'synced' ? 'Up to date' : sync === 'pending' ? `${st.pending} waiting` : sync === 'offline' ? 'Offline' : sync === 'error' ? 'Error' : sync === 'syncing' ? 'Syncing' : 'Local'} />}
          <button type="button" className="list-item" onClick={() => go('/settings/account')}>
            <span className="grow title">{st.signedIn ? 'Manage account' : 'Sign in'}</span>
            <ChevronRight size={16} color="var(--text-3)" aria-hidden />
          </button>
        </div>
      </Section>
      {canPair && (
        <Section title="Paired devices" action={<button type="button" className="link-btn" onClick={dev.reload}>Refresh</button>}>
          <DeviceList {...dev} />
        </Section>
      )}
      <Section title="This device">
        <div className="list">
          <InfoRow title="Protected from clearing" value={persisted === null ? 'Unknown' : persisted ? 'Yes' : 'Not granted'} />
          {persisted === false && (
            <button
              type="button"
              className="list-item"
              onClick={async () => {
                const ok = await navigator.storage?.persist?.();
                setPersisted(Boolean(ok));
                toast(ok ? 'Storage protected' : 'Add ZeroLife to your Home Screen, then try again', { kind: ok ? 'ok' : 'info' });
              }}
            >
              <span className="grow title">Request protection</span>
              <ShieldCheck size={16} color="var(--ok)" aria-hidden />
            </button>
          )}
          <InfoRow title="Tokens" value="iOS Keychain (widgets)" />
        </div>
      </Section>
    </>
  );
}

/* ─── Widgets & Shortcuts ─── */
type Pairing = { pairing: string; code: string; expires_at: string };
function PairingCard({ kind }: { kind: 'widget' | 'shortcuts' }) {
  const [devName, setDevName] = useState('iPhone');
  const [pair, setPair] = useState<Pairing | null>(null);
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // One-shot expiry: a single timeout at the expiry instant, no ticking countdown.
  useEffect(() => {
    if (!pair) return;
    const t = window.setTimeout(() => setExpired(true), Math.max(0, Date.parse(pair.expires_at) - Date.now()));
    return () => window.clearTimeout(t);
  }, [pair]);
  const expiresHM = pair ? fmtTimeHM(new Date(pair.expires_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz() })) : '';
  const minsLeft = pair ? Math.max(0, Math.ceil((Date.parse(pair.expires_at) - Date.now()) / 60000)) : 0;
  return (
    <Card>
      <Field label="Device name">
        <input className="input" value={devName} onChange={(e) => setDevName(e.target.value)} maxLength={40} />
      </Field>
      <button
        type="button"
        className="btn block"
        disabled={busy || !devName.trim()}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          try {
            setPair(await createPairingString(devName.trim(), kind));
            setExpired(false);
          } catch (e) {
            setErr((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Creating…' : kind === 'shortcuts' ? 'Pair Shortcuts' : 'Create pairing code'}
      </button>
      {pair && (
        <div className="mt-16 pairing">
          <div className={cls('tiny pairing-exp', expired ? 'is-expired' : 'muted')}>{expired ? 'Expired · create a new code' : `Single use · expires ${expiresHM}${minsLeft ? ` · ${minsLeft} min` : ''}`}</div>
          <textarea className="textarea num" readOnly value={pair.pairing} style={{ fontSize: 12, minHeight: 84 }} onFocus={(e) => e.currentTarget.select()} disabled={expired} aria-label="Pairing string" />
          <button
            type="button"
            className="btn secondary block"
            disabled={expired}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(pair.pairing);
                toast(kind === 'shortcuts' ? 'Copied · run Pair Shortcuts in Scriptable' : 'Copied · run ZeroLife in Scriptable');
              } catch {
                toast('Select and copy the text', { kind: 'err' });
              }
            }}
          >
            <Copy size={15} /> Copy pairing string
          </button>
        </div>
      )}
      {kind === 'shortcuts' && <p className="neutral-note" style={{ margin: '10px 0 0' }}>In Scriptable, run ZeroLife → Pair Shortcuts and paste this.</p>}
      <p className="neutral-note" style={{ margin: '6px 0 0' }}>No password or private key is included.</p>
      {err && (
        <p className="small" role="alert" style={{ color: 'var(--danger)', margin: '8px 0 0' }}>
          {err}
        </p>
      )}
    </Card>
  );
}
function Widgets() {
  const st = useSyncStatus();
  const canPair = backendConfigured && st.signedIn;
  const dev = useDevices(canPair);
  const scriptUrl = `${APP_URL}/widget/ZeroLife.js`;
  return (
    <>
      <Card>
        <div className="h-card">Scriptable widgets</div>
        <ol className="steps">
          <li>Install Scriptable.</li>
          <li>
            Tap <b>Copy script</b>, then in Scriptable tap <b>+</b>, paste, and name it <b>ZeroLife</b>.
          </li>
          <li>Pair below, then run the script once.</li>
          <li>
            Add a medium widget · parameter <b>checklist</b> or <b>overview</b>.
          </li>
        </ol>
        <div className="row mt-8">
          <button
            type="button"
            className="btn sm"
            onClick={async () => {
              try {
                await copyFromUrl('/widget/ZeroLife.js');
                toast('Script copied · paste it into Scriptable');
              } catch {
                toast('Could not copy · use Open script, then Select All', { kind: 'err' });
              }
            }}
          >
            <Copy size={15} /> Copy script
          </button>
          <button type="button" className="btn secondary sm" onClick={() => window.open(scriptUrl, '_blank', 'noopener')}>
            Open script
          </button>
          <button type="button" className="btn ghost sm" onClick={() => go('/settings/about')}>
            iOS limits
          </button>
        </div>
      </Card>
      {!backendConfigured ? (
        <Section title="Pairing">
          <p className="neutral-note">Needs a ZeroLife server (see INSTALL.md).</p>
        </Section>
      ) : !st.signedIn ? (
        <Section title="Pairing">
          <button type="button" className="btn block" onClick={() => go('/settings/account')}>
            Sign in to pair
          </button>
        </Section>
      ) : (
        <>
          <Section title="Pair a widget">
            <PairingCard kind="widget" />
          </Section>
          <Section title="Shortcuts">
            <PairingCard kind="shortcuts" />
            <p className="neutral-note" style={{ margin: '8px 4px 0' }}>See SHORTCUTS.md in the ZeroLife docs.</p>
          </Section>
        </>
      )}
      {canPair && (
        <Section title="Paired devices" action={<button type="button" className="link-btn" onClick={dev.reload}>Refresh</button>}>
          <DeviceList {...dev} />
        </Section>
      )}
      <div className="list mt-16">
        <button type="button" className="list-item" onClick={() => go('/settings/privacy')}>
          <GlassIcon icon={EyeOff} color="calendar" size={32} />
          <span className="grow title">Widget privacy</span>
          <ChevronRight size={16} color="var(--text-3)" aria-hidden />
        </button>
      </div>
    </>
  );
}

/* ─── Account & sync ─── */
function Account() {
  const st = useSyncStatus();
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const accountLabel = accountEmail();
  const sync = syncStateOf(st);
  if (!backendConfigured) {
    return (
      <Card>
        <div className="row" style={{ gap: 10 }}>
          <GlassIcon icon={ShieldCheck} color="fitness" size={34} />
          <div className="h-card">On-device mode</div>
        </div>
        <p className="neutral-note" style={{ margin: '10px 0 0' }}>Stored privately on this device and works offline. Back up regularly. Sync needs your own server (INSTALL.md).</p>
      </Card>
    );
  }
  if (!st.signedIn) {
    return (
      <Card>
        <Seg value={mode} onChange={setMode} options={[{ id: 'in', label: 'Sign in' }, { id: 'up', label: 'Create account' }]} />
        <form
          className="mt-16"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setMsg(null);
            try {
              if (mode === 'in') await signIn(email, pw);
              else {
                const r = await signUp(email, pw);
                setMsg(r.needsConfirmation ? 'Check your email to confirm, then sign in.' : 'Account created.');
              }
            } catch (err) {
              setMsg((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label="Email">
            <input className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </Field>
          <Field label="Password" hint={mode === 'up' ? 'At least 10 characters' : undefined}>
            <input className="input" type="password" autoComplete={mode === 'in' ? 'current-password' : 'new-password'} value={pw} onChange={(e) => setPw(e.target.value)} required minLength={mode === 'up' ? 10 : 6} />
          </Field>
          <button className="btn block" disabled={busy}>
            {busy ? 'Please wait…' : mode === 'in' ? 'Sign in' : 'Create account'}
          </button>
          {msg && (
            <p className="small" role="status" style={{ margin: '10px 0 0', color: 'var(--text-2)' }}>
              {msg}
            </p>
          )}
        </form>
        <p className="neutral-note" style={{ margin: '12px 0 0' }}>Data logged before signing in moves into your account.</p>
      </Card>
    );
  }
  return (
    <>
      <Card>
        <div className="tiny muted">Signed in as</div>
        <div style={{ fontWeight: 650, wordBreak: 'break-all' }}>{accountLabel ?? 'your account'}</div>
      </Card>
      <Section title="Sync">
        <Card>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className={cls('small sync-line', `is-${sync}`)}>{!st.online ? 'Offline · saved on this device' : st.syncing ? 'Syncing…' : st.lastError ? st.lastError : st.pending ? `${st.pending} change${st.pending > 1 ? 's' : ''} waiting` : 'Up to date'}</span>
            <button type="button" className="btn secondary sm" disabled={st.syncing || !st.online} onClick={() => void syncNow()}>
              <RefreshCw size={14} /> {st.lastError ? 'Retry' : 'Sync now'}
            </button>
          </div>
          <div className="tiny faint mt-8">{st.lastSyncAt ? `Last synced ${fmtWhen(st.lastSyncAt)}` : 'Not synced yet'}</div>
        </Card>
      </Section>
      <button
        type="button"
        className="btn secondary block mt-16"
        onClick={async () => {
          const r = await signOutAndClear(false);
          if (!r.ok) {
            const force = await confirmDialog({ title: `${r.pending} change${r.pending > 1 ? 's have' : ' has'} not synced`, body: 'Signing out now removes them from this device. Sync first if you can.', confirm: 'Sign out anyway', danger: true });
            if (!force) return;
            await signOutAndClear(true);
          }
          toast('Signed out · device cleared');
          location.reload();
        }}
      >
        <LogOut size={16} /> Sign out
      </button>
    </>
  );
}

/* ─── Reminders (honest: iOS web apps cannot schedule notifications) ─── */
const REMINDER_DAYS: Record<string, number[] | undefined> = { gym: [1, 2, 3, 4, 5, 6], goals: [0], weekly: [0] };
const reminderTitle = (k: string) => REMINDER_COPY[k]?.title ?? k;
const toMin = (hm: string) => {
  const [h, mm] = hm.split(':').map(Number);
  return h * 60 + mm;
};
function Reminders() {
  const s = useSettings();
  const r = s.reminders;
  const today = useToday();
  const setR = (p: Partial<typeof r>) => updateSettings({ reminders: { ...r, ...p } });
  const setItem = (k: string, p: Partial<{ on: boolean; time: string }>) => setR({ items: { ...r.items, [k]: { ...r.items[k], ...p } } });
  const inOffice = (k: string, time: string) => r.officeQuiet && s.office.enabled && k !== 'bedtime' && toMin(time) >= toMin(s.office.start) && toMin(time) < toMin(s.office.end);
  const active = Object.entries(r.items).filter(([, v]) => v.on);
  const eligible = active.filter(([k, v]) => !inQuietHours(v.time, r.quietStart, r.quietEnd) && !inOffice(k, v.time)).sort((a, b) => (a[1].time < b[1].time ? -1 : 1));
  const forCalendar = eligible.slice(0, r.maxPerDay);
  // Event-driven: computed on render (open, resume, any change), never on a timer.
  const due = r.enabled ? dueRemindersNow() : [];
  const exportIcs = () => {
    const items: IcsReminder[] = forCalendar.map(([k, v]) => ({ uid: `zerolife-${k}`, title: `ZeroLife · ${reminderTitle(k)}`, time: v.time, days: REMINDER_DAYS[k], description: `Open ZeroLife: ${APP_URL}` }));
    if (!items.length) return toast('Turn on a reminder outside quiet hours', { kind: 'err' });
    download(new Blob([buildIcs(items, tz(), today)], { type: 'text/calendar;charset=utf-8' }), 'zerolife-reminders.ics');
    toast('Calendar file ready · open it and tap Add All');
  };
  return (
    <>
      <div className="list">
        <ToggleRow title="Reminders" sub="For Shortcuts and the Due now list" on={r.enabled} onChange={(v) => setR({ enabled: v })} />
      </div>
      <Card className="mt-16 honest-card">
        <div className="h-card">No push on iPhone web apps</div>
        <ul className="steps">
          <li>
            <b>Calendar alerts</b> · export below, then Add All.
          </li>
          <li>
            <b>Shortcuts</b> · Personal Automation → Time of Day → Run Script ZeroLife with action <span className="num">reminders</span>.
          </li>
        </ul>
        <p className="neutral-note" style={{ margin: '6px 0 0' }}>See SHORTCUTS.md in the ZeroLife docs.</p>
      </Card>
      {r.enabled && (
        <Section title="Due now">
          <div className="list">
            {due.length === 0 ? (
              <div className="list-item neutral-note">Nothing due</div>
            ) : (
              due.map((d) => (
                <div key={d.key} className="list-item">
                  <GlassIcon icon={Bell} color="focus" size={32} />
                  <span className="grow">
                    <span className="title">{d.title}</span>
                    {d.time && <span className="sub num">{fmtTimeHM(d.time)}</span>}
                  </span>
                </div>
              ))
            )}
          </div>
        </Section>
      )}
      <Section title="Rules">
        <div className="list">
          <ToggleRow title="Quiet during office hours" sub="Bedtime excepted" on={r.officeQuiet} onChange={(v) => setR({ officeQuiet: v })} />
          <div className="list-item">
            <span className="grow title">Max per day</span>
            <Stepper value={r.maxPerDay} min={1} max={12} label="maximum reminders per day" onChange={(v) => setR({ maxPerDay: v })} />
          </div>
        </div>
        <div className="grid-2 mt-8">
          <Field label="Quiet from">
            <input className="input" type="time" value={r.quietStart} onChange={(e) => e.target.value && setR({ quietStart: e.target.value })} />
          </Field>
          <Field label="Quiet until">
            <input className="input" type="time" value={r.quietEnd} onChange={(e) => e.target.value && setR({ quietEnd: e.target.value })} />
          </Field>
        </div>
      </Section>
      <Section title="Reminders">
        <div className="list">
          {Object.entries(r.items).map(([k, v]) => {
            const muted = v.on && (inQuietHours(v.time, r.quietStart, r.quietEnd) || inOffice(k, v.time));
            return (
              <div key={k} className="list-item">
                <span className="grow">
                  <span className="title">{reminderTitle(k)}</span>
                  <span className={cls('sub', muted && 'is-warn')}>{muted ? 'Quiet time · skipped' : REMINDER_DAYS[k] ? (REMINDER_DAYS[k]!.length === 1 ? 'Sundays' : 'Mon–Sat') : 'Daily'}</span>
                </span>
                <input className="input time-input" type="time" value={v.time} onChange={(e) => e.target.value && setItem(k, { time: e.target.value })} aria-label={`${reminderTitle(k)} time`} />
                <Toggle on={v.on} onChange={(on) => setItem(k, { on })} label={reminderTitle(k)} />
              </div>
            );
          })}
        </div>
      </Section>
      <button type="button" className="btn block mt-16" onClick={exportIcs}>
        <CalendarPlus size={16} /> Add {forCalendar.length} to Calendar
      </button>
      {eligible.length > forCalendar.length && <p className="neutral-note" style={{ textAlign: 'center', margin: '8px 0 0' }}>Capped at {r.maxPerDay} per day.</p>}
    </>
  );
}

/* ─── Backup & export ─── */
function DataSection() {
  const today = useToday();
  const st = useSyncStatus();
  const [mod, setMod] = useState<ModuleKey>('expenses');
  const [fmt, setFmt] = useState<'xlsx' | 'csv' | 'json'>('xlsx');
  const [restore, setRestore] = useState<{ data: Backup; rep: RestoreReport } | null>(null);
  const [est, setEst] = useState<{ usage: number; quota: number } | null>(null);
  const [from, setFrom] = useState(startOfMonth(today));
  const [to, setTo] = useState(today);
  useEffect(() => {
    void storageEstimate().then(setEst);
  }, []);
  const counts = useMemo(() => {
    let n = 0;
    for (const t of ['routine_entries', 'weight_logs', 'workouts', 'reading_sessions', 'expenses', 'learning_logs', 'growth_logs', 'journal_entries'] as const) n += store.all(t).length;
    return n;
  }, []);
  const lastMonth = addMonths(startOfMonth(today), -1);
  const run = async (f: () => Promise<void> | void) => {
    try {
      await f();
    } catch (e) {
      toast((e as Error).message || 'Export failed', { kind: 'err' });
    }
  };
  return (
    <>
      <Section title="Backup">
        <Card>
          <button type="button" className="btn block" onClick={() => run(downloadBackup)}>
            <Download size={16} /> Download backup
          </button>
          <label className="btn secondary block mt-8" style={{ cursor: 'pointer' }}>
            <Upload size={16} /> Restore from backup
            <input
              type="file"
              accept="application/json,.json"
              hidden
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (!f) return;
                if (f.size > 50 * 1024 * 1024) return toast('File too large for a backup', { kind: 'err' });
                try {
                  const data = JSON.parse(await f.text());
                  const rep = validateBackup(data);
                  if (!rep.ok) return toast(rep.error ?? 'Invalid backup', { kind: 'err' });
                  setRestore({ data, rep });
                } catch {
                  toast('Not a readable JSON file', { kind: 'err' });
                }
              }}
            />
          </label>
          <p className="neutral-note" style={{ margin: '10px 0 0' }}>One JSON file, journal included. Keep it safe.</p>
        </Card>
      </Section>
      <Section title="Export a module">
        <Card>
          <Field label="Module">
            <select className="select" value={mod} onChange={(e) => setMod(e.target.value as ModuleKey)}>
              {(Object.keys(MODULE_LABELS) as ModuleKey[]).map((k) => (
                <option key={k} value={k}>
                  {MODULE_LABELS[k]}
                </option>
              ))}
            </select>
          </Field>
          <Seg ariaLabel="Format" value={fmt} onChange={setFmt} options={[{ id: 'xlsx', label: 'Excel' }, { id: 'csv', label: 'CSV' }, { id: 'json', label: 'JSON' }]} />
          <button type="button" className="btn block mt-16" onClick={() => run(() => exportModule(mod, fmt))}>
            <FileSpreadsheet size={16} /> Export {MODULE_LABELS[mod]}
          </button>
        </Card>
      </Section>
      <Section title="Reports">
        <Card>
          <div className="grid-2">
            <button type="button" className="btn secondary sm" onClick={() => run(() => exportReport({ from: startOfMonth(today), to: today }, today.slice(0, 7)))}>
              {fmtMonth(today)}
            </button>
            <button type="button" className="btn secondary sm" onClick={() => run(() => exportReport({ from: lastMonth, to: endOfMonth(lastMonth) }, lastMonth.slice(0, 7)))}>
              {fmtMonth(lastMonth)}
            </button>
            <button type="button" className="btn secondary sm" onClick={() => run(() => exportReport({ from: startOfYear(today), to: today }, today.slice(0, 4)))}>
              This year
            </button>
            <button type="button" className="btn secondary sm" onClick={() => run(() => exportReport({ from: addDays(today, -6), to: today }, `week-${today}`))}>
              Last 7 days
            </button>
          </div>
          <div className="grid-2 mt-16">
            <Field label="From">
              <input className="input" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label="To">
              <input className="input" type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} />
            </Field>
          </div>
          {from && to && from > to && <div className="field-error" style={{ marginTop: -6, marginBottom: 10 }}>From is after To</div>}
          <button type="button" className="btn block" disabled={!from || !to || from > to} onClick={() => run(() => exportReport({ from, to }, `${from}_${to}`))}>
            <FileSpreadsheet size={16} /> Export range
          </button>
        </Card>
      </Section>
      <Section title="Storage">
        <div className="list">
          <InfoRow title="Records" value={`${counts.toLocaleString('en-IN')}+`} />
          {est && <InfoRow title="Used" value={`${(est.usage / 1048576).toFixed(1)} MB`} />}
          <InfoRow title="Copy" value={st.signedIn ? 'Synced to your account' : 'This device only'} />
        </div>
      </Section>
      <Section title="Danger zone">
        <Card>
          <button
            type="button"
            className="btn danger block"
            onClick={async () => {
              const ok = await confirmDialog({ title: 'Delete all data on this device?', body: st.signedIn ? 'Synced data stays in your account.' : 'This cannot be undone. Back up first.', confirm: 'Delete', danger: true, typed: 'DELETE' });
              if (!ok) return;
              await store.flushWrites();
              const part = store.partition;
              store.db?.close();
              await deleteZL(part);
              await clearDeviceExtras();
              location.reload();
            }}
          >
            <Trash2 size={16} /> Delete data on this device
          </button>
          {st.signedIn && (
            <button
              type="button"
              className="btn danger block mt-8"
              onClick={async () => {
                const ok = await confirmDialog({ title: 'Delete all ZeroLife data from the server?', body: 'Every record and attachment is removed and widgets stop. Your login stays.', confirm: 'Delete everything', danger: true, typed: 'DELETE' });
                if (!ok) return;
                try {
                  await deleteServerData();
                  await store.flushWrites();
                  const part = store.partition;
                  store.db?.close();
                  await deleteZL(part);
                  toast('Server data deleted');
                  location.reload();
                } catch (e) {
                  toast((e as Error).message, { kind: 'err' });
                }
              }}
            >
              <Trash2 size={16} /> Delete all server data
            </button>
          )}
        </Card>
      </Section>
      <Sheet open={Boolean(restore)} onClose={() => setRestore(null)} title="Restore backup?" glass>
        {restore && (
          <>
            <p className="neutral-note" style={{ marginTop: 0 }}>Exported {new Date(restore.data.exported_at).toLocaleString('en-IN', { timeZone: tz() })}. Same-id records are replaced; nothing else is deleted.</p>
            <div className="list">
              {Object.entries(restore.rep.counts)
                .filter(([, n]) => n > 0)
                .map(([t, n]) => (
                  <InfoRow key={t} title={t.replace(/_/g, ' ')} value={n} />
                ))}
            </div>
            {restore.rep.skipped > 0 && <p className="tiny" style={{ color: 'var(--warn)' }}>{restore.rep.skipped} unrecognised rows skipped.</p>}
            <button
              type="button"
              className="btn block mt-16"
              onClick={async () => {
                const rep = await restoreBackup(restore.data);
                setRestore(null);
                toast(rep.ok ? 'Backup restored' : (rep.error ?? 'Restore failed'), { kind: rep.ok ? 'ok' : 'err' });
              }}
            >
              Restore
            </button>
          </>
        )}
      </Sheet>
    </>
  );
}

/* ─── About ─── */
function About() {
  return (
    <>
      <Card lg className="about-card">
        <Wordmark size={26} />
        <p className="muted" style={{ margin: '8px 0 0' }}>Become 1% better every day.</p>
        <div className="tiny faint mt-8 num">Version {__APP_VERSION__}</div>
      </Card>
      <Section title="Privacy">
        <div className="list">
          <InfoRow title="Analytics, ads, tracking" value="None" />
          <InfoRow title="Server access" value="Row-level security" />
          <InfoRow title="Widgets receive" value="Only what they show" />
        </div>
      </Section>
      <Section title="iOS widget limits">
        <ul className="steps card">
          <li>Widget taps open Scriptable briefly.</li>
          <li>iOS decides refresh times (about hourly).</li>
          <li>No Apple Health access; you log sleep and workouts.</li>
        </ul>
      </Section>
      <Section title="Credits">
        <ul className="steps card">
          <li>Bhagavad Gita Sanskrit and transliteration: gita/gita dataset (Unlicense).</li>
          <li>English Gita translation: Swami Sivananda (public domain in India).</li>
          <li>Motivational quotes: original to ZeroLife.</li>
          <li>UI concepts adapted from React Bits (MIT + Commons Clause); icons by Lucide (ISC).</li>
          <li>Book covers: Open Library (on demand).</li>
        </ul>
      </Section>
    </>
  );
}
