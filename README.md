# simple-todo

[![Sponsor](https://img.shields.io/github/sponsors/Le-Space?label=Sponsor&logo=githubsponsors&color=EA4AAA)](https://github.com/sponsors/Le-Space)

A peer-to-peer todo list that runs entirely in the browser — OrbitDB over libp2p,
no server holding the data. The project is a tutorial: each chapter adds one idea
to the one before it, and each chapter is a complete app you can run.

| Chapter | What it adds | Live |
|---|---|---|
| `main` | The list itself, over libp2p and OrbitDB | [simple-todo.le-space.de](https://simple-todo.le-space.de) |
| `collab01` | A shared list behind three Spanish words | [collab01.le-space.de](https://collab01.le-space.de) |
| `qr01` | Two devices meet by scanning a QR code | [qr01.le-space.de](https://qr01.le-space.de) |
| `passkey01` | Your identity is a passkey, not a random key | [passkey01.le-space.de](https://passkey01.le-space.de) |
| `acl01` | Who may write is decided per DID | [acl01.le-space.de](https://acl01.le-space.de) |
| `privacy01` | Entries are sealed; holding the address is not reading it | [privacy01.le-space.de](https://privacy01.le-space.de) |
| `delegation01` | Hand one todo to another DID, and take it back | [delegation01.le-space.de](https://delegation01.le-space.de) |
| `escrow01` | Confidential budgets on Sepolia with Zama FHE | [escrow01.le-space.de](https://escrow01.le-space.de) |
| `invoice01` | Invoices on top of delegation | [invoice01.le-space.de](https://invoice01.le-space.de) |
| `archived01` | Every change archived as a sealed increment, with one passkey touch | [archived01.le-space.de](https://archived01.le-space.de) |

**Four keys, one passkey.** In `escrow01` the passkey is the wallet, but four keys do the work: the
passkey's own P-256 key signs every transaction, a key derived from its PRF output signs the list, a
setup key is thrown away, and a random read key lets Zama decrypt amounts. Why the read key exists,
what Zama's v0.14 changes about it and what we do next:
[apps/escrow01/docs/keys.md](apps/escrow01/docs/keys.md)
([Deutsch](apps/escrow01/docs/keys.de.md)).

**Is this really the published app?** You need not believe us: every published chapter has a
fingerprint, the CID. GitHub [writes it down](https://github.com/Le-Space/simple-todo/tree/published),
the domain says which one it serves, and anybody can compare the two, compute it from a download or
build it from the code: [docs/verify.md](docs/verify.md) ([Deutsch](docs/verify.de.md)).

**What a chapter protects, and what it does not.** `main` is a public notice board; each
later chapter closes one gap and leaves others open. Chapter by chapter —
[docs/threat-model.md](docs/threat-model.md).

**Post-quantum: where each chapter stands.** Sealed entries hold; handing a list
key to somebody else was the weak spot. `escrow01` and `privacy01` hand keys over with
X-Wing (ML-KEM-768 + X25519), and the connections wait for libp2p.
What holds, what we changed and what we wait for:
[docs/post-quantum.md](docs/post-quantum.md)
([Deutsch](docs/post-quantum.de.md)).

**Passkeys on Android without Google Play Services** (GrapheneOS): which
credential provider gives the passkey its PRF, and what the chapters do without
it — [docs/grapheneos.md](docs/grapheneos.md).

**Lists from before passkey provider 0.14.0.** Since 2026-11-26 the passkey
chapters refuse identity proofs in the first format, a security fix. A list
written before then works on the device that has it and looks empty everywhere
else. What to expect, and why — [docs/identity-proofs.md](docs/identity-proofs.md)
([Deutsch](docs/identity-proofs.de.md)).

## A list, on another device

The QR icon in every chapter's header shows the page as a code. The open list
is part of the page: its three words (`#list=agua-casa-flor`) or, for a private
list, its address (`#db=zdpu…`) sit in the URL fragment, so the code — or the
link copied from the address bar — opens the same list on a phone. Where a
chapter has a consent dialog, the words from a link appear in it before anyone
joins; `qr01`, which has none, opens the list straight away. Writing to someone
else's list still needs their grant. In `main` every peer shares one list, so
the page alone is the link.

## Layout

```
apps/<chapter>     one runnable app per chapter — only what that chapter teaches
packages/          what every chapter shares: net, ui, todo, e2e-kit, brand, offline
tools/aleph        deploy and test-runner scripts, once instead of nine times
docs/              the tutorial, the testing notes, the frozen branch inventory
```

## Getting started

```
pnpm install
cd apps/delegation01
pnpm dev
```

Node 22 or newer, pnpm 9. `pnpm build` writes a static site; `pnpm test:unit`
runs the unit tests in a real Chromium; `pnpm exec playwright test` runs the
browser specs, which start their own relay and preview server.

## Where the chapters came from

Until September 2026 each chapter was a long-lived git branch in
[NiKrause/simple-todo](https://github.com/NiKrause/simple-todo), and every fix
had to be ported by hand into up to nine of them. Those branches are frozen;
their history is kept here under `refs/archive/<chapter>` and tagged
`frozen/<chapter>`. See [docs/FROZEN.md](docs/FROZEN.md) for the exact commits.

**That repository is archived (read-only) since 2026-09-22, and nothing
deploys from it any more** — its deploy and preview workflows were switched
off first. It stays for its history until it is deleted. Every chapter goes
live from this repository only: a push to `main` deploys what it touched.

```
git fetch origin 'refs/archive/*:refs/archive/*'
git log refs/archive/qr01
```

## License

MIT
