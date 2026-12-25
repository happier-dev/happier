# 0.2 data-continuity fixture

`home-and-client.tar.gz` contains synthetic data written by the read-only `../0.2`
checkout on 2026-09-28. The original data-key and legacy-secret Accounts were
produced at `ff95c165f6d4be5efa220d050f03d54e826d1526`; a third
legacy-secret Account was added through the 0.2 server and CLI at
`bfdfd78b5bdc6bc1f8eec704728e898463ccd585` against an isolated copy of
the archive. A 0.2 light server using its SQLite migrations created three E2EE
Accounts; the normal data-key Account has one Machine, three Sessions,
three encrypted messages, and version 1 encrypted Account settings. Its 0.2 CLI
home also has a saved `cloud` profile, a local preference, and the Account-scoped
Machine ID mapping. The second Account
uses the older legacy-secret credential shape and is retained to expose its
separate migration-required path. The third Account has a saved 0.2
`{ token, secret }` credential, one Machine, one Session and one legacy-encrypted
message that the 0.2 CLI decrypted before upgrade.

The archive contains only the isolated server SQLite database and its generated
master secret, plus the synthetic data-key client's `settings.json` and
`servers/cloud/access.key`, and the third Account's
`client-02-legacy/servers/cloud/access.key`. The tokens and keys in this fixture
authenticate only against this generated database. SHA-256 of the archive is
`287001864115c82c8dd3ba6caaf3ba722d23390db31ceaa666b7f9b8403a1d4c`.
The local Home URL is a test transport stand-in
for a Cloud-named profile; this fixture does not represent a hosted Cloud
deployment or verify the desktop UI's keep choice.

Regenerate from the pinned predecessor producer and re-run the continuity test
before replacing the archive; current-version serializers are not fixture
producers. Released 0.2 migration SQL is immutable.

## Released two-client continuity journey

The slow suite creates disposable Accounts and Homes with the published 0.2.28
and 0.2.29 Home and web App. Both releases use the published Linux x64 CLI
0.2.28 in this suite. The real App pairs browser profiles and approves the
computer. The released CLI starts the Session through the paired daemon. The
fake Claude executable provides deterministic replies at the provider boundary.

Run the suite from `packages/tests` with Bun and Chromium available:

```bash
../../apps/stack/bin/hstack-exec -- env \
  HAPPIER_E2E_CONTINUITY_RELEASES_DIR=.project/tmp/continuity-0.2-releases \
  node scripts/run-vitest-with-heartbeat.mjs --config vitest.core.slow.config.ts \
  suites/core-e2e/dataContinuity.02to03.slow.e2e.test.ts
```

The archive directory is relative to the repository root or absolute on the
worker. Archives absent from that directory are downloaded into the isolated
fixture and checked against the pinned SHA-256 values before extraction. Set
`HAPPIER_E2E_CONTINUITY_CURRENT_WEB_DIR` to an existing web export of the same
source revision, or leave it unset to export the current App first.

The Homes know no address of their own and serve the App themselves, as the 0.2
installer, Docker image and instructions set them up. Each start checks that.
SQLite adds one 0.2.29 encrypted case: a Home with a configured address and a
separate App.

Each database runs the same two releases in encrypted and plain modes, about
four minutes per case. Select PostgreSQL or MySQL with the existing disposable
extended DB runner (`--db postgres` or `--db mysql`, `--mode e2e`,
and `--e2e-file suites/core-e2e/dataContinuity.02to03.slow.e2e.test.ts`).
The suite applies the migrations present in the checkout, and both App profiles
keep the same origins through upgrade and restart.

Before a computer starts, the Home must return every old message unchanged. A
resumed Agent copies its own history back into the Session, so a later read
would hide a loss. After that the assertions cover what a person sees: the old
transcript, the draft, a message that was waiting, a new turn on both profiles,
the scheduled turn delivered once and its next date. The schedule has a Session of its
own, and the waiting message is checked before anything else is sent to its Session:
either would start that Session and take the message along. The 0.2.29 cases also check
the sign-in state after the upgrade. In encrypted cases both Apps must replace
their released sign-in on the first open, and the computer must receive a current
sign-in and the Account key before its waiting message is answered. The SQLite
0.2.29 encrypted case also moves one browser's clock to four minutes before its
sign-in ends and expects a new one. On every database the 0.2.29 encrypted case goes
on with its old Session. A new browser signs in with the recovery key of the 0.2
App and reads it. The computer restarts while the Agent keeps running: a
message sent afterwards and one sent just before it is back are both answered.
The computer is switched off with its Agent: a message sent meanwhile is answered
by itself or after Resume, and reaches the Agent before a later one. The Session is
stopped, and the next message comes from a terminal on the paired computer. Each
restart must end the old computer process and bring a new one;
a failure there is reported after the remaining checks. The upgraded daemon starts before either
App opens and keeps running through the App and Home restart. The SQLite 0.2.28
encrypted case and the case with an address also check a separate friend's access through My work, and the
file shown in a tool call opened from the original public link.

The 0.2.29 plain case also carries one Direct Session of its own and one
conversation begun outside Happier and only opened in 0.2. Both must open after
the upgrade, the first must answer a new message, and the Home must still hold no
message of the second. Every case
ends by checking that the upgraded Home refused no Session write of its App.

A red case also leaves `browser-record.txt`: what each upgraded App asked, which
messages it was given and how many it showed. It holds times, statuses, sequence
numbers and id endings, never a sign-in, key or text (`recordBrowser.ts`).
