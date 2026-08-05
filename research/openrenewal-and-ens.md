# Research: OpenRenewalManager (PetalLock) + ENS ETH Registrar Controller

Research date: 2026-08-04. All on-chain `eth_call`/`eth_getCode` verifications performed live on Ethereum mainnet that day (via `https://ethereum.dark.florist`, cross-checked with `https://eth.drpc.org`).

Sources:
- PetalLock repo: https://github.com/DarkFlorist/PetalLock (commit `78a30a3c8c54fcfbe76576e2a6aa697b825f01f8`, branch main)
- ens-contracts repo: https://github.com/ensdomains/ens-contracts (commit `55b0eb76232f54e3770f1cf778584ba4fa905631`)
- ENS docs deployments page: https://docs.ens.domains/learn/deployments
- Function selectors: https://www.4byte.directory + deployed bytecode disassembly

---

## 0. Executive summary / key facts

- **OpenRenewalManager does NOT handle ETH.** It is a 3-function permissionless helper for extending *wrapped subname* expiries via the ENS NameWrapper. It never interacts with the ETH Registrar Controller.
- The ETH-paying renewal flow in PetalLock lives in the sibling contract **PetalLock.sol `batchExtend(...)` (payable)**, which calls `ETHRegistrarController.renew(...)` and refunds leftovers.
- PetalLock's frontend sends the **exact** `rentPrice(...).base` sum — **no buffer %** — relying on the controller's built-in refund of excess. Because the price oracle moves with ETH/USD, an unlucky price tick between quote and mining causes an `InsufficientValue()` revert (PetalLock accepts this risk).
- The controller `renew` takes the **label only** (`"petallock"`, not `"petallock.eth"`), `duration` in **seconds**, **refunds any excess** `msg.value`, charges **no temporary premium** on renewals, works while the name is registered **or within the 90-day grace period**, and has **no min/max duration** for renewals.
- **Two controllers can renew .eth names today**: the old wrapped one `0x253553366Da8546fC250F225fe3d25d0C782303b` (2-arg `renew`, used by PetalLock) and the new one `0x59E16fcCd424Cc24e280Be16E11Bcd56fb0CE547` (3-arg `renew` with `referrer`, deployed June 2025). Same price oracle, same `rentPrice` values (verified identical by live `eth_call`).

---

## 1. OpenRenewalManager (Dark Florist PetalLock)

### 1.1 Full source

File: `solidity/contracts/OpenRenewalManager.sol` (30 lines, `pragma solidity 0.8.26`, MIT)
URL: https://github.com/DarkFlorist/PetalLock/blob/main/solidity/contracts/OpenRenewalManager.sol

```solidity
interface INameWrapper {
    function extendExpiry(bytes32 node, bytes32 labelhash, uint64 expiry) external returns (uint64);
}
interface IENS {
    function owner(bytes32 node) external view returns (address);
}
address constant ENS_NAME_WRAPPER = 0xD4416b13d2b3a9aBae7AcD5D6C2BbDBE25686401;

contract OpenRenewalManager {
    function extendExpiry(bytes32 parentNode, bytes32 labelhash, uint64 expiry) external returns (uint64) {
        return INameWrapper(ENS_NAME_WRAPPER).extendExpiry(parentNode, labelhash, expiry);
    }
    function onERC1155Received(address, address, uint256, uint256, bytes memory) external view returns (bytes4) {
        require(msg.sender == ENS_NAME_WRAPPER, 'OpenRenewalManager: Only Wrapped ENS names are supported');
        return this.onERC1155Received.selector;
    }
    function onERC1155BatchReceived(address, address, uint256[] memory, uint256[] memory, bytes memory) external view returns (bytes4) {
        require(msg.sender == ENS_NAME_WRAPPER, 'OpenRenewalManager: Only Wrapped ENS names are supported');
        return this.onERC1155BatchReceived.selector;
    }
}
```

### 1.2 Function-by-function contract facts

| Function | Payable | What it does | msg.value |
|---|---|---|---|
| `extendExpiry(bytes32 parentNode, bytes32 labelhash, uint64 expiry) returns (uint64)` | **no** | Permissionless pass-through to `NameWrapper(0xD4416b13...).extendExpiry(...)`. Succeeds only if OpenRenewalManager is approved (`getApproved`) on the parent name (or otherwise authorized per NameWrapper rules; see §2.6). | Not accepted (function is non-payable; sending ETH reverts) |
| `onERC1155Received(address,address,uint256,uint256,bytes) returns (bytes4)` | no (view) | ERC1155 receiver hook so wrapped names can be transferred *to* it. Reverts unless `msg.sender == ENS_NAME_WRAPPER`. Returns `0xf23a6e61`. | n/a |
| `onERC1155BatchReceived(address,address,uint256[],uint256[],bytes) returns (bytes4)` | no (view) | Same for batch transfers. Returns `0xbc197c81`. | n/a |

- **Events:** none.
- **Custom errors:** none. Only `require(...)` revert strings (`'OpenRenewalManager: Only Wrapped ENS names are supported'`).
- **ETH handling:** none whatsoever. No payable functions, no refunds, no `receive()`.
- **ENS contracts it interacts with:** ONLY the **NameWrapper `0xD4416b13d2b3a9aBae7AcD5D6C2BbDBE25686401`** (hardcoded constant). The declared `IENS` interface is unused. **It does NOT touch the ETH Registrar Controller.**
- Function selectors (verified from deployed bytecode dispatch table): `extendExpiry(bytes32,bytes32,uint64)` = **`0x6e5d6ad2`**; `onERC1155Received` = `0xf23a6e61`; `onERC1155BatchReceived` = `0xbc197c81` (standard ERC1155 values).

### 1.3 Deployed mainnet address & deployment mechanism

- **Address: `0x55B75C29834DFd71ef30E2C828a938394564f0C0`** (checksummed as found in `PetalLock.sol`).
- Verified three ways:
  1. Hardcoded in `solidity/contracts/PetalLock.sol`: `address constant OPEN_RENEWAL_MANAGER = 0x55B75C29834DFd71ef30E2C828a938394564f0C0;`
  2. `app/ts/tests/test.ts` asserts `getOpenRenewalManagerAddress()` equals that constant.
  3. Live `eth_getCode` (2026-08-04) returns non-empty bytecode matching the expected dispatch (`0x6080...80636e5d6ad2...8063bc197c81...63f23a6e61...`).
- Deployment: permissionless **CREATE2** via the well-known deterministic-deployment proxy at `0x7a0d94f55792c434d74a40883c6ed8545e406d12` (this hex is lowercase in their code, not EIP-55), `salt = 0x0000...0000`. The frontend computes the address with viem's `getContractAddress({ bytecode, from: proxyDeployerAddress, opcode: 'CREATE2', salt: numberToBytes(0) })` and deploys it (plus PetalLock.sol) on demand from the UI ("Deploy PetalLock contract" button), funding/bootstrapping the proxy deployer via a presigned raw transaction if needed (`app/ts/utils/ensUtils.ts`, `deployPetalLockAndRenewalManager`).
- The PetalLock.sol contract's own address is also CREATE2-derived at runtime the same way; it is **not hardcoded anywhere in the repo** (tests use a mock `0x93741` in simulation). Not needed for a renewal dApp, but noted for completeness.

### 1.4 How the ETH-paying renewal actually works — PetalLock.sol `batchExtend`

Since OpenRenewalManager handles no money, the ETH renewal path is the sibling contract.
File: `solidity/contracts/PetalLock.sol` — https://github.com/DarkFlorist/PetalLock/blob/main/solidity/contracts/PetalLock.sol

```solidity
address constant ENS_ETH_REGISTRAR_CONTROLLER = 0x253553366Da8546fC250F225fe3d25d0C782303b; // hardcoded
uint256 constant ETH_NAME_HASH = 0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae; // namehash('eth')

struct BatchExtend { bytes32 parentNode; string label; uint64 domainExpiry; }

function batchExtend(BatchExtend[] calldata domainsAndSubDomains) public payable {
    for (uint256 i = 0; i < domainsAndSubDomains.length; i++) {
        if (uint256(domainsAndSubDomains[i].parentNode) == ETH_NAME_HASH) {
            // .eth 2LD: pay the registrar controller. NOTE: 'domainExpiry' is used as a DURATION (seconds), not a timestamp.
            ensRegistrarController.renew{ value: address(this).balance }(domainsAndSubDomains[i].label, domainsAndSubDomains[i].domainExpiry);
        } else {
            // subname: free, extend to max (clamped to parent expiry by the NameWrapper)
            openRenewalManager.extendExpiry(domainsAndSubDomains[i].parentNode, keccak256(abi.encodePacked(domainsAndSubDomains[i].label)), MAX_UINT64);
        }
    }
    // Refund remaining ETH to the caller
    (bool sent,) = payable(msg.sender).call{value: address(this).balance}("");
    require(sent, 'Failed to send Ether');
}

receive() external payable {
    require(msg.sender == ENS_ETH_REGISTRAR_CONTROLLER, 'PetalLock: do not send ETH to PetalLock');
}
```

- **msg.value handling:** caller sends the quoted total; for each .eth entry the contract forwards *its entire current balance* to the controller; the controller refunds its excess to PetalLock (accepted by `receive()`); after the loop, PetalLock refunds the remaining balance to the caller. Net effect: caller pays exactly what the controller charged, overpayment returns.
- **Events on this path:** none emitted by PetalLock for `batchExtend` (`MadeImmutable` is for a different function). The controller emits `NameRenewed` (see §2.4 quirk).
- **Errors:** no custom errors; revert strings only.
- **Human-readable ABI:** `function batchExtend((bytes32 parentNode, string label, uint64 domainExpiry)[] domainsAndSubDomains) payable`. Selector is NOT in 4byte; compute as `keccak256("batchExtend((bytes32,string,uint64)[])")[0:4]`.

### 1.5 How the PetalLock frontend calls it

File: `app/ts/utils/ensUtils.ts` — https://github.com/DarkFlorist/PetalLock/blob/main/app/ts/utils/ensUtils.ts

`renewDomainByYear(accountAddress, extendYear, domainInfos)`:
```ts
const extendSeconds = 365n * 24n * 60n * 60n * BigInt(extendYear)           // 31,536,000 s per "year"
const domainsAndSubDomains = domainInfos.map((domain) => ({
    parentNode: namehash(domain.parentDomain),
    label: domain.label,
    domainExpiry: domain.fuses.includes('Is .eth domain') ? extendSeconds : 0n
}))
const totalRentCost = (await Promise.all(domainInfos.map(async (domain) =>
    domain.fuses.includes('Is .eth domain')
      ? await client.readContract({
            address: ENS_ETH_REGISTRAR_CONTROLLER,       // 0x253553366Da8546fC250F225fe3d25d0C782303b
            abi: ENS_REGISTRAR_CONTROLLER_ABI,
            functionName: 'rentPrice',
            args: [domain.subDomain, extendSeconds]        // ⚠ see quirk below
        })
      : { base: 0n, premium: 0n }
))).reduce((agg, current) => agg + current.base, 0n)     // sums ONLY .base, premium ignored

await writeContract({
    value: totalRentCost,                                // EXACT amount — no buffer %
    address: petalLockAddress, abi: PETAL_LOCK_ABI, functionName: 'batchExtend', args: [domainsAndSubDomains]
})
```

- **Buffer: NONE.** They send exactly the summed `base` prices and rely on the controller's automatic refund of excess. Risk: the price oracle follows the Chainlink ETH/USD feed, so if the price moves up between the `rentPrice` read and tx mining, the controller reverts `InsufficientValue()`. If it moves down, the excess is refunded. (For our dApp: quote `rentPrice().base`, add a small buffer %, and rely on the controller's refund — this is safe.)
- **Quirk (likely a PetalLock bug):** they pass `domain.subDomain` (the full `"name.eth"` string) to `rentPrice`, but the correct label (`domain.label`, e.g. `"name"`) to `renew`. Consequences: (a) pricing tier is computed from the wrong string length — for 3- and 4-character names `"abc.eth"`/`"abcd.eth"` have length ≥ 5 and get the cheap $5/yr tier, so the quoted value is too low and the on-chain `renew` (which prices the true 3/4-char label at $640/$160/yr) would revert `InsufficientValue()`; (b) the expiry lookup hashes the wrong string, which only affects the (zero-anyway) premium. Harmless for names ≥ 5 chars. **Lesson: pass the bare label to both `rentPrice` and `renew`.**
- **Premium intentionally excluded** from the sum — correct, since `renew` never charges premium (§2.3).
- `renewDomainToMax(accountAddress, domainInfos)`: filters OUT the .eth 2LD, sends `batchExtend` with no ETH; every subname gets `extendExpiry(..., type(uint64).max)` → clamped to the parent's expiry. Free.
- **UI presentation** (`app/ts/components/requirements.tsx` + `YearPicker.tsx`): "Renew {name}" dialog with a year picker (integer, default 1, min 1, arbitrary max), a "Renew by N years" button, and optionally "Renew without renewing {2LD}" → "Renew to {2LD expiry date}" (the free subname-only path). The deployed contract address is shown in the requirements list (`Contract ${getOpenRenewalManagerAddress()} needs to be approved...`).
- Vendored controller ABI: `app/ts/abi/ens_registrar_controller_abi.ts` — matches the **deployed old controller** (2-arg `renew`, `Registration`-less `register`, no referrer).

---

## 2. ENS ETH Registrar Controller (mainnet)

### 2.1 Addresses — TWO live controllers, plus a trap to avoid

| Contract | Address (checksummed) | Status for renewal (verified live 2026-08-04) |
|---|---|---|
| "Wrapped ETH Registrar Controller" (2023, the one PetalLock uses) | **`0x253553366Da8546fC250F225fe3d25d0C782303b`** | ✅ `renew(string,uint256)` works (authorization path intact, see below) |
| "ETH Registrar Controller (Latest)" (June 2025) | **`0x59E16fcCd424Cc24e280Be16E11Bcd56fb0CE547`** | ✅ `renew(string,uint256,bytes32)` works (authorized directly on BaseRegistrar) |
| Legacy pre-wrapper controller (2020) | `0x283Af0B28c62C092C9727F1Ee09c02CA627EB7F5` | ❌ not verified; do not use |

Sources: `deployments/mainnet/WrappedETHRegistrarController.json` (deployed block **16925618**, tx `0xd4c3af572220ed3391cd22e5703a335b99590272a8d76f9678a75f2b98d1815e`), `deployments/mainnet/ETHRegistrarController.json` (deployed block **22764821**) in ens-contracts; https://docs.ens.domains/learn/deployments lists both ("Wrapped ETH Registrar Controller" and "ETH Registrar Controller (Latest)").

**Authorization evidence (live `eth_call` to BaseRegistrar `0x57f1887a8BF19b14fC0dF6Fd9B2acc9Af147eA85` `controllers(address)`, selector `0xda8c229e`):**
- `BaseRegistrar.controllers(0x2535...303b)` = **false** ⚠ (the old controller itself was de-authorized on the BaseRegistrar — a governance action not recorded in the ens-contracts repo; exact proposal/date **not verified**)
- `BaseRegistrar.controllers(NameWrapper 0xD4416b13...)` = **true**
- `NameWrapper.controllers(0x2535...303b)` = **true**
- `BaseRegistrar.controllers(0x59E16...E547)` = **true**; `NameWrapper.controllers(0x59E16...E547)` = false (the new controller renews directly on the BaseRegistrar, bypassing the wrapper)

Why the old controller still renews: its `renew` calls `NameWrapper.renew(...)` (✓ still wrapper-authorized) which calls `BaseRegistrar.renew(...)` as the NameWrapper (✓ still registrar-authorized). So the renewal path through `0x2535...303b` is intact; only flows where the old controller would call the BaseRegistrar **directly** (none in `renew`) are affected. Both controllers are safe for renewal; the new one is the "official latest".

### 2.2 Exact ABIs (deployed bytecode, from deployment artifacts)

**Old controller `0x253553366Da8546fC250F225fe3d25d0C782303b`** (source verified against solc metadata embedded in `WrappedETHRegistrarController.json`; this is the March-2023 codebase, *not* current repo `main`):
```solidity
function renew(string name, uint256 duration) external payable;                    // selector 0xacf1a841
function rentPrice(string name, uint256 duration) view returns (tuple(uint256 base, uint256 premium) price); // 0x83e7f6ff
function available(string name) view returns (bool);                               // 0xaeb8ce9b
function valid(string name) pure returns (bool);
event NameRenewed(string name, bytes32 indexed label, uint256 cost, uint256 expires);
event NameRegistered(string name, bytes32 indexed label, address indexed owner, uint256 baseCost, uint256 premium, uint256 expires);
error InsufficientValue();
error DurationTooShort(uint256 duration);
error NameNotAvailable(string name);
// + commitment errors (CommitmentTooNew/TooOld/UnexpiredCommitmentExists), ResolverRequiredWhenDataSupplied
```

**New controller `0x59E16fcCd424Cc24e280Be16E11Bcd56fb0CE547`** (matches current repo `main`, `contracts/ethregistrar/ETHRegistrarController.sol`):
```solidity
function renew(string label, uint256 duration, bytes32 referrer) external payable;  // selector 0x18026ad1
function rentPrice(string label, uint256 duration) view returns (tuple(uint256 base, uint256 premium) price); // 0x83e7f6ff (same)
function available(string label) view returns (bool);                               // 0xaeb8ce9b (same)
function register((string label, address owner, uint256 duration, bytes32 secret, address resolver, bytes[] data, uint8 reverseRecord, bytes32 referrer) registration) payable;
event NameRenewed(string label, bytes32 indexed labelhash, uint256 cost, uint256 expires, bytes32 referrer);
error InsufficientValue(); error DurationTooShort(uint256); error CommitmentNotFound(bytes32); ...
```
`rentPrice` confirmed **identical output on both** via live `eth_call` (2026-08-04): `rentPrice("petallock", 31536000)` → `base = 2,695,054,574,858,150 wei` (~0.002695 ETH, i.e. $5/yr tier at that ETH price), `premium = 0`, from both controllers.

**Constructor wiring (both controllers):** BaseRegistrar `0x57f1887a8BF19b14fC0dF6Fd9B2acc9Af147eA85`; price oracle (both use the same) **ExponentialPremiumPriceOracle `0x7542565191d074cE84fBfA92cAE13AcB84788CA9`**; ENS registry `0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e`; reverse registrar `0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb`; min/max commitment age 60 s / 86,400 s.

### 2.3 `renew` semantics (from the deployed source, extracted from on-chain solc metadata)

Deployed old-controller implementation (verified verbatim from metadata):
```solidity
function renew(string calldata name, uint256 duration) external payable {
    bytes32 labelhash = keccak256(bytes(name));
    uint256 tokenId = uint256(labelhash);
    IPriceOracle.Price memory price = rentPrice(name, duration);
    if (msg.value < price.base) revert InsufficientValue();
    uint256 expires = nameWrapper.renew(tokenId, duration);
    if (msg.value > price.base) {
        payable(msg.sender).transfer(msg.value - price.base);   // refunds excess
    }
    emit NameRenewed(name, labelhash, msg.value, expires);      // ⚠ cost == msg.value, not price.base!
}
```

- **`name` = the label only** (`"petallock"`, NOT `"petallock.eth"`). It is hashed with `keccak256(bytes(name))` and priced by UTF-8 code-point length (`StringUtils.strlen`).
- **`duration` = seconds.** No minimum for renewals (`MIN_REGISTRATION_DURATION = 28 days` is enforced only in `register`/`makeCommitment`). No maximum; only an anti-overflow check in the BaseRegistrar. 1 PetalLock "year" = 31,536,000 s (365 d); the ENS app commonly uses 31,556,952 s (365.2425 d).
- **Refund: YES.** Any `msg.value` above `price.base` is refunded to `msg.sender` via Solidity `.transfer` — note the 2,300 gas stipend (contract callers must have a trivial `receive()`; PetalLock's qualifies). Exact payment is fine; overpayment is returned; underpayment reverts `InsufficientValue()`.
- **Premium: NOT charged on renewals** — only `price.base` is required/refunded against. (Registrations require `base + premium`.)
- **Temporary premium in general:** the oracle (`ExponentialPremiumPriceOracle`) returns `premium = 0` while `expires + 90 days > block.timestamp` (i.e. registered or in grace) — comment in source: *"No premium for renewals"*. Premium only becomes non-zero after the 90-day grace period ends, starting at **$100,000,000**, halving daily, reaching ~0 after **21 days** (`startPremium = 1e26` attoUSD, `totalDays = 21`, from constructor args). It therefore only applies to (re)**registrations** of recently released names — and since `renew` reverts once a name is past grace (see next bullet), premium and renewal never interact.
- **Expired / grace period:** `BaseRegistrarImplementation.renew` requires `expiries[id] + GRACE_PERIOD >= block.timestamp` (`GRACE_PERIOD = 90 days` = 7,776,000 s). So renewal works normally during registration **and during the whole 90-day grace period**; after grace ends it reverts (the name becomes `available` for re-registration by anyone).
- **Event quirk:** the deployed old controller emits `NameRenewed(name, labelhash, msg.value, expires)` — the `cost` field is the *pre-refund* `msg.value`, not the actual charge. The new controller emits `price.base`. Don't rely on the event for accounting.
- **Pricing tiers** (StablePriceOracle, per-second attoUSD converted via Chainlink ETH/USD `0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419`): 3 chars = $640/yr, 4 chars = $160/yr, ≥5 chars = $5/yr (1–2 chars priced 0 and rejected by `valid()` which requires ≥ 3 UTF-8 code points).

### 2.4 `rentPrice` semantics

`rentPrice(name, duration) → prices.price(name, base.nameExpires(keccak256(name)), duration)`; returns the struct `IPriceOracle.Price { uint256 base; uint256 premium; }` encoded as **two 32-byte words** (tuple). For a renewal of a live name, `premium` is always 0 and `base` is the exact value `renew` will require. Both controllers proxy the same oracle, so quoting on either is equivalent.

### 2.5 `available(string)` semantics

`available(name) = valid(name) && base.available(keccak256(name))`; `base.available(id) = expiries[id] + 90 days < block.timestamp`. Live-checked 2026-08-04: `available("vitalik"/"ens"/"nick") = false`, `available("petallock") = true`. Useful as a cheap pre-check: a name for which `available` is true **cannot be renewed** (it must be re-registered).

### 2.6 NameWrapper functions relevant to renewal (for subname renewals via OpenRenewalManager)

NameWrapper `0xD4416b13d2b3a9aBae7AcD5D6C2BbDBE25686401` (address confirmed in `deployments/mainnet/NameWrapper.json` + docs):
- `extendExpiry(bytes32 parentNode, bytes32 labelhash, uint64 expiry) returns (uint64)` — callable by the name's owner/operators, or by an address that is owner/operator/**approved** on the *parent* (`canExtendSubnames`); additionally, if the caller is not parent-authorized, the name itself must have the `CAN_EXTEND_EXPIRY` (1<<18) fuse burned. New expiry is clamped: `max(oldExpiry, min(expiry, parentExpiry))` (`_normaliseExpiry`). Emits `ExpiryExtended(node, expiry)`. This is the function OpenRenewalManager exposes permissionlessly — the .eth 2LD approves OpenRenewalManager once (`NameWrapper.approve`), then anyone can extend any subname under it (up to the parent's expiry).
- `renew(uint256 tokenId, uint256 duration) returns (uint256)` — `onlyController` (i.e. only registrar controllers); calls `registrar.renew` and updates wrapper expiry to `registrarExpiry + 90 days`.

---

## 3. PetalLock name validation / normalization

File: `app/ts/utils/ensUtils.ts` (`isValidEnsSubDomain`) + `app/ts/components/App.tsx` (`handleInput`/`updateInfos`).

- The input is **lowercased** (`inputValue.value.toLowerCase()`), then validated with a single regex:
  `/^(?!-)([a-zA-Z0-9-]+\.)*[a-zA-Z0-9-]+(?<!-)\.eth$/`
  i.e. ASCII letters/digits/hyphen labels ending in `.eth`, with the *first* label forbidden from starting with `-` and the *last* label forbidden from ending with `-`. (Quirk: intermediate labels may start/end with hyphens; no length checks.)
- **No UTS-46 / ENSIP-15 normalization** (no `@adraffy/ens-normalize`), no zero-width/emoji/confusable handling. `namehash`/`labelhash` from viem are applied to the lowercased string directly.
- Our plan (restrict to ASCII `[a-z0-9-]`, lowercased) matches their approach; recommended additions: strip the `.eth` suffix and pass only the label to the controller, require label length ≥ 3 (controller's `valid()`), and forbid leading/trailing hyphens on the label.

---

## 4. Things I could NOT fully verify / flags

1. **When/why `0x2535...303b` was de-authorized directly on the BaseRegistrar** — observed on-chain (two independent RPCs), but the governance action itself isn't in the ens-contracts repo; I did not trace the specific ENS DAO proposal. It does **not** affect the `renew` path (routes through the still-authorized NameWrapper), and the old controller's `renew` was confirmed callable-view-wise (`rentPrice` live) — but I did **not** execute a live `renew` transaction through `0x2535...303b`. If you want maximum future-proofing, use the new controller `0x59E16fcCd424Cc24e280Be16E11Bcd56fb0CE547` with `referrer = bytes32(0)`; if you want to mirror PetalLock exactly, the old one works today.
2. **`batchExtend` function selector** — not in 4byte; compute locally as `keccak256("batchExtend((bytes32,string,uint64)[])")[0:4]`. Event topic hashes were likewise left to local computation.
3. **PetalLock.sol's own deployed address** — CREATE2-derived at runtime from the compiled initcode; not hardcoded in the repo and not needed for a direct-to-controller renewal dApp.
4. **`available("petallock") = true`** surprised me (suggests petallock.eth is currently unregistered/released); verified the encoding against known-registered names. Not a contract-fact issue, just noted.
5. PetalLock's `rentPrice` call passing `"name.eth"` instead of the label is presented as a *bug/quirk* (my analysis of string-length pricing tiers), not something they document.
6. RPC dependence: the live checks used `ethereum.dark.florist` (operated by Dark Florist, the PetalLock authors) cross-checked with `eth.drpc.org`; both agreed on all controller/NameWrapper authorization reads.

---

## 5. Ownership roles & ENS reverse resolution (added 2026-08-05; source/4byte-verified, not live-called)

Reads the dApp uses for ownership feedback and for showing the connected account's primary ENS name.

### 5.1 Who owns/manages an ENS name

- **Manager:** ENS Registry `0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e` `owner(bytes32 node)` (sel. `0x02571be3`, 4byte id 4671). Never reverts; zero address = no record.
- **Registrant (2LD "owner"):** BaseRegistrar `ownerOf(uint256(keccak256(label)))` (ERC-721, sel. `0x6352211e`, 4byte id 9100). Reverts for never-registered labels; a name past grace keeps its last owner until re-registered (stale but harmless for display).
- **Wrapped names:** both reads report the NameWrapper `0xD4416b13d2b3a9aBae7AcD5D6C2BbDBE25686401` itself; the effective owner of BOTH roles is the wrapper's `ownerOf(uint256(namehash(fullName)))` (its ERC-1155 exposes a singular per-name `ownerOf`).
- **Unwrapped subnames:** the registry owner is the only authority — it plays both roles.

### 5.2 ENS primary-name (reverse) resolution — live-verified 2026-08-05 (ethereum.zoltu.io)

**Why the naive ENSIP-3 walk is insufficient:** ENSIP-19 (final) moved primary-name storage beyond the classic resolver record on `<addr>.addr.reverse` — names may now live in *standalone reverse registrars* (registry-independent `address → name` mappings), which the classic walk `Registry.resolver(<addr>.addr.reverse) → name()` cannot see. Verified live: account `0x93d600ef830e5276bf54a9af365f83c597a0f0df` has NO owner/resolver on its reverse node (both zero), yet official ENS tooling shows primary name `micah.darkflorist.eth` — stored in the Default Reverse Registrar. Account `0xed1e06b49c53293a1321dd47abf8d50f9be77e11` (`micah.zoltu.eth`) uses the classic path (Public Resolver set on its reverse node, `name()` returns the name).

**The dApp resolves ENS primary names via the Universal Resolver — one call, reverse read + forward verification included (ENSIP-23 / ENSIP-19):**

- Universal Resolver `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` (https://docs.ens.domains/learn/deployments).
- `reverse(bytes lookupAddress, uint256 coinType) view returns (string primary, address resolver, address reverseResolver)` — selector **`0x5d78a217`** (verified against the deployed contract). coinType **60** = Ethereum mainnet (per ENSIP-9/19).
- Reverts treated as "no verified name": `ResolverNotFound(bytes)` (`0x77209fe8`) when no record exists; `ReverseAddressMismatch(string,bytes)` (`0xef9c03ce`) when the record does not resolve back to the address (the UR does the forward check internally); potentially `OffchainLookup` for offchain-resolving names.
- Live checks: `UR.reverse(0xed1e…, 60)` → `"micah.zoltu.eth"` (reverseResolver = Public Resolver `0xF29100983E058B709F3D539b0c765937B804AC15`); `UR.reverse(0x93d6…, 60)` → `"micah.darkflorist.eth"` (reverseResolver = `0xa7d635c8de9a58a228aa69353a1699c7cc240dcf`, the ENSIP-19 wildcard resolver registered at `reverse`).

Supporting facts (same live session):

- Default Reverse Registrar `0x283F227c4Bd38ecE252C4Ae7ECE650B0e913f1f9`: `nameForAddr(address)` (sel. `0x4ec3bd23`) held `"micah.darkflorist.eth"` for the darkflorist account, `""` for the zoltu account.
- L1 Reverse Registrar `0xa58E81fe9b61B5c3fE2AFD33CF304c454AbFc7Cb` owns `addr.reverse`; its `nameForAddr(address)` **reverted** for both accounts (the deployed L1 registrar predates the standalone-registrar read interface).
- The wildcard resolver's documented fallback order (`contracts/reverseResolver/ETHReverseResolver.sol`, ens-contracts `55b0eb76`): L1 reverse registrar `nameForAddr` → classic `name()` record on the reverse node → Default Reverse Registrar `nameForAddr`.
