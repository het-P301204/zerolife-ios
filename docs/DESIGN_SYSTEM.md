# ZeroLife design system: Obsidian & Lavender

The design system for ZeroLife (wave 1). It is the reference for wave 2 module screens. Target: iPhone 15 Safari PWA, 393×852 CSS px, dark only.

- **Sources of truth**:
  - `src/styles/tokens.css` holds the CSS variables.
  - `src/ui/tokens.ts` holds the same values for TS/SVG.
  - Components live in `src/ui/*`.
- **Ownership**: `src/ui/**` and `src/styles/**` belong to wave 1. Wave 2 treats them as read-only. Each wave 2 screen imports its own stylesheet (`src/styles/screens-insights.css`, `src/styles/screens-life.css`).
- **API stability**: the exported APIs of `ring.tsx`, `glass.tsx`, `controls.tsx`, `charts.tsx`, `ruler.tsx`, `kit.tsx` and `tokens.ts` are frozen. Changes may only add props. If you need a primitive that doesn't exist, ask the lead; don't fork one locally.

---

## 1. Principles

1. **Obsidian base, lavender brand, many colours.**
   - The canvas is near-black violet (`--bg #110E19`).
   - Lavender is the brand: wordmark, primary buttons, signature ring.
   - Each module has its own semantic colour identity (§4). Never paint a whole module purple.
2. **Concise.**
   - Use labels, numbers and actions. Don't write explanatory paragraphs on screens.
   - Empty states are a few neutral words plus one contextual action.
   - Never show fake data, sample graphs or placeholder 100 %.
3. **Luminous, not loud.**
   - Glow, shine and glare are earned. They appear on value change or interaction, never idling.
   - No particles, confetti, rotating borders, animated gradients or loops.
4. **Honest states.**
   - Missing data is `null` and renders a neutral state, never 0 % and never 100 %.
   - Show sync as pending (amber) or synced (green). Errors are short and offer a retry.
5. **Battery first.**
   - No continuous `requestAnimationFrame`, timers, polling, WebGL or shaders.
   - Animate transform and opacity only.
   - Every effect has a Saver fallback (§3).

---

## 2. Tokens

### 2.1 Surfaces and text

| Token | Value | Use |
|---|---|---|
| `--bg` | `#110E19` | App canvas (Home base) |
| `--bg-deep` | `#0B0911` | Under-sheet, deepest wells |
| `--surface` / `-2` / `-3` | `#18151F` / `#1F1B29` / `#292436` | Card face / raised, sheet / pressed |
| `--well` | `rgba(6,5,10,.42)` | Inputs, tracks |
| `--line` / `-2` / `-3` | white at 7 / 11 / 18 % | Hairlines, borders, focus |
| `--edge-hi` | white at 7.5 % | Top reflective edge (inset shadow) |
| `--text` | `#F5F2FA` | Primary text |
| `--text-2` | `#ACA6BB` | Secondary text (≥ 7:1) |
| `--text-3` | `#8F8AA0` | Tertiary text, captions (≥ 5.3:1). **Never lighter than this for text.** |
| `--text-on-light` | `#17112A` | Text on filled lavender/gold buttons |

### 2.2 Brand and signature

- **Lavender**:
  - `--lav #BCA3FF` is the primary.
  - `--lav-bright #D9C8FF` is for emphasis.
  - `--lav-deep #8864F9` is for depth.
- **Signature gradient** (rings, wordmark, hero accents): `#8864F9 → #CBADFF → #F3A6DC → #FFE4AC`.
  - CSS: `--ring-1..4` and `--signature` (linear).
  - TS: `SIGNATURE_STOPS`.
- **Gold** is used only for perfect-day and achievement states: `--gold #E3C58A` and `--gold-bright`.

### 2.3 Status

| Token | Value | Meaning |
|---|---|---|
| `--ok` | `#7FE0A8` | Synced, good delta, credit/refund |
| `--warn` | `#F5C46B` | Pending sync, over budget, gentle attention. Use instead of red for "bad" deltas. |
| `--danger` | `#FF8A8A` | Destructive actions and hard errors only |
| `--info` | `#A5D2FF` | Informational |
| `--heart` | `#FF4D6D` | The ❤️ in "Made with ❤️ by Het" |

### 2.4 Adaptive atmosphere

- `--atmos` changes by local phase:
  - morning `#F5C28E`;
  - afternoon `#A5D2FF`;
  - evening `#EDA4D6`;
  - night `#C4A2FF`.
- `ui/atmosphere.ts` sets it on `<html>` together with `data-atmos`. It is evaluated on render and on resume, with no timers.
- When `settings.atmosphere` is off, or in Saver, it is the brand lavender.
- **Use it only on headers and hero accents**: greeting name, page eyebrow, the today ring's week dot.
- **Never use `--atmos` for semantic data colours.**
- Helper classes: `.atmos-text`, `.atmos-name`.

### 2.5 Zen (Wisdom only)

`--zen-bg #101816`, `--zen-surface #1C2C26`, `--zen-sage #9AB49D`, `--zen-gold #D6BD88`, `--zen-ivory #F5EFDF`. TS: `ZEN`.

### 2.6 Shape, space, type and motion

- **Radii**:
  - `--r-xs 10px`, `--r-sm 14px`, `--r-md 20px`, `--r-card 22px`, `--r-lg 26px`, `--r-xl 32px`.
  - Icon containers use 0.32 × their size.
- **Spacing**: 4 pt scale `--s-1..6` (4–24 px). The screen gutter is `--gutter 18px`, and the gap between cards is 12 px.
- **Type**:
  - `--font-ui` and `--font-display` are SF Pro.
  - `--font-round` (SF Rounded) is for numbers and stats.
  - `--font-fin` is for money.
  - `--font-serif` (New York) is for quotes.
  - `--font-deva` and `--font-gu` are for scripts.
- **Type classes**:
  - `.h-display` is 34/700, for greetings and the hero.
  - `.h-title` is the screen title.
  - `.h-section` is a 12 px uppercase `--text-3` section label (put a `.link-btn` inside it for "See all").
  - `.h-card`, `.big-num`, `.num` (tabular), `.small`, `.tiny`, `.muted`, `.faint`, `.serif`.
- **Layout**:
  - `--nav-h 64px`, `--nav-bottom` (safe area aware), `--content-bottom` (padding so content clears the nav).
  - `--safe-top` and `--safe-bottom`.
- **Motion**:
  - Easings: `--ease-out`, `--ease-spring` (overshoot), `--ease-rubber` (segment and nav indicator).
  - Durations: `--dur-fast 160ms`, `--dur 260ms`, `--dur-slow 350ms`.

### 2.7 Recipes (use the variable, don't copy the value)

- **Cards**: `--card-bg` (two-layer gradient), `--card-border`, `--card-shadow` (top edge highlight plus soft drop).
- **Glass**: `--glass-bg`, `--glass-strong`, `--glass-solid`, `--glass-border`, `--glass-shadow`, `--blur`.
  - Glass needs backdrop blur. `.no-blur` (Saver, unsupported, reduced transparency) automatically swaps it for `--glass-solid`.

---

## 3. Performance modes and motion rules

`<html>` carries `perf-saver | perf-balanced | perf-enhanced`. It may also carry `no-blur` and `app-hidden`.

| | Saver | Balanced (default) | Enhanced |
|---|---|---|---|
| Transitions | 120 ms, opacity only | 150–350 ms | 150–350 ms |
| Backdrop blur | none (solid surfaces) | nav, sheets, toasts | same |
| Glow, metallic, ring shine | off | static glow, shine on value increase | same |
| Press effects | none | border glow | border glow + spotlight + glare |
| Atmosphere | off | on (setting) | on (setting) |

- **JS helpers** (`ui/perf.ts`):
  - `motionAllowed()`: not Saver, not reduced motion, page visible.
  - `effectsAllowed()`: not Saver.
  - `richEffects()`: Enhanced and not reduced motion.
  - `blurAllowed()`.
  - `usePerfMode()`: a hook.
- **Rules**:
  - Keep durations between 150 and 350 ms. Animate transform and opacity only.
  - Springs (motion): `stiffness 340–520`, `damping 26–34`.
  - `prefers-reduced-motion` collapses everything to instant. The hold-to-confirm fill keeps its real duration, because it is functional.
  - Animate only on change: the ring tweens when its value changes, CountUp runs on mount and on change, and the first-visit stagger runs once per session.
  - `.app-hidden` pauses every CSS animation while the PWA is backgrounded.
  - Effects that follow the pointer use CSS variables `--fx-x` and `--fx-y`, set on `pointerdown`. Never track `pointermove` continuously.

---

## 4. Module colour identities

Use `MODULE[key]` in TS (`c` = main, `c2` = light, `deep` = shade, `label`), or `var(--key)` / `var(--key-2)` in CSS. Ring tones use the same keys.

| Key | c / c2 / deep | Character | Signature treatment |
|---|---|---|---|
| `weight` | `#B9A0FF` / `#DCCDFF` / `#8864F9` | lavender | `TrendLine` with a luminous endpoint, dashed champagne target |
| `expense` | `#FF9F86` / `#FFCBA6` / `#F07A62` | coral / peach | `GradientBars`, `Money` financial type, `--warn` for over budget |
| `reading` | `#E8C98C` / `#F8E6BC` / `#B8914F` | champagne | real `BookCover`, `SegmentedProgress` |
| `fitness` (gym) | `#6FDDA6` / `#B3F2D0` / `#2FAF78` | mint / emerald | `LuxRing tone="fitness"` |
| `cyber` | `#6FA6FF` / `#8FD4FF` / `#3F72E8` | sapphire / cyan | ring or bars in cyber; topic chips use topic colours |
| `growth` | `#EE9BD3` / `#F6C3B3` / `#C46BB4` | rose-gold / orchid | ring or bars in growth |
| `sleep` | `#A8A5FF` | periwinkle | |
| `water` | `#7ED3F2` | aqua | `Ring tone="water"` |
| `focus` | `#FFB57A` | amber | |
| `goals` | `#F2CF7E` | honey | |
| `habits` | `#C5A4FF` | violet | |
| `tasks` | `#F59EBB` | pink | |
| `journal` | `#E7D3AE` | parchment | |
| `calendar` | `#91DFE6` | teal | |
| `wisdom` | `#9AB49D` / `#D6BD88` | Zen sage + champagne | Zen palette (§2.5) |
| `gold` | `#E3C58A` / `#FFE4AC` | | perfect day, achievements |
| `neutral` | `#8F8AA0` | | empty or no-data states |

**Routine activity colours** come from `ACTIVITY_COLORS` and `activityColor(kind)` in TS, or `--act-*` in CSS:
- sleep `#A8A5FF`, walk `#C5EC95`, read `#F8CF85`, growth `#F3A2D7`;
- cyber `#83C8FF`, gym `#82E3B1`, explore `#91DFE6`, bedtime `#C5A4FF`;
- custom `#CBADFF`.

Use `activityColor(a.kind)` for anything that represents a routine activity (icons, dots, check fills), so renamed or custom activities stay consistent.

---

## 5. Component catalogue

Everything below can be imported from `src/ui/kit.tsx`. It re-exports ring, glass, controls and tokens. Charts come from `src/ui/charts.tsx`, overlays from `src/ui/overlays.tsx`, and `Ruler` from `src/ui/ruler.tsx`.

### 5.1 Rings and progress

**`LuxRing`** (`ui/ring.tsx`) is the signature luminous ring.

```ts
LuxRing({
  value: number | null,      // 0..1; null → neutral "no data" ring (never 0 % / 100 %)
  size?: 120, stroke?: 12,
  tone?: RingTone,           // 'signature' | 'gold' | 'neutral' | any ModuleKey
  stops?: readonly string[], // explicit gradient, overrides tone
  ticks?: number | false,    // default 60 (size ≥ 96), 40 (≥ 64), none below
  dot?: true, glow?: true, shine?: true, duration?: 850,
  label?: string,            // a11y label; default "N percent" / "No data"
  children?, className?
})
```

- It draws an angular gradient made of arc segments, a metallic groove, ticks, round caps and a luminous endpoint dot.
- It tweens with a finite rAF on change only. A shine sweeps only when the value increases.
- Glow and shine are off in Saver.
- **Use `tone="gold"` for a completed or perfect state.**
- Put the centre content in `children`. It is laid out in `.ring-center`.

**`Ring`** (legacy) has the same visual. It accepts the old `color` / `color2` (CSS var names map to tones) plus the new `tone`, `stops`, `ticks` and `dot`. Prefer `LuxRing` in new code.

**`Bar({ value: number|null, accent?: string, height?: 8 })`** is a linear progress bar. The fill uses `transform: scaleX` and has `role="progressbar"`.

**`SegmentedProgress({ value: number|null, segments?: 12, color?, color2?, height?: 6, label? })`** splits progress into segments. Use it for reading and other chapter-like progress.

### 5.2 Charts (`ui/charts.tsx`)

All charts are static SVG with a single draw-in. Every chart accepts real data only. When there are fewer points than needed, it renders a neutral baseline, never invented values.

| Component | Props | Use |
|---|---|---|
| `TrendLine` | `values: number[], target?: number\|null, color?, color2?, height?: 64, width?: 300, label?` | Smooth trend with gradient stroke, area wash, dashed champagne target and luminous endpoint. Fewer than 2 values gives a dashed baseline. |
| `GradientBars` | `values, labels?, from?, to?, height?: 56, highlightLast?: true, format?, max?` | Vertical gradient bars (expenses, minutes). Negative values are drawn as 0. |
| `Bars` | `values, labels?, color?, height?: 120, highlightLast?, format?, max?, target?` | Legacy flat bars. Negative values are drawn as 0. |
| `Donut` | `parts: {value, color, label?}[], size?, stroke?, center?` | Category split. Negative parts are clamped to 0. |
| `LineChart` | `points: {x,y}[], color?, height?, format?, target?, secondary?` | Detailed line with an axis (history screens). |
| `Sparkline` | `values, color?, height?, width?, fill?, dots?` | Tiny inline trend. |
| `Heatmap` | `cells: {date, v: number\|null, title?}[], color?: 'r,g,b', weeks?` | Consistency grid. `null` is a faint cell. |
| `SegmentedProgress` | see §5.1 | |

Expense totals are now **net** (refunds subtract, see `metrics.netMinor`), so a category or day can be negative. Charts clamp at 0, but labels should show the real net value.

### 5.3 Glass and cards (`ui/glass.tsx`, `ui/kit.tsx`)

**`GlassIcon`** is the multicolour duotone glass icon. It is decorative (`aria-hidden`).

```ts
GlassIcon({ name?: string /* ui/icons key */, icon?: LucideIcon, color?: string /* hex | CSS | ModuleKey */,
            size?: 44, radius?: size*0.32, variant?: 'soft'|'solid', interactive?: false, className?, style? })
```

- Use `variant="solid"` for selected states, such as a category picker.
- In lists use size 34. In tiles use 40–56.

**`BentoCard`** is a dashboard card with a stretched open button.

```ts
BentoCard({ tone?: ModuleKey|'signature', onOpen?, ariaLabel?, span?: 1|2, action?: ReactNode, className?, style?, fx?: true, children })
```

- Place it inside `.bento`, a 2-column grid with a 12 px gap.
- The open button sits *behind* the content, so inner buttons (`action`, `Sensitive`, chips) are valid and separately focusable.
- Interaction treatment by mode: border glow in Balanced; spotlight and glare in Enhanced, triggered by press only.

**`Card({ accent?: CardAccent, onClick?, lg?, spot?: true, ariaLabel?, className?, style? })`** is the general card.
- `accent` takes any module key and tints the edge glow and focus ring.
- With `onClick` it renders a button.
- Card classes: `.card`, `.card.flat` (no shadow, for nested use), `.card.lg`, `.card.accent-<module>`.

**`GlassPanel({ strong? })`** is a frosted panel (blur in Balanced and Enhanced, solid in Saver).

**`StatTile({ label, value: ReactNode, accent?, className? })`** shows a small number with a caption.

**`StarBorder({ active? })`** is a static champagne rim for perfect or complete states. It does not rotate.

**`useInteractionFx<T>()`** returns `{ ref, handlers }`. Spread these on any element that has a `.fx-layer` child to get the press glow and glare.

### 5.4 Controls (`ui/controls.tsx`, `ui/kit.tsx`)

| Component | Props | Notes |
|---|---|---|
| `Seg<T>` | `value, options: {id, label}[], onChange, ariaLabel?` | Segmented control with a rubber-band sliding indicator. |
| `Toggle` | `on, onChange, label, disabled?` | Squish switch. |
| `HoldButton` | `onConfirm, children, ms?: 1000, danger?: true, sm?, block?, disabled?, ariaLabel?, className?` | **Hold to confirm, for every destructive action** (delete, revoke, wipe). A fill grows while held; releasing early cancels. Keyboard: Enter or Space held. |
| `SpringCheck` | `on, size?: 18, strokeWidth?: 3, className?` | Animated check mark (spring draw). |
| `StatusMark` | `hideWhenLocal?: true, className?` | Sync dot plus label: synced (green), pending (amber), syncing, offline, error (tap to retry), expired (tap to open the account screen). |
| `syncStateOf(status)` | returns `SyncState` | Use it when building a custom sync row. |
| `Sensitive` | `children, label?, className?` | Privacy mask. When `privacy.maskInApp` is on, the value is blurred until tapped. It renders a `<button>`, so don't nest it inside another button (use `BentoCard`'s pattern). **Wrap weight, money, budget and goal values on overview screens.** |
| `PressGlare` | `children, className?, style?` | Adds a glare to any pressable wrapper (Enhanced only). |
| `.status-btn` (class) | `.completed`, `.skipped`, `.not_applicable`; `--accent` | Round completion control with a 44 pt hit area. Set `style={{'--accent': activityColor(kind)}}`. |

**`Ruler`** (`ui/ruler.tsx`) is the precision horizontal ruler for weight and similar values.

```ts
Ruler({ value, onChange, min, max, step?: 0.1, span?: 15, px?: 10, color?, ariaLabel, unit?, className? })
```

It uses native momentum scroll, snaps after scroll stops, and labels every 10 steps. It works as a `role="slider"`, so arrow keys step by `step`. Always pair it with a manual numeric input.

### 5.5 Numbers, money and text (`ui/kit.tsx`)

| Component | Props | Notes |
|---|---|---|
| `Money` | `minor: number, compact?: false, paise?: boolean, credit?: false, className?, style?` | Financial typography: small raised ₹ and de-emphasised paise. `compact` gives ₹1.2L / ₹3.4Cr. `credit` shows **+₹500** in `--ok`; use it for refunds (`expense.is_refund`). |
| `Delta` | `value: number\|null, unit?, dp?: 1, good?: 'up'\|'down'\|'none', suffix?, className?` | Signed change (▲ ▼ •). Green when the change goes in the `good` direction, amber otherwise, neutral for `none`. |
| `CountUp` | `value, format?, duration?: 700, className?` | Counts up on mount or change; instant in Saver. |
| `GradientText`, `ShinyText`, `BlurText` | | Static gradient, static sheen, one-time rise. No loops. |
| `Wordmark({ size?, shine? })` | | "Zero**Life**" with a luminous dot. |
| `MadeBy({ className? })` | | "Made with ❤️ by Het". **Only in the Home footer and the Settings/More footer.** |

### 5.6 Structure

- **`SubHeader({ title, onBack, right? })`**: the module screen header (`.subbar`), with a glass back button.
- **`Section({ title, action?, children })`**: an `.h-section` label followed by its content.
- **`Field({ label, hint?, children })`**: a form field. Show validation with `.field-error` (role alert) under the input, plus `aria-invalid` on the input.
- **`SettingRow({ icon?, title, sub?, right?, onClick?, accent? })`**: a list row inside a `.list`.
- **`Empty({ icon, title, body?, action? })`**: a neutral empty state. Keep `title` to a few words and skip `body` where you can; give one action.
- **`Skeleton({ h?, w?, r? })`**: a compact placeholder. It pulses three times and then stays still. Show cached data instead whenever there is some.
- **`BookCover({ title, author?, url?, width? })`**: a real cover, or a generated tone cover if there is none.
- **`Icon({ name, ...LucideProps })`**: an icon by key (`ACTIVITY_ICON_KEYS`, `CATEGORY_ICON_KEYS`).

### 5.7 Overlays (`ui/overlays.tsx`)

- **`Sheet({ open, onClose, title?, footer?, glass?: false, ariaLabel?, className?, children })`**: a bottom sheet with a drag-to-dismiss handle, keyboard-aware body and focus return.
  - `glass` gives frosted glass (solid in Saver).
  - Use it for every entry and edit form.
- **`toast(text, { kind?: 'ok'|'err'|'info', action?: {label, run}, ms? })`**: a concise toast that can be swiped away.
  - Show success only after the write returns.
  - Undo actions must remove exactly the row the toast announced.
- **`confirmDialog({ title, body?, confirm?, danger? })`** returns `Promise<boolean>`. Prefer `HoldButton` for destructive actions inside sheets.

### 5.8 Shared forms (`src/screens/forms.tsx`)

The forms are `WeightForm`, `ExpenseForm({onDone, edit?})`, `ReadingForm({onDone, bookId?})`, `WorkoutForm`, `LearningForm`, `GrowthForm`, `WaterForm({onDone?})`, `JournalForm({onDone, edit?})` and `BudgetForm`.

- They validate amounts, ranges and dates (`dateProblem(d, {allowFuture?})` → `'Choose a date' | 'Invalid date' | 'Can’t be in the future'`).
- `ExpenseForm` has the Expense/Refund switch.
- Reuse these forms; don't rebuild them per module.

### 5.9 Navigation and search

- **`GlassNav({ active, trailing? })`** and **`QuickAddFab({ onOpen })`**: the liquid glass tab bar, mounted only by `App`.
- **`openQuickAdd(kind?)`** (`screens/QuickAdd`): opens the expanding Quick Add, optionally straight into a form. Kinds: `weight | expense | reading | workout | learning | growth | water | journal`.
- **`openSearch()`** and **`prefetchSearch()`** (`ui/search-state`): open the global search sheet. Call `prefetchSearch` on `pointerdown` of a search button.

---

## 6. CSS class recipes (global)

| Class | Purpose |
|---|---|
| `.screen`, `.screen.sub` | Screen container (gutter, safe area, bottom clearance for the nav) |
| `.topbar`, `.subbar` | Top bars |
| `.row`, `.col`, `.grow`, `.grid-2`, `.stack-12`, `.stack-16`, `.mt-8/16/24` | Layout utilities |
| `.bento` | 2-column dashboard grid; children use `BentoCard span` |
| `.list` > `.list-item` (`.title`, `.sub`, `.ico`) | Grouped inset list with inset dividers |
| `.chip` (`.on`, `.ghost`, `.gold`, `.mint`, `.peach`, `.danger`) | Chips and filters |
| `.pill-tabs` | Horizontally scrolling chip row (filters) |
| `.btn` (`.secondary`, `.ghost`, `.gold`, `.danger`, `.sm`, `.block`), `.icon-btn` (`.sm`, `.accent`), `.link-btn` | Buttons. `.icon-btn.sm` keeps a 44 pt hit area. |
| `.input`, `.select`, `.textarea`, `.input.big`, `.field-error` | Form controls (16 px text, so iOS doesn't zoom) |
| `.money`, `.delta`, `.stat-tile` | Data typography |
| `.neutral-note` | Short neutral line for "not enough data" |
| `.skel` | Skeleton |
| `.legend-dot`, `.donut-legend`, `.chart-axis` | Chart helpers |
| `.cal-grid`, `.cal-day`, `.cal-head` | Calendar month grid |
| `.shelf`, `.book-cover` | Bookshelf |
| `.ach`, `.badge` | Achievements |
| `.office-band` | Non-counted office-hours separator |
| `.week-dots` > `.week-dot` | 7-day mini indicator |
| `.kbd-safe` | Extra bottom padding while the keyboard is open |

---

## 7. State patterns

- **Loading**: show cached data immediately, and keep `StatusMark` visible while refreshing. Use `Skeleton` only for first-ever loads, and only in the shape of the real content. Never use an indefinite spinner.
- **Sync**:
  - `useSyncStatus()` returns `configured`, `signedIn`, `online`, `syncing`, `pending`, `lastError`.
  - Pending is amber, synced is green.
  - A message starting "Session expired" means expired: link to the account screen. Offline gets a short label.
  - Errors are one line with Retry (`syncNow`).
- **Empty**: a neutral title of 2–4 words plus one contextual action (for example, "No weigh-ins yet" with **Log weight**). No illustrations of fake data.
- **Not enough data**: `null` from domain hooks becomes `.neutral-note` or a `LuxRing` with `value={null}`. Show coverage when partial ("Partial · 60 % coverage").
- **Validation**: inline `.field-error` (one short phrase) plus `aria-invalid`, and disable the save button. Catch thrown action errors (`'Invalid date'`) and toast them.
- **Destructive**: `HoldButton`. Undo toasts for reversible actions.
- **Privacy**: wrap personal values on overview surfaces in `Sensitive`.

---

## 8. Wave 2 guidance by screen

Every module screen:
- uses `SubHeader`, then a **hero** in its module colour (a ring, trend or big number) and short stats (`StatTile` row);
- then shows history;
- has one primary action, which opens the shared form in a `Sheet glass`;
- has no paragraph copy.

- **Insights**:
  - Hero is `LuxRing tone="signature"` with Life Score (`useLifeScore`), plus a category breakdown in category colours.
  - Module sections as `BentoCard`s with the module's signature treatment (§4).
  - Period switch: `Seg` (week/month/year).
  - Deltas: `Delta`.
  - Charts must come from real series. Fewer than two points gives the neutral baseline.
- **Calendar**:
  - `.cal-grid` with day cells. Show activity-colour dots per day (`activityColor`). Today is ringed with `--atmos`; perfect days get a gold rim.
  - The day detail is a glass `Sheet`. Future days are not editable.
- **Histories** (shared, owned by W2-A in `src/ui/history.tsx`):
  - Group by day or month with an `.h-section` date header and a right-aligned total (`Money` / number).
  - Rows are `.list-item` with a 34 px `GlassIcon` in the module colour, title and sub, and the value on the right.
  - Swipe left to delete, with an undo toast. Tap to open the edit sheet.
  - Refund rows use `<Money credit>` and the label "refund".
- **Bookshelf**:
  - Real covers (`BookCover`) on `.shelf`. Current book hero: cover, title, `SegmentedProgress`, pages left.
  - Champagne accents only. Finished books get a gold rim (`StarBorder`).
- **Fitness / Weight**:
  - Weight hero: big number in `Sensitive`, `Delta` with `good` set by goal mode, `TrendLine` with target, and goal progress `Bar`.
  - `weightProgress()` can be `null` (no positive span). Then show "Set a target" or "Update your goal", never 0 %.
  - Ruler entry via `WeightForm`.
  - Gym: `LuxRing tone="fitness"` monthly sessions, `Heatmap` with `color="111,221,166"`, and workout history.
  - Gym identity: `kindIds(versions,'gym')`.
- **Expenses**:
  - Hero: month total `Money` (`Sensitive`), budget `Bar` (`--warn` when over), and 7/30-day `GradientBars` (`MODULE.expense.deep → c2`).
  - Categories: `Donut` or list with category colours and `GlassIcon` by category icon.
  - Net totals. Refunds are credits.
- **Cyber / Growth**:
  - Ring or bars in `cyber` / `growth`. Topic chips use each topic's own colour (`useTopics`).
  - Streak `.chip.gold`. Session history with minutes.
- **Wisdom**:
  - Zen palette only (`--zen-*`); reuse `WisdomCard` (`inLibrary`).
  - Serif quotes, metallic divider (`.zen-divider`), category label, accurate source / Gita reference.
  - Paraphrases labelled "Paraphrase". No mandalas or lotus decoration.

---

## 9. Do and don't

- **Do**:
  - Use `MODULE` and `activityColor` for colour.
  - Use `null` for no data.
  - Wrap personal values in `Sensitive`.
  - Gate rich effects on `richEffects()`.
  - Use transform and opacity only.
  - Give every icon-only button an `aria-label` and a 44 pt target.
- **Don't**:
  - Add dependencies.
  - Add continuous animation.
  - Use backdrop blur on scrolling lists.
  - Use `--atmos` for data.
  - Use explanatory paragraphs.
  - Show fake charts.
  - Show "Made with ❤️" anywhere except the Home and Settings/More footers.
  - Copy third-party effect code (the React Bits names are inspiration only).
