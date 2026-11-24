# Field Ledger theme (design direction A)

The look for Command web, the Android field app and the iOS field app. Mockups:
https://claude.ai/artifact/VVjBxnG66KQq5PNPZ7bHug (row A). Printed-form clarity: ruled lines, square
corners, monospace data, one orange accent. Light and dark, following the system setting, with a
manual override where the platform allows.

## Colour tokens

Every text pair meets WCAG AA (4.5:1) on its intended ground.

| Token | Light | Dark | Use |
|---|---|---|---|
| `ground` | `#F7F6F1` | `#141617` | page background |
| `surface` | `#FFFFFF` | `#1D2023` | cards, panels, inputs |
| `surface-2` | `#EDEBE3` | `#25292D` | map ground, selected row, insets |
| `ink` | `#17191B` | `#ECEAE3` | body text, strong rules (2 px header rule, 1 px card borders) |
| `muted` | `#4B5157` | `#A9AEB4` | secondary text, mono labels |
| `rule` | `#D6D3C8` | `#3A3E42` | hairlines between rows |
| `accent` | `#B3410E` | `#F08A4B` | primary action background, active tab marker |
| `on-accent` | `#FFFFFF` | `#141617` | text on accent |
| `ondevice` | `#1F6B3A` | `#6FCF97` | on-device route, "open", success |
| `cloud` | `#1E4E8C` | `#8AB4F8` | cloud route, links |
| `danger` | `#A3261B` | `#FF8A80` | blocked, conflicts, uplink cut |
| `on-strong` | `#FFFFFF` | `#141617` | text on a filled ondevice/cloud/danger cell |
| `highlight` | `#F3E3C9` | `#4A3720` | redaction marks, caution line (text stays `ink`) |

## Type

- Web: IBM Plex Sans (body, headings) and IBM Plex Mono (ids, times, labels, status cells),
  bundled with the app (no font CDN: the staging post may be offline).
- Android and iOS: the system sans (Roboto / SF Pro) and the system monospace. The ledger feel
  comes from the rules, labels and colour, not the typeface.
- Labels: monospace, UPPER CASE, 11–12 px (web) / 12 sp, `muted`. Never the only carrier of meaning.
- Body 16 px / 16 sp minimum on phones; headings bold, not large: 20–22.

## Shapes and components

- Corners: square (0) everywhere. No shadows, no gradients.
- Header: title in bold caps on the left, a 2 px `ink` rule under the header.
- Status strip: adjacent cells in one 1 px `ink` box, separated by 1 px `ink` rules, mono text
  ("MESH 2 peers", "UPLINK CUT"). A cell that needs attention is filled (`danger`, or `ondevice`
  for a ready model) with `on-strong` text.
- Cards: `surface`, 1 px `ink` border; a card header row in mono caps separated by a 1 px `ink` rule;
  action buttons as an equal-width row joined to the card's bottom edge by a 1 px `ink` rule.
- Lists: rows separated by `rule` hairlines; the selected row gets `surface` and a 4 px `accent`
  bar on its left edge (inset).
- Badges: 1 px border in the badge colour with text in that colour, mono caps (ON-DEVICE, CLOUD,
  CONFIRMED, CONFLICT). A filled badge only for something wrong (AUTHOR KEY CONFLICT).
- Buttons: primary = `accent` fill + `on-accent` text + 1 px `ink` border; secondary = `surface` +
  `ink` text + 1 px `ink` border; at least 44 px (web) / 48 dp tall.
- Tabs: text tabs; the active one bold with a 3 px `accent` underline (web) or top bar (phone bottom bar).
- Map markers: blocked = a diamond in `danger`, open = a circle in `ondevice`, untagged = a hollow
  circle; label chips in `surface` with a 1 px `ink` border. Shape as well as colour.
- Focus: a 2 px `cloud` outline offset 2 px.
