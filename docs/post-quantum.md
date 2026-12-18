# Post-quantum: where the chapters stand

No quantum computer can break today's public-key cryptography yet. What counts already is what
somebody can **record today and open later**. This page says where each chapter stands, what we
changed, what is still open and what we wait for ([Deutsch](post-quantum.de.md)).

Nothing here is "quantum proof". Post-quantum means: built on problems for which no quantum
algorithm is known. State: 18 December 2026.

## In short

- **Sealed entries hold.** Every chapter that seals entries does it with AES-256-GCM, under keys
  that come from the passkey or from random bytes. A quantum computer does not open that.
- **Handing a key to somebody else was the weak spot.** A list key given to another person or
  device was wrapped with X25519. The wrapped copy lies on the relays for good. Whoever keeps it
  today opens it once such a computer exists.
- **`escrow01` hands keys over with X-Wing** since
  [#209](https://github.com/Le-Space/simple-todo/pull/209). X-Wing joins ML-KEM-768 and X25519, and
  breaking a copy takes breaking both.
- **`privacy01` hands keys over with X-Wing too**, since
  [#219](https://github.com/Le-Space/simple-todo/pull/219).
- **Copies handed over before the change stay as they are.** They stay in the logs, and a later
  copy by X-Wing does not take them back.
- **Connections are not post-quantum yet.** That depends on libp2p and on the relay's WebRTC
  library ([below](#what-we-wait-for)).
- **Signatures can wait.** A signature cannot be recorded and broken later. It can be forged only
  once the computer exists.

## Three kinds of cryptography, three answers

| Kind                 | Here                                                              | Record now, open later?                             |
| -------------------- | ----------------------------------------------------------------- | --------------------------------------------------- |
| Key agreement        | X25519: handing over list keys, Noise on libp2p connections       | **Yes.** This is the part to change first.          |
| Signatures           | P-256 (passkey), secp256k1 and Ed25519 (entries, peer IDs, chain) | No. Forgery needs the computer to exist.            |
| Symmetric and hashes | AES-256-GCM, HKDF-SHA-256, SHA-256 (entries, derived keys, CIDs)  | No. 256-bit keys keep a wide margin against Grover. |

## Chapter by chapter

| Chapter                                      | What is sealed                                                                              | How a key reaches somebody else                      | State                                                                 |
| -------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------- |
| `main`, `collab01`                           | Nothing. The lists are public.                                                              | No key exists.                                       | Only the connection is at stake.                                      |
| `qr01`, `passkey01`, `acl01`, `delegation01` | Nothing. Whoever has a list's address reads it.                                             | No key exists.                                       | Only connection and signatures.                                       |
| `invoice01`                                  | Sealed lists, AES-256-GCM, under a vault in which each passkey has a slot only it opens     | Symmetric only; no key agreement.                    | Holds.                                                                |
| `archived01`                                 | Sealed lists and every archived increment, AES-256-GCM, under keys derived from the passkey | No hand-over: the same passkey derives the same key. | Holds.                                                                |
| `privacy01`                                  | Private lists, AES-256-GCM, one key per epoch                                               | HPKE with **X-Wing** (ML-KEM-768 + X25519)           | **Done** in [#219](https://github.com/Le-Space/simple-todo/pull/219). |
| `escrow01`                                   | Sealed lists, AES-256-GCM, one key per list, todo and epoch                                 | HPKE with **X-Wing** (ML-KEM-768 + X25519)           | **Done** in [#209](https://github.com/Le-Space/simple-todo/pull/209). |

`escrow01` also locks budgets with Zama's FHE. Those ciphertexts are lattice-based, and a decrypted
amount reaches the browser under an ML-KEM-512 key. The chain side (accounts, signatures, Sepolia)
is as classical as Ethereum.

## What we built

**The building block** is in the passkey provider, since 0.16.0:
[`./vault/handover`](https://github.com/Le-Space/orbitdb-identity-provider-webauthn-did/blob/main/docs/API.md#vault-hand-over-export)
with `deriveAgreementKey`, `sealFor` and `openSealed`. It is HPKE (RFC 9180) with X-Wing as its KEM.
The personal key comes from the passkey's PRF output, so the same passkey gives the same key on
every device. The plan and its decisions:
[provider #113](https://github.com/Le-Space/orbitdb-identity-provider-webauthn-did/issues/113).

**`escrow01` uses it** for every copy of a list key
([security.md, "Sealed lists"](../apps/escrow01/docs/security.md#sealed-lists)):

- No copy is wrapped with X25519 any more. Old copies still open.
- The first time the owner opens a list after the change, each key that still has an X25519 copy
  gets a new epoch, for the same readers.
- A reader who holds an X-Wing copy refuses an X25519 copy of the same epoch or a later one, so a
  stale or hostile client cannot hand the key back the weaker way.

**`privacy01` uses it the same way**
([README, "How a second person gets in"](../apps/privacy01/README.md#how-a-second-person-gets-in)),
with two differences:

- Any admin of a list hands out copies, so the first admin who opens the list after the change
  starts the new epoch, not only the owner.
- It also hands old epochs over by X-Wing, to a reader who was missing one. Whoever does that
  re-seals every later key the reader holds only by X25519 along with it, so the rule against
  X25519 copies costs nobody a key.

**Its limits, said plainly:**

- X-Wing is an [IETF draft](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/), not a
  finished standard. The library (`@hpke/hybridkem-x-wing`) passes the draft's test vectors and has
  had no independent audit.
- X-Wing runs in JavaScript. Its private half is in the tab's memory while a copy is opened.
- If ML-KEM-768 turns out weak, X25519 still holds against today's computers. That is why it is a
  hybrid.

## Still open in this repository

- **Copies from before the change**, in `escrow01` and `privacy01`: they stay wrapped with
  X25519 on every relay and peer that holds them. A new epoch protects what is written after it. For
  a secret that must outlast a quantum computer, a list whose key was handed over before the change
  is the wrong place.

## What we wait for

None of these is ours to fix. The upstream states were checked on 18 December 2026, the relay's
DTLS on 9 December.

| What                                         | Today                                                                                                                                      | Waits for                                                                                                                                                                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| libp2p connections (WebSocket, circuit)      | Noise with X25519                                                                                                                          | A hybrid Noise handshake: [libp2p/specs#727](https://github.com/libp2p/specs/pull/727), [js-libp2p#3683](https://github.com/libp2p/js-libp2p/issues/3683), [js-libp2p#3761](https://github.com/libp2p/js-libp2p/pull/3761). All three open. |
| WebRTC between two browsers                  | DTLS, done by the browsers. Chrome (from 149) and Firefox offer a hybrid group in DTLS 1.3; Safari not                                     | Nothing from us. Source: [webrtcHacks](https://webrtchacks.com/post-quantum-cryptography-webrtc/), 8 December 2026. Not measured by us.                                                                                                     |
| WebRTC between a browser and the relay       | DTLS 1.2 with P-256 on the relay's side                                                                                                    | [libdatachannel#1693](https://github.com/paullouisageneau/libdatachannel/pull/1693) (open), then a release of node-datachannel and of the relay.                                                                                            |
| TLS under a `wss` connection to the relay    | Not checked                                                                                                                                | Noise runs inside it, so the row for libp2p connections decides.                                                                                                                                                                            |
| Peer IDs                                     | Ed25519                                                                                                                                    | ML-DSA identities: [libp2p/specs#710](https://github.com/libp2p/specs/pull/710), [js-libp2p#3769](https://github.com/libp2p/js-libp2p/pull/3769). Open.                                                                                     |
| The passkey's signature                      | P-256                                                                                                                                      | Authenticators and browsers that offer a post-quantum algorithm.                                                                                                                                                                            |
| Entry signatures and the DID                 | A software key (`main`, `collab01`) or one derived from the passkey: secp256k1, in `privacy01` Ed25519. The DID is the passkey's P-256 key | The row above, and then a change in the provider. Not started.                                                                                                                                                                              |
| Accounts and the escrow contract on Ethereum | secp256k1 and P-256                                                                                                                        | Ethereum.                                                                                                                                                                                                                                   |

## What you can do

- **Open your lists once after the update**: in `escrow01` as their owner, in `privacy01` as one
  of their admins. That starts the new epoch.
- **Do not put a long-lived secret into a list whose key was handed over before the change**, and
  never into a list that is not sealed.
- **Read what each chapter protects at all**: [threat-model.md](threat-model.md).
