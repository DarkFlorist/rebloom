# AGENTS.md

Guidance for coding agents working in this repository. Read this before changing anything.

## What this is

A minimal, dependency-light browser app for renewing Ethereum names on mainnet: `.eth` names (paid, via the ENS ETH Registrar Controller), `.eth` subnames (free expiry extension via Dark Florist's OpenRenewalManager), and `.gwei` names (paid, via the GNS NameNFT). Static page, no backend, no build-time magic.

## Commands (Bun for everything)

- `bun install` — devDependencies only
- `bun run vendor` — regenerate `app/vendor/` (gitignored) from the pinned `@noble/hashes` package
- `bun run build` — compile `app/src/*.ts` → `app/dist/*.js` (gitignored) as unbundled ESM with external sourcemaps
- `bun run typecheck` — no-emit typecheck of app sources + tests
- `bun test` — hermetic unit tests (mock providers, no network)
- `bun run serve` — static file server rooted at `app/`
- Fresh-clone setup: `bun install && bun run vendor && bun run build`, then `bun run serve`
- All four of vendor/build/typecheck/test must be green before committing.

## Layout

- `app/` — the self-contained distributable folder: `index.html`, `style.css`, `src/*.ts` (committed), plus generated `dist/` and `vendor/` (gitignored). After setup, `app/` can be copied to any static host as-is.
- `test/` — `bun test` suites; import from `../app/src/`.
- `research/` — live-verified contract facts (addresses, ABIs, semantics). Treat as the spec; cite it in provenance comments.
- `serve.ts`, `vendor.mts`, `tsconfig.json`, `tsconfig.test.json` — repo root tooling.

## Principles (in priority order)

1. **Auditability over everything.** Small, readable, boring code. Plain functions and types — no classes, no frameworks, no abstractions beyond current need. Favor readability over expandability. Do not overengineer; do not add features nobody asked for.
2. **Dependency minimization.** Zero runtime npm dependencies. The only third-party code shipped to the browser is three vendored files from `@noble/hashes` (keccak). New dependencies require strong justification; any cryptography must come from Paul Miller's libraries (`@noble/*`, `micro-eth-signer`). Never viem, ethers, or any kitchen-sink Ethereum library. micro-eth-signer is used as a *devDependency only*, to cross-validate the hand-rolled ABI encoder byte-for-byte in tests.
3. **No external-service dependencies.** The app must remain fully usable if Etherscan or any other third-party service is offline or censored. All chain access goes through the user's injected wallet (EIP-1193), Ethereum mainnet only. Block-explorer links are optional conveniences, never load-bearing; transaction tracking is done in-page via `eth_getTransactionReceipt`.
4. **Hermetic, distrustful testing.** No network in tests. Pin every fact that money depends on: function selectors against research-verified constants, EIP-55 checksums of all addresses, namehash roots (`eth`, `gwei`), the GNS fee table, and tx shapes (to/data/value) via mock providers.

## Hard rules (do not regress)

- DOM writes via `textContent`/DOM nodes only — never `innerHTML`.
- `bigint` for all wei/seconds/tokenIds; never coerce through `Number()`.
- ENS controller calls take the bare label (`vitalik`), never `vitalik.eth`.
- Names are ASCII-restricted (`[a-z0-9-]`, lowercased, no leading/trailing hyphens). No UTS-46 normalization, deliberately: renewing a wrongly-normalized name burns ETH. Non-ASCII names are rejected with a clear error.
- The free OpenRenewalManager path is for `.eth` **subnames** only. Never offer it for top-level `.eth` names — it cannot extend the actual registration (see the long comment above `availableMethods` in `app/src/renewal.ts`).
- No page reloads. Wallet events (`accountsChanged`/`chainChanged`) are hints to re-read wallet state; `renderWallet()` re-derives all downstream UI state in place, and the `quoteSeq` guard drops stale in-flight responses.
- Never trust a stale price quote: `sendRenewal` re-quotes `rentPrice` at send time and adds a small documented buffer (the controller refunds all excess).
- In Multicall3 batches, every sub-call carries the exact fee — a fired refund branch inside Multicall3 would strand ETH.
- Generated artifacts (`app/dist/`, `app/vendor/`, `node_modules/`) are gitignored. Never commit them.

## Style

- **One logical line = one physical line.** Never wrap for line length — not comments, not imports, not function signatures, not strings. Newlines exist only to separate semantic items (one object field per line, one bullet per line).
- Explicit `.js` extensions on all relative imports — the page is unbundled browser ESM and must stay that way. No bundler; `tsc` output is served directly, with external sourcemaps (never inline).
- Provenance comment (source URL or research-file section) on every contract address/constant.
- Keep this file current when commands, layout, or rules change. Do not add other documentation files without being asked.

## Workflow

- Use Bun for all dependency management, script running, and testing.
- Use plain `git` (never `git -C` — it requires an operator permission prompt). Some subcommands are permission-restricted; don't rely on `git log`/`git config`. If commit identity is blocked, use `GIT_AUTHOR_*`/`GIT_COMMITTER_*` environment variables.
- Commit with concise, conventional messages when work is verified green.
