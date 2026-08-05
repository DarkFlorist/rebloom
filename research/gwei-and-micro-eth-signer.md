# Research: gwei.domains (GNS) renewals + micro-eth-signer ABI-only browser usage

Date: 2026-08-04. Research only — no application code.

---

## Part 1 — gwei.domains / Gwei Name Service (GNS)

### 1.1 What it is

**GNS is a standalone, ENS-style (but NOT ENS-integrated) naming system on Ethereum mainnet.** It is an
ownerless fork of `z0r0z/wei-names` (`@bb47188`) that renamed the TLD `.wei` → `.gwei` and removed all
admin powers. It is **not** an ENS-integrated TLD and **not** an ENS subname system: names are ERC-721
NFTs in its own `NameNFT` contract, which combines registry + registrar + resolver in one file.
Token ID = `uint256(namehash)` using the EIP-137 algorithm rooted at its own `GWEI_NODE`.

- Homepage: https://gwei.domains/ ("ownerless fork of wei-names · see the contract diff →")
- Contract diff (annotated, line-by-line vs wei-names): https://diff.gwei.domains
- GitHub: https://github.com/lucadonnoh/gwei-names (researched at commit `0a59cf96`)
- Contracts: `src/NameNFT.sol` (core), `src/SubdomainRegistrar.sol`, `src/HumanRegistrar.sol`, `src/GnsUniversalResolver.sol`
- Official JS SDK: `@donnoh/gns-utils` (`sdk/` in repo) — zero runtime deps, hand-rolled ABI encoding
- Official dapp: `dapp/gweiNS.html` — single self-contained HTML file using ethers 6.15.0 UMD via cdnjs

### 1.2 Deployed contracts (Ethereum mainnet; identical addresses on Sepolia)

| Contract | Address | Sources |
|---|---|---|
| **NameNFT (renewals go here)** | `0x9D51D507BC7264d4fE8Ad1cf7Fe191933A0a81d6` | [README table](https://github.com/lucadonnoh/gwei-names#readme), gwei.domains footer, [sdk/src/constants.ts `GNS_CONTRACT`](https://github.com/lucadonnoh/gwei-names/blob/master/sdk/src/constants.ts), **independent third source:** [DefiLlama fees adapter](https://github.com/DefiLlama/dimension-adapters/blob/master/fees/gwei-domains.ts) uses the same address |
| SubdomainRegistrar | `0xc1D5245bfd98dDB7E73B33209B346b4FC0E03f3c` | README table, homepage footer, dapp config (`dapp/gweiNS.html` line ~1277) |
| GnsUniversalResolver | `0xD658131FFB6D732335d37f199374289F1b31564F` | README table only |
| HumanRegistrar | `0xA4283D56f523d05bBd46e483f7861d6D10Cb330A` | homepage footer only — **flag: single source** |

- Mainnet deploy block: `25403689` (dapp network config, `dapp/gweiNS.html` line ~1276).
- **Verification caveat:** Etherscan pages were not fetched (bot-blocked/no API key). NameNFT is confirmed
  by 3 independent sources (repo README, homepage, DefiLlama); SubdomainRegistrar by 3; the others by 1–2.
- `GWEI_NODE = 0xcca9c7f2dbe2808af0de2982fc84314bfa68a82a6a60ad5cd757f91a233d7d7f` (= `namehash('gwei')`).
  Consistent across `src/NameNFT.sol`, diff site, README, SDK constants, and the dapp (which sanity-checks it
  against `ethers.namehash('gwei')` at runtime; there is also a `test_GWEI_NODE_Correctness` test in the repo).
  **Flag:** not independently recomputed here (no keccak tooling in this environment).

### 1.3 Renewal — exact mechanics

Contract: **NameNFT** `0x9D51D507BC7264d4fE8Ad1cf7Fe191933A0a81d6` (`src/NameNFT.sol`, lines ~284–305).

```solidity
function renew(uint256 tokenId) public payable nonReentrant {
    NameRecord storage record = records[tokenId];
    if (bytes(record.label).length == 0) revert TokenDoesNotExist();
    if (record.parent != 0) revert Unauthorized();                 // top-level names only
    if (block.timestamp > record.expiresAt + GRACE_PERIOD) revert Expired();

    uint256 fee = getFee(bytes(record.label).length);
    if (msg.value < fee) revert InsufficientFee();

    // Always extend from current expiry (ENS-style)
    record.expiresAt = record.expiresAt + uint64(REGISTRATION_PERIOD);   // +365 days per call
    emit NameRenewed(tokenId, record.expiresAt);

    if (msg.value > fee) SafeTransferLib.safeTransferETH(msg.sender, msg.value - fee);
}
```

- **Signature:** `renew(uint256 tokenId) payable` — takes the **token ID** (uint256 namehash), not the string.
  Selector `0x5baa7509` (SDK `client.ts` constant `RENEW`; dapp uses `iface.encodeFunctionData('renew', [tokenId])`).
- **Who can renew:** **anyone**, for any top-level name — explicitly permissionless
  (`test_Renew_AnyoneCanRenew`; README access-control table: "`renew` | Anyone (for any name)"; a
  SubdomainRegistrar test comment: "Renew is permissionless — anyone can call it").
- **When:** while active **or during the 90-day grace period** (`GRACE_PERIOD = 90 days`). After
  `expiresAt + 90 days` it reverts `Expired` and the name can only be re-registered via commit-reveal.
  Renewal during grace still extends from the original `expiresAt`, not from current time.
- **Duration per call:** exactly `REGISTRATION_PERIOD = 365 days`, regardless of how much extra ETH is sent.
  **Multi-year renewal = N sequential `renew()` calls.** The official dapp batches N calls into ONE
  transaction via canonical **Multicall3** `0xcA11bde05977b3631167028862bE2a173976CA11` `aggregate3Value`,
  with `value = fee` per sub-call (`doRenew()`, `dapp/gweiNS.html` lines ~4442–4480). It deliberately sends
  the exact fee per call so `renew()`'s refund branch never fires inside Multicall3 (excess would be stuck).
  The dapp UI caps at 25 years per transaction — a client-side limit, not a contract rule.
- **Payment token:** native ETH (`msg.value`); overpayment refunded to `msg.sender`. Fees are **burned**
  (no `withdraw()`, no owner — locked forever; DefiLlama measures fees by contract balance growth).
- **Rent price oracle:** `getFee(uint256 length) pure returns (uint256)`, selector `0xfcee45f4`.
  Fixed tier schedule keyed on the label's **UTF-8 byte length** (same for registration and renewal;
  **no premium on renewal**):

  | label bytes | fee (ETH) | wei |
  |---|---|---|
  | 1 | 0.5 | 500000000000000000 |
  | 2 | 0.1 | 100000000000000000 |
  | 3 | 0.05 | 50000000000000000 |
  | 4 | 0.01 | 10000000000000000 |
  | ≥5 | 0.0005 (`DEFAULT_FEE`) | 500000000000000 |

  `getPremium(uint256 tokenId) view returns (uint256)` exists but only applies to re-registering fully
  expired names (Dutch auction: 100 ETH decaying over 21 days after grace). Irrelevant for renewals.
  Because `getFee` is `pure` and the schedule is constant, a minimal dApp can hardcode it
  (the official SDK does exactly this — `sdk/src/constants.ts` `getFee()`); calling it via `eth_call`
  is equally trivial (encode `uint256`, decode one word).
- **tokenId for a label** (what you pass to `renew`): `uint256(keccak256(abi.encodePacked(GWEI_NODE, keccak256(utf8Bytes(normalizedLabel)))))`
  — i.e. 64 bytes hashed, no ABI padding (namehash packed encoding). The dapp computes it locally
  (`localComputeId`, `dapp/gweiNS.html` ~line 1934) or via `computeId(string fullName) pure returns (uint256)`
  (`eth_call`, selector `0xfb021939`). Labels must be pre-normalized (ASCII-lowercase at minimum;
  ENSIP-15 recommended by the README).
- **Useful reads:** `expiresAt(uint256) view returns (uint256)` sel. `0x17c95709`;
  `inGracePeriod(uint256)` sel. `0x85a8df9e`; `isExpired(uint256)` sel. `0xd9548e53`;
  `records(uint256)` returns `(string label, uint256 parent, uint64 expiresAt, uint64 epoch, uint64 parentEpoch)`.
- **Renewal event:** `NameRenewed(uint256 indexed tokenId, uint256 newExpiresAt)`.

### 1.4 How the official frontend submits renewals (verified flow)

`dapp/gweiNS.html`:
1. Reads fee once per name: `contract.getFee(byteLength(name))` (`previewRenew`, line ~3717).
2. 1 year → `contract.renew(tokenId, { value: fee })` (ethers Contract over EIP-1193/WalletConnect).
3. N years → Multicall3 `aggregate3Value` with N identical `{target: NameNFT, allowFailure: false, value: fee, callData: renew(tokenId)}`
   and total `value = fee * N`.

Minor inconsistency spotted (not renewal-related): `sdk/src/constants.ts` says `MAX_SUBDOMAIN_DEPTH = 5`
while the contract uses 10 — contract is authoritative.

### 1.5 Reverse resolution & ownership reads (added 2026-08-05; source/4byte-verified, not live-called)

- **Reverse:** `NameNFT.reverseResolve(address) view returns (string)`, selector **`0x9af8b7aa`**
  (4byte id 908657; SDK `client.ts` `REVERSE_RESOLVE`; snap `constants.ts` `REVERSE_RESOLVE_SELECTOR`).
  Contract source (`src/NameNFT.sol`, commit `0a59cf96`):
  `tokenId = primaryName[addr]; if (tokenId == 0 || !_isActive(tokenId) || resolve(tokenId) != addr) return "";`
  `return string.concat(_buildFullName(tokenId), ".gwei");`
  — the forward check happens **inside the contract**, so a single `eth_call` is both lookup and verification.
  Primary names are set by users via `setPrimaryName(tokenId)` (must be token owner or the address the token resolves to).
  The official dapp labels the connected wallet exactly this way: `rc.reverseResolve(connectedAddress)` → `displayName.toLowerCase()` (`dapp/gweiNS.html` ~line 2357).
- **Ownership:** NameNFT is a plain ERC-721 — `ownerOf(uint256 tokenId)` (sel. `0x6352211e`) is the only
  authority over a `.gwei` name; there is no ENS-style separate manager role.

---

## Part 2 — ENS .eth renewal context (for the same dApp)

Because the dApp also renews `.eth` names, the current mainnet facts (verified against
`ensdomains/ens-contracts` deployments at commit `55b0eb76` and the official `ensdomains/ensjs` library):

- **Current ETHRegistrarController:** `0x59E16fcCd424Cc24e280Be16E11Bcd56fb0CE547`
  (deploy tx `0xd11b2868fe9ac278f473439f32c67d0c1935aefc0143301179b7c2457b01afe9`; address in
  `deployments/mainnet/ETHRegistrarController.json` and in ensjs `src/contracts/consts.ts` as mainnet
  `ensEthRegistrarController`, used by `renewNames`).
  - `renew(string label, uint256 duration, bytes32 referrer) payable` — **3-arg only** in the deployed ABI;
    pass `bytes32(0)` as referrer (ensjs defaults `referrer = EMPTY_BYTES32`). Label = the part before `.eth`.
  - `rentPrice(string label, uint256 duration) view returns (tuple(uint256 base, uint256 premium) price)` —
    ABI-encoded as two 32-byte words. Price is USD-denominated via Chainlink; ensjs recommends sending
    `(base + premium) * 1.1` as a buffer. Excess is refunded.
  - Anyone may renew any name (ENS contracts README: "Any user may renew a domain, not just the name's owner").
- **Previous controller (still on-chain, 2023):** `0x253553366Da8546fC250F225fe3d25d0C782303b`
  ("WrappedETHRegistrarController", deploy block 16925618) — deployed ABI has only
  `renew(string name, uint256 duration) payable` (2-arg, no referrer) and the same `rentPrice` tuple.
  **Flag:** it should still function (controllers stay authorized on the BaseRegistrar), but this was not
  verified on-chain here; the current ensjs uses `0x59E1...CE547`.
- **Bulk renewal:** `StaticBulkRenewal` `0xc649947a460B135e6B9a70Ee2FB429aDBB529290` —
  `renewAll(string[] names, uint256 duration, bytes32 referrer) payable` and
  `rentPrice(string[] names, uint256 duration) view returns (uint256 total)`; refunds excess.
  **Flag:** the controller it is wired to is set in its constructor (not verified on-chain); repo HEAD source
  calls the 3-arg `renew`, consistent with the current controller.
- **Expiry read:** BaseRegistrarImplementation `0x57f1887a8BF19b14fC0dF6Fd9B2acc9Af147eA85`,
  `nameExpires(uint256 labelId) view returns (uint256)` where `labelId = uint256(keccak256(utf8(label)))`.
  ENS has the same 90-day grace constant.

---

## Part 3 — micro-eth-signer: ABI-only, unbundled browser usage

Repo: https://github.com/paulmillr/micro-eth-signer (main researched at `36abd1c`).

### 3.1 Published package vs repo main — important discrepancy

- **npm latest = 0.19.0** (gitHead `2d264a9b`; 158 files, 3.5 MB unpacked). Exports:
  `"."`, `./net.js`, `./utils.js`, `./core/rlp.js`, `./advanced/abi.js`, `./advanced/kzg.js`,
  `./advanced/ssz.js`, `./advanced/keystore.js`, `./advanced/clearsig-repo.js`, `./advanced/clearsig-repo-full.js`.
  Dependencies: `@noble/curves 2.2.0`, `@noble/hashes 2.2.0`, `@noble/ciphers 2.2.0`, `micro-packed 0.9.0`.
  - Quirk: `./advanced/keystore.js` maps to `./src/advanced/keystore.ts` (a TypeScript source path) — broken
    subpath in the tarball; irrelevant to ABI use but worth knowing.
  - **0.19.0 has NO `parseAbi`** (human-readable ABI parsing). Confirmed: `advanced/abi-parse.js` → 404 on
    unpkg, and `advanced/abi.js` does not re-export it. ABIs must be **JSON fragments** (plain objects).
- **Repo main** (future release) restructures: `./abi.js → ./abi/index.js`, adds `src/abi/parse.ts`
  (`parseAbi`/`parseAbiItem` — human-readable signatures), bumps `micro-packed` to 0.10.2. Its
  `package.json` still says 0.19.0 but the tarball on npm is the older layout. **Do not copy README
  examples from main blindly** — pin to what the installed version actually exports.

### 3.2 What the published package looks like

- Pre-built **plain ESM `.js`** ships at package root plus `core/` and `advanced/` (tsc output of `src/`,
  `.ts` extensions rewritten to `.js`). `"type": "module"`, `"sideEffects": false`. No bundler needed to
  *parse* it; everything is browser-safe ESM (no node builtins in the ABI path).
- Built JS internal imports are **relative** (`../core/address.js`, `./abi-decoder.js`); dependency imports
  are **bare specifiers with `.js` suffix**, e.g. (verified in published `advanced/abi-decoder.js`):
  `import { keccak_256 } from '@noble/hashes/sha3.js'`,
  `import { ... } from '@noble/hashes/utils.js'`, `import * as P from 'micro-packed'`.
  `@noble/hashes@2.2.0`'s exports map exposes exactly those subpaths (`"./sha3.js": "./sha3.js"`,
  `"./utils.js": "./utils.js"`), and its files are dependency-free browser ESM.

### 3.3 Transitive import graph of "just the ABI coder" (published 0.19.0)

```
advanced/abi.js
├── ../core/address.js   → @noble/curves/secp256k1.js, @noble/hashes/{sha3,utils}.js, ./rlp.js, ../utils.js
├── ../core/tx.js        → full transaction/signing machinery (tx-internal, rlp, curves)
├── ../utils.js          → @noble/curves/{secp256k1,utils}.js, @noble/hashes/utils.js, micro-packed
├── ./abi-decoder.js     → @noble/hashes/{sha3,utils}.js, micro-packed (→ @scure/base),
│                          ./abi-mapper.js (→ micro-packed), ./clearsig.js  ← clear-signing!
├── ./clearsig.js        → ../core/message.js (EIP-712), ../core/address.js, utils, ~1.2k LOC
├── ./clearsig-repo.js   → ~1k LOC of ERC-7730 descriptor data
└── ./abi-{erc20,erc721,erc1155,kyber,uniswap-v2,uniswap-v3,weth}.js → static ABI fragments
```

The ABI **decoder itself** (`abi-decoder.js`) statically imports the clear-signing module, and the `abi.js`
entry additionally imports the transaction stack and token/router registries. So importing
`micro-eth-signer/advanced/abi.js` unbundled loads: micro-eth-signer (~15+ files, incl. big data tables),
`@noble/hashes` (sha3, utils, _u64, + whatever curves pulls: sha2, hmac…), `@noble/curves` secp256k1 stack,
`micro-packed`, `@scure/base`. **There is no subpath that gives the coder without clear-signing and tx.**

### 3.4 micro-eth-signer ABI API (for reference)

Published 0.19.0 (JSON ABIs; `as const` only matters for TS types):

```js
import { createContract } from 'micro-eth-signer/advanced/abi.js';
const abi = [
  { type: 'function', name: 'renew', stateMutability: 'payable',
    inputs: [{ name: 'tokenId', type: 'uint256' }], outputs: [] },
  { type: 'function', name: 'rentPrice', stateMutability: 'view',
    inputs: [{ name: 'name', type: 'string' }, { name: 'duration', type: 'uint256' }],
    outputs: [{ name: 'price', type: 'tuple',
      components: [{ name: 'base', type: 'uint256' }, { name: 'premium', type: 'uint256' }] }] },
];
const c = createContract(abi);
c.renew.encodeInput(tokenId);                        // Uint8Array: 4-byte selector + encoded args
c.rentPrice.encodeInput({ name: 'vitalik', duration: 31536000n }); // named inputs → object arg
c.rentPrice.decodeOutput(returnBytes);               // named outputs → object ({ price: { base, premium } })
// optional: createContract(abi, netProvider, address).rentPrice.call({...}) does eth_call + decode
```

Calling conventions (README): no inputs → `encodeInput()`; single input → pass the value directly;
all-named inputs → object; any unnamed → positional array. Same for outputs. `encodeInput` returns
`Uint8Array` (hex-encode it yourself). Selectors are computed with `keccak_256` at runtime
(`fnSigHash` in `abi-decoder.js`). Unreleased main adds:
`parseAbi(['function renew(uint256 tokenId) payable'])` → `createContract(...)`.

### 3.5 Options assessed

**(a) Import map → node_modules.** Works technically (all browser ESM; bare specifiers like
`@noble/hashes/sha3.js` are exactly what the hashes package exports and can be mapped). But you ship the
whole graph above — tx signing, secp256k1, clear-signing tables — for what is ~6 encode/decode calls.
Auditable surface: large. Upgrade hazard: the `advanced/abi.js` → `abi.js` rename on the next release.

**(b) Vendor specific files.** Not cleanly possible: `abi-decoder.js` → `clearsig.js` and
`abi.js` → `core/tx.js` are static imports; a minimal vendor set would require editing their import lists,
i.e. forking the files (worse audit story than writing 100 lines).

**(c) Own ~100-line coder + `@noble/hashes` keccak. — RECOMMENDED.** Everything this dApp needs:

- 4-byte selectors: `keccak_256(utf8(sig)).slice(0, 4)` (or hardcode the verified constants:
  GNS `renew` `0x5baa7509`, `getFee` `0xfcee45f4`, `expiresAt` `0x17c95709`).
- Namehash/labelhash (GNS tokenId, ENS `nameExpires` id): keccak over packed 32-byte words.
- Encode: `uint256`, `string` (dynamic: head offset + length + padded data), `string[]` (bulk renew),
  `bytes32`, `address`. Decode: one/two `uint256` words for `rentPrice`/`getFee`/`nameExpires`.
- Precedent: GNS's own SDK (`sdk/src/encoding.ts`) is exactly this — dependency-free, ~200 lines covering
  far more functions than needed here; its constants file already hardcodes the fee tiers and selectors.

**Exact vendor file list for the recommended option (all from `@noble/hashes@2.2.0`, the exact version
micro-eth-signer 0.19.0 pins — so both can share one copy):**

```
vendor/noble-hashes/sha3.js    (imports ./_u64.js, ./utils.js)
vendor/noble-hashes/_u64.js    (no imports)
vendor/noble-hashes/utils.js   (no imports; touches globalThis.crypto only inside randomBytes())
```

All three are plain browser ESM (`"type": "module"`, `sideEffects: false`; exports map confirms
`./sha3.js` and `./utils.js` resolve to these files; verified file contents on unpkg). Nothing
node-specific in any of them. Usage: `import { keccak_256 } from './vendor/noble-hashes/sha3.js'`.
If you later want micro-eth-signer's coder as well, an import map can point its bare specifiers at the
same vendored copies: `"@noble/hashes/sha3.js" → "./vendor/noble-hashes/sha3.js"`, etc.

### 3.6 Items flagged / not fully verified

- GWEI_NODE value and all 4-byte selectors are cross-checked across ≥2 project sources each but were not
  recomputed locally (no keccak implementation available in this research environment). The coder computes
  selectors/namehash at runtime anyway; hardcoded constants should get a unit test.
- `rentPrice` decode nesting under micro-eth-signer (`{ price: { base, premium } }`) is inferred from the
  mapper's "named outputs → object" rule; not executed here.
- HumanRegistrar address: single source (homepage footer).
- ENS previous controller `0x2535...303b` 2-arg renew: deployed-ABI-verified; ongoing authorization on the
  BaseRegistrar assumed, not checked on-chain.
- StaticBulkRenewal's wired controller address: constructor-set, not read on-chain.
