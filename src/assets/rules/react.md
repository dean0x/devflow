---
paths: ["**/*.tsx", "**/*.jsx"]
---
# React

**Composition over prop drilling — lift state only as high as needed.**

- Top-level hooks, except `use()` in loops or branches
- Complete useEffect dependency arrays + cleanup functions
- No effect for derived values or user events: compute in render, act in handlers
- Load data via the project's loader or query library; an effect fetch sets an `ignore` flag
- Use the APIs of the project's `react` version (package.json): 19+ `ref` as a prop and form Actions; 19.2+ `useEffectEvent`
- Inline `'use server'` functions and all `'use server'` file exports are public endpoints. Parse input and check authorization in each.
- Key props on list items — never use array index as key
- Memoize expensive computations, not everything
- `data-testid` on interactive elements, scope containers, list rows and dynamic text: static kebab-case `feature-component-element`, unique in scope, never display text or a generated, random, hashed or index value; interpolate only an opaque record ID (`order-row-${order.id}`), never an email, name, username or other personal data; forward it to the DOM element, never spread an external data object onto it; keep it in production builds, never behind a NODE_ENV check
- Tests query by role, label or text first (getByRole('button', { name: 'Save' })); use getByTestId only when no such query finds the element
