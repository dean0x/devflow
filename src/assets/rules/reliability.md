---
paths: []
---
# Reliability

**Every loop, retry, and resource has an explicit bound.**

- All loops and retries must have a fixed upper bound — no unbounded while(true) or infinite pagination
- Assert the preconditions and invariants that types do not enforce, in production code — not just tests; always at a trust boundary or fail-closed path
- Restrict metaprogramming to simple constructs — no reflection-heavy magic, multi-level macros, or recursive generics
