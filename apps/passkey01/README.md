# Simple Todo - A Local-First Peer-to-Peer PWA Tutorial

[![Deploy](https://github.com/Le-Space/simple-todo/actions/workflows/deploy.yml/badge.svg?branch=main)](https://github.com/Le-Space/simple-todo/actions/workflows/deploy.yml?query=branch%3Amain)
[![CI](https://github.com/Le-Space/simple-todo/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Le-Space/simple-todo/actions/workflows/ci.yml?query=branch%3Amain)

A basic decentralized, local-first, peer-to-peer todo application built with **libp2p**, **IPFS**, and **OrbitDB**. This app demonstrates how modern Web3 technologies can create truly decentralized applications that work entirely in the browser.

> 📚 **This repository is a tutorial.** Its branches — `main`, `collab01`, `passkey01` — are chapters that build the app up step by step, so they are kept separate rather than merged into one another. This is the `passkey01` chapter (passkey-backed WebAuthn DID identities, built on `collab01`).

## 🚀 Live Demo

- **This chapter (passkey01)**: https://passkey01.le-space.de
- **Main app**: https://simple-todo.le-space.de
- **IPFS snapshot (Aleph gateway)**: https://ipfs.aleph.im/ipfs/bafybeigo5dip5jl5q6tzyp7xqtnzml25lbbw4y34kvkukgsa7au6qie37y/
- **IPFS snapshot (dweb.link)**: https://dweb.link/ipfs/bafybeigo5dip5jl5q6tzyp7xqtnzml25lbbw4y34kvkukgsa7au6qie37y/

The custom-domain link tracks the current deployment. The immutable CID links above are a snapshot
of the deployment published on July 11, 2026.

## 🔐 This Chapter: Passkey Identities (`passkey01`)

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
  the DID is the passkey's own P-256 key, and OrbitDB signs entries with a
  **secp256k1 key derived from the passkey** (PRF → HKDF-SHA256; without PRF
  the keystore generates one instead). That key is **not encrypted**: it
  sits in OrbitDB's keystore in this browser's IndexedDB, where anyone who
  can read the browser's storage can read it. Creating a passkey costs three
  WebAuthn prompts (register, PRF, identity proof), and before the second and
  the third the provider's `<passkey-step-dialog>` says which one comes and
  why ("Passkey prompt 2 of 3"); _Cancel_ there stops the start and keeps the
  passkey already made. Recovery from the authenticator costs three as well; a
  passkey this browser keeps asks nothing, because the signing key is in the
  keystore and the identity's proof is kept. Signing never asks. (The stricter _varsig_ variant — a passkey prompt for
  every single write — exists in the same package and is a good follow-up
  exercise, but is not used here.)
- **Create-or-recover flow** (`src/lib/passkey-identity.js`): the credential
  is kept in `localStorage` when you keep things in this browser; without it,
  recovery asks the authenticator, which gives the passkey and its key back in
  two prompts. There is no `largeBlob` layer any more.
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

- **Works:** with the todos kept in this browser, a reload opens your list with its todos, and new todos are written and kept. A passkey on this device answers without a network and gives the same identity: no server takes part in the passkey's answer.
- **Does not work:** anything that needs another peer. Nothing replicates while there is no network, and a list joined by its words for the first time has nobody to get its todos from. With the todos in memory only nothing is kept, so the app opens and is empty.

## 🎯 How to Test

1. **Open Two Browser Windows** - You need at least two browser instances, a mobile device, or ask another distant person to open the app
2. **Load the Same URL** - All app users should load the same app URL
3. **Choose the Shared List** - Copy the three-word mnemonic from the first browser and paste it into the second, under **Settings** in the start dialog
4. **Start** - Press the start button; its press is the consent
5. **Wait for Connection** - The app will automatically discover and connect peers
6. **Add Todos** - Create todos in one browser and watch them appear in the other

### Try this chapter (passkey identities)

1. On the onboarding screen pick **Create a passkey**, enter a name, then
   **Open shared list**. Your **Passkey DID** appears in the header (with a
   copy button).
2. Add a todo — it shows _Created by: your DID_. Have a second browser create
   its own passkey; each todo is attributed to the writer's DID on both sides.
3. **Reload** the page. The app preselects _Use an existing passkey_; confirm,
   and your DID is recovered unchanged (largeBlob, or localStorage fallback).
4. To compare, start once more with **Continue without a passkey** — you get
   the anonymous per-browser identity from the previous chapter.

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
cd apps/passkey01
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
