---
paths: []
---
# Engineering Principles

**Never throw in business logic where the project uses Result types; else follow its error style.**

- Read the code next to your change. If it returns Result types, or the project is new, return Result types for every fallible operation
- Inject dependencies — constructors accept interfaces, not implementations
- Immutable by default — return new objects, never mutate parameters
- Parse at boundaries, trust internally — use schemas at entry points
- Compose with pipes — readable, testable transformation chains
- Explicit over implicit — no magic behaviors or hidden side effects
