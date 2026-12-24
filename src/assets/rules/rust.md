---
paths: ["**/*.rs"]
---
# Rust

**Make illegal states unrepresentable — encode invariants in types.**

- Prefer borrowing over cloning — measure before you allocate
- Limit indirection depth — no pointer-to-pointer, Box<Box<T>>, or triple-nested references
- `?` operator for error propagation — no `.unwrap()` outside tests
- Small, focused traits — one capability per trait
- `#[must_use]` on functions with important return values
- debug_assert! for invariants in hot paths — assert! at module boundaries
- Quiet form: `cargo build -q`, `cargo test -q`; re-run only a failing test verbosely
