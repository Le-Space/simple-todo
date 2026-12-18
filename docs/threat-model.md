# What Simple-Todo protects against, and what not

Simple-Todo is a tutorial. Its `main` chapter shows replication between browsers and deliberately leaves out identity, access control and encryption; each later chapter adds one of them. This page says plainly what that means for anyone who types something into one of the apps: first for `main`, then chapter by chapter what changes and what stays open.

The short version for `main`: **treat everything you write as public and editable by anyone.** Its consent screen says the same.

Weaknesses in the code itself are a separate matter; report them privately to security@le-space.de.

## `main`: what is at stake

| Asset             | In `main`                                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| The todos         | One database, `simple-todos`, that every browser opens. Unencrypted, writable by all (`IPFSAccessController({ write: ['*'] })`). |
| The author key    | A software key OrbitDB generates. Nobody is asked who they are.                                                                  |
| Who talks to whom | Peer IDs, IP addresses, the time you were online.                                                                                |
| The app itself    | The JavaScript your browser runs, served from an IPFS gateway.                                                                   |

## Who is involved, and what each one can do

This list holds for every chapter; what the later ones change is how much the first two can read and write.

- **Any other user of the app.** In `main`: reads every todo, adds their own, changes and deletes yours. There is nothing to break: this is the designed behaviour of the chapter.
- **The relay** ([orbitdb-relay](https://github.com/NiKrause/orbitdb-relay)). Introduces peers, carries traffic between browsers that cannot reach each other, and keeps a copy of the database so a device that comes later still finds it. It sees your IP address and peer ID, reads whatever is not sealed, and can stop serving. It cannot write under another peer's key. The relay has a threat model of its own: [threat-model.md](https://github.com/NiKrause/orbitdb-relay/blob/main/docs/docusaurus/docs/concepts/threat-model.md).
- **A peer you connect to directly.** WebRTC hands it your IP address. That is what a direct connection is.
- **STUN servers.** Finding a route out of your network asks public STUN servers (Google, Twilio, Cloudflare) for your address as seen from outside. They learn your IP, not your todos.
- **Whoever serves the app.** Each chapter's domain points at a build on IPFS; a public gateway delivers it and sees that you loaded it. A build changed on the way could do anything the page can.
- **Someone with your device or browser profile.** See below; it depends on the chapter and the storage choice.
- **A browser extension allowed on the site.** Sees what the page sees, and can use every key the page holds.

## What `main` does protect against

- **Reading the traffic on the way.** Connections between peers are encrypted (Noise on libp2p connections, DTLS on WebRTC), and the browser may not open an unencrypted WebSocket from an HTTPS page. An observer on the network sees that you use the app, not what travels. The content is public by other means, so this protects the connection rather than the todos.
- **Being connected to the wrong peer through an invite.** A QR or link invite is signed with the inviting peer's key and the signature covers the DTLS fingerprint, so accepting it is what authenticates the other side. The link carries the invite in the URL fragment, which is not sent to the server, and clears it after use. Details: [connection-security.md](https://github.com/Le-Space/libp2p-webrtc-qr/blob/main/docs/connection-security.md).
- **Being found when you did not ask to be.** With "Connect to the public libp2p relay network" off, or `?transport=qr`, the node contacts no relay, no bootstrap node and no discovery topic. Only a peer holding your invite connects. Creating an invite still asks the STUN servers for your outside address.
- **Asking strangers for your data.** Blocks are fetched from peers over bitswap only. Helia's public HTTP gateways are not wired in, so no third party is told which CIDs this browser is looking for.
- **Leaving traces after a session, in memory mode.** Todos, blocks and the author key live in memory; a reload starts with a fresh key.
- **Text that tries to become code.** A todo is rendered as text. The only raw markup on the page is the QR code of its own address, an SVG the app draws itself.

## What `main` cannot protect against

- **Anyone reading your todos.** No encryption. Do not type anything you would not put on a public notice board.
- **Anyone changing or deleting them.** No access control. A todo marked done may have been marked by a stranger.
- **Not knowing who wrote what.** An entry is signed, but by a key that was generated a moment ago and belongs to nobody in particular. The signature proves "the same browser session", never "Alice".
- **Flooding.** Any peer may append as much as it likes. The relay limits connections and requests per IP; the database has no limit of its own.
- **Taking something back.** The log is append-only and replicated. A deleted todo is hidden, not gone from the copies others hold.
- **A tampered build.** No chapter but `archived01` sets a Content-Security-Policy, and nothing compares the build a domain serves with a published one: the CID in a chapter's README is a snapshot, not the current deployment. Your own Kubo node or IPFS Companion fetches by CID instead of trusting a gateway.
- **A copied browser profile, in IndexedDB mode.** Todos, blocks and the author key are stored unencrypted. Whoever copies the profile has the list and can write as that browser.
- **Losing the list.** In memory mode nothing survives a reload on your side; the list exists only as long as a relay or another peer holds it. This is a demo: keep anything you would be sorry to lose somewhere else as well.

## What the later chapters change

Every chapter keeps the shared three-word list of `collab01` as it is: public, `write: ['*']`. What a chapter adds applies to the lists it says, not to that one.

| Chapter        | Adds                                                                                                               | Still open                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `collab01`     | Lists named by three Spanish words.                                                                                | The words are a share code, not a password. Whoever knows or guesses them reads and writes.                                                                                                                                                                                                                                                                                                      |
| `qr01`         | Handing a list to another device by QR code, with no relay and no internet.                                        | Both devices must reach each other on the network. Built on `acl01`, with its limits.                                                                                                                                                                                                                                                                                                            |
| `passkey01`    | A passkey-backed DID as author: entries now belong to someone.                                                     | The key that signs entries is derived from the passkey and sits unencrypted in IndexedDB. Reading and writing are as open as before.                                                                                                                                                                                                                                                             |
| `acl01`        | Private lists that take writes only from DIDs their owner grants; grants and removals at run time.                 | Reading is open: the address is the permission. A removal stops new writes, not what was replicated.                                                                                                                                                                                                                                                                                             |
| `privacy01`    | Private lists sealed with AES-GCM; a reader gets the list key wrapped to their own key; removing one starts a new. | A removed reader keeps every key they were given and what was written under it. List keys are cached in local storage, sealed under a key of the identity's own: with PRF it is stored nowhere, without PRF it sits in the same browser profile. A script on the page can still use them. Who wrote, how often and when stays visible, to a relay too. Nothing survives a reload in the browser. |
| `delegation01` | Permission to complete or rename one todo, for one DID, until revoked or expired.                                  | The limits of `acl01`: a list that is not sealed is read by whoever has its address.                                                                                                                                                                                                                                                                                                             |
| `invoice01`    | Invoices in the list; lists that can be sealed under a vault which several passkeys open.                          | Sealing is a choice per list, made when the list is created. A sealed list is read by its passkeys only: a DID with write permission can write and cannot read. Access controller, signatures and writers stay in the clear.                                                                                                                                                                     |
| `archived01`   | Every change archived as a sealed increment outside the browser; a Content-Security-Policy.                        | By default the archive key in the tab also holds the credits: whoever gets it can spend them and forget the archive, unless an owner account outside the browser grants it storage only. The store sees ciphertext, sizes and times.                                                                                                                                                             |
| `escrow01`     | Budgets locked on Sepolia with Zama FHE, from a passkey account.                                                   | A testnet demonstration; the contract is not audited. Its own page says what leaks and whom it trusts: [apps/escrow01/docs/security.md](../apps/escrow01/docs/security.md).                                                                                                                                                                                                                      |

How the passkey chapters hold their keys, and which option keeps the signing key out of JavaScript, is in the identity provider's [SECURITY.md](https://github.com/Le-Space/orbitdb-identity-provider-webauthn-did/blob/main/SECURITY.md). A list written before provider 0.14.0: [identity-proofs.md](identity-proofs.md). What a later quantum computer could open, chapter by chapter, and what we wait for: [post-quantum.md](post-quantum.md).

## What you can do

- **Write nothing personal into `main` or into a three-word list.** They are shared notice boards.
- **Untick the relay box**, or open the app with `?transport=qr`, when you only want to connect two devices you hold in your hands.
- **Stay with "In Memory Only"** on a device that is not yours.
- **Turn a VPN on** if the peer you connect to should not learn your IP address.
- **Use a browser profile without extensions** for the passkey chapters: an extension allowed on the site can use the keys the page holds.
- **Fetch the app by CID** from your own IPFS node if you do not want to trust a gateway.
- **For anything real, start from a sealed list** (`privacy01`, `invoice01`), and read [Belege's threat model](https://github.com/Le-Space/belege/blob/main/docs/threat-model.md) for what a production app on this stack still has to answer.
