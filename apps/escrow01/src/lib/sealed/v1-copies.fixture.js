/**
 * Copies the first version sealed with X25519 (#127), made by its code just
 * before the switch to X-Wing (#113). They have to keep opening: lists hold
 * copies like these for every epoch before the switch. Test values only.
 *
 * READER: a passkey reader, PRF output `new Uint8Array(32).fill(7)`.
 * DEVICE: a device key of the first version, from the seed
 * `new Uint8Array(32).fill(0x42)` (the first version made it at random; the
 * seed here only makes the fixture reproducible).
 */

/** @typedef {{ v: 1, epk: string, nonce: string, ct: string }} ClassicCopy */

/**
 * @type {{
 *   prfFill: number, did: string, classicPublicKey: string, key: string,
 *   copies: Record<string, ClassicCopy>,
 *   sealedName: { address: string, text: string, sealed: ClassicCopy }
 * }}
 */
export const READER = {
	prfFill: 7,
	did: 'did:key:zDnaeReaderExample',
	classicPublicKey: 'u8gI8qRQWPI0uJg5XUuhyPitmCST1NZxhG7uGa1UNB0=',
	key: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20',
	copies: {
		'list/0/did:key:zDnaeReaderExample': {
			v: 1,
			epk: 'UsgDudcjs5MYOAOP/87IsBtknszROAosWWG0MQ57UDM=',
			nonce: 'CITuDhixJdiSi8xH',
			ct: 'Zu9MnJHpT/6DziLqpwpsaN96SuRTXzQgkHziYeXL7EeH0g4LOCXSgUwBGfxzoAyQ'
		},
		'list/1/did:key:zDnaeReaderExample': {
			v: 1,
			epk: '2E3fbpaW5d75dcQhkoE/H6OdV81MKKikYwmVmdNy03U=',
			nonce: 'oDL3iEXe+D8oJYf6',
			ct: 'zlrupZFmu6riWv3HxbRfUdD7kk48dVYX5DGxXoud/on4wCle8+Kxp368vgw6bRkg'
		},
		'list/2/did:key:zDnaeReaderExample': {
			v: 1,
			epk: 'pZFSan+YFdZRhOH0KS/xeu/Mc98VBxXtk1moipmBmzI=',
			nonce: '0lpK8Z0CfCisy5E0',
			ct: 'YMXiYH9I+62VOhRwkthkJYbSbHucY1JdahxUHpKZJ91dLdBHDT8kmJG3QTlA19Uv'
		},
		'task/todoA/0/did:key:zDnaeReaderExample': {
			v: 1,
			epk: 'nFRkpgRRBpE97/S+EReWwK3AEKoab2qbAYHAB8kklhk=',
			nonce: 'RCyTXn5Dn2HLnr+Z',
			ct: 'm7oeLhgLJ7e1cah+KQdGmEfb3C9t2XkaFcrZGVwA2ZNtG/hQGM420yR7+kvOV0T9'
		}
	},
	sealedName: {
		address: '/orbitdb/zdpuExampleList',
		text: 'Groceries',
		sealed: {
			v: 1,
			epk: 'PpbB0idF5dkW5NOIpzvV3tTVKpcc3rWvY3Uq/My/JGQ=',
			nonce: 'nKSrKLjij2RGFQel',
			ct: 'or6NgqQQiwn8hW2BkJ6G4L67jNf1aPZDKA=='
		}
	}
};

/**
 * @type {{
 *   seedFill: number, did: string, slot: string, key: string,
 *   classicPublicKey: string, copy: ClassicCopy
 * }}
 */
export const DEVICE = {
	seedFill: 66,
	did: 'did:key:zDnaeDeviceExample',
	slot: 'list/0/did:key:zDnaeDeviceExample',
	key: '6465666768696a6b6c6d6e6f707172737475767778797a7b7c7d7e7f80818283',
	classicPublicKey: 'EyxEK+AQ+9V+cmAzKKp25x/MwVA6riGTJ9FNnJmT9HI=',
	copy: {
		v: 1,
		epk: 'zJPrpV/qQ0dTcrywfpt8+SyNRrbY6BosR6M81JISwWU=',
		nonce: 'y+rz/zalluQ4F+J2',
		ct: 'xPGwXAEWi7sG+IHmus8Vbpfna93YyNM8BNVW5AdbLZ9Z8/rzj567cZ4PG9XJpMh3'
	}
};
