# Product

## Register

product

## Users

Developers who follow a personal set of open-source repos. They open gh.pin periodically (not all day) to check in on their wall: which repos grew, what shipped, what the README says now. They arrive with a quick question ("anything new?") and leave once it is answered. Some add a repo mid-browsing by pasting a URL.

## Product Purpose

gh.pin is a personal wall for the GitHub repos you actually care about. Pins, snapshots, and an optional token live entirely in the browser (IndexedDB), no backend, no auth. Snapshots track stars, releases, and activity over time so growth becomes visible. Success: opening the wall answers "what changed?" in seconds, and curating the wall (pin, reorder, sort, read) feels satisfying enough that people keep it.

## Brand Personality

Playful, tactile, collectible. A pinboard of things you chose, not a monitoring console. Interactions (pinning, dragging, reordering) should feel physical and rewarding. Voice is short, friendly, and lightly witty; never corporate. Data stays honest: playfulness lives in material and motion, not in distorting numbers.

## Anti-references

- Generic SaaS dashboards: KPI tiles, hero metrics, gradient accents, identical icon-card grids.
- A GitHub clone: Primer look-alike chrome, GitHub's own layout and palette.
- Monitoring/observability consoles: alert colors, dense status walls, anxiety-inducing red/green everywhere.

## Design Principles

1. **Your wall, your objects.** Pins are collected things with physical presence; curation should feel like arranging, not configuring.
2. **Answer "what changed?" first.** Deltas and recency outrank absolute totals.
3. **Delight in the hands, honesty in the data.** Motion and material can play; numbers and charts stay plain and accurate.
4. **Private and local, quietly.** No accounts, no nagging; ask for a token only when it actually helps.
5. **Zero-friction capture.** Paste anywhere to pin; nothing stands between a URL and the wall.

## Accessibility & Inclusion

WCAG 2.2 AA: 4.5:1 text contrast, visible focus, full keyboard operation including reordering, labeled controls. `prefers-reduced-motion` respected for all drag, flip, and entrance motion. Status and trends never conveyed by color alone (color-blind safe).
