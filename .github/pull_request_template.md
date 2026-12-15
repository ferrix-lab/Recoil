## What this changes

<!-- One or two sentences. Link the issue if there is one. -->

## Why

<!-- What problem does this solve for a user? -->

## Checklist

- [ ] `cargo fmt --check`, `cargo clippy --bin recoil -- -D warnings` and `cargo test --bin recoil` pass
- [ ] `npm run build` passes
- [ ] I have not added any telemetry that sends process names, command lines, paths, ports, or error messages

### If this touches the kill path (`src-tauri/src/safety.rs`)

- [ ] Every kill route still passes through `protection_reason()`
- [ ] Process names are resolved from the OS at kill time, not taken from the frontend
- [ ] `SIGTERM` is still the default; force kill remains a deliberate, separate action
- [ ] New behaviour has a test
