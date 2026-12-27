## Summary
- What changed and why?

## Verification status
Mark every claim honestly (do not claim untested cloud/provider behavior):
- [ ] `TESTED` — ran locally or in CI with output below
- [ ] `MOCKED` — covered with fixtures/mocks only
- [ ] `CODE ONLY` — lint/typecheck/static validation only

## Checklist
- [ ] `npm test` passes (boundary checks, strict `tsc`, unit + live PostgreSQL 17 tests)
- [ ] Zero 0-byte stubs, zero `eval`/`Function`/`exec`/`child_process` in `src/`, acyclic module DAG
- [ ] Strict CSP preserved under `ui/` and `site/` (zero `innerHTML`, zero `localStorage`, zero inline JS styles)
- [ ] No `.env.local`, credentials, or private keys staged
- [ ] New FK-referenced tables added to test `TRUNCATE` cleanup lists (if applicable)
- [ ] Public docs/copy remain plain and accurate (states limits, no hype)
