# UI parity audit — U08

Source-level comparison of the Angular app (U01–U07) against
`docs/UI_REFERENCE.html` ("reference") at the reference's rem scale
(`html { font-size: min(100vw/120, 100vh/67.5) }`, reference L6 — ported in
`src/ui/styles/base.css`, verified unchanged). All sizes below are the
reference's rem/vh values. Line numbers point at `docs/UI_REFERENCE.html`.

Status legend: **match** — already equal; **fixed** — corrected in U08;
**decision** — intentional difference, documented.

| # | Checklist item | Reference (value / line) | Ours (token / rule) | Status |
|---|---|---|---|---|
| 1 | Global base | `html,body`: `background:#000; color:#fff`; font stack `"Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif`; reset `*{box-sizing:border-box;margin:0}` (L7–L8) | `--color-bg:#000`, `--color-text:#fff`, `--font-ui` incl. Roboto/Arial; `* { box-sizing; margin:0 }` in `base.css` | fixed — tokens were `#101216`/`#e8e6e1` w/o Roboto/Arial; the missing `margin:0` reset let UA margins leak into `h2`/`h3`/`p`/`dl` (e.g. 2rem extra above the details `h3`); also removed the invented radial-gradient on `app-root :host` (reference has none) |
| 2 | rem scaling | `min(calc(100vw/120), calc(100vh/67.5))` (L6) | identical in `base.css` (U03) | match |
| 3 | Background blur/crossfade | `.bg`: `inset:-3rem`, `filter: blur(2.2rem) saturate(1.2)`, `transition: opacity .7s`, `.on{opacity:1}`; two layers swapped in JS (L9–L10, L138) | `--bg-inset/-bg-blur/--bg-crossfade`; `BackgroundComponent` crossfades via `linkedSignal` + `.on` class | match |
| 4 | Shade | `linear-gradient(rgba(0,0,0,.55), rgba(0,0,0,.72))` over the bg layers (L11) | `.shade` in `BackgroundComponent` | match |
| 5 | App grid / launch blur | `#app`: grid `auto 1fr auto`, `transition: filter .4s` (L12); `launch()` sets `app.style.filter='blur(.8rem)'`, `back()` clears it (L149, L151) | `.app` grid identical; `[class.launching]` + `.app.launching { filter: blur(0.8rem) }` with `transition: filter .4s`, driven by `store.mode()` | fixed — app blur behind the launch overlay was missing entirely |
| 6 | Header layout | flex space-between, `padding: 2.2rem 4rem 0`; `.title` gap 1.1rem/2.6rem/700/ls .02em; svg 3.4rem `fill:var(--blue)` drop-shadow `0 0 .6rem rgba(47,123,255,.7)`; `.right` gap 2rem (L13–L16) | `--header-padding`; `HeaderComponent` identical values | match |
| 7 | Clock | position: in `.right` before the power button; `font-size:2.2rem; font-weight:500; font-variant-numeric: tabular-nums` (L16–L17); text = `toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})` (L175) | `.clock` identical; `formatClock()` = fixed 24h `HH:MM` | match — format: **decision** (reference output is locale-dependent; deterministic 24h chosen for the kiosk; tabular-nums keeps width stable) |
| 8 | Power button + focus ring | 3.8rem circle, border `.2rem rgba(255,255,255,.35)`, bg `rgba(255,255,255,.08)`, `transition:.2s`; svg 1.9rem stroke 2.4 round; `.focus`: bg `--blue`, border `--blue2`, glow `0 0 1.6rem --blue`, `scale(1.12)` (L18–L20) | `HeaderComponent .power/.power.focus` identical (`--color-primary`, `--color-primary-light`) | match (button element + cursor:pointer added for a11y/mouse, no visual change) |
| 9 | Lane spacing | `.lanes` `padding:1rem 0` (L22); `.lane` `padding-top:.8rem` (L34); `h2` 1.7rem/600/ls .03em `padding:0 4rem` (L35); `.row` gap 1.6rem, `padding:3rem 4rem`, `margin:-1.3rem 0`, `::after` 3rem spacer (L36–L37) | `AppComponent .lanes`, `GameLaneComponent` identical | match |
| 10 | Card size/typography | 11.5rem, `aspect-ratio:3/4`, radius .8rem, padding 1rem, fw 800, 1.25rem, lh 1.1, text-shadow `0 .1rem .5rem rgba(0,0,0,.6)`, box-shadow `0 .5rem 1.4rem rgba(0,0,0,.5)`, bottom gradient `::after` (L38–L41) | `GameCardComponent .card` identical | match |
| 11 | Card focus ring & scaling | `.card.focus`: `scale(1.1)` only (siblings unscaled, default 50% 50% origin), `outline .26rem solid --blue2`, glow `0 0 0 .1rem --blue, 0 0 1.8rem rgba(47,123,255,.9)`; `transition: transform .2s, box-shadow .2s` (L39, L42) | identical scale factor/outline/glow; transition trimmed to `transform, box-shadow` | fixed — removed a non-reference dimming filter (`brightness(.75) saturate(.92)`) on unfocused cards and its `filter` transition |
| 12 | Focused card scroll | `scrollIntoView({block:'center', inline:'center', behavior:'smooth'})` (L108) | same options | fixed — was `block:'nearest'`; test expectation adapted (`tests/ui/game-card.component.spec.ts`) |
| 13 | Details panel layout | `flex:none; width:32rem; margin:1.2rem 4rem 1.2rem 1rem; padding:2rem; radius:1rem; bg rgba(0,0,0,.38); border .1rem rgba(255,255,255,.14); overflow:hidden` (L23) | host: width/margin; `.panel` wrapper: the rest | match (structure: visuals moved to `.panel`, see #14) |
| 14 | Details slide-in | `animation: fi .4s` (opacity 0→1, translateX 1.5rem→0), re-triggered on EVERY game change via node replacement (`d.replaceWith(n)`, L23–L24, L136–L137) | same keyframes on `.panel`; panel lives in `@for (selected of selectedGames(); track selected.id)` → element recreated per game id (declarative equivalent of node replacement, no cloning hacks) | fixed — animation previously ran only on panel creation; regression test added (panel element identity changes on game id change, stable otherwise) |
| 15 | Details content | `.dcover` 13rem 3:4 radius .8 padding 1 fw800 1.4 lh1.1 shadow `0 .6rem 2rem rgba(0,0,0,.6), 0 0 1.6rem rgba(47,123,255,.5)` mb 1.4 (L25–L27); `h3` 2rem mb .7 (L28); `p` 1.2rem lh1.45 `#d0d9ee` mb 1.3 (L29); `dl` grid `auto 1fr` gap `.7rem 1.2rem` 1.15rem (L30); `dt` `--blue2` 600 (L31); `.badge` pill, `.on` `#1f9d55` (L32–L33) | `--color-text-details`, `--color-badge-online`; `DetailsPanelComponent` identical | match (fields Platform/Publisher/Release/Players/Network identical; empty-state panel is our addition for null focus) |
| 16 | Launch overlay backdrop | `rgba(0,0,0,.45)`, `backdrop-filter: blur(1.4rem)`, z 20, fade `opacity .45s` (L53–L54) | `.overlay` identical (fade as `launch-fade .45s both`) | match |
| 17 | Launch clone geometry | JS-measured: final `height = 52vh`, `width = 0.75h`, `top = 14vh`, horizontally centered; `transition: all .65s cubic-bezier(.2,.8,.2,1)`; shadow `0 1rem 4rem rgba(0,0,0,.7), 0 0 4rem rgba(47,123,255,.5)` (L55–L56, L144–L148) | `--launch-clone-top: 14vh`; `--launch-clone-scale: 2.08` (35.1rem target ÷ 16.87rem focused-card box on 16:9); stage `transform-origin: top center`, flex-centered, `drop-shadow`s mirror the reference shadows; `clone-in .65s cubic-bezier(.2,.8,.2,1)` | fixed — clone was viewport-centered with scale 2.05; now top edge pinned at 14vh with the exact 52vh target size. Enter motion is a scale/opacity approximation of the reference rectangle flight (result geometry matches at rest) |
| 18 | Spinner + loading text | `.spin` 3.6rem, border `.35rem rgba(255,255,255,.2)`, top `--blue`, 1s linear; `#loading` `top:78%`, column gap 1.2rem, 1.7rem, fade `opacity .4s .4s`; text `Loading <title>...` (L59–L62, L145) | identical (`launch-spin`, `loading-fade`, `loadingText()`) | match |
| 19 | Power dialog backdrop | `rgba(0,0,0,.6)`, `backdrop-filter: blur(.8rem)`, z 30, instant show (L64–L65) | `.backdrop` identical | match — **decision**: kept a .25s backdrop fade-in (reference appears instantly; fade is subtle, non-conflicting polish) |
| 20 | Power dialog box | `.dlg`: 44rem, padding 3rem, radius 1.2rem, bg `#0d1730`, border `.1rem var(--blue)`, glow `0 0 3rem rgba(47,123,255,.4)`, centered; `h3` 2.2 mb .8; `p` 1.4 `#b9c6e6` mb 2.2; buttons gap 1.4 centered, `font:inherit` 1.4rem, padding `.9rem 2.4rem`, radius .6rem, border `.15rem rgba(255,255,255,.3)`, bg `rgba(255,255,255,.08)`; `.focus`: bg `--blue`, border `--blue2`, glow `0 0 1.4rem --blue`, `scale(1.07)` (L66–L70) | `--color-dialog-bg/-text`; `PowerDialogComponent` identical | fixed — removed a non-reference `transition:.2s` on the buttons (reference switches focus treatment instantly) |
| 21 | Off screen | `#off`: `background:#000`, z 40, grid centered, `color:#667`, `font-size:1.5rem`, text "System is off — press any key to power on"; instant `display:none→grid`, no transition (L71, L90, L159) | `--color-off-bg/-text`; `ScreenOffComponent` identical | match |
| 22 | Toast position/colors | `#toast`: `top:7.5rem; right:4rem`, z 15, bg `--blue`, padding `.7rem 1.4rem`, radius .5rem, 1.2rem, fade `.3s` (L72) | `--z-toast`; `ToastComponent` identical + stacking column (gap .6rem, our extension) + red `--color-accent` for error kind (reference has no error toasts) | match — **decision (z-index)**: reference keeps the toast at z 15, i.e. BEHIND launch (20), modal (30) and off (40); a toast pushed during power/off mode is hidden there too. We mirror that; raising it would deviate from the reference |
| 23 | Toast hide animation | JS sets `opacity:0` → fades out over .3s, node stays in DOM (L163) | toast node is removed from the store after the 1800 ms TTL → disappears instantly (fade-in kept) | **decision** — flagged, not fixed: a fade-out needs an exit-lifecycle change in the store/component (out of CSS-level scope); visually a 0.3 s tail, verify in U10 |
| 24 | Legends (keyboard + gamepad) | footer flex space-between, `padding:1.2rem 4rem 1.8rem`, border-top `.1rem rgba(255,255,255,.12)`, bg `rgba(0,0,0,.35)`, 1.25rem (L43); legend gap 2.4rem, item gap .7 (L44); `.key` 2.2rem box border `.12rem rgba(255,255,255,.6)` (L45); `.btn` 2.2rem circles, A `#6dc04b`, B `#e5453c`(white), X `#3d8bfd`(white), Y `#f2c230`, dpad `#444` (L46–L48); `.conn` dot .9rem `#4cff8a` glow .8, `--blue2` text (L49–L50) | tokens `--color-btn-*`, `--color-dpad`, `--color-conn-dot`; `FooterComponent` identical | match — switch behavior: reference toggles `body.pad`; ours drives `.hidden` classes from `store.controllers()` (equivalent visible result, no global DOM state). KB legend: `←↑↓→ / Enter / Esc / P`; GP legend: `✥ / A / B / Y` — identical to reference markup |
| 25 | Transitions summary | bg .7s; card transform/box-shadow .2s; power .2s; app filter .4s; launch .45s; clone .65s `cubic-bezier(.2,.8,.2,1)`; loading .4s delay .4s; details fi .4s; toast .3s | all equal after fixes #5, #11, #14, #17, #20 | match |
| 26 | Viewport meta | `viewport-fit=cover` (L3) | `src/ui/index.html` | fixed — attribute was missing |
| 27 | Build budget | n/a (config) | `angular.json` initial `maximumWarning` 500 kB → 750 kB, `maximumError` 1 MB unchanged; measured initial bundle 668.94 kB (pre-U08) / 669.35 kB (post-U08), commented in `angular.json` | fixed — the 500 kB warn threshold was never reachable for Angular+zone.js; error check still active |

## Overflow / console-error review (source-level)

- All fixed-position layers (`.bg`, `.shade`, `.overlay`, `.backdrop`, `.off`,
  toast host) use `position: fixed; inset: 0` (or anchored `top/right`) — no
  absolute elements without a containing block.
- `.app.launching` applies `filter`, which creates a containing block — all
  overlays are siblings of `.app` (rendered by the `@switch` in
  `AppComponent`), never descendants, so their `fixed` positioning is
  unaffected.
- `overflow: hidden` only on `.main`, `.lanes`, `.row`, `.card`, `.dcover`,
  `.details`/`.panel` — same clipping surfaces as the reference; scrolling of
  the focused card uses `scrollIntoView` on the overflow-hidden lanes
  container, exactly like the reference.
- Null-guards: `focusedGame()`/details/background resolve to `null` on empty
  catalogs and render the empty state; template accesses use the store signals
  only. jsdom boot/interaction specs exercise empty catalog, launching, power
  and off paths without errors.
- Global `* { margin: 0 }` now matches the reference reset, removing all UA
  margin drift (h2/h3/p/dl) at both 1920×1080 and 1280×720 (rem scale keeps
  every surface proportional; grid `auto 1fr auto` + `min-height: 0` prevents
  vertical overflow).

## Not verifiable without a real browser (for U10 manual smoke)

1. Actual rendering/performance of the blur stack (2.2rem bg blur +
   backdrop-filter) on the target GPU — jsdom ignores filters.
2. Pixel-level crossfade/animation smoothness and the clone flight feel
   (our enter animation is a scale/opacity approximation of the reference's
   rectangle transition; rest geometry matches).
3. Real font fallback chain (Segoe UI → system-ui → Roboto → Arial) on Arch.
4. `scrollIntoView({block:'center'})` centering inside the overflow-hidden
   lanes at 1280×720 with 4+ lanes.
5. Locale clock behavior: ours is fixed 24h `HH:MM`; the reference's output
   depends on the system locale.
6. Toast exit: our toast disappears instantly at TTL (reference fades over
   .3s) — confirm acceptable during manual smoke (#23).
