/**
 * Where escrow01's budgets live on Sepolia, and how the app reaches them.
 *
 * Addresses are the deployment of contracts/ (contracts/README.md, "Sepolia")
 * and Zama's cUSDTMock with its underlying USDTMock. The bundler and
 * paymaster are Openfort's, configured through `.env.local`, which stays out
 * of git: `VITE_BUNDLER_URL`, `VITE_BUNDLER_AUTH_HEADER` (a publishable
 * `pk_test_…` key) and `VITE_OPENFORT_POLICY_ID` (the fee sponsorship).
 */

// No imports: the page loads this with its first chunk, before viem is needed.

export const CHAIN_ID = 11155111;

export const ESCROW_ADDRESS = /** @type {`0x${string}`} */ (
	'0x6Ee3Fa9d3aEdaAD189F5DeA9d859605c9D743429'
);
/** The block the escrow was deployed in; its events start there. */
export const ESCROW_DEPLOY_BLOCK = 11716748n;
export const AUDITOR_ADDRESS = /** @type {`0x${string}`} */ (
	'0xd81Ad65eF9DdBC6Cf1A81FF2EF21B372EFBf4621'
);
export const TOKEN_ADDRESS = /** @type {`0x${string}`} */ (
	'0x4E7B06D78965594eB5EF5414c357ca21E1554491'
);
export const UNDERLYING_ADDRESS = /** @type {`0x${string}`} */ (
	'0xa7dA08FafDC9097Cc0E7D4f113A61e31d7e8e9b0'
);
export const TOKEN_SYMBOL = 'Test-cUSDT';
export const TOKEN_DECIMALS = 6;

/** What a new account gets from the test token's public mint: 1,000.00. */
export const STARTING_FUNDS = 1000n * 10n ** BigInt(TOKEN_DECIMALS);
/** How long the session key may read amounts before the passkey renews it. */
export const READ_KEY_TTL_SECONDS = 24n * 3600n;
/** How long the escrow may pull from the token after a lock was confirmed. */
export const OPERATOR_TTL_SECONDS = 3600n;
export const DEFAULT_LOCK_SECONDS = 30n * 24n * 3600n;
export const MAX_LOCK_SECONDS = 365n * 24n * 3600n;

/**
 * The most one user operation may cost, in wei: its gas limits times
 * `maxFeePerGas`. `@le-space/passkey-wallet` 0.3.0 requires it, and refuses
 * anything dearer before a key signs: the bundler and the RPC choose gas and
 * fee, and without a limit in wei a hostile one could set them to whatever
 * drains the account (GHSA-fv6j-cmpw-5vf7). Openfort's paymaster pays here, so
 * the limit guards the sponsorship.
 *
 * 0.02 ETH, four times the dearest operation escrow01 has sent. From all 52 of
 * its user operations on Sepolia, 2026-09-17 to 2026-11-25: a first lock, which
 * funds the account in the same operation, carried 4.13M gas at 1.21 gwei, so
 * at most 0.0050 ETH; the fee per gas ranged from 0.001 to 1.82 gwei. For that
 * operation the limit holds up to 4.8 gwei.
 */
export const MAX_USER_OPERATION_COST = 2n * 10n ** 16n;

/**
 * Gas ceilings for the account setup, above the wallet's Sepolia defaults
 * (`getDefaultGasCeilings(11155111)`). Openfort set preVerificationGas to
 * 317,856 on the setups of 2026-11-25, and the wallet allows 250,000 on
 * Sepolia; in September the same calldata got 92,789. The passkey's own
 * operations keep the defaults: the most any of them carried was 137,608.
 */
export const SETUP_GAS_CEILINGS = Object.freeze({ preVerificationGas: 500_000n });

/**
 * Sepolia's free public RPCs, tried in this order. The first one matters most:
 * the Zama client is handed `rpcUrls[0]` alone, with no fallback behind it, so
 * every encryption, and with it every lock, stands or falls with that one.
 * Tenderly comes first because it answered every call on 2026-11-27 and takes
 * an `eth_getLogs` over 50,000 blocks, which the auditor view's fallback asks
 * for. dRPC dropped Sepolia from its free plan that day ("chain is not
 * available on free plan"), 1rpc answers the same now and then, and thirdweb
 * caps a log response by its size.
 */
export const PUBLIC_RPC_URLS = [
	'https://sepolia.gateway.tenderly.co',
	'https://ethereum-sepolia-rpc.publicnode.com',
	'https://sepolia.rpc.thirdweb.com',
	'https://1rpc.io/sepolia'
];

export const ETHERSCAN = 'https://sepolia.etherscan.io';

/**
 * The block explorer the auditor view lists the escrow's locks from: an
 * Etherscan-compatible API without a key, open to any page (CORS). The public
 * RPCs answer only small block ranges, and the escrow is months old.
 * `VITE_SEPOLIA_EXPLORER_API` points elsewhere, `off` goes to the RPC directly.
 */
export const DEFAULT_EXPLORER_API = 'https://eth-sepolia.blockscout.com/api';

/**
 * @typedef {{
 *   bundlerUrl: string
 *   authorization: string
 *   policyId: string | null
 *   rpcUrls: string[]
 *   explorerApi: string | null
 * }} ChainEndpoints
 */

/**
 * The endpoints from the build's environment, or the reason there are none.
 *
 * A secret key (`sk_…`) is refused: everything `VITE_` ends up in the page, and
 * a secret key in a page belongs to whoever opens it.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {{ ok: true, endpoints: ChainEndpoints } | { ok: false, reason: string }}
 */
export function readChainEndpoints(env) {
	const bundlerUrl = env.VITE_BUNDLER_URL?.trim();
	const rawAuth = env.VITE_BUNDLER_AUTH_HEADER?.trim();
	if (!bundlerUrl) return { ok: false, reason: 'VITE_BUNDLER_URL is not set.' };
	if (!rawAuth) return { ok: false, reason: 'VITE_BUNDLER_AUTH_HEADER is not set.' };

	const token = rawAuth
		.replace(/^authorization\s*:\s*/i, '')
		.replace(/^bearer\s+/i, '')
		.trim();
	if (/^sk_/i.test(token)) {
		return {
			ok: false,
			reason: 'The bundler key is a secret key; a page may only carry a publishable one.'
		};
	}
	let parsed;
	try {
		parsed = new URL(bundlerUrl);
	} catch {
		return { ok: false, reason: 'VITE_BUNDLER_URL is not a URL.' };
	}
	if (parsed.protocol !== 'https:') {
		return { ok: false, reason: 'VITE_BUNDLER_URL must use https.' };
	}

	const rpcOverride = env.VITE_SEPOLIA_RPC_URL?.trim();
	const explorer = env.VITE_SEPOLIA_EXPLORER_API?.trim();
	return {
		ok: true,
		endpoints: {
			bundlerUrl,
			authorization: `Bearer ${token}`,
			policyId: env.VITE_OPENFORT_POLICY_ID?.trim() || null,
			rpcUrls: rpcOverride ? [rpcOverride, ...PUBLIC_RPC_URLS] : [...PUBLIC_RPC_URLS],
			explorerApi: explorer === 'off' ? null : explorer || DEFAULT_EXPLORER_API
		}
	};
}

/** @param {string} hash */
export const etherscanTx = (hash) => `${ETHERSCAN}/tx/${hash}`;
/** @param {string} address */
export const etherscanAddress = (address) => `${ETHERSCAN}/address/${address}`;
