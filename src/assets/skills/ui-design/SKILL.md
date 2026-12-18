---
name: ui-design
description: This skill should be used when the user asks to "design a component", "pick colors", "improve typography", "fix spacing", or discusses visual design and CSS.
user-invocable: false
allowed-tools: Read, Grep, Glob
activation:
  file-patterns:
    - "**/*.tsx"
    - "**/*.jsx"
    - "**/*.css"
    - "**/*.scss"
    - "**/tailwind.config.*"
  exclude:
    - "node_modules/**"
    - "**/*.test.*"
    - "**/*.spec.*"
---

# UI Design Patterns

Reference for intentional visual design. Sources in `references/sources.md`.

## Iron Law

> **AESTHETICS MUST HAVE INTENT** [4][11]
>
> Every visual choice must be justified. Default styles, copied gradients, and
> "looks modern" are not justifications. If you cannot explain why a specific
> font, color, or animation exists, it's design debt. Good design is invisible
> because it serves purpose — it satisfies mental models, not trends.

## 1. Typography

Pick faces for the product, not its category. Tools: a system stack or one workhorse UI face. Marketing pages: Inter, Fraunces, DM Sans, Space Grotesk or Geist need a stated reason. Monospace is for code and data only. Self-host fonts; load only the weights in use.

Use a mathematical type scale: 1.125–1.2 in fixed `rem` steps for tools, 1.25 or more for marketing. Line length: 45–75 characters for body text; `line-height: 1.7` for prose, `1.2` for headings.

Heading levels must differ in weight, tracking, and size — not size alone. See `references/patterns.md` for scale values, font pairs, and heading styles.

## 2. Color System

Three-layer tokens: primitive (`--blue-600: #2563eb`) → semantic (`--color-primary: var(--blue-600)`) → component (`--button-primary-bg: var(--color-primary)`).

Dark mode: swap semantic tokens only — never invert or filter. Elevation in dark mode is expressed via lightness, not shadows.

Contrast: 4.5:1 for normal text, 3:1 for large text and UI components. On a colored surface, tint secondary text from that hue, not gray. The accent marks the primary action, selection and state only.

See `references/patterns.md` for dark surface hierarchy and accessible contrast examples.

## 3. Spacing

4px/8px base grid. All padding/margin values must come from the scale: `--space-1` (4px) through `--space-24` (96px). `padding: 18px 22px` is a violation: a magic number, off-grid.

Gestalt proximity: larger gaps between sections, smaller gaps within. Build visual hierarchy with whitespace and spacing, not lines or boxes.

See `references/patterns.md` for full scale and component spacing hierarchy.

## 4. Motion

Animation must communicate state, not decorate. Every interaction needs tactile feedback.

Define a timing system (`--duration-fast: 100ms`, `--duration-normal: 200ms`, `--duration-slow: 300ms`). Never animate `all` — specify properties. Transitions over 500ms feel sluggish for UI. Animate `transform` and `opacity`, not `width`, `height` or `top`. Exits run faster than entries; no bounce in tools.

Required: `@media (prefers-reduced-motion: reduce)` — WCAG 2.2 and vestibular accessibility. It removes movement, not feedback.

## 5. States and Behavior

Every interactive component has hover, focus, active, disabled, loading, empty and error states. Load with a skeleton in place, not a centered spinner. An empty state says why it is empty and gives the next action. Menus and popovers use `<dialog>`, the popover API, a portal or `position: fixed`, so an `overflow` parent can not clip them. Prefer inline UI to a modal.

## 6. Component Hierarchy

Atomic Design: atoms → molecules → organisms. Components reference tokens; organisms compose molecules. Radius and shadow signal interactivity, not decoration:

| Element | Radius | Shadow |
|---------|--------|--------|
| Badge/tag | 4px (`--radius-sm`) | none |
| Button/input | 6px (`--radius-md`) | none |
| Card (static) | 8px (`--radius-lg`) | `shadow-sm` |
| Dropdown | 8px | `shadow-lg` |
| Modal | 12px (`--radius-xl`) | `shadow-xl` |

## AI Slop Detection

| Pattern | Problem |
|---------|---------|
| Purple-to-pink gradient; gradient text | No brand justification; copied template |
| Cream ground, italic serif display, terracotta accent | The model's own default; choose from the subject |
| Near-black with one neon accent and glow shadows | A second model default |
| Everything centered | No reading flow; violates hierarchy |
| `rounded-xl` everywhere | Radius must vary by component scale |
| Shadows on everything | Elevation loses meaning when ubiquitous |
| `animate-pulse` on buttons | Hick's Law: noise slows decisions |
| Glassmorphism everywhere | Trend, not purpose |
| Nested cards; identical icon-card grids | Framework default, not structure |
| Eyebrow or icon tile over each heading; 01/02/03 labels | Template noise |
| Color bar on one side of a rounded card | Use a full border or a tint |

## Extended References

- `references/sources.md` — Full bibliography (31 sources)
- `references/patterns.md` — Extended correct patterns with citations
- `references/violations.md` — Extended violation examples with citations
- `references/detection.md` — Grep patterns for finding issues
