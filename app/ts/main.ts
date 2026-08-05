// Browser entry point for the ENS & .gwei renewal page. Three renewal paths, all on Ethereum mainnet: paid .eth renewal via the ETH Registrar Controller, free expiry extension for .eth (sub)names via the OpenRenewalManager, and paid .gwei renewal via the GNS NameNFT (multi-year batched via Multicall3).
// All chain access goes through the injected EIP-1193 wallet — the page holds no keys and talks to no RPC directly. Dynamic text is written only via textContent / DOM nodes — never innerHTML.

import { parseName, type ParsedName } from './names.js';
import { availableMethods, quoteRenewal, sendRenewal, trackTransaction, TX_POLL_INTERVAL_MS, type Quote, type RenewalMethod } from './renewal.js';
import { lookupOwnership, lookupReverseName, type NameOwnership } from './lookup.js';
import { getChainId, getConnectedAccount, getInjectedProvider, requestAccount, switchToMainnet, type Eip1193Provider } from './wallet.js';
import { formatDate, formatEth, renewalStatus } from './format.js';
import { BASE_REGISTRAR, ENS_REGISTRAR_CONTROLLER, ENS_REGISTRY, ENS_UNIVERSAL_RESOLVER, GNS_NAME_NFT, MAX_ETH_YEARS, MAX_GNS_YEARS_PER_TX, MULTICALL3, NAME_WRAPPER, OPEN_RENEWAL_MANAGER, SECONDS_PER_YEAR } from './contracts.js';

// Fail fast on HTML drift: a missing element is a bug, not a runtime condition.
function el<T extends HTMLElement>(id: string): T {
	const node = document.getElementById(id);
	if (node === null) throw new Error(`index.html is missing #${id}`);
	return node as T;
}

const connectBtn = el<HTMLButtonElement>('connect-btn'), switchBtn = el<HTMLButtonElement>('switch-btn'), renewBtn = el<HTMLButtonElement>('renew-btn');
const nameInput = el<HTMLInputElement>('name-input'), yearsInput = el<HTMLInputElement>('years-input');
const accountLabel = el<HTMLSpanElement>('account-label'), statusEl = el<HTMLParagraphElement>('status');
const nameError = el<HTMLParagraphElement>('name-error'), nameInfo = el<HTMLParagraphElement>('name-info'), ownerInfo = el<HTMLParagraphElement>('owner-info'), methodHint = el<HTMLParagraphElement>('method-hint');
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
	lastQuote: Quote | null; // last successfully rendered quote (for the current name/method/years); advanced locally on tx confirmation
	quoteSeq: number; // monotonic quote request id; stale responses are dropped
	quoteTimer: ReturnType<typeof setTimeout> | undefined;
	ownership: NameOwnership | null; // last ownership lookup for the current name
	ownershipNames: { owner: string | null; manager: string | null } | null; // reverse-resolved display names for the owner/manager addresses (progressive enhancement of the not-yours warning)
	ownerSeq: number; // monotonic ownership request id; stale responses are dropped
	ownerTimer: ReturnType<typeof setTimeout> | undefined;
	reverseName: string | null; // reverse-resolved primary name of the connected account (.gwei preferred over .eth)
	reverseSeq: number; // monotonic reverse-lookup id; stale responses are dropped
	txSeq: number; // monotonic tx-tracker id; stale tracker updates are dropped
	tracking: boolean; // a tx tracker is actively polling (no terminal update yet)
};
const state: UiState = {
	provider: null, account: null, chainId: null, parsed: null, sending: false, quoteReleased: false, lastQuote: null,
	quoteSeq: 0, quoteTimer: undefined, ownership: null, ownershipNames: null, ownerSeq: 0, ownerTimer: undefined, reverseName: null, reverseSeq: 0, txSeq: 0, tracking: false,
};

const METHOD_LABELS: Record<RenewalMethod, string> = {
	'eth-controller': 'Paid renewal (ETH Registrar Controller)', 'eth-open-renewal-manager': 'Extend expiry for free (OpenRenewalManager)',
	gns: 'Paid renewal (GNS NameNFT)',
};
const METHOD_HINTS: Record<RenewalMethod, string> = {
	'eth-controller': 'Anyone can pay to renew any .eth name — you do not need to be the owner. Excess ETH is refunded by the controller.',
	'eth-open-renewal-manager': "Free. Extends a wrapped name's expiry as far as the parent allows. Only works if the name is wrapped and OpenRenewalManager is approved (or the CAN_EXTEND_EXPIRY fuse is burned) — otherwise the transaction reverts.",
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
// The open-renewal-manager path ignores `years` (it always extends to uint64 max and lets the NameWrapper clamp), so report 1 for it.
function currentYears(): number { return currentMethod() === 'eth-open-renewal-manager' ? 1 : yearsInput.valueAsNumber; }
function refreshRenewButton(): void { renewBtn.disabled = !isReady() || state.parsed === null || state.sending || state.quoteReleased; }
function refreshAvailability(): void {
	const ready = isReady();
	nameInput.disabled = yearsInput.disabled = !ready;
	for (const radio of methodGroup.querySelectorAll<HTMLInputElement>('input[name="method"]')) radio.disabled = !ready;
	refreshRenewButton();
}

// --- Wallet / network ---
// The reverse-resolved primary name when known (.gwei preferred), otherwise the full lowercase address (state.account is already lowercased). When a name is shown, the address moves to the title tooltip. #account-label's CSS ellipsizes only when space is genuinely tight.
function renderAccountLabel(): void {
	if (state.account === null) return;
	accountLabel.textContent = state.reverseName ?? state.account;
	accountLabel.title = state.reverseName !== null ? state.account : '';
}

// Reverse-resolves the connected account (read-only; .gwei preferred over .eth). Async — the label shows the plain address until the lookup lands.
async function refreshReverseName(): Promise<void> {
	const p = state.provider, account = state.account;
	if (p === null || account === null || !isReady()) return;
	const seq = ++state.reverseSeq;
	// A failed lookup is indistinguishable from "no name set" — the plain address is the safe fallback.
	const result = await lookupReverseName(p, account).catch(() => null);
	if (seq !== state.reverseSeq) return; // superseded by a wallet change — drop it
	state.reverseName = result === null ? null : result.name;
	renderAccountLabel();
}

function renderWallet(): void {
	const connected = state.account !== null;
	connectBtn.hidden = connected;
	accountLabel.hidden = !connected;
	renderAccountLabel();
	networkBanner.hidden = !connected || state.chainId === 1;
	refreshAvailability();
	if (isReady()) {
		if (state.parsed !== null) {
			scheduleQuote();
			scheduleOwnership();
		}
		void refreshReverseName();
		return;
	}
	// Not on mainnet (or disconnected): no chain reads, drop any stale quote and lookups.
	cancelPendingQuote(); quotePanel.replaceChildren(); state.lastQuote = null;
	cancelPendingOwnership(); state.ownership = null; state.ownershipNames = null; ownerInfo.hidden = true;
	state.reverseSeq++; state.reverseName = null; renderAccountLabel();
	state.quoteReleased = false;
}

// Stops the in-flight tx tracker, if any: after a genuine wallet/chain change the receipt poll would hit the wrong chain (or track a tx submitted from a different account's context).
function stopTracking(): void {
	state.txSeq++;
	if (state.tracking) {
		state.tracking = false;
		const live = document.getElementById('tx-live');
		if (live !== null) {
			live.className = 'warn';
			live.textContent = 'Stopped tracking — wallet state changed; the transaction may still confirm on mainnet.';
		}
	}
}

// Re-reads account + chain id from the wallet and re-renders. A failing read keeps the previous value; renderWallet still runs.
// Wallet events are only hints, and wallets fire spurious no-op accountsChanged/chainChanged events (e.g. on transaction submission) — so the tracker is stopped only when the account or chain ACTUALLY changed; a no-op event must never kill an in-flight track.
async function syncWallet(): Promise<void> {
	const p = state.provider;
	if (p === null) return;
	const account = await getConnectedAccount(p).catch(() => state.account);
	const chainId = await getChainId(p).catch(() => state.chainId);
	const changed = account !== state.account || chainId !== state.chainId;
	state.account = account;
	state.chainId = chainId;
	if (changed) stopTracking();
	renderWallet();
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
	// Whether the switch succeeds or the user rejects it, re-read the chain id: the banner simply reflects whatever the wallet reports afterwards.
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
	state.parsed = null; state.quoteReleased = false; state.lastQuote = null;
	cancelPendingQuote(); quotePanel.replaceChildren();
	cancelPendingOwnership(); state.ownership = null; state.ownershipNames = null;
	nameError.hidden = nameInfo.hidden = ownerInfo.hidden = downstream.hidden = true;
	try {
		const parsed = parseName(nameInput.value);
		state.parsed = parsed;
		nameInfo.textContent = describeName(parsed);
		nameInfo.hidden = false;
		renderMethods(parsed);
		downstream.hidden = false;
		scheduleQuote();
		scheduleOwnership();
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
	// eth-controller shows the buffered maxFeeWei — the amount the wallet will actually ask for (feeWei + oracle-drift buffer); the rest is refunded.
	const costText = q.method === 'eth-controller' && q.maxFeeWei !== null ? `Renewal cost: at most ${formatEth(q.maxFeeWei)} ETH (excess is refunded)` : free ? 'Renewal cost: 0 ETH (gas only)' : `Renewal cost: ${formatEth(q.feeWei)} ETH`;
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
		state.lastQuote = quote;
		state.quoteReleased = quote.status === 'released'; renderQuote(quote);
	} catch (err) {
		if (seq !== state.quoteSeq) return;
		state.quoteReleased = false;
		// Renew stays available on quote failure: sendRenewal re-quotes the price fresh at send time, so a failed quote never blocks a real attempt. The message is shown verbatim — it may be an input-validation error (e.g. non-integer years), not a fetch failure.
		quotePanel.replaceChildren(para(errMessage(err), 'muted'));
	}
	refreshRenewButton();
}

// --- Ownership feedback (anti-typo guard) ---
// Anyone may renew any name, so ownership is never a blocker — this only tells the user whether the parsed name belongs to their connected account, to catch typos that would extend someone else's name.
function cancelPendingOwnership(): void {
	if (state.ownerTimer !== undefined) clearTimeout(state.ownerTimer);
	state.ownerSeq++; // invalidate any in-flight response
}

// Re-check ownership 600ms after the last name/wallet change (same debounce cadence as quotes).
function scheduleOwnership(): void {
	cancelPendingOwnership();
	state.ownerTimer = setTimeout(() => void refreshOwnership(), 600);
}

function renderOwnership(): void {
	const o = state.ownership, account = state.account;
	if (o === null || account === null) {
		ownerInfo.hidden = true;
		return;
	}
	const youOwn = o.owner !== null && o.owner === account;
	const youManage = o.manager !== null && o.manager === account;
	let className = 'muted';
	const lines: string[] = [];
	if (o.owner === null && o.manager === null) {
		lines.push('No ownership record found on-chain — the name may not be registered.');
	} else if (youOwn && (o.manager === null || youManage)) {
		className = 'ok';
		lines.push(o.manager === null ? 'Owned by the connected account.' : 'Owned and managed by the connected account.');
	} else if (youManage && o.owner === null) {
		className = 'ok';
		lines.push('Managed by the connected account (owner unknown).');
	} else if (youOwn) {
		className = 'warn';
		lines.push(`Owned by the connected account, but managed by ${o.manager}.`);
	} else if (youManage) {
		className = 'warn';
		lines.push(`Managed by the connected account, but owned by ${o.owner}.`);
	} else {
		className = 'warn';
		lines.push('This name is not owned by you.  Anyone can renew this name, but verify the spelling before doing so.');
		// Reverse-resolved names replace the hex once the lookup lands (state.ownershipNames); absent roles are omitted (.gwei has no manager).
		const ownerDisplay = state.ownershipNames?.owner ?? o.owner;
		const managerDisplay = state.ownershipNames?.manager ?? o.manager;
		if (ownerDisplay !== null) lines.push(`Owner: ${ownerDisplay}`);
		if (managerDisplay !== null) lines.push(`Manager: ${managerDisplay}`);
	}
	ownerInfo.className = `small ${className}`;
	// Lines are joined with <br> elements — text nodes only, never innerHTML.
	ownerInfo.replaceChildren(...lines.flatMap((line, i) => (i === 0 ? [document.createTextNode(line)] : [document.createElement('br'), document.createTextNode(line)])));
	ownerInfo.hidden = false;
}

async function refreshOwnership(): Promise<void> {
	const p = state.provider, parsed = state.parsed;
	if (p === null || !isReady() || parsed === null) return;
	const seq = ++state.ownerSeq;
	// lookupOwnership maps every per-call failure to null already; this catch is only for something truly unexpected (e.g. malformed return data) — treat it as "unknown" rather than nagging.
	const ownership = await lookupOwnership(p, parsed).catch(() => ({ owner: null, manager: null }));
	if (seq !== state.ownerSeq) return; // superseded by a newer request — drop it
	state.ownership = ownership;
	state.ownershipNames = null;
	renderOwnership();
	// Progressive enhancement: only the not-yours warning shows owner/manager strings — reverse-resolve those addresses and re-render with names where available (deduped: subnames report the same address for both roles).
	const account = state.account;
	if (account === null || ownership.owner === account || ownership.manager === account) return;
	const addresses = [...new Set([ownership.owner, ownership.manager].filter((a): a is string => a !== null))];
	if (addresses.length === 0) return;
	const names = new Map<string, string | null>();
	await Promise.all(addresses.map(async (address) => {
		const result = await lookupReverseName(p, address).catch(() => null);
		names.set(address, result === null ? null : result.name);
	}));
	if (seq !== state.ownerSeq) return; // superseded by a newer request — drop it
	state.ownershipNames = { owner: ownership.owner === null ? null : names.get(ownership.owner) ?? null, manager: ownership.manager === null ? null : names.get(ownership.manager) ?? null };
	renderOwnership();
}

// --- Sending the renewal ---
async function onRenew(): Promise<void> {
	const p = state.provider, parsed = state.parsed, method = currentMethod(), account = state.account;
	if (p === null || parsed === null || method === null || account === null || !isReady()) return;
	state.sending = true; refreshRenewButton();
	setStatus('Confirm the transaction in your wallet…');
	try {
		const years = currentYears();
		const hash = await sendRenewal(p, account, parsed, method, years);
		const seq = ++state.txSeq; // a new submission supersedes any previous tracker
		state.tracking = true;
		// Full hash in a <code> element: wraps (via .status overflow-wrap) and stays auditable/copyable.
		const hashCode = Object.assign(document.createElement('code'), { textContent: hash });
		const live = Object.assign(document.createElement('span'), {
			id: 'tx-live', textContent: 'Waiting for confirmation… (polls your wallet, no external service)',
		});
		const etherscan = Object.assign(document.createElement('a'), {
			href: `https://etherscan.io/tx/${hash}`, textContent: 'Etherscan', target: '_blank', rel: 'noopener',
		});
		const blockchair = Object.assign(document.createElement('a'), {
			href: `https://blockchair.com/ethereum/transaction/${hash}`, textContent: 'Blockchair', target: '_blank', rel: 'noopener',
		});
		// Explorer links are conveniences only — the tracking above works without any external service, so neither explorer is a point of failure.
		const explorers = Object.assign(document.createElement('span'), { className: 'muted small' });
		explorers.append('Explorer links (optional): ', etherscan, ' · ', blockchair);
		statusEl.replaceChildren('Transaction submitted: ', hashCode, document.createElement('br'), live, document.createElement('br'), explorers);
		void trackTransaction(p, hash, (tx) => {
			if (seq !== state.txSeq) return; // superseded by a newer tx or a wallet change — drop the update
			if (tx.state === 'pending') {
				live.textContent = 'Waiting for confirmation… (polls your wallet, no external service)';
				return;
			}
			state.tracking = false; // every non-pending state is terminal
			if (tx.state === 'confirmed') {
				live.className = 'ok';
				live.textContent = `Confirmed in block ${tx.blockNumber}. Gas used: ${tx.gasUsed}.`;
				// Renewal semantics are deterministic (expiry += years × 365d for both paid paths), so advance the last quote locally and show the new dates instantly — a re-quote right now could hit a node that has not imported the block yet and re-render stale dates. A reconcile quote one block later replaces it with chain truth (supersede any in-flight quote, but keep the advanced quote on screen while it loads).
				if (state.lastQuote !== null && state.lastQuote.currentExpiryUnix !== null) {
					const extension = BigInt(years) * SECONDS_PER_YEAR;
					const advanced: Quote = { ...state.lastQuote, currentExpiryUnix: state.lastQuote.currentExpiryUnix + extension, newExpiryUnix: state.lastQuote.newExpiryUnix === null ? null : state.lastQuote.newExpiryUnix + extension, status: renewalStatus(state.lastQuote.currentExpiryUnix + extension, BigInt(Math.floor(Date.now() / 1000))) };
					state.lastQuote = advanced;
					state.quoteReleased = advanced.status === 'released';
					renderQuote(advanced);
					refreshRenewButton();
				}
				cancelPendingQuote();
				state.quoteTimer = setTimeout(() => void refreshQuote(), TX_POLL_INTERVAL_MS);
			} else if (tx.state === 'failed') {
				live.className = 'error';
				live.textContent = `The transaction was included in block ${tx.blockNumber} but reverted on-chain — no renewal happened; gas was consumed.`;
			} else {
				live.className = 'warn';
				live.textContent = 'Still unconfirmed after ~5 minutes. It may still be mined or may have been dropped — your wallet shows its status.';
			}
		});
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
		['Base Registrar (expiry & .eth owner lookup)', BASE_REGISTRAR],
		['ENS Registry (manager lookup)', ENS_REGISTRY],
		['ENS Universal Resolver (primary-name reverse lookups)', ENS_UNIVERSAL_RESOLVER],
		['ENS NameWrapper (wrapped-name owner lookup)', NAME_WRAPPER],
		['OpenRenewalManager', OPEN_RENEWAL_MANAGER],
		['GNS NameNFT (incl. .gwei reverse resolution)', GNS_NAME_NFT],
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
	// Wallet events are only hints to re-read wallet state (payload shapes differ across wallets); renderWallet() re-derives everything downstream.
	provider.on?.('accountsChanged', () => void syncWallet());
	provider.on?.('chainChanged', () => void syncWallet());
	connectBtn.addEventListener('click', () => void onConnect());
	switchBtn.addEventListener('click', () => void onSwitch());
	nameInput.addEventListener('input', onNameInput);
	yearsInput.addEventListener('input', scheduleQuote);
	renewBtn.addEventListener('click', () => void onRenew());
	await syncWallet(); // restores an already-connected session (eth_accounts never prompts)
	refreshAvailability();
}

void init();
