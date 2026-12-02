# SF Food Fights — design system (MASTER)

Synthesized 2026-12-01 with the `ui-ux-pro-max` skill (`.claude/skills/ui-ux-pro-max`). Page-specific overrides go in
`pages/<page>.md`. Raw skill output isn't persisted because it was adapted (see "Sources").

## Concept
A boxing fight poster for food. Two restaurants are fighters in red and blue corners; validated claims are punches;
criteria are rounds; the judge's card is the decision. Fun first; Archil is a quiet "show me the disk" layer.

## Style — Brutalism, fight-poster flavour
- 3px ink borders, 0 radius, hard offset shadows (`6px 6px 0 var(--ink)`), big condensed type, visible grid.
- No soft blurs, no gradients on UI chrome (gradients only inside illustrations: foil, spotlight).
- Icons: inline SVG only, never emoji (skill checklist).

## Colour tokens
| Token | Light | Dark | Use |
|---|---|---|---|
| `--paper` | `#FFF7ED` | `#16110E` | page ground (poster paper / arena night) |
| `--ink` | `#14110F` | `#FFF7ED` | text, borders, shadows |
| `--red` | `#DC2626` | `#EF4444` | Side A corner (skill: "appetizing red", restaurant palette) |
| `--blue` | `#2563EB` | `#3B82F6` | Side B corner (skill: "trust blue", food-delivery palette) |
| `--gold` | `#A16207` | `#EAB308` | belt / winner / verified accent (skill: warm gold) |
| `--ring` | `#1C1A1F` | `#0E0C0F` | ring scene ground (same in both themes) |
| `--mat` | `#E9E2D4` | `#2A2622` | ring canvas |
Text contrast ≥ 4.5:1 on every pairing used for text (skill priority 1). White text on red/blue only at ≥ 18px bold.

## Type
- Display: **Barlow Condensed** 700/800, uppercase allowed only for poster names and round cards.
- Text: **Barlow** 400/500/600, 16–17px body, nothing under 13px.
- Skill pairing "Sports/Fitness" (typography domain). Rejected: Russo One/Chakra Petch (esports), Playfair/Karla
  (too refined for a fight).

## Motion (skill: gsap + ux domains)
- GSAP timeline per punch: wind-up 120ms power2.in → lunge 140ms expo.out → impact burst back.out(1.6) 180ms →
  recoil 100ms → settle 350ms power2.out. Bubble pops back.out(1.4) 250ms. Receipts fade/stagger ≤ 0.04s.
- Max 1–2 animated elements per view (fighters + bubble). Exits faster than entrances.
- `prefers-reduced-motion`: no lunges/shakes; content swaps instantly; autoplay off.

## Layout
- Desktop: title band → ring scene full width (picture, ~45% of first screen) → receipt + tally beside each other.
- Phone (375px): title → ring (≥ 280px) → receipt; controls in a sticky bottom bar with safe-area padding; 44px targets.
- Breakpoints checked: 375 / 768 / 1024 / 1440 (skill checklist).

## Content rules
- Every punch is a validated claim; tapping it shows the receipt (quote + source). Never invent claims or scores;
  anything not produced by an agent is labelled "sample".
- Jabs are playful about food/place, never about people.

## Sources (skill queries)
- `--design-system "entertainment game playful bold sports"` → Brutalism; palette rejected (neon esports).
- `--design-system "food restaurant vintage poster bold"` (retry) → Brutalism + appetizing red/gold.
- `--domain color "food restaurant warm appetizing"` → red/gold, orange/trust-blue palettes.
- `--domain typography "poster condensed bold sports"` → Barlow Condensed + Barlow.
- `--domain gsap "timeline stagger"` (retry after a 0-result query) → stagger presets; `--domain ux "reduced motion"`.
