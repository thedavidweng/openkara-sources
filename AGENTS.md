# openkara-sources

- Run `mise run gate` before every push (`hk.pkl` enforces this on `pre-push`).
- Keep this single root `AGENTS.md`; never add `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.windsurfrules`, or `.clinerules`.
- Standards baseline: `thedavidweng/home` (`docs/standards.md`).
- Signed OpenKara streaming source packages (`packages/netease`, `packages/*-quickjs`, `registry.json`, `scripts/`). Requires Node 24 (`>=24 <25`).
- Checks: `OPENKARA_SKIP_NETWORK_TESTS=1 npm test` (or `npm test` with network), `node scripts/verify-registry.mjs`, `node scripts/build-package.mjs`.
- Skills (reference only; install project-level via `npx skills add <pkg> -a codex`): `mattpocock/skills` (engineering/review), `emilkowalski/skills` (design/UI/motion), `thedavidweng/skills` (maintenance).
