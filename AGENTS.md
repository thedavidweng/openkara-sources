# openkara-sources

- Run `mise run gate` before every push (`hk.pkl` enforces this on `pre-push`).
- Keep this single root `AGENTS.md`; never add `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.windsurfrules`, or `.clinerules`.
- Standards baseline: `thedavidweng/home` (`docs/standards.md`).
- `kit/` is what every source is written with, here and in `thedavidweng/openkara-source-template`. Code that two sources need goes there. Its types, `kit/index.d.ts`, document the source protocol for authors.
- `packages/<source>/` holds a manifest, `src/` and `test/`. `package_id` is the identity of an installed source; never change it.
- Any change to what a package builds to needs a new `version` in its `manifest.json` and `npm run registry`. A change to `kit/index.mjs` or to the pinned esbuild and fflate reaches every package. A changed kit needs a new version in `kit/package.json` too.
- Merging to `main` releases every new version. A new origin or capability makes OpenKara ask listeners before it updates.
- Skills (reference only; install project-level via `npx skills add <pkg> -a codex`): `mattpocock/skills` (engineering/review), `emilkowalski/skills` (design/UI/motion), `thedavidweng/skills` (maintenance).
