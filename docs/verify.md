# Is this really the published app?

[Deutsch](verify.de.md)

Every chapter runs in your browser, and your browser gets it from a web address such as
https://qr01.le-space.de. You need not take our word for it that this is the app whose code is
public here. You can check it yourself, without an account and without asking us.

It works because of the **CID**: a fingerprint computed from all files of a chapter. Change one
character in one file, and the fingerprint is another one. GitHub writes down the CID of every
version it publishes, and the domain says which CID it serves.

Come here by typing the address of the repository or through a search engine, not only through the
link in the app: a forged app could link to a forged page.

## In one minute, with nothing to install

1. Open [what GitHub published](https://github.com/Le-Space/simple-todo/tree/published). Under
   **Now** stands the CID of each chapter, a long word that begins with `bafy`. A chapter that is not
   in the list was last published before the list began, at the end of December 2026.
2. Open what the chapter's domain points at, in the table below. Behind `dnslink=/ipfs/` stands a CID
   as well.
3. Are both the same? Then the domain points at the version GitHub published.

Right after a new version the two can differ for some minutes.

| Chapter        | Address                                                      | What the domain points at                                                       |
| -------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `main`         | [simple-todo.le-space.de](https://simple-todo.le-space.de)   | [ask](https://dns.google/query?name=_dnslink.simple-todo.le-space.de&type=TXT)  |
| `collab01`     | [collab01.le-space.de](https://collab01.le-space.de)         | [ask](https://dns.google/query?name=_dnslink.collab01.le-space.de&type=TXT)     |
| `qr01`         | [qr01.le-space.de](https://qr01.le-space.de)                 | [ask](https://dns.google/query?name=_dnslink.qr01.le-space.de&type=TXT)         |
| `passkey01`    | [passkey01.le-space.de](https://passkey01.le-space.de)       | [ask](https://dns.google/query?name=_dnslink.passkey01.le-space.de&type=TXT)    |
| `acl01`        | [acl01.le-space.de](https://acl01.le-space.de)               | [ask](https://dns.google/query?name=_dnslink.acl01.le-space.de&type=TXT)        |
| `privacy01`    | [privacy01.le-space.de](https://privacy01.le-space.de)       | [ask](https://dns.google/query?name=_dnslink.privacy01.le-space.de&type=TXT)    |
| `delegation01` | [delegation01.le-space.de](https://delegation01.le-space.de) | [ask](https://dns.google/query?name=_dnslink.delegation01.le-space.de&type=TXT) |
| `escrow01`     | [escrow01.le-space.de](https://escrow01.le-space.de)         | [ask](https://dns.google/query?name=_dnslink.escrow01.le-space.de&type=TXT)     |
| `invoice01`    | [invoice01.le-space.de](https://invoice01.le-space.de)       | [ask](https://dns.google/query?name=_dnslink.invoice01.le-space.de&type=TXT)    |
| `archived01`   | [archived01.le-space.de](https://archived01.le-space.de)     | [ask](https://dns.google/query?name=_dnslink.archived01.le-space.de&type=TXT)   |

## In five minutes: compute the CID from what you are served

The first check believes what the domain says about itself. This one downloads the app and computes
the fingerprint on your computer. You need a terminal and
[`ipfs`](https://docs.ipfs.tech/install/command-line/) (after installing it, run `ipfs init` once).
Here for `qr01`; for another chapter, put its address there:

```bash
curl -o site.tar "https://qr01.le-space.de/?format=tar"
mkdir site
tar -xf site.tar --strip-components=1 -C site
ipfs add -r -Q --only-hash --hidden --cid-version=1 --chunker=size-262144 site
```

The last line prints a CID. It must be the one GitHub wrote down. The gateway can take a minute or
two, and if it breaks off, start it again. Nothing is uploaded (`--only-hash`).

## For developers: build it from the code

The two checks above show that you are served what GitHub published. That GitHub published this code
and nothing else shows the third: build it yourself. The build is reproducible, so the same code
gives the same files on every computer, and the same CID.

One thing is not in the code: which relays a chapter dials first. The deploy looks them up and puts
them beside the site, in `relay-bootstrap.json`, so your build can use the same ones. With git, Node
22 or newer and pnpm, for `qr01` and the commit that stands in the list under **Built from**:

```bash
git clone https://github.com/Le-Space/simple-todo.git && cd simple-todo
git checkout <commit>
pnpm install --frozen-lockfile
curl -o ../relays.json https://qr01.le-space.de/relay-bootstrap.json
cd apps/qr01
export VITE_NODE_ENV=production VITE_APP_BRANCH=qr01
export VITE_RELAY_BOOTSTRAP_ADDR_PROD="$(node -p 'JSON.parse(fs.readFileSync("../../../relays.json")).addresses.join()')"
pnpm run build
cp ../../../relays.json build/relay-bootstrap.json
ipfs add -r -Q --only-hash --hidden --cid-version=1 --chunker=size-262144 build
```

- Look at the relay addresses as well: they come from the site you are checking, not from the code. A
  relay passes on what is encrypted for others or public anyway; what it can see stands in the
  [threat model](threat-model.md).
- `escrow01` cannot be rebuilt this way: its build also takes the addresses of the services it uses
  from the repository's settings. The first two checks work for it.
- Build a clean clone: other versions of the dependencies give other files.

## What this shows, and what it does not

| It shows                                                      | It does not show                                                                                                                                                                          |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What you downloaded is the version GitHub published           | That your browser got the same files: it asks for itself, and does not compare them with a CID. A server that wants to deceive one person can give the browser other files than the check |
| With your own build: that version is this code, nothing added | That the code is free of mistakes. It is public, so others can read it; see [what a chapter protects](threat-model.md)                                                                    |
| It holds for the moment you check                             | What the domain serves tomorrow                                                                                                                                                           |

No web page can give full certainty today, whoever offers it: the browser would have to compare every
file with a public list before it runs it. Mozilla and Cloudflare work on that
([WAICT](https://hacks.mozilla.org/2026/05/trustworthy-javascript-for-the-open-web/)); so far there is
an early prototype in a test version of Firefox. Until then the protection is that anybody can check
at any time, so that a forgery can be found out.

**The CIDs differ, and not only for a few minutes after a new version?** Do not sign in there, and tell
us in an [issue](https://github.com/Le-Space/simple-todo/issues/new).
