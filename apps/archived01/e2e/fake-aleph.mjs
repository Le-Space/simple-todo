// A stand-in for Aleph, as strict as the real one where the chapter can be
// wrong: who signed, whose STORE it is, and what the owner granted.
//
// The archive-owner spec puts an owner account between the browser and the
// bill. Nothing in that path can be tested against api2.aleph.im without the
// owner's key and credits, so this fake answers the four hosts' worth of
// endpoints the chapter talks to and checks what Aleph checks: the EIP-191
// signature over `chain\nsender\ntype\nitem_hash`, the item hash over the
// content, the `security` grant of the account in `content.address` to the
// sender (type and channel), and that the paying account holds credit. A
// message posted on its own that fails is `rejected`, like Aleph's, not an
// HTTP error, so the chapter's confirm path runs.
//
// Since storage-bridge 0.27.0 the chapter uploads through the API node's
// `/api/v0/ipfs/add_file`, with the signed STORE beside the file. That answers
// the way pyaleph's `ipfs_add_file` does (web/controllers/ipfs.py): 403 for a
// bad signature, 402 when the paying account has no credit, then the file is
// pinned, and 422 when its CID is not the one the message names or when the
// message is rejected. The CID is UnixFS with `ipfs add`'s defaults, built here
// rather than taken from the bridge, so the chapter's CID is checked against
// one it did not compute. The IPFS host's `add` still takes a file, with a raw
// CIDv1, for an upload without a signing pin.

import { createHash } from 'node:crypto';
import { verifyMessage } from 'viem';

const API = 'https://api2.aleph.im';
const IPFS = 'https://ipfs.aleph.cloud';
/** What an API node takes without a STORE beside the file. */
const UNSIGNED_LIMIT = 25 * 1024 * 1024;
/** `ipfs add`'s chunk size; one chunk is all this fake builds a CID for. */
const CHUNK = 256 * 1024;

const same = (/** @type {unknown} */ a, /** @type {unknown} */ b) =>
	String(a).toLowerCase() === String(b).toLowerCase();

/** CIDv1, raw codec, sha2-256, base32lower — what `ipfs add --raw-leaves --cid-version 1` would say. @param {Buffer} bytes */
export function rawCid(bytes) {
	const digest = createHash('sha256').update(bytes).digest();
	const cid = Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), digest]);
	const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
	let bits = 0;
	let value = 0;
	let out = '';
	for (const byte of cid) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			out += alphabet[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
	return `b${out}`;
}

/** @param {number} n a protobuf varint */
function varint(n) {
	const out = [];
	while (n >= 0x80) {
		out.push((n & 0x7f) | 0x80);
		n = Math.floor(n / 128);
	}
	out.push(n);
	return Buffer.from(out);
}

/** @param {Buffer} bytes */
function base58btc(bytes) {
	const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
	let n = BigInt(`0x${bytes.toString('hex')}`);
	let out = '';
	while (n > 0n) {
		out = alphabet[Number(n % 58n)] + out;
		n /= 58n;
	}
	for (const byte of bytes) {
		if (byte !== 0) break;
		out = `1${out}`;
	}
	return out;
}

/**
 * The CID `ipfs add` gives a file with its defaults, as Aleph's API node
 * computes it after pinning: CIDv0 over a dag-pb node that holds the UnixFS
 * file. One chunk only; the increments these specs ship are a few KiB.
 * @param {Buffer} bytes
 */
export function unixfsCidV0(bytes) {
	if (bytes.length > CHUNK) {
		throw new Error(
			`the fake builds the CID of one ${CHUNK}-byte chunk; this file has ${bytes.length}`
		);
	}
	// UnixFS Data: Type = File (2), the bytes (left out when there are none), filesize.
	const unixfs = Buffer.concat([
		Buffer.from([0x08, 0x02]),
		...(bytes.length > 0 ? [Buffer.from([0x12]), varint(bytes.length), bytes] : []),
		Buffer.from([0x18]),
		varint(bytes.length)
	]);
	// dag-pb PBNode without links: field 1, Data.
	const node = Buffer.concat([Buffer.from([0x0a]), varint(unixfs.length), unixfs]);
	const digest = createHash('sha256').update(node).digest();
	return base58btc(Buffer.concat([Buffer.from([0x12, 0x20]), digest]));
}

/**
 * Every part of a multipart body.
 * @param {Buffer} body
 * @param {string} contentType
 * @returns {{ name: string, filename?: string, bytes: Buffer }[]}
 */
function formParts(body, contentType) {
	const boundary = /boundary=([^;]+)/.exec(contentType)?.[1];
	if (!boundary) throw new Error('multipart without a boundary');
	const delimiter = `--${boundary}`;
	/** @type {{ name: string, filename?: string, bytes: Buffer }[]} */
	const parts = [];
	let at = body.indexOf(delimiter);
	while (at !== -1) {
		const headersStart = at + delimiter.length;
		// `--boundary--` closes the form.
		if (body.subarray(headersStart, headersStart + 2).toString('latin1') === '--') break;
		const headersEnd = body.indexOf('\r\n\r\n', headersStart);
		if (headersEnd === -1) break;
		const headers = body.subarray(headersStart, headersEnd).toString('utf8');
		const end = body.indexOf(`\r\n${delimiter}`, headersEnd + 4);
		if (end === -1) break;
		parts.push({
			name: /;\s*name="([^"]*)"/.exec(headers)?.[1] ?? '',
			filename: /;\s*filename="([^"]*)"/.exec(headers)?.[1],
			bytes: body.subarray(headersEnd + 4, end)
		});
		at = end + 2;
	}
	return parts;
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {{ credits?: Record<string, number> }} [options] - balances by address
 */
export async function fakeAleph(page, options = {}) {
	/** @type {Record<string, number>} */
	const credits = Object.fromEntries(
		Object.entries(options.credits ?? {}).map(([address, n]) => [address.toLowerCase(), n])
	);
	/** @type {Map<string, { authorizations: any[] }>} the `security` aggregate by owner (lower-case) */
	const security = new Map();
	/** @type {Map<string, Buffer>} */
	const blobs = new Map();
	/** @type {Map<string, any>} accepted STORE messages by item hash */
	const stores = new Map();
	/** @type {Map<string, { status: string, error_code?: string }>} every message's fate */
	const fates = new Map();
	/** @type {{ type: string, status: string, sender: string, address: string, via: 'messages' | 'add_file', reason?: string }[]} */
	const log = [];

	/** @param {string} owner @param {string} sender @param {string} type @param {string} channel */
	const granted = (owner, sender, type, channel) => {
		if (same(owner, sender)) return true;
		const list = security.get(owner.toLowerCase())?.authorizations ?? [];
		return list.some(
			(a) =>
				same(a.address, sender) &&
				(!Array.isArray(a.types) || a.types.includes(type)) &&
				(!Array.isArray(a.channels) || a.channels.includes(channel))
		);
	};

	/** What Aleph decides about a posted message. @param {any} message */
	async function judge(message) {
		const content = JSON.parse(message.item_content);
		const hash = createHash('sha256').update(message.item_content).digest('hex');
		if (hash !== message.item_hash) return { status: 'rejected', error_code: 'item_hash' };
		const payload = [message.chain, message.sender, message.type, message.item_hash].join('\n');
		const ok = await verifyMessage({
			address: message.sender,
			message: payload,
			signature: message.signature
		}).catch(() => false);
		if (!ok) return { status: 'rejected', error_code: 'signature' };
		if (!granted(content.address, message.sender, message.type, message.channel)) {
			return { status: 'rejected', error_code: 'permission' };
		}
		if (message.type === 'STORE') {
			if (content.payment?.type !== 'credit') return { status: 'rejected', error_code: 'payment' };
			if (!(credits[String(content.address).toLowerCase()] > 0)) {
				return { status: 'rejected', error_code: 'insufficient_credit' };
			}
			if (!blobs.has(content.item_hash)) return { status: 'rejected', error_code: 'unknown_file' };
			stores.set(message.item_hash, { ...message, content });
			return { status: 'processed' };
		}
		if (message.type === 'FORGET') {
			for (const h of content.hashes) {
				const kept = stores.get(h);
				if (!kept || !same(kept.content.address, content.address)) {
					return { status: 'rejected', error_code: 'not_yours' };
				}
			}
			for (const h of content.hashes) stores.delete(h);
			return { status: 'processed' };
		}
		return { status: 'rejected', error_code: 'type' };
	}

	/**
	 * A message's fate, kept for `GET /api/v0/messages/<hash>` and the log.
	 * @param {any} message @param {{ status: string, error_code?: string }} fate @param {'messages' | 'add_file'} via
	 */
	function record(message, fate, via) {
		fates.set(message.item_hash, fate);
		const content = JSON.parse(message.item_content);
		log.push({
			type: message.type,
			status: fate.status,
			sender: message.sender,
			address: content.address,
			via,
			...(fate.error_code ? { reason: fate.error_code } : {})
		});
	}

	/** @param {import('@playwright/test').Route} route @param {number} status @param {unknown} body */
	const json = (route, status, body) =>
		route.fulfill({
			status,
			contentType: 'application/json',
			headers: { 'access-control-allow-origin': '*' },
			body: JSON.stringify(body)
		});

	/**
	 * `POST /api/v0/ipfs/add_file`, in pyaleph's order: the signature (403),
	 * the content (422), the paying account's credit (402); then the file is
	 * pinned, its CID has to be the one the message names (422), and the
	 * message is processed – 200 when processed, 422 when rejected, with the
	 * same body either way. Without a message the node keeps the file for a
	 * day and takes at most 25 MiB.
	 * @param {import('@playwright/test').Route} route
	 */
	async function addFile(route) {
		const request = route.request();
		const body = request.postDataBuffer();
		if (!body) return json(route, 400, { error: 'no body' });
		const parts = formParts(body, request.headers()['content-type'] ?? '');
		const file = parts.find((p) => p.name === 'file');
		if (!file) return json(route, 422, { detail: "Missing 'file' in multipart form." });
		const bytes = Buffer.from(file.bytes);
		const pinned = (/** @type {number} */ status, /** @type {string} */ cid) =>
			json(route, status, {
				status: 'success',
				hash: cid,
				name: file.filename ?? 'file',
				size: bytes.length
			});

		const metadata = parts.find((p) => p.name === 'metadata');
		if (!metadata) {
			if (bytes.length > UNSIGNED_LIMIT)
				return json(route, 413, { detail: 'too large without a message' });
			const cid = unixfsCidV0(bytes);
			blobs.set(cid, bytes);
			return pinned(200, cid);
		}
		const { message } = JSON.parse(metadata.bytes.toString('utf8'));
		const payload = [message.chain, message.sender, message.type, message.item_hash].join('\n');
		const signed = await verifyMessage({
			address: message.sender,
			message: payload,
			signature: message.signature
		}).catch(() => false);
		if (!signed) return json(route, 403, {});
		const content = JSON.parse(message.item_content);
		if (message.type !== 'STORE' || content.item_type !== 'ipfs') {
			return json(route, 422, {
				detail: `Expected item_type=ipfs in STORE message, got ${content.item_type}`
			});
		}
		if (!(credits[String(content.address).toLowerCase()] > 0)) return json(route, 402, {});

		const cid = unixfsCidV0(bytes);
		blobs.set(cid, bytes);
		if (content.item_hash !== cid) {
			return json(route, 422, {
				detail: `File hash does not match (${cid} != ${content.item_hash})`
			});
		}
		const fate = await judge(message);
		record(message, fate, 'add_file');
		return pinned(fate.status === 'processed' ? 200 : 422, cid);
	}

	await page.route(`${IPFS}/**`, async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (request.method() === 'POST' && url.pathname === '/api/v0/add') {
			const body = request.postDataBuffer();
			if (!body) return json(route, 400, { error: 'no body' });
			const file = formParts(body, request.headers()['content-type'] ?? '').find(
				(p) => p.filename !== undefined
			);
			if (!file) return json(route, 400, { error: 'no file' });
			const bytes = Buffer.from(file.bytes);
			const cid = rawCid(bytes);
			blobs.set(cid, bytes);
			return json(route, 200, {
				Name: file.filename || 'blob',
				Hash: cid,
				Size: String(bytes.length)
			});
		}
		const cid = /^\/ipfs\/([^/?]+)/.exec(url.pathname)?.[1];
		const bytes = cid ? blobs.get(cid) : undefined;
		if (!bytes) return json(route, 404, { error: 'not here' });
		return route.fulfill({
			status: 200,
			contentType: 'application/octet-stream',
			headers: { 'access-control-allow-origin': '*' },
			body: bytes
		});
	});

	/** @type {string[]} every API path and query asked, in order */
	const queries = [];
	await page.route(`${API}/**`, async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		const path = url.pathname;
		queries.push(url.pathname + url.search);
		if (request.method() === 'POST' && path === '/api/v0/ipfs/add_file') return addFile(route);
		if (request.method() === 'POST' && path === '/api/v0/messages') {
			const { message } = JSON.parse(request.postData() ?? '{}');
			record(message, await judge(message), 'messages');
			// Aleph takes the message first and decides afterwards: the chapter
			// must follow a pending answer, so that is what it gets.
			return json(route, 202, { message_status: 'pending' });
		}
		let m;
		if ((m = /^\/api\/v0\/messages\/([0-9a-f]{64})$/.exec(path))) {
			const fate = fates.get(m[1]);
			return fate ? json(route, 200, fate) : json(route, 404, {});
		}
		if (path === '/api/v0/messages.json') {
			const owner = url.searchParams.get('owners') ?? '';
			const channel = url.searchParams.get('channels');
			const refs = url.searchParams.get('refs');
			const pagination = Number(url.searchParams.get('pagination') ?? 50);
			const pageNo = Number(url.searchParams.get('page') ?? 1);
			const all = [...stores.values()]
				.filter((s) => same(s.content.address, owner) && (!channel || s.channel === channel))
				.filter((s) => !refs || refs.split(',').includes(s.content.ref))
				.sort((a, b) => b.time - a.time);
			const messages = all.slice((pageNo - 1) * pagination, pageNo * pagination).map((s) => ({
				item_hash: s.item_hash,
				sender: s.sender,
				channel: s.channel,
				time: s.time,
				content: s.content
			}));
			return json(route, 200, { messages, pagination_total: all.length, pagination_page: pageNo });
		}
		if ((m = /^\/api\/v0\/aggregates\/([^/.]+)\.json$/.exec(path))) {
			const entry = security.get(m[1].toLowerCase());
			return entry
				? json(route, 200, { address: m[1], data: { security: entry } })
				: json(route, 404, { detail: 'not found' });
		}
		if ((m = /^\/api\/v0\/addresses\/([^/]+)\/balance$/.exec(path))) {
			return json(route, 200, {
				address: m[1],
				balance: 0,
				credit_balance: credits[m[1].toLowerCase()] ?? 0
			});
		}
		if (/^\/api\/v0\/addresses\/[^/]+\/credit_history$/.test(path)) {
			return json(route, 200, { credit_history: [] });
		}
		return json(route, 404, { detail: `the fake knows no ${path}` });
	});

	return {
		/** What the owner would have written with the CLI. @param {string} owner @param {any[]} authorizations */
		grant(owner, authorizations) {
			security.set(owner.toLowerCase(), { authorizations });
		},
		stores: () => [...stores.values()],
		queries: () => [...queries],
		blobs: () => [...blobs.keys()],
		log: () => [...log]
	};
}
