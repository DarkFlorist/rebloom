// Browser entry point for the ENS & .gwei renewal page. Three renewal paths,
// all on Ethereum mainnet: paid .eth renewal via the ETH Registrar Controller,
// free expiry extension for .eth (sub)names via the OpenRenewalManager, and
// paid .gwei renewal via the GNS NameNFT (multi-year batched via Multicall3).
// All chain access goes through the injected EIP-1193 wallet — the page holds
// no keys and talks to no RPC directly. Dynamic text is written only via
// textContent / DOM nodes — never innerHTML.

import { parseName, type ParsedName } from './names.js';
import { availableMethods, quoteRenewal, sendRenewal, type Quote, type RenewalMethod } from './renewal.js';
import { getChainId, getConnectedAccount, getInjectedProvider, requestAccount, switchToMainnet, type Eip1193Provider } from './wallet.js';
import { formatDate, formatEth } from './format.js';
import { BASE_REGISTRAR, ENS_REGISTRAR_CONTROLLER, GNS_NAME_NFT, MAX_ETH_YEARS, MAX_GNS_YEARS_PER_TX, MULTICALL3, OPEN_RENEWAL_MANAGER } from './contracts.js';

// Fail fast on HTML drift: a missing element is a bug, not a runtime condition.
function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`index.html is missing #${id}`);
  return node as T;
}

const connectBtn = el<HTMLButtonElement>('connect-btn'), switchBtn = el<HTMLButtonElement>('switch-btn'), renewBtn = el<HTMLButtonElement>('renew-btn');
const nameInput = el<HTMLInputElement>('name-input'), yearsInput = el<HTMLInputElement>('years-input');
const accountLabel = el<HTMLSpanElement>('account-label'), statusEl = el<HTMLParagraphElement>('status');
const nameError = el<HTMLParagraphElement>('name-error'), nameInfo = el<HTMLParagraphElement>('name-info'), methodHint = el<HTMLParagraphElement>('method-hint');
const noWalletNotice = el<HTMLParagraphElement>('no-wallet-notice');
const networkBanner = el<HTMLDivElement>('network-banner'), downstream = el<HTMLDivElement>('downstream'), methodGroup = el<HTMLDivElement>('method-group');
const yearsRow = el<HTMLDivElement>('years-row'), quotePanel = el<HTMLDivElement>('quote-panel'), contractsList = el<HTMLDivElement>('contracts-list');

type UiState = {
  provider: Eip1193Provider | null;
  account: string | null; // lowercased address once connected
  chainId: number | null;
  parsed: ParsedName | null; // last successfully parsed name
  sending: boolean; // renewal tx submission in flight
  quoteReleased: boolean; // last quote: name is released → block Renew
  quoteSeq: number; // monotonic quote request id; stale responses are dropped
  quoteTimer: ReturnType<typeof setTimeout> | undefined;
};
const state: UiState = { provider: null, account: null, chainId: null, parsed: null, sending: false, quoteReleased: false, quoteSeq: 0, quoteTimer: undefined };

const METHOD_LABELS: Record<RenewalMethod, string> = {
  'eth-controller': 'Paid renewal (ETH Registrar Controller)', 'eth-open-renewal-manager': 'Extend expiry for free (OpenRenewalManager)',
  gns: 'Paid renewal (GNS NameNFT)',
};
const METHOD_HINTS: Record<RenewalMethod, string> = {
  'eth-controller': 'Anyone can pay to renew any .eth name — you do not need to be the owner. Excess ETH is refunded by the controller.',
  'eth-open-renewal-manager':
    "Free. Extends a wrapped name's expiry as far as the parent allows. Only works if the name is wrapped and " +
    'OpenRenewalManager is approved (or the CAN_EXTEND_EXPIRY fuse is burned) — otherwise the transaction reverts.',
  gns: 'Anyone can renew any .gwei name. Each year is one renew() call; multiple years are batched into a single transaction via Multicall3. Fees are burned.',
};
const STATUS_TEXT: Record<NonNullable<Quote['status']>, [string, string]> = { // status → [css class, text]
  active: ['ok', 'active'], grace: ['warn', 'in grace period (renew soon)'],
  released: ['error', 'released — cannot be renewed, it must be re-registered'],
};

function errMessage(err: unknown): string { return err instanceof Error ? err.message : String(err); }
function isReady(): boolean { return state.provider !== null && state.account !== null && state.chainId === 1; }
function setStatus(text: string): void { statusEl.textContent = text; }
function para(text: string, className?: string): HTMLParagraphElement {
  const p = Object.assign(document.createElement('p'), { textContent: text });
  return className === undefined ? p : Object.assign(p, { className });
}
function currentMethod(): RenewalMethod | null {
  const checked = methodGroup.querySelector<HTMLInputElement>('input[name="method"]:checked');
  return checked === null ? null : (checked.value as RenewalMethod);
}
// The open-renewal-manager path ignores `years` (it always extends to uint64
// max and lets the NameWrapper clamp), so report 1 for it.
function currentYears(): number { return currentMethod() === 'eth-open-renewal-manager' ? 1 : yearsInput.valueAsNumber; }
function refreshRenewButton(): void { renewBtn.disabled = !isReady() || state.parsed === null || state.sending || state.quoteReleased; }
function refreshAvailability(): void {
  const ready = isReady();
  nameInput.disabled = yearsInput.disabled = !ready;
  for (const radio of methodGroup.querySelectorAll<HTMLInputElement>('input[name="method"]')) radio.disabled = !ready;
  refreshRenewButton();
}

// --- Wallet / network ---
function renderWallet(): void {
  const connected = state.account !== null;
  connectBtn.hidden = connected;
  accountLabel.hidden = !connected;
  if (state.account !== null) accountLabel.textContent = `${state.account.slice(0, 6)}…${state.account.slice(-4)}`;
  networkBanner.hidden = !connected || state.chainId === 1;
  refreshAvailability();
  if (isReady()) {
    if (state.parsed !== null) scheduleQuote();
    return;
  }
  // Not on mainnet (or disconnected): no chain reads, drop any stale quote.
  cancelPendingQuote(); quotePanel.replaceChildren();
  state.quoteReleased = false;
}

async function onConnect(): Promise<void> {
  const p = state.provider;
  if (p === null) return;
  connectBtn.disabled = true;
  try {
    state.account = await requestAccount(p);
    state.chainId = await getChainId(p);
    setStatus('');
  } catch (err) {
    setStatus(`Could not connect: ${errMessage(err)}`);
  }
  connectBtn.disabled = false;
  renderWallet();
}

async function onSwitch(): Promise<void> {
  const p = state.provider;
  if (p === null) return;
  switchBtn.disabled = true;
  // Whether the switch succeeds or the user rejects it, re-read the chain id:
  // the banner simply reflects whatever the wallet reports afterwards.
  await switchToMainnet(p).catch(() => undefined);
  state.chainId = await getChainId(p).catch(() => state.chainId);
  switchBtn.disabled = false;
  renderWallet();
}

// --- Name input + method selection ---
function describeName(p: ParsedName): string {
  if (p.kind === 'eth-2ld') return `.eth name (label: ${p.label})`;
  return p.kind === 'eth-sub' ? `.eth subname of ${p.parent}` : '.gwei name';
}

function updateMethodUI(): void {
  const method = currentMethod();
  if (method === null) return;
  methodHint.textContent = METHOD_HINTS[method];
  yearsRow.hidden = method === 'eth-open-renewal-manager'; // years are meaningless there
  yearsInput.max = String(method === 'gns' ? MAX_GNS_YEARS_PER_TX : MAX_ETH_YEARS);
}

function renderMethods(parsed: ParsedName): void {
  const labels = availableMethods(parsed).map((method, i) => {
    const input = Object.assign(document.createElement('input'), {
      type: 'radio', name: 'method', value: method, id: `method-${method}`,
      checked: i === 0, disabled: !isReady(), // first available method is auto-selected
    });
    input.addEventListener('change', () => { updateMethodUI(); scheduleQuote(); });
    const label = Object.assign(document.createElement('label'), { className: 'radio', htmlFor: input.id });
    label.append(input, ` ${METHOD_LABELS[method]}`);
    return label;
  });
  methodGroup.replaceChildren(...labels);
  updateMethodUI();
}

function onNameInput(): void {
  state.parsed = null; state.quoteReleased = false;
  cancelPendingQuote(); quotePanel.replaceChildren();
  nameError.hidden = nameInfo.hidden = downstream.hidden = true;
  try {
    const parsed = parseName(nameInput.value);
    state.parsed = parsed;
    nameInfo.textContent = describeName(parsed);
    nameInfo.hidden = false;
    renderMethods(parsed);
    downstream.hidden = false;
    scheduleQuote();
  } catch (err) {
    nameError.textContent = errMessage(err);
    nameError.hidden = false;
  }
  refreshRenewButton();
}

// --- Quoting ---
function cancelPendingQuote(): void {
  if (state.quoteTimer !== undefined) clearTimeout(state.quoteTimer);
  state.quoteSeq++; // invalidate any in-flight response
}

// Re-quote 600ms after the last change of name/method/years (debounce).
function scheduleQuote(): void {
  cancelPendingQuote(); // clears the old timer AND invalidates any in-flight response
  quotePanel.replaceChildren(); // the old quote no longer matches the inputs
  state.quoteTimer = setTimeout(() => void refreshQuote(), 600);
}

function renderQuote(q: Quote): void {
  const free = q.method === 'eth-open-renewal-manager';
  // eth-controller shows the buffered maxFeeWei — the amount the wallet will
  // actually ask for (feeWei + oracle-drift buffer); the rest is refunded.
  const costText =
    q.method === 'eth-controller' && q.maxFeeWei !== null
      ? `Renewal cost: at most ${formatEth(q.maxFeeWei)} ETH (excess is refunded)`
      : free
        ? 'Renewal cost: 0 ETH (gas only)'
        : `Renewal cost: ${formatEth(q.feeWei)} ETH`;
  const nodes: Node[] = [para(costText)];
  if (q.currentExpiryUnix !== null) {
    const [className, textContent] = q.status === null ? ['muted', 'unknown'] : STATUS_TEXT[q.status];
    const span = Object.assign(document.createElement('span'), { className, textContent });
    const line = document.createElement('p');
    line.append(`Current expiry: ${formatDate(q.currentExpiryUnix)} (`, span, ')'); nodes.push(line);
  }
  // No hypothetical new expiry for a released name — it cannot be renewed.
  if (q.newExpiryUnix !== null && q.status !== 'released') nodes.push(para(`Expiry after renewal: ${formatDate(q.newExpiryUnix)}`));
  if (q.currentExpiryUnix === null && !free) nodes.push(para('No on-chain expiry record found — the name may not exist and the renewal transaction would revert.', 'warn'));
  if (q.status === 'released') nodes.push(para('This name has been released and cannot be renewed — it must be re-registered.', 'error'));
  quotePanel.replaceChildren(...nodes);
}

async function refreshQuote(): Promise<void> {
  const p = state.provider, parsed = state.parsed, method = currentMethod();
  if (p === null || !isReady() || parsed === null || method === null) return;
  const seq = ++state.quoteSeq;
  quotePanel.replaceChildren(para('Quoting…', 'muted'));
  try {
    const quote = await quoteRenewal(p, parsed, method, currentYears());
    if (seq !== state.quoteSeq) return; // superseded by a newer request — drop it
    state.quoteReleased = quote.status === 'released'; renderQuote(quote);
  } catch (err) {
    if (seq !== state.quoteSeq) return;
    state.quoteReleased = false;
    // Renew stays available on quote failure: sendRenewal re-quotes the price
    // fresh at send time, so a failed quote never blocks a real attempt. The
    // message is shown verbatim — it may be an input-validation error (e.g.
    // non-integer years), not a fetch failure.
    quotePanel.replaceChildren(para(errMessage(err), 'muted'));
  }
  refreshRenewButton();
}

// --- Sending the renewal ---
async function onRenew(): Promise<void> {
  const p = state.provider, parsed = state.parsed, method = currentMethod(), account = state.account;
  if (p === null || parsed === null || method === null || account === null || !isReady()) return;
  state.sending = true; refreshRenewButton();
  setStatus('Confirm the transaction in your wallet…');
  try {
    const hash = await sendRenewal(p, account, parsed, method, currentYears());
    const link = Object.assign(document.createElement('a'), {
      href: `https://etherscan.io/tx/${hash}`, textContent: hash, target: '_blank', rel: 'noopener',
    });
    statusEl.replaceChildren('Transaction sent: ', link, '. Track it on Etherscan — this page does not wait for confirmation.');
  } catch (err) {
    setStatus((err as { code?: number }).code === 4001 ? 'Rejected in wallet.' : `Error: ${errMessage(err)}`);
  } finally {
    state.sending = false; refreshRenewButton();
  }
}

// --- Footer + init ---
function buildContractsFooter(): void {
  const entries: [string, string][] = [
    ['ENS Registrar Controller', ENS_REGISTRAR_CONTROLLER],
    ['Base Registrar (expiry lookup)', BASE_REGISTRAR],
    ['OpenRenewalManager', OPEN_RENEWAL_MANAGER],
    ['GNS NameNFT', GNS_NAME_NFT],
    ['Multicall3 (only for multi-year .gwei)', MULTICALL3],
  ];
  for (const [role, address] of entries) {
    const link = Object.assign(document.createElement('a'), {
      href: `https://etherscan.io/address/${address}`, textContent: address, target: '_blank', rel: 'noopener',
    });
    const line = para('', 'contract-line'); line.append(`${role}: `, link);
    contractsList.append(line);
  }
}

async function init(): Promise<void> {
  buildContractsFooter();
  const provider = getInjectedProvider();
  state.provider = provider;
  if (provider === null) {
    noWalletNotice.hidden = false; connectBtn.hidden = true;
    refreshAvailability(); // leaves every form input disabled
    return;
  }
  // Restore an already-connected session (eth_accounts never prompts), so a
  // reload lands back on the connected state instead of looking disconnected.
  state.account = await getConnectedAccount(provider);
  if (state.account !== null) state.chainId = await getChainId(provider);
  renderWallet();
  // Reload is the simplest correct reaction to wallet state changes: account,
  // chain id and any in-flight quote are all rebuilt from scratch on load.
  // But wallets emit accountsChanged right after eth_requestAccounts resolves,
  // so reloading on that echo would undo the connect — compare first and
  // reload only on an ACTUAL change.
  provider.on?.('accountsChanged', (payload: unknown) => {
    const accounts = payload as string[]; // EIP-1193: new permitted accounts
    if ((accounts[0]?.toLowerCase() ?? null) !== state.account) location.reload();
  });
  // EIP-1193 chainChanged payload is the new chain id as 0x-hex. If it is
  // malformed the comparison fails and we reload — the safe direction.
  provider.on?.('chainChanged', (payload: unknown) => {
    if (parseInt(payload as string, 16) !== state.chainId) location.reload();
  });
  connectBtn.addEventListener('click', () => void onConnect());
  switchBtn.addEventListener('click', () => void onSwitch());
  nameInput.addEventListener('input', onNameInput);
  yearsInput.addEventListener('input', scheduleQuote);
  renewBtn.addEventListener('click', () => void onRenew());
  refreshAvailability();
}

void init();
