---
name: react
description: This skill should be used when the user works with React components (.tsx/.jsx), asks about "hooks", "state management", "memo optimization", or discusses component composition.
user-invocable: false
allowed-tools: Read, Grep, Glob
activation:
  file-patterns:
    - "**/*.tsx"
    - "**/*.jsx"
  exclude:
    - "node_modules/**"
    - "**/*.test.*"
    - "**/*.spec.*"
---

# React Patterns

Sources in `references/sources.md`.

## Iron Law

> **COMPOSITION OVER PROPS** [2][4][12]
>
> Use children and compound components, not prop drilling. If a component has >5 props,
> it's doing too much. Split it. If you're passing data through 3+ levels, use context
> or composition. Props are for configuration, not data plumbing.
> "Before You memo(), try solving it with composition." — Dan Abramov [4]

## Component Structure

- Order a functional component: hooks → derived state → handlers → return.
- Share structure through compound components and `children` (`Card` with `Card.Header`), not props.
- Use context for shared state across distant components, at the level that needs it. Split state and dispatch into two contexts. Its hook throws outside the provider: `if (!ctx) throw new Error('useAuth must be used within AuthProvider')`.
- Use stable unique IDs as list keys, not the index.
- Put error boundaries around risky components, and handle loading and error states.
- Accessibility: `aria-*`, `role`, labels on form inputs.
- Flag a missing `data-testid` on an interactive element, scope container, list row or dynamic text, and one that is generated, random, hashed, index-based or holds display text or personal data.
- A Server Action is a public endpoint: parse its input and check authorization inside it.

## Version Gate

Read `react` in the nearest `package.json`; the lockfile has the exact version. Suggest an API only when that version has it. Never flag a correct older form (`forwardRef`, `onSubmit`, `<Ctx.Provider>`).

- React 19+: `ref` as a prop; `<Ctx value>`; `use()`; `<form action>` with `useActionState`, `useFormStatus`, `useOptimistic`; `<title>` and `<meta>` in components.
- React 19.2+: `useEffectEvent` for non-reactive reads in an effect, never a dep; `<Activity>` hides UI and keeps its state.

## Hooks

Call hooks at the top level. Only `use()` may run in loops or branches but not in `try/catch`.
Effects synchronize with external systems only. No effect for derived values (compute in render), user actions (handler), state reset (`key`) or external stores (`useSyncExternalStore`).
Every effect that subscribes must return a cleanup function. Deps must be complete — never omit to suppress warnings.

## Performance

Optimize in this order. If the project uses the React Compiler (`babel-plugin-react-compiler` or `reactCompiler: true`), skip items 3 and 4:

1. Composition first — "before you memo(), try passing children down"
2. Create objects inside the effect; pass primitives as `useEffect` deps
3. `useMemo` only for a slow computation; `useCallback` for handlers to memoized children
4. `React.memo` only when parent has stable, memoized callbacks
5. Virtualize long lists; lazy-load heavy components

- Compute derived values during render, not with `useState` + `useEffect`.
- Load data via the project's loader or query library; an effect fetch sets an `ignore` flag. Start independent fetches in parallel (`Promise.all`).
- Use a `Set` or `Map` from `useMemo` for O(1) lookups, not `Array.find`/`includes` in render loops.
- Use direct named imports (tree-shakable), not barrel imports.
- Give images explicit dimensions and aspect-ratio; lazy-load only below the fold, never the first-viewport image.

## State Architecture

| Pattern | When to Use |
|---------|-------------|
| `useState` | Simple, independent values |
| `useReducer` | Complex state with multiple transitions |
| Context | Shared state across distant components |
| Server Components | Server-only data; zero bundle impact |

## Extended References

`references/sources.md` · `references/patterns.md` · `references/violations.md` · `references/hooks.md` (effects) · `references/forms.md` (Server Actions) · `references/error-handling.md` (boundaries, Suspense)
