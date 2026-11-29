# Testing Guide

The test suite runs locally with Playwright's Chromium project. The configured
web server starts the app and its local relay automatically.

## Setup

Install dependencies and Chromium:

```bash
pnpm install
pnpm exec playwright install chromium
```

## Commands

Run unit tests:

```bash
pnpm run test:unit
```

Run all end-to-end tests:

```bash
pnpm run test:e2e
```

Run only consent-screen tests:

```bash
pnpm run test:consent
```

Run against a public relay/bootstrap setup:

```bash
pnpm run test:e2e:public-relay
```

Run the complete Sponsor Relay button scenario with a dedicated Aleph test wallet:

```bash
RELAY_BUTTON_E2E_PRIVATE_KEY=0x... RELAY_BUTTON_E2E_SSH_PUBLIC_KEY="ssh-ed25519 ..." pnpm exec playwright test e2e/relay-button-provisioning.spec.js --project=chromium --workers=1
```

The wallet must have enough Aleph credits to create a temporary VM. The test
signs the Sponsor Relay requests through an injected EIP-1193 provider, waits
for the relay health endpoint and browser multiaddresses, connects two browsers
through the custom-multiaddress UI, and verifies bidirectional replication in
the main app's default OrbitDB database. It deletes the temporary relay during
cleanup. CI reads the private key from the dedicated
`RELAY_BUTTON_E2E_PRIVATE_KEY` repository secret and the public SSH key from the
`RELAY_BUTTON_E2E_SSH_PUBLIC_KEY` repository variable; never store the private
key in a tracked `.env` file.

Run the relay-pinning proof against a local `orbitdb-relay` checkout:

```bash
pnpm --dir /Users/nandi/orbitdb-relay run build
pnpm run test:e2e:local-relay-src
```

`E2E_RELAY_CLI_PATH` can point the local E2E server at another relay build.
`E2E_RELAY_HTTP_ORIGIN` is required when a pinning proof calls
`/pinning/sync` and `/pinning/databases`.

### The relay-proof experiment (#64)

Does the relay replicate a todo without being asked to? The proof behind the
relay chip has two modes (`relay-proof.js`): `sync`, today's behaviour, sends
`POST /pinning/sync` every round and restarts the local Sync; `observe` only
reads `POST /pinning/has-entry`. `VITE_RELAY_PROOF_MODE` sets the mode at
build time; an E2E build also reads `localStorage['relay-proof-mode']`, which
is how one build serves both arms.

```bash
E2E_RELAY_CLI_PATH=/path/to/orbitdb-relay/dist/cli.js e2e/relay-proof-experiment.sh 5
```

Twenty runs of `e2e/relay-proof-mode.bench.js`, ten per mode, alternating
(ABBA), each on a fresh relay datastore; results in `e2e/results/`, the table
from `node e2e/relay-proof-summary.mjs`, and what they showed in
[relay-proof-results.md](relay-proof-results.md). The relay must be built from
orbitdb-relay `main` at or after NiKrause/orbitdb-relay#60 — the one in
`node_modules` hangs up on browsers during a fresh pass. Run it on an
otherwise idle machine, one Playwright suite at a time.

## Remote browser replication providers

`remote-replication.yml` (at the repository root) opens the chapter's live
domain in two browsers: browser A on the GitHub runner, browser B from one of
two providers, `aleph` (default) or `local`. A chapter takes part when its
`chapter.json` sets `ci.remoteReplication`; the workflow then runs after every
Deploy that linked the chapter's domain, and by hand
(`gh workflow run remote-replication.yml -R Le-Space/simple-todo -f apps="main"`).
Here in `main` both browsers open the default list (`REMOTE_SHARED_LIST=default`
in `test:e2e:remote:main`); the chapters with three Spanish words in their
consent dialog open the list those words name. A chapter whose page the kit's
agent cannot drive names its own with `REMOTE_AGENT` (escrow01:
`e2e/remote/agent.mjs`, which opens its sections and joins in the lists tab).
The summary and `result.json` say what connected the two browsers before the
first todo and after both (`circuit` through the relay, or `direct`), told by
each connection's `limited`. When the relay list's first round of pings lists
none, the agent presses Refresh once before it gives up.

The Aleph provider deploys a uniquely named VM
(`playwright-le-space-simple-todo-<chapter>-<run_id>-<run_attempt>`) from the
RootFS pinned in the workflow, configures Playwright 1.61.1 through SSH, and
connects through a per-run Bearer-authenticated WSS endpoint. It accepts only
`https://api2.aleph.im` followed by `https://api.aleph.im`; caller-provided api3
or unrelated hosts are removed.

Normal teardown erases the runtime, sends an owner-signed FORGET for the exact
INSTANCE hash, waits for scheduler deallocation, and then checks that api2
reports the INSTANCE as `forgotten`. The guest also powers itself off after 45
minutes. That TTL cannot sign a FORGET after a cancelled GitHub job; the VM's
name prefix is the one `aleph-playwright-janitor.yml` sweeps every six hours.

The workflow requires a funded `ALEPH_PLAYWRIGHT_PRIVATE_KEY` repository secret,
falling back temporarily to `RELAY_BUTTON_E2E_PRIVATE_KEY`. The SSH key and WSS
credential are generated per run; the credential is masked and is not uploaded
with evidence. Do not run this paid live job concurrently with another Aleph VM
provisioning test. Use `provider=local` for free development runs.

## Debugging

Open Playwright UI mode:

```bash
pnpm exec playwright test --ui --project=chromium
```

Run headed with the Playwright Inspector:

```bash
PWDEBUG=1 pnpm exec playwright test --project=chromium --headed
```

Show the last HTML report:

```bash
pnpm exec playwright show-report
```

Screenshots are captured on failure, videos are retained on failure, and a
trace is collected on the first retry.
