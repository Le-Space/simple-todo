/**
 * Copies the first version sealed with X25519 (#120), made by its own
 * `wrapKey` just before the switch to X-Wing (provider #113). They have to
 * keep opening: the store of copies is an append-only log, and every list made
 * before the switch holds copies like these. Test values only.
 *
 * READER: a passkey reader, PRF output `new Uint8Array(32).fill(7)`; its pair
 * came from the info `simple-todo/privacy01/list-key-agreement/v1`.
 * EARLIER: the pair the same reader had before that, derived from a signing key
 * `new Uint8Array(32).fill(0x11)` (`pairFromSigningKey`).
 * DEVICE: a reader without PRF. The first version made its pair at random; the
 * seed `new Uint8Array(32).fill(0x42)` here only makes the fixture reproducible.
 *
 * `sealClassicForTests` is that first version's construction, kept here and
 * nowhere else so a spec can make more such copies. The app never seals one.
 */

export const LIST = '/orbitdb/zdpuExampleList';

/** @typedef {{ epoch: number, keyId: string, wrapped: string, ephemeral: string }} ClassicCopy */

/**
 * @type {{
 *   prfFill: number, did: string, classicPublicKey: string, keys: string[],
 *   copies: Record<string, ClassicCopy>
 * }}
 */
export const READER = {
	prfFill: 7,
	did: 'did:key:zDnaeReaderExample',
	classicPublicKey:
		'eyJrdHkiOiJPS1AiLCJjcnYiOiJYMjU1MTkiLCJ4IjoiQUhrRlAtQTJ4Ymxnbnd4ZlV2VnhPVnBIUkRRLV9MSXg0a3djWk1sOUVtcyJ9',
	keys: [
		'0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20',
		'2122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f40'
	],
	copies: {
		'/orbitdb/zdpuExampleList|did:key:zDnaeReaderExample|0': {
			epoch: 0,
			keyId: 'b4658c95714f7cab',
			wrapped: 't1oH6F+ZDu5lcEvTbrLzabtvN9qsj2tgH+yl1jtV9D2hXDdkUv/UfxxUv+pIlXWB021HEOU+KrTgYPtd',
			ephemeral:
				'eyJrdHkiOiJPS1AiLCJjcnYiOiJYMjU1MTkiLCJ4IjoiY0RnS0Z1LWhBbVhsS1RkTWY4QnhySkVJQUp6anpYTFJEblRvdU1SMUFTOCJ9'
		},
		'/orbitdb/zdpuExampleList|did:key:zDnaeReaderExample|1': {
			epoch: 1,
			keyId: '4ce4199df56a0008',
			wrapped: 'FWNzFjowD4kAeU9HAdLgJa1NbtrVubIRnUzugHY1/f8mC1xJLUd7QYqvY6w6rep4i//uzmZ/+R545b+X',
			ephemeral:
				'eyJrdHkiOiJPS1AiLCJjcnYiOiJYMjU1MTkiLCJ4IjoiNGk5UnlzTGIxbU9xNEVEUFQ0RmtNZGUyMW5Md0NCSlN1TTNuWERhX19VVSJ9'
		}
	}
};

/**
 * @type {{
 *   signingKeyFill: number, did: string, publicKey: string, key: string,
 *   copy: ClassicCopy
 * }}
 */
export const EARLIER = {
	signingKeyFill: 0x11,
	did: 'did:key:zDnaeReaderExample',
	publicKey:
		'eyJrdHkiOiJPS1AiLCJjcnYiOiJYMjU1MTkiLCJ4IjoiUGNEc3U0MVpRUXBFc3ZMZktrR2paN1NxZENuX0F1TFRTSlZhZHJER2NVUSJ9',
	key: '4142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f60',
	copy: {
		epoch: 0,
		keyId: 'b1aecd01df7ce387',
		wrapped: 'zEq/5+so9I8AzL0nf7q06hOi08Z3nsKHKRscTl9RtjX87FoOFAVJQT2AeVGu/AYR+AEZQsLGQmSH7+ia',
		ephemeral:
			'eyJrdHkiOiJPS1AiLCJjcnYiOiJYMjU1MTkiLCJ4IjoiMHBLcW03SkwtYVpjTHYweFh3YmZJemxETVhxWks3WEt6Sk1IWjAyeE56YyJ9'
	}
};

/**
 * @type {{
 *   seedFill: number, did: string, classicPublicKey: string, key: string,
 *   copy: ClassicCopy
 * }}
 */
export const DEVICE = {
	seedFill: 0x42,
	did: 'did:key:zDnaeDeviceExample',
	classicPublicKey:
		'eyJrdHkiOiJPS1AiLCJjcnYiOiJYMjU1MTkiLCJ4IjoiRXl4RUstQVEtOVYtY21BektLcDI1eF9Nd1ZBNnJpR1RKOUZObkptVDlISSJ9',
	key: '6465666768696a6b6c6d6e6f707172737475767778797a7b7c7d7e7f80818283',
	copy: {
		epoch: 0,
		keyId: '90afdd1c311f7cd2',
		wrapped: '9vFbRYVPNzzVWWj0UwLffVFHs/uznQKl0MjdXpQt5IrvYfqRfi3NNOY0mrYo4rRbvN6looHZkrc0uj/d',
		ephemeral:
			'eyJrdHkiOiJPS1AiLCJjcnYiOiJYMjU1MTkiLCJ4IjoiYUU3Um5xM090N0VvYm9LYUZMV240eW1qdFh1Q21zY1Y2RnI3YkR6MzlTMCJ9'
	}
};

/** @param {string} hex @returns {Uint8Array} */
export const fromHex = (hex) =>
	Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));

/**
 * The first version's `wrapKey`: an ephemeral X25519 pair, HKDF over the
 * agreement under `privacy01/database-key-wrap/2`, AES-GCM over the key, no
 * associated data. For specs only.
 *
 * @param {Uint8Array} key
 * @param {string} recipientPublicKey base64 JWK, as the first version published it
 * @returns {Promise<{ wrapped: string, ephemeral: string }>}
 */
export async function sealClassicForTests(key, recipientPublicKey) {
	const X25519 = { name: 'X25519' };
	const recipient = await crypto.subtle.importKey(
		'jwk',
		JSON.parse(atob(recipientPublicKey)),
		X25519,
		true,
		[]
	);
	const sender = /** @type {CryptoKeyPair} */ (
		await crypto.subtle.generateKey(X25519, true, ['deriveBits'])
	);
	const secret = await crypto.subtle.deriveBits(
		{ name: 'X25519', public: recipient },
		sender.privateKey,
		256
	);
	const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
	const aes = await crypto.subtle.deriveKey(
		{
			name: 'HKDF',
			hash: 'SHA-256',
			salt: new Uint8Array(0),
			info: new TextEncoder().encode('privacy01/database-key-wrap/2')
		},
		material,
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt']
	);
	const nonce = crypto.getRandomValues(new Uint8Array(12));
	const sealed = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv: nonce },
			aes,
			/** @type {BufferSource} */ (key)
		)
	);
	const out = new Uint8Array(nonce.length + sealed.length);
	out.set(nonce, 0);
	out.set(sealed, nonce.length);
	const { kty, crv, x } = await crypto.subtle.exportKey('jwk', sender.publicKey);
	return {
		wrapped: btoa(String.fromCharCode(...out)),
		ephemeral: btoa(JSON.stringify({ kty, crv, x }))
	};
}
