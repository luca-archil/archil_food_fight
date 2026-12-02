# SF Food Fights — "Arena" design system (MASTER, v2)

Synthesized 2026-12-01 with `ui-ux-pro-max` to match the 3D fight. Supersedes the brutalist poster system in
`design-system/sf-food-fights/MASTER.md` (kept for history).

## Sources (skill searches)
- `--design-system "sports broadcast entertainment dark cinematic live event"` → Hero-centric pattern, stagger-list motion
  (300–450 ms, back.out), large type, red + championship-gold palette. Its light "Vibrant & Block-based" style was
  rejected: the fight is a dark arena.
- `--domain style "dark cinematic premium OLED"` → **Dark Mode (OLED)**: deep black, minimal glow, high-contrast text,
  visible focus, neon accents used sparingly.
- `--domain typography "sports broadcast condensed modern sleek"` → **Barlow Condensed / Barlow** (Sports/Fitness), also
  used on the 3D trunks textures, so the site and scene share one voice.

## Tokens (web/app/globals.css)
| Token | Value | Use |
|---|---|---|
| `--bg` | `#07070A` | page (OLED black) |
| `--surface` / `--surface-2` | `#101016` / `#17171F` | cards, panels |
| `--glass` | `rgba(14,14,19,.72)` + `blur(14px)` | panels over the 3D scene only |
| `--line` / `--line-strong` | white 8% / 16% | hairline borders |
| `--text` / `--muted` | `#F4F2EE` / `#A1A1AA` | text (muted ≥ 7:1 on bg) |
| `--red` / `--red-text` | `#EF4444` / `#F87171` | red corner (side A) |
| `--blue` / `--blue-text` | `#3B82F6` / `#60A5FA` | blue corner (side B) |
| `--gold` | `#EAB308` | winner, ref, live state, primary CTA |
Radius 14px (cards) / 999px (pills). Glow only on corner accents and the winner (`0 0 24px` at ≤35% alpha).

## Rules
- Display type: Barlow Condensed 700/800 uppercase for names, round titles, numbers (`tabular-nums`). Text: Barlow 16px/1.55.
- One primary CTA per view (gold). Secondary = hairline ghost buttons. Touch targets ≥ 44px; focus ring 2px gold.
- Motion: entrances 300–450 ms ease-out/back.out, stagger ≤ 60 ms; exits faster; `prefers-reduced-motion` → final state.
- Color never carries meaning alone: sides also labelled "Red corner / Blue corner" and by name.
- Archil stays a quiet layer ("Behind the fight" tab, small mono stats), never the headline.
