---
paths: ["**/*.tsx", "**/*.jsx", "**/*.css", "**/*.scss"]
---
# UI Design

**Every aesthetic choice must have intent — no decoration without purpose.**

- Design tokens over magic numbers — spacing, color, typography from system
- 4.5:1 minimum contrast ratio for text (WCAG AA)
- 4px grid for spacing consistency
- Mobile-first responsive: start small, enhance upward
- Keep the current look, copy and behavior unless the request asks for a redesign
- Name the surface first: a tool stays familiar, dense and quiet; a marketing page may be bold
- Build every state: hover, focus, active, disabled, loading, empty, error
- Refuse gradient text, nested cards, a side stripe on a rounded box, an eyebrow label or icon tile over each heading, glow shadows
- Buttons name the action; errors say how to recover, with no internal detail; empty states give the next step
- Content is visible at rest: no entrance animation that starts at `opacity: 0` and waits for a script
- With a browser tool, view the change at desktop and 390px with long real text before you finish
