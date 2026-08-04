// All contract addresses and protocol constants, each with a provenance comment.

// ETH Registrar Controller (Latest), deployed June 2025.
// renew(string,uint256,bytes32) payable; rentPrice(string,uint256) view
// returns (uint256 base, uint256 premium).
// Sources: https://docs.ens.domains/learn/deployments
//          https://github.com/ensdomains/ens-contracts/blob/main/deployments/mainnet/ETHRegistrarController.json
export const ENS_REGISTRAR_CONTROLLER = '0x59E16fcCd424Cc24e280Be16E11Bcd56fb0CE547';

// ENS Base Registrar Implementation. nameExpires(uint256) view returns (uint256).
// Source: https://docs.ens.domains/learn/deployments
export const BASE_REGISTRAR = '0x57f1887a8BF19b14fC0dF6Fd9B2acc9Af147eA85';

// Dark Florist PetalLock OpenRenewalManager: extendExpiry(bytes32 parentNode,
// bytes32 labelhash, uint64 expiry) — non-payable permissionless pass-through
// to the ENS NameWrapper. Handles no ETH.
// Source: https://github.com/DarkFlorist/PetalLock/blob/main/solidity/contracts/PetalLock.sol (hardcoded constant)
export const OPEN_RENEWAL_MANAGER = '0x55B75C29834DFd71ef30E2C828a938394564f0C0';

// gwei.domains (GNS) NameNFT. renew(uint256 tokenId) payable (+365 days per
// call, anyone may call, excess refunded, fee burned);
// expiresAt(uint256) view returns (uint256).
// Sources: https://github.com/lucadonnoh/gwei-names (README)
//          https://github.com/lucadonnoh/gwei-names/blob/master/sdk/src/constants.ts (GNS_CONTRACT)
export const GNS_NAME_NFT = '0x9D51D507BC7264d4fE8Ad1cf7Fe191933A0a81d6';

// Canonical Multicall3, same address on virtually every EVM chain.
// aggregate3Value((address target, bool allowFailure, uint256 value, bytes callData)[]) payable.
// Source: https://github.com/mds1/multicall
export const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';

// namehash('gwei') — the GNS root node, from NameNFT.sol's GWEI_NODE constant.
// Not trusted blindly: a unit test asserts it equals our own EIP-137
// computation of namehash('gwei').
// Source: https://github.com/lucadonnoh/gwei-names/blob/master/src/NameNFT.sol
export const GWEI_NODE = '0xcca9c7f2dbe2808af0de2982fc84314bfa68a82a6a60ad5cd757f91a233d7d7f';

export const ZERO_BYTES32 = '0x' + '0'.repeat(64);

// 365 days in seconds. Both the ENS renewal "year" (as used by PetalLock) and
// GNS REGISTRATION_PERIOD are exactly 365 days.
export const SECONDS_PER_YEAR = 31_536_000n;

// 90 days in seconds — the post-expiry grace period in both the ENS
// BaseRegistrar and the GNS NameNFT.
export const GRACE_PERIOD_SECONDS = 7_776_000n;

// Client-side caps on renewal length (not contract rules). The GNS cap mirrors
// the official gwei.domains dapp's UI limit of 25 renew() calls per Multicall3 tx.
export const MAX_ETH_YEARS = 100;
export const MAX_GNS_YEARS_PER_TX = 25;

// Buffer added on top of rentPrice().base when sending an .eth renewal.
// The ENS price oracle is USD-denominated via a Chainlink ETH/USD feed, so the
// required value can drift upward between quoting and mining (underpayment
// reverts InsufficientValue()). The controller refunds ALL excess to
// msg.sender (renew() sends back msg.value - price.base), so a small
// overpayment is safe and costs nothing beyond a temporarily locked refund.
export const ETH_PRICE_BUFFER_PERCENT = 2n;

// GNS fee per renew() call (each call adds exactly 365 days), keyed by the
// label's UTF-8 byte length. This is a hardcoded copy of the pure tier table in
// NameNFT.sol getFee(): the contract is ownerless and immutable, so the table
// can never change; the official SDK hardcodes it the same way.
// Sources: https://github.com/lucadonnoh/gwei-names/blob/master/src/NameNFT.sol (FEE_LEN1..4, DEFAULT_FEE)
//          https://github.com/lucadonnoh/gwei-names/blob/master/sdk/src/constants.ts
export function gnsFeePerYear(labelByteLength: number): bigint {
  if (labelByteLength === 1) return 500_000_000_000_000_000n; // 0.5 ETH
  if (labelByteLength === 2) return 100_000_000_000_000_000n; // 0.1 ETH
  if (labelByteLength === 3) return 50_000_000_000_000_000n; // 0.05 ETH
  if (labelByteLength === 4) return 10_000_000_000_000_000n; // 0.01 ETH
  if (labelByteLength >= 5) return 500_000_000_000_000n; // 0.0005 ETH (DEFAULT_FEE)
  throw new Error(`gnsFeePerYear: invalid label byte length ${labelByteLength}`);
}
