# Simple Todo - A Local-First Peer-to-Peer PWA Tutorial

[![Deploy](https://github.com/Le-Space/simple-todo/actions/workflows/deploy.yml/badge.svg?branch=main)](https://github.com/Le-Space/simple-todo/actions/workflows/deploy.yml?query=branch%3Amain)
[![CI](https://github.com/Le-Space/simple-todo/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Le-Space/simple-todo/actions/workflows/ci.yml?query=branch%3Amain)

A basic decentralized, local-first, peer-to-peer todo application built with **libp2p**, **IPFS**, and **OrbitDB**. This app demonstrates how modern Web3 technologies can create truly decentralized applications that work entirely in the browser.

> 📚 **This repository is a tutorial.** Its branches — `main`, `collab01`, `passkey01`, `acl01`, `privacy01` — are chapters that build the app up step by step, so they are kept separate rather than merged into one another. This is the `privacy01` chapter (encrypted private lists, built on `acl01`).

## 🚀 Live Demo

- **This chapter (privacy01)**: https://privacy01.le-space.de
- **Previous chapter (acl01)**: https://acl01.le-space.de
- **Main app**: https://simple-todo.le-space.de
- **IPFS snapshot (Aleph gateway)**: https://ipfs.aleph.im/ipfs/bafybeigo5dip5jl5q6tzyp7xqtnzml25lbbw4y34kvkukgsa7au6qie37y/
- **IPFS snapshot (dweb.link)**: https://dweb.link/ipfs/bafybeigo5dip5jl5q6tzyp7xqtnzml25lbbw4y34kvkukgsa7au6qie37y/

The custom-domain link tracks the current deployment. The immutable CID links above are a snapshot
of the deployment published on July 11, 2026.

## 🔐 This Chapter: Encrypted Private Lists (`privacy01`)

`acl01` answers _who may write_. It cannot answer _who may read_, and that is not
an oversight in this app — **OrbitDB has no read permission at all.** Whoever holds
a database address and reaches a peer that has it reads everything in it, forever.
The address _is_ the permission.

This chapter fixes that where it can be fixed: in the data. A private list is
**sealed**, so holding the address buys replication and nothing else.

### What is encrypted, and what is not

|                                                    | Sealed?                                |
| -------------------------------------------------- | -------------------------------------- |
| A **private list** you create                      | yes — AES-GCM, a fresh nonce per entry |
| The **shared mnemonic list** (`luna-camino-verde`) | **no**, deliberately                   |
| Somebody else's list you open by address           | no — you have no key for it            |

The shared list stays in the clear on purpose. It is `write: ['*']` and several
browsers collaborate on it; a key that never leaves one browser would break the
collaboration the earlier chapters teach rather than protect it.

### How a second person gets in

Every identity has an **X-Wing key** for this one job — ML-KEM-768 and X25519
in one key, from the identity provider's `./vault/handover` — and publishes the
public half in a small, public directory. The key is not stored anywhere: it is
derived from the passkey's PRF output under a label of its own,
`simple-todo/privacy01/list-key-agreement/v2` — so one passkey gives the same
key on every device. The signing key comes from the same PRF output under
another label, and neither key is derived from the other: whoever holds the
signing key cannot open what was sealed to this key. One PRF read serves both,
so this costs no extra touch. When you grant a DID write access, the app also
seals a copy of each of that list's keys to that DID's published key — an
_envelope_, HPKE (RFC 9180) with X-Wing as its KEM, bound to its place in the
store. The wrapped copies replicate in the open, because each one opens only
for its recipient.

**Post-quantum since provider 0.16.0** (provider issue #113). A copy sealed with
X25519 alone, as this chapter did before, can be opened by a later quantum
computer from a copy somebody keeps today. A copy sealed by X-Wing cannot,
unless ML-KEM-768 and X25519 both fall. What that means for lists that existed
before:

- **Old copies stay readable — to that quantum computer too.** The store of
  copies is an append-only log; every key handed over by X25519 stays in it,
  and so does everything sealed under those keys. Nothing is sealed again to
  pretend otherwise.
- **Each list moves once, by a new key epoch.** The first admin who opens a list
  with this version starts a new epoch, handed over by X-Wing only. What is
  written from then on is out of reach of the X25519 copies.
- **No X25519 copy is sealed any more.** A reader who has not opened this
  version yet has no X-Wing key, so he gets no copy; an admin who opens the list
  hands him what he is missing once his key has arrived.
- **No way back, as in escrow01.** Once a reader holds an X-Wing copy of an
  epoch, an X25519 copy of that epoch or a later one is refused — it could only
  come from a stale tab or somebody hostile. An admin who hands over an old
  epoch by X-Wing hands every later one along that the reader holds only by
  X25519, so the rule never costs him a key.

**Without PRF** — an authenticator that has none, or no passkey at all — there
is nothing to derive the key from. It then comes from 32 random bytes, kept in
IndexedDB (`level-js-simple-todo/privacy01/agreement-keys`; for the tab only in
memory mode) sealed with AES-GCM under a WebCrypto key that cannot be exported.
X-Wing runs in JavaScript, so this is a step back from the X25519 pair kept
here before, which was itself a key that cannot be exported: any script on the
page, a browser extension included, can now read the seed while the key is in
use, not only use it. A copy of the browser profile opens it, as before. The
toast says so and suggests a browser without extensions, or a profile of its
own.

**Older keys still open old copies**, and are never published or sealed to:
the X25519 pair of the first version (from the PRF output under `…/v1`, or the
pair this browser kept without PRF), and before that a pair derived from the
signing key. The owner's own copies for the signing-key pair move to her
X-Wing key the first time she opens the list.

```
your list key K ──AES-GCM──▶ the todos
       │
       ├──wrapped to Bob's public key──▶ published; only Bob can open it
       └──wrapped to your own key─────▶ published; your other devices open it
```

The owner is a recipient like any other: a copy for herself is sealed when the
list is created, so the same passkey on a second device — or this browser after
its storage was cleared — reads its own list.

Details that are easy to get wrong and are handled here:

- **The directory verifies who wrote an entry.** Anyone may publish into it, so
  without that check Eve could put _her_ key under Bob's DID and read everything
  Alice ever grants him. An entry counts only when the identity that signed it is
  the DID it claims.
- **A key copy counts only if an admin of the list wrote it.** The store of
  copies is writable by anyone too, and Bob's public key is public — so Eve could
  seal a key of her own choosing to Bob and file it as Alice's. It would open.
  Bob would then read nothing Alice wrote and seal everything he writes under a
  key Eve holds. So a copy is believed only when its signer is in the list's
  `capabilities().admin`.
- **Removing a reader starts a new key.** "Remove" takes away the write grant
  _and_ starts a new key epoch: a fresh key, wrapped to everyone who stays,
  under which every new entry is sealed. Each entry says which key sealed it, so
  readers keep all of a list's keys and pick the right one.
- **A key that arrives is picked up while the list is open.** A copy that
  replicates in — a grant, a new epoch, the owner's own copy on a second device
  — reaches the open list without a reload. `orbitdb.open` returns a database it
  already has open and ignores the options, so a list opened in the clear before
  a key was there is closed and reopened sealed.
- **An entry this reader cannot open does not stop the sync.** A removed reader
  still receives the list. Throwing on an entry it has no key for would end
  OrbitDB's whole heads exchange, so such an entry is skipped instead.

### What this does _not_ do

Stated plainly, because encryption invites more confidence than it earns:

- **Removing a reader takes nothing back.** A removed DID keeps every key it was
  given, and with them every entry written before the removal — including those
  it has already replicated. Only what is written afterwards is out of its
  reach. A member who has not received the new key yet may still write under
  the old one for a moment, and that entry is readable to the removed DID too.
- **A script on the page can still use the keys.** The list keys are cached
  in local storage, sealed with AES-GCM under a key of the identity's own
  (#205): with PRF it is derived from the PRF output each session and stored
  nowhere, like the encryption key; without PRF it is kept in IndexedDB as a
  key that cannot be exported, beside the sealed seed of the encryption key.
  With PRF, a copy of the browser profile no longer holds a list key it can
  read. Without PRF it still does: the sealing keys are in that profile's
  IndexedDB, and a browser that loads the copy can use them. And any script
  running on the page while a list is open, a browser extension included, can
  use those keys; a list key in use, and the X-Wing key's private half, sit in
  the page's memory.
- **Old copies stay where they are.** The store of copies is an append-only
  log, so every copy sealed with X25519 stays in it: those for the pair that
  came from the signing key, which whoever holds the signing key can open, and
  all of them for a later quantum computer. Only keys of an epoch handed over by
  X-Wing alone are out of their reach. The entries themselves (AES-256-GCM)
  hold either way. Chapter by chapter:
  [docs/post-quantum.md](../../docs/post-quantum.md).
- **Metadata is not hidden.** Who wrote, how often and when stays visible to
  anyone replicating the list, including a relay. Only the contents are sealed.
- **A browser that kept nothing has to be given the entries.** With the todos
  kept in this browser, a list created here comes back on a reload with its
  entries and its keys ([Without a network](#without-a-network)). With them in
  memory only, or on a device that has never held the list, your own key copy
  does come back with your passkey, but the entries have to come from a peer
  that holds them: a relay does not yet deliver them to a browser that holds
  nothing (orbitdb/orbitdb#1255).
- **A relay cannot replicate a sealed list properly.** That needs a _second_ key,
  for replication rather than content, and it is the subject of `privacy02`
  (#277 phase 2.5).

### Try it

1. Create a private list and add a todo.
2. Open the same address in a second browser with its own passkey — the list
   replicates and the todo is **not** readable.
3. Grant that browser's DID write access in the permissions panel: the todo
   appears there.
4. Remove that DID again and add another todo. The second browser keeps the
   first todo and does not get the new one.

## 🔑 Inherited from `acl01`: Per-DID Write Permissions

Built on `passkey01`. Passkey identities become _meaningful_: you can grant
specific DIDs write access to a list of yours.

- **Public list stays public.** The mnemonic shared list from `collab01`
  keeps `write: ['*']` — open collaboration is unchanged.
- **Private lists are owner-only.** "Create private list" opens a new
  database on OrbitDB's mutable `OrbitDBAccessController` with
  `write: [your identity]`. Only you can write until you grant others.
- **Grant / revoke at runtime.** The permissions panel lists the write DIDs
  and lets the list admin add or remove them. The access controller is a
  replicated OrbitDB store, so grants propagate to peers **without changing
  the list's address**.
- **Sharing is by address.** A private list is shared via its full
  `/orbitdb/…` address (the "Open a shared list by address" form). Readers
  can replicate immediately; writing needs a grant.
- **Denied writes fail loudly.** A write from an unauthorized identity is
  rejected inside OrbitDB's `canAppend` gate _before_ anything is appended,
  so nothing ever looks saved — the UI shows a clear "no write permission,
  ask the owner to add your DID" message instead of crashing.

### Alice ↔ Bob walkthrough

1. Alice creates a private list `alice-todos` and adds a todo. She copies its
   `/orbitdb/…` address.
2. Bob opens that address, sees Alice's todo (read/replication works), but
   his own write is **denied** with a visible error.
3. Alice pastes Bob's DID into the permissions panel and grants write.
4. Bob writes again → success; both see both todos. The reverse (Bob owner,
   Alice guest) works identically.

### ⚠️ Relay / access-controller version compatibility

The chosen access-controller type must be known to the relay/pinner that
replicates the list. `orbitdb-relay` registers `orbitdb`,
`orbitdb-deferred` and `todo-delegation`; this chapter uses the built-in
`orbitdb` type, so no extra relay configuration is needed. If you switch to
a custom controller such as
[`@le-space/orbitdb-access-controller-delegated-todo`](https://www.npmjs.com/package/@le-space/orbitdb-access-controller-delegated-todo)
(a token-delegation controller, a good follow-up exercise), keep its
version in sync between the app and the relay, or replication of the
controller's own store will fail.

## 🔐 Passkey Identities (from `passkey01`)

The previous chapter (`collab01`) gave every browser a random throwaway
OrbitDB identity: entries were attributable to _a_ peer, but not to _you_.
This chapter replaces that with an opt-in **passkey-backed identity**:

- **Onboarding choice** before the P2P stack starts, on the start dialog's
  first screen: its button, _Start without a passkey_ (exactly the previous
  chapter's behaviour), and two links under it, _Create a new passkey_ and
  _Already have a passkey? Sign in with it_ (recovery). The button's press is
  the consent. The passkey's name (only a label, filled in already), the three
  words and where the todos are kept are on the second screen, _Notices and
  settings_; kept in this browser, the decision is kept too.
- **WebAuthn DID provider** from
  [`@le-space/orbitdb-identity-provider-webauthn-did`](https://github.com/Le-Space/orbitdb-identity-provider-webauthn-did):
  the DID is the passkey's own P-256 key, and OrbitDB signs with an
  **Ed25519 key derived from the passkey** (PRF → HKDF-SHA256,
  `signingKeyType: 'Ed25519'`). That key lives in an in-memory keystore only:
  derived again when a session starts, never written to IndexedDB, gone when
  the tab closes. The same passkey yields the same identity document on every
  device; an authenticator without PRF gets a fresh key per session instead.
  The app reads the PRF output itself (`readSessionPrfOutput`) and hands it to
  the provider as `prfOutput`, because the encryption pair comes from the same
  answer. Restoring a passkey on a device that stored nothing therefore costs a
  fourth touch: the provider's restore reads the PRF output but hands back only
  the signing key derived from it.
  So a new passkey costs three prompts (register, PRF output, identity proof),
  a restore four, and a passkey this browser keeps one, the PRF output, read
  again every session. Before each prompt after the first, the provider's
  `<passkey-step-dialog>` says which one comes and why ("Passkey prompt 2 of
  3"); the PRF prompt is worded for this chapter, because two keys come from
  it. _Cancel_ there stops the start and keeps the passkey already made.
  (The stricter _varsig_ variant — a passkey prompt for every single write —
  exists in the same package and is a good follow-up exercise, but is not used
  here.)
- **Create-or-recover flow** (`src/lib/passkey-identity.js`): identity
  metadata is written to the authenticator's `largeBlob` when supported and
  always to `localStorage` as fallback; recovery tries `largeBlob` first.
  This flow currently lives here — upstreaming it into the provider package
  is an open TODO.
- **Visible identity**: your DID appears in the header (shortened, with a
  copy button), and every todo shows its author resolved from
  `entry.identity` — the field OrbitDB signs itself, so it cannot be faked
  by writing a different name into the todo payload.
- **Access control is unchanged** (`write: ['*']`): this chapter is only
  about _who you are_, not yet about _who may write_. That is the next
  chapter (`acl01`).

### The name you type is a label, not your identity

The start dialog asks for one name, and nothing depends on it. A passkey
carries two human-readable fields (`user.name` and `displayName`) that exist
only so the browser's passkey picker has something to show. What identifies
the credential is the **user handle**, 64 random bytes the identity provider
generates — and your DID comes from the credential's public key, not from
either of them. Two people on the same device may type the same name and
still get two separate identities.

That is worth stating because it was not always true. While the handle was
derived from the typed name, an authenticator — which keeps one credential
per (origin, handle) — silently **replaced** the earlier passkey when a
second person used the same name, taking the DID and everything signed under
it with it
([provider #45](https://github.com/Le-Space/orbitdb-identity-provider-webauthn-did/issues/45)).
The WebAuthn spec says the handle must not contain personal data such as a
username or e-mail address, and should be random, for exactly this reason.

### ⚠️ Passkeys are bound to the origin (rpId)

A WebAuthn credential is scoped to the domain that created it. A passkey
registered on `http://localhost:5173` does **not** exist on
`https://simple-todo.le-space.de`, and a passkey created on one IPFS
gateway (`dweb.link`) is invisible on another (`ipfs.aleph.im`) — even for
the identical app build. For a local-first app distributed through many
gateways this is a real constraint: your DID is only portable across
devices via passkey sync (iCloud Keychain, Google Password Manager, …), not
across origins. Pin one canonical domain if stable identities matter.

**Android without Google Play Services** (GrapheneOS): the PRF extension the
identity is derived from needs a credential provider that implements CTAP2
itself — which one does, how to set it up, and what the chapter does without
PRF is in [docs/grapheneos.md](../../docs/grapheneos.md).

## 🎯 What is this?

This is a **browser-only** local-first peer-to-peer todo application that operates without any traditional server infrastructure. It connects directly to other browsers and mobile devices through peer-to-peer connections, creating a truly decentralized experience. So far, a LibP2P signaling node is necessary to connect the peers, and in this version it also stores the todos since this browser version works with MemoryStorage only instead of local IPFSStorage (e.g. LevelBlockstore).

### Main Branch Scope

This branch extends the basic `main` tutorial with a three-word Spanish shared-list mnemonic, for example `luna-camino-verde`. The normalized mnemonic is the OrbitDB database name: two browsers enter the same words to open and replicate the same list without exchanging a full OrbitDB address. The mnemonic is only a convenient public share code—not a password, recovery phrase, encryption key, or access-control mechanism. Anyone who knows or guesses it can discover and edit the public writable list.

> **Collaboration examples:** [`collab01`](https://github.com/Le-Space/simple-todo/tree/main/apps/collab01) demonstrates mnemonic-based shared lists.

### Key Features

- ✅ **No Server Required** - PWA runs in browser, desktop or mobile.
- ✅ **Local Data** - Data is stored in your browser's level storage and replicated via OrbitDB and IPFS
- ✅ **Peer-to-Peer Communication** - Browsers connect directly via WebRTC (with help of libp2p signaling nodes)
- ✅ **Real-time Synchronization** - Changes appear instantly across all peers

### Without a network

The chapter can be installed, and once it has been opened in a browser it starts from that browser: a service worker keeps the app ([`src/service-worker.js`](./src/service-worker.js), on `@simple-todo/offline`, which the chapters share).

- **Works:** with the todos kept in this browser, a reload opens the shared list with its todos, and new todos are written and kept. A passkey on this device answers without a network and gives the same DID. A sealed list of your own opens again, is readable and takes a new todo: its entries and its keys are both kept in this browser, and the key those keys are sealed under comes from the passkey again, or without PRF is kept here as well.
- **Does not work:** anything that needs another peer. Nothing replicates while there is no network. A grant is written, but the list key is handed over only to an encryption key the reader published, and one that has not reached this browser cannot be asked for: the panel says the grant is half done, and that reader can write and not read. A list opened by its address for the first time has nobody to get it or a key for it from. With the todos in memory only nothing is kept, so the app opens and is empty.

## 🎯 How to Test

1. **Open Two Browser Windows** - You need at least two browser instances, a mobile device, or ask another distant person to open the app
2. **Load the Same URL** - All app users should load the same app URL
3. **Choose the Shared List** - Copy the three-word mnemonic from the first browser and paste it into the second, under **Settings** in the start dialog
4. **Start** - Press the start button; its press is the consent
5. **Wait for Connection** - The app will automatically discover and connect peers
6. **Add Todos** - Create todos in one browser and watch them appear in the other

### Try this chapter (per-DID write permissions)

The mnemonic list above stays public. To exercise access control, create a
**private list** and share it by address:

1. In browser A (owner), start with **Create a new passkey** (a link under the start button), then
   click **Create private list**. Add a todo and copy the shown
   `/orbitdb/…` address.
2. In browser B (guest), create a _different_ passkey, paste the address into
   **Open a shared list by address**, and open it. You see the owner's todo,
   but adding one is **denied** with a visible error.
3. In browser A, copy browser B's **Passkey DID** (its header badge) into the
   **Write permissions** panel and click **Add DID**.
4. In browser B, add the todo again → it succeeds and both browsers converge.
   Owner and guest roles are symmetric — try it the other way around too.

See the full [Alice ↔ Bob walkthrough](#alice--bob-walkthrough) above for the
same flow described step by step.

## 📚 Documentation

For comprehensive guides on how this app works, implementation details, and reusable components:

**[📖 Tutorial](./docs/TUTORIAL.md)**

The tutorial covers:

- Step-by-Step implementation guide
- Architecture overview
- Testing procedures
- Troubleshooting guide
- Security considerations

**[🔧 Reusable Components](./docs/)**

- **[StorachaIntegration](./docs/StorachaIntegration.md)** - Complete Storacha/Web3.Storage integration component for backing up OrbitDB databases to decentralized storage

## 🛠️ Quick Start

```bash
# Clone repository
git clone https://github.com/Le-Space/simple-todo.git
cd simple-todo

# install dependencies, then start this chapter's development server
pnpm install
cd apps/privacy01
pnpm dev
```

## 🛰️ Local Relay

In development the app reads `VITE_RELAY_BOOTSTRAP_ADDR_DEV` from `.env`. If that variable is not set, it falls back to a hardcoded localhost relay address, so the safest local workflow is:

1. Start an `orbitdb-relay` process.
2. Copy its WebSocket multiaddr into `.env`.
3. Start or restart the Vite dev server.

Install and run the published npm package:

```bash
npm install -g orbitdb-relay

ENABLE_GENERAL_LOGS=1 \
RELAY_LISTEN_IPV4=127.0.0.1 \
RELAY_DISABLE_IPV6=true \
RELAY_DISABLE_QUIC=true \
RELAY_DISABLE_WEBRTC=true \
DATASTORE_PATH=/tmp/simple-todo-orbitdb-relay \
orbitdb-relay --test
```

The relay exposes helper routes on `http://127.0.0.1:9090`. In another terminal, fetch the browser-dialable WebSocket address:

```bash
curl -s http://127.0.0.1:9090/multiaddrs | node -e "let d=''; process.stdin.on('data', c => d += c); process.stdin.on('end', () => { const j = JSON.parse(d); console.log(j.best.websocket || j.byTransport.websocket[0]); });"
```

Use exactly one printed `/ws` address. Do not paste the raw TCP address on port `9091`, and do not include quotes, commas, or multiple addresses in one value.

Put the printed address in `.env`. If you copied `.env.example`, replace the existing `VITE_RELAY_BOOTSTRAP_ADDR_DEV` value:

```bash
VITE_RELAY_BOOTSTRAP_ADDR_DEV=/ip4/127.0.0.1/tcp/9092/ws/p2p/<relay-peer-id>
```

Then start the app:

```bash
pnpm dev
```

If you change `.env` while Vite is already running, restart `pnpm dev` so the new relay address is loaded.

## 🔧 Technologies Used

- **libp2p** - Peer-to-peer networking stack
- **IPFS** - Distributed file system (via Helia)
- **OrbitDB** - Decentralized database
- **Svelte** - Frontend framework
- **WebRTC** - Direct browser-to-browser communication

## ⚠️ Important Notes

- This is a **demo application** for educational purposes
- Data is stored in a **global unencrypted database** visible to all users
- **No privacy protection** - all data is publicly visible
- **Not suitable for production use** without additional security measures

## 📄 License

This project is open source and available under the [LICENSE](./LICENSE) file.

---
