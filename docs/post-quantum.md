# Post-quantum: where the chapters stand

Until December 2026 this page rested on one assumption: no computer breaks today's public-key
cryptography, and what counts is only what somebody can **record today and open later**, once a
quantum computer exists. That is no longer enough. Since December 2026 US agencies say that
mathematical discoveries by AI labs put some traditional public-key cryptography at risk, and
they name the algorithms. Nearly every signature and every key agreement in this repository is
among them.

This page says where each chapter stands, what we changed, what is still open and what we wait
for ([Deutsch](post-quantum.de.md)).

Nothing here is "quantum proof". Post-quantum means: built on problems for which no quantum
algorithm is known. State: 1 January 2027.

## What changed in December 2026

- **2 December:** ONCD, NSA and CISA
  [state](https://www.nsa.gov/Press-Room/Press-Releases-Statements/Press-Release-View/Article/4662453/joint-statement-from-oncd-nsa-and-cisa-on-recent-advances-in-cryptographic-and/)
  that AI labs disclosed discoveries which affect the security of some cryptography in use today.
  They see no immediate and widespread threat in them, and urge the move all the same.
- **30 December:** ODNI, ONCD, NSA, CISA and NIST
  [name the algorithms](https://www.nsa.gov/Press-Room/Press-Releases-Statements/Press-Release-View/Article/4687735/usg-follow-up-joint-statement-on-post-quantum-cryptography/)
  to replace on an accelerated timeline:
  - at once: DSA, deprecated Diffie-Hellman groups and pairing-based cryptography;
  - quickly: cryptography on elliptic curves over prime fields, other than P-384 and P-521. Its
    examples are ECDH and ECDSA with P-256, and Ed25519.
- **NIST** lists curves under 384 bits as deprecated since 30 December and plans to disallow
  them for new signatures and new key agreement after 31 December 2027
  ([timelines](https://csrc.nist.gov/projects/crypto-transitions/timelines)). Verifying old
  signatures stays allowed. That binds US agencies, not us. We take it as the clearest public
  signal there is.
- **Germany's BSI** sees, on 3 December,
  [no immediate and widespread threat](https://www.bsi.bund.de/DE/Service-Navi/Presse/Pressemitteilungen/Presse2026/261203_Umstieg_quantensichere_Kryptografie.html),
  does not rule one out in the foreseeable future, and advises a swift move.
- **What nobody says in public:** what was found, what an attack costs, and whether one exists
  yet. None of the statements mentions a quantum computer.
- **X25519 and secp256k1** are not named in the statement. Both are curves over prime fields of
  fewer than 384 bits, so we treat them as meant.
- **What stays:** NIST stands by ML-KEM and ML-DSA. AES-256, SHA-256 and HKDF are not affected.

## In short

- **Sealed entries hold.** Every chapter that seals entries does it with AES-256-GCM, under keys
  that come from the passkey or from random bytes. Neither a quantum computer nor the statements
  of December change that.
- **`escrow01` and `privacy01` hand keys over with X-Wing**, since
  [#209](https://github.com/Le-Space/simple-todo/pull/209) and
  [#219](https://github.com/Le-Space/simple-todo/pull/219). X-Wing joins ML-KEM-768 and X25519.
  Since December we no longer count the X25519 half as protection. A copy holds as long as
  ML-KEM-768 holds.
- **Copies handed over before the change are wrapped with X25519 only**, and they lie on the
  relays for good. This page used to say: whoever keeps them opens them once a quantum computer
  exists. Today we have to say: possibly sooner.
- **Connections are not changed.** libp2p agrees keys with X25519, the relay with P-256 for
  WebRTC. Both are among the named curves. That depends on libp2p and on the relay's WebRTC
  library ([below](#what-we-wait-for)).
- **Signatures can no longer wait.** Until December this page said that a signature can be forged
  only once the quantum computer exists. Every signature in this repository uses P-256, Ed25519
  or secp256k1, curves of the named kind. Little of that is ours to change
  ([below](#what-a-forged-signature-would-mean-here)).

## Three kinds of cryptography, three answers

| Kind                 | Here                                                                                | Record now, open later? | Since December 2026                                                                         |
| -------------------- | ----------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------- |
| Key agreement        | X25519 (Noise on libp2p connections, old copies of list keys), P-256 (relay's DTLS) | **Yes.**                | Both curves are among the named ones. This is the part to change first.                     |
| Signatures           | P-256 (passkey), secp256k1 and Ed25519 (entries, peer IDs, chain)                   | No.                     | All three are among the named ones. Forgery no longer takes a quantum computer for granted. |
| Symmetric and hashes | AES-256-GCM, HKDF-SHA-256, SHA-256 (entries, derived keys, CIDs)                    | No.                     | Not affected.                                                                               |

## What a forged signature would mean here

No attack is publicly known yet. Somebody who could compute a private key from its public key
could, here:

- **Write entries in another person's name.** A signature says who wrote an entry and who may
  write to a list. That holds in every chapter.
- **Pose as another peer or relay.** A peer ID is an Ed25519 key.
- **Dispose of an account on Ethereum**, in `escrow01`.

They could not **read** a sealed list with it. That takes the list key.

## Chapter by chapter

| Chapter                                      | What is sealed                                                                              | How a key reaches somebody else                      | State                                                                                                          |
| -------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `main`, `collab01`                           | Nothing. The lists are public.                                                              | No key exists.                                       | Connection and signatures are open.                                                                            |
| `qr01`, `passkey01`, `acl01`, `delegation01` | Nothing. Whoever has a list's address reads it.                                             | No key exists.                                       | Connection and signatures are open. Who may write rests on signatures alone.                                   |
| `invoice01`                                  | Sealed lists, AES-256-GCM, under a vault in which each passkey has a slot only it opens     | Symmetric only; no key agreement.                    | What is sealed holds. Signatures are open.                                                                     |
| `archived01`                                 | Sealed lists and every archived increment, AES-256-GCM, under keys derived from the passkey | No hand-over: the same passkey derives the same key. | What is sealed holds. Signatures are open.                                                                     |
| `privacy01`                                  | Private lists, AES-256-GCM, one key per epoch                                               | HPKE with **X-Wing** (ML-KEM-768 + X25519)           | Hand-over **done** in [#219](https://github.com/Le-Space/simple-todo/pull/219). Signatures are open.           |
| `escrow01`                                   | Sealed lists, AES-256-GCM, one key per list, todo and epoch                                 | HPKE with **X-Wing** (ML-KEM-768 + X25519)           | Hand-over **done** in [#209](https://github.com/Le-Space/simple-todo/pull/209). Signatures and chain are open. |

`escrow01` also locks budgets with Zama's FHE. Those ciphertexts are lattice-based, and a decrypted
amount reaches the browser under an ML-KEM-512 key. The chain side (accounts, signatures, Sepolia)
is as classical as Ethereum: accounts sign with secp256k1, and validators with BLS, a
pairing-based scheme.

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
- A hybrid holds as long as one of its halves holds. Until December this page said that X25519
  would catch it if ML-KEM-768 turned out weak. We no longer rely on that: it now rests on
  ML-KEM-768.

## Still open in this repository

- **Copies from before the change**, in `escrow01` and `privacy01`: they stay wrapped with
  X25519 on every relay and peer that holds them. A new epoch protects what is written after it.
  What stood in such a list before the change can become readable, and since December we no
  longer know when.
- **Entry signatures.** The key that signs entries is a software key, derived from the passkey
  (secp256k1, in `privacy01` Ed25519). Moving it to ML-DSA takes no new authenticators, but
  changes in OrbitDB, in the provider and in every relay. It helps fully only once the binding of
  that key to the DID no longer rests on the passkey's P-256 signature. Not started.

## What we wait for

None of these is ours to fix. The upstream states were checked on 1 January 2027, the relay's
DTLS on 9 December 2026.

| What                                         | Today                                                                                                                                      | Waits for                                                                                                                                                                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| libp2p connections (WebSocket, circuit)      | Noise with X25519                                                                                                                          | A hybrid Noise handshake: [libp2p/specs#727](https://github.com/libp2p/specs/pull/727), [js-libp2p#3683](https://github.com/libp2p/js-libp2p/issues/3683), [js-libp2p#3761](https://github.com/libp2p/js-libp2p/pull/3761). All three open. |
| WebRTC between two browsers                  | DTLS, done by the browsers. Chrome (from 149) and Firefox offer a hybrid group in DTLS 1.3; Safari not                                     | Nothing from us. Source: [webrtcHacks](https://webrtchacks.com/post-quantum-cryptography-webrtc/), 8 December 2026. Not measured by us.                                                                                                     |
| WebRTC between a browser and the relay       | DTLS 1.2 with P-256 on the relay's side                                                                                                    | [libdatachannel#1693](https://github.com/paullouisageneau/libdatachannel/pull/1693) (open; version 0.25.1 of 30 December does not contain it), then a release of node-datachannel and of the relay.                                         |
| TLS under a `wss` connection to the relay    | Not checked                                                                                                                                | Noise runs inside it, so the row for libp2p connections decides.                                                                                                                                                                            |
| Peer IDs                                     | Ed25519                                                                                                                                    | ML-DSA identities: [libp2p/specs#710](https://github.com/libp2p/specs/pull/710), [js-libp2p#3769](https://github.com/libp2p/js-libp2p/pull/3769). Open.                                                                                     |
| The passkey's signature                      | P-256                                                                                                                                      | Authenticators and browsers that offer ML-DSA. We have not checked who does today.                                                                                                                                                          |
| Entry signatures and the DID                 | A software key (`main`, `collab01`) or one derived from the passkey: secp256k1, in `privacy01` Ed25519. The DID is the passkey's P-256 key | For the DID: the row above. For entries: OrbitDB and a change in the provider. Not started.                                                                                                                                                 |
| Accounts and the escrow contract on Ethereum | secp256k1 and P-256; validators sign with BLS                                                                                              | Ethereum.                                                                                                                                                                                                                                   |

## What you can do

- **Open your lists once after the update**: in `escrow01` as their owner, in `privacy01` as one
  of their admins. That starts the new epoch.
- **Do not put a secret into a list whose key was handed over before the change**, and never into
  a list that is not sealed.
- **Where it matters, do not rely only on who a signature says wrote something.** These chapters
  are a tutorial, not an audited product.
- **Read what each chapter protects at all**: [threat-model.md](threat-model.md).
