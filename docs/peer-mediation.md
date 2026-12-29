# Peer mediation

How Happier decides whether bytes between a device and a machine travel directly or through the
server, and who owns each step. This page is the internal counterpart to the operator guide at
`apps/docs/content/docs/self-hosting/local-service-previews.mdx`.

**Status of this page.** The Iroh Home and machine-carrier contracts were refreshed against the
current 0.3 development source on 2026-09-23. The TCP lifecycle, preview HTTP/WebSocket
transport contracts below were refreshed against 0.3 development source on 2026-10-01;
signer derivation and readiness were refreshed on 2026-10-11. Other peer-mediation claims were
checked on 2026-08-23.
Where the `PMS-1 … PMS-9` specification packets
(`.project/plans/runtime-unification-v2/stages/stage-A/`) describe behaviour the code does not
implement, this page documents the code and says so. The packets are the design authority; they are
not evidence that anything runs.

Citations name a **file and a symbol**, not a line number. This corridor is under active change and
line-anchored citations in an earlier revision of this page were stale within hours; a symbol
survives the next refactor and a wrong one is caught by a search that returns nothing.

## Home connectivity over Iroh

In unreleased 0.3 development source, every single-instance API-serving Home defaults to
Iroh, including full servers and ordinary development Homes. The existing
`HAPPIER_HOME_IROH_MODE=disabled` deployment setting or authorized
`home.reachability.iroh.set` owner Action opts out; a deployment-fixed setting remains fixed.
Worker-only processes do not compose an acceptor. This is source availability, not a claim
that a production relay has been deployed or that stable/preview artifacts include this change.

Redis Streams deployments (including the legacy socket-adapter boolean) require
`HAPPIER_HOME_IROH_HOLDER=1` in exactly one serving API process's deployment
environment. Without that declaration, Iroh settles unavailable with
`iroh_multi_instance_unsupported`; ordinary HTTPS remains available. The marker
declares sole ownership rather than proving it, and must not be shared across
API replicas. The default in-memory adapter needs no holder declaration. See the
[deployment guidance](../apps/docs/content/docs/self-hosting/iroh-relay.mdx).

Native clients and daemons may reach those Homes through
`happier/home-tunnel/1`. The Home process owns one persistent Iroh endpoint and a fixed loopback
HTTP/Socket.IO destination. The client-side lifecycle publishes an ephemeral `runtimeOrigin` only
after the ordinary Home identity and authenticated ping probes succeed; the canonical Home URL
continues to own credential scope, auth audience, profile identity, and reachability identity.

`app/iroh/startup.ts#prepareHomeIrohStartup` owns startup composition for both flavors.
The canonical audience may be a stable `*.localhost` or HTTPS URL and need not equal
the bound API address or port. The native acceptor targets only an unadvertised
`127.0.0.1` listener owned by `app/api/irohIngress.ts`, which dispatches the original
HTTP and upgrade events to the same API. Its port never enters a Home descriptor.
The Home prefers the bound API TCP port number for direct IPv4 UDP and uses the same
port for IPv6 when available. If the IPv4 bind fails, it logs the fallback to automatically
assigned UDP ports and tries the usual port again on the next start.
An ingress-less loopback Home must explicitly close anonymous signup before composition.
Personal Home bootstrap already closes and verifies signup after creating its first local
Account; Iroh must not expose the preceding signup window. An existing non-loopback API or
declared non-loopback ingress retains its own signup policy. Carrier failures leave ordinary
HTTP/HTTPS running. After the optional carrier settles, startup commits the Home
descriptor through the existing publisher. Any Redis Streams process can publish
a new HTTPS address when continuity is empty or HTTPS-only. A follower whose
unchanged publication was superseded stays silent. The holder publishes from
current continuity. On full Homes with a shared database, followers serve the
holder's saved Iroh publication when continuity, Home identity, canonical address,
and the configured HTTPS endpoint match. Public features apply the usual
direct-address redaction. Followers keep serving the last valid record while the
holder is stopped. A stale or unreadable copy is omitted. With no saved copy, a
follower can recover its configured HTTPS address and retains the Iroh identity pin.

On its hosting desktop, a completed managed Personal Home can use its canonical
loopback listener even when its shareable Iroh descriptor has no reachable address.
Before sending the Home-scoped token for the readiness probe, the app checks that the
listener reports the saved Home's public `serverIdentityId`. That catches a different
Home on the port; it does not authenticate the listener. Like other loopback endpoints,
this path trusts the local computer: another OS user who binds the port while the Home
is stopped and echoes the public identity would receive the token. The same-computer path leaves the
server-published descriptor available for other devices to use as published.

The existing layout owner (`resolveHomeIrohEndpointKeyPath`, also consumed by
`PersonalHomeRuntimeLayout.irohEndpointKeyPath`) supplies the key for full servers too:
`<resolved dataDir>/runtime/iroh/endpoint.key`. Persist that data directory across restarts.
`HAPPIER_SERVER_LIGHT_DATA_DIR` selects it even for full servers; without an override,
the full-server layout defaults to `~/.happier/self-host/data` (the corresponding
user-profile path on Windows). Distinct Homes need distinct persistent data roots.
Full PostgreSQL/MySQL Homes retain descriptor continuity in the existing `simpleCache`
owner; file-backed and Stack-shared-database consumers retain their existing private file
store. Key loss or EndpointId drift still fails Iroh closed. Multi-replica endpoint
ownership is not established by this single-instance composition: several replicas must
not concurrently serve one endpoint key or publish competing identities.

EndpointIds are addresses distributed through pairing, QR and Account paths. A removed
device can remember the address; transport knowledge is not revocable access. Existing
Happier credential and resource-access revocation remains authoritative, so removing a
device or revoking access does not rotate the Home key. Listing removal alone is not
credential revocation. Explicit Iroh retirement and descriptor recovery remain separate.

Iroh carries ordinary bytes to loopback, so the physical socket address does not identify
the client's IP or EndpointId. The internal listener marks accepted sockets before parsing
peer bytes. `app/net/requestIngress.ts` owns that process-local provenance; headers cannot
assert or remove it. The root HTTP hook labels the source `iroh`, and the existing
`requestOrigin` classifier treats it as public. Forwarding headers are ignored on this
listener, and the canonical mTLS parser rejects forwarded certificate identity from it.
Both mTLS HTTP entry points supply the original socket to that parser. Ordinary public
listener/proxy behavior is unchanged. Live provisioning policy changes use the same
ingress-aware classifier, so startup no longer duplicates these auth-policy decisions.

Authenticated API rate limits retain verified Account keys; IP-only and unauthenticated
requests share the conservative `ip:iroh` bucket. HTTP and socket diagnostics may report
that ingress label, never a claimed peer IP. The startup anonymous-signup guard remains:
provenance cannot make an intentionally enabled unauthenticated signup route safe during
the local owner-bootstrap window. Optional startup exceptions settle Iroh unavailable
without failing HTTP; endpoint-key placement does not resolve a SQLite database layout.
Startup skips log their typed failure reason at the endpoint lifecycle owner. Missing
continuity, missing internal ingress and refused exposure proof report
`continuity_metadata_unavailable`, `api_listen_port_unavailable` and
`exposure_proof_missing`, respectively; an unexpected startup exception reports
`native_error`. The Home reachability projection carries that same reason.
The exposure check runs in `startComposedHomeIrohEndpoint`, which both startup and the owner's
Reach control use, with the settings of that moment.

The public `/v1/features` projection publishes the current Home Iroh descriptor without private
direct-address hints. After Home authentication, `/v1/features/authenticated` returns the exact
descriptor, including trusted direct hints and explicit higher-revision endpoint retirement. CLI
authentication fetches that exact projection before persisting the profile, and the daemon uses the
same authenticated snapshot for refresh. The existing profile owner reconciles newer observations
and rejects an identity mismatch or equal-revision conflict instead of creating a second descriptor
authority. Links the Home writes (invitation, sign-in, password) carry the public shape too; they keep direct
hints only when neither a relay nor a non-loopback HTTPS address reaches the Home, and then without
those of container and virtual machine networks, which no other device reaches. The server
persists one outer `{ revision, contentKey }` continuity fact so an
Iroh-to-HTTPS-only transition cannot regress across restart. If retiring Iroh
from Home settings leaves its key cleanup pending, the eligible holder retries
at startup and keeps the EndpointId pinned until cleanup succeeds. Clearing
that pin advances the descriptor revision even when it already advertises HTTPS
alone.

Before a descriptor is committed, public discovery may legitimately omit it. In 0.3
development, terminal enrollment can still make first contact using its trusted selected
descriptor: the acquired carrier must authenticate its declared EndpointId or reach its exact
declared HTTPS/loopback origin, and the observed Home identity must match. A controller-owned
SSH forward can carry that declared loopback origin; an alternate loopback alias cannot.
An explicit descriptor or identity mismatch remains a refusal. After claim, verification
requires the exact descriptor even if the authenticated features request falls back to public
discovery. Public discovery never establishes exact descriptor authority.
In 0.3 development, the shared credential-request policy follows same-origin
redirects with their credentials and drops credential headers on cross-origin
hops. A cross-origin redirect that would replay a secret-bearing body (including
307/308) is refused before that hop. Enrollment request/status/claim, approval,
currentness and registration consume this owner through their HTTP adapters.
The non-retryable `credential_request_redirect_refused` failure exposes only a
fixed diagnostic and HTTP status; it never includes Location URLs or credentials.
Transport-specific behavior is documented at the
[redirect owner](../packages/release-runtime/src/httpRedirects.ts).
Home adapters and native release metadata HTTP consume this same policy.

Daemon startup also records this authenticated observation for a saved profile with
no descriptor or only advisory authority. The canonical CLI profile owner supplies
the exact binding before target-qualified operations are exposed, independent of
how the credential was provisioned. A public fallback cannot establish that binding;
older URL-only Homes retain standard networking while exact-target operations stay
unavailable.

In 0.3 development, the canonical server publisher
`homeConnectionDescriptorPublication.ts#httpsEndpointFromIngress` publishes an explicit
ingress as a `kind: 'https'` endpoint when it uses HTTPS or private network HTTP.
`HomeApplicationOriginV1Schema` owns the explicit address policy and uses the shared
`isLoopbackHostname` classification. The policy rejects public HTTP and URLs with
credentials, queries, or fragments. Canonical identity alone never supplies an ingress
endpoint. Loopback HTTP is a same-computer route. CLI first contact uses the person's
selected address. The App confirms a private HTTP address supplied only by a link or QR
code before using it for credentials. Public projection never supplies exact descriptor
authority or downgrades a saved HTTPS Home to HTTP.

Transport selection defaults to automatic. The 0.3 client-local Standard-only setting in the UI,
or `HAPPIER_HOME_CARRIER_POLICY=standard_only` in the CLI/daemon process environment, prevents
new Home and finite Machine Iroh acquisitions; descriptor-declared HTTPS remains usable, as do
independently eligible current Standard Machine RPC routes. The mandatory `machine/1` prepared
finite-transfer path remains Iroh-only on native desktop hosts. Browser finite Machine transfers instead
use the current Home RPC baseline in this mode; they do not probe an older daemon or switch to
`legacy_machine_rpc`. An Iroh-only Home or Machine with no Standard route
is likewise unavailable. The setting does not change the Home server's published descriptor and
does not cancel a finite transfer already in progress. On the UI, focused Home recovery reselects
and releases its prior Iroh Home carrier. The managed daemon service installer persists an explicit
mode on macOS, Linux, and Windows, and same-owner updates and repair retain it. This
application-carrier decision is distinct from
`HAPPIER_IROH_RELAY_POLICY=disabled`, which still permits direct Iroh contact. Direct-versus-relay
path facts remain native diagnostics and do
not rebuild Home HTTP/Socket.IO clients or appear in routine connection labels. Standard HTTPS
remains available where independently trusted; positively classified identity, authentication,
descriptor-integrity, and stale-target failures remain fail-closed.

In 0.3 development, Iroh is additive. Daemon startup makes one Iroh acquisition and
readiness attempt, then uses the declared application origin on a non-security
failure, including a probe timeout or unavailable health/features endpoint. With no
declared origin, a Home reached through the tunnel but not yet ready keeps the startup
readiness supervisor instead of exiting the daemon. A browser
prefers a declared application origin after the existing readiness and Home identity
probes succeed; if that origin is unavailable, it can still acquire the Iroh carrier.
The daemon records a bounded reason (`transport_closed_unknown` for a generic or
unknown closure) and continues through the declared carrier's identity and
authentication checks. Positive identity/authentication failures still refuse bootstrap.
Direct-only native endpoints remain eligible; missing relays alone do not disable Iroh.
Recovery of a proven carrier may likewise use its declared application origin after a
non-security Iroh failure, with the same Home identity verification. Every declared
origin proves the descriptor's Home from public `/v1/features` before any credential is
sent to it: the daemon and CLI enrollment owner on each HTTPS outcome, and the UI on each
HTTPS outcome from a descriptor that declares Iroh. HTTPS trust is WebPKI plus the
descriptor, so this stops misdelivery to a different Home on that hostname, not an
attacker who holds its certificate. A Home without Iroh that the UI reaches over plain
`http://` and that was saved with its `serverIdentityId` gets the same public
`/v1/features` comparison first (`resolveHomeCarrierDescriptor`); a different Home, or an
answer that is not a Happier Home, is refused as `home-identity-mismatch` with no
credential sent, and a Home that does not answer settles as unreachable. The identity is
public, so this catches a different Home, not an impostor. HTTPS Homes without Iroh and
Homes saved without an identity keep their address unchanged. A failure without
an eligible origin settles as typed unavailable. The finite enrollment helper supplies
the Home's declared relay URLs when creating its Account endpoint, so native direct-only
configuration does not accidentally discard those relay hints. Acquisition failures
carry only a closed attempted-carrier/reason diagnostic through guest CLI, controller
and Action presentation; native prose, URLs and identities are excluded.

The native carrier is active in the current 0.3 development source for Home and Machine traffic.
Its shared native runtime starts on the first endpoint operation, rather than addon loading or
availability inspection. The multi-thread Tokio scheduler keeps incoming acceptors and tunnels
running between host calls. Its async worker pool uses the available CPU count capped at 32,
based on direct/relay addon throughput and sustained-transfer measurements; Tokio's separate
blocking pool retains its normal lifecycle. Node/Bun, Tauri and mobile bindings consume this same
native owner. Daemon startup prepares a live endpoint for Home and incoming Machine traffic;
zero active Sessions therefore does not imply that Iroh is unused. Existing processes need a
reload with the rebuilt native library to consume the worker cap.

Its single applied policy is `automatic` or `disabled`: `automatic` uses only the explicitly
configured relay set while allowing Iroh to select direct or relayed reachability, and `disabled`
contacts no relay. The dialer always authenticates the remote peer as the exact EndpointId selected
from the descriptor. Relay URLs and direct-address hints only help reach that endpoint; neither can
stand in for its authenticated identity. Diagnostics may describe a proven native path as `Direct`
or `Secure relay`, while an unproven path stays `unknown`.

In unreleased 0.3, native peers negotiate the hybrid TLS 1.3 group
`X25519MLKEM768` through rustls with AWS-LC, over direct and relayed paths.
Each native dial includes a hybrid share in its first ClientHello. An
incompatible ALPN fails before tunnel admission. With noq 1.2.0, a refusal
for a fragmented ClientHello can appear to the dialer as a handshake timeout.
The acceptor logs the refusal when it sees the TLS alert.
[noq issue #892](https://github.com/n0-computer/noq/issues/892)

In 0.3 development source, a native Machine tunnel start that times out or has no
known peer address carries `nativeErrorReason: relay_disabled` when the initiating
endpoint's relay policy is disabled. The Session broker issue and finite-copy
failure retain the original native error code alongside this reason.

In current 0.3 development source, native Machine loopback tunnels retain their
listener when the authenticated connection closes. A subsequent authorized local
connection obtains its fresh witness, where required, then re-dials the same
EndpointId if needed. Concurrent local requests share that replacement; no
background dial or application keep-alive extends the target's ten-second
pre-application custody window. Tunnel creation still authenticates the remote
identity before publishing the port. Failed replacement dials close that local
connection and report `transport-unavailable` through native tunnel status;
in-flight application streams are never replayed. The same owner serves broker
HTTP and private control, raw finite transfers, workspace sync and TCP tunnels;
workspace sync retains its one-local-stream rule. Existing processes must load
the rebuilt native library to consume this correction.

Browser Iroh carries **Home HTTP, Socket.IO, and finite Machine transfers in the current development
source**. Finite transfers prefer `happier/machine/1` with the canonical signed route grant;
the production direct-import/direct-export path passed in loaded Chromium
against the stock local relay and real Machine acceptor on 2026-09-03. That current-source result is
not stable/preview availability, multi-browser evidence, target certification, or Lane 09
certification. Browser Mutagen/workspace sync remains excluded. A browser cannot bind the native
loopback listener, so its carrier is *semantic* rather than URL-addressed: no
`runtimeOrigin` exists or is invented for it, and the canonical Home URL keeps describing identity,
auth audience, reachability scope, and logging. The resolved transport therefore names either a
runtime origin (independent HTTPS, or the loopback origin a native lease binds) or a Home carrier
that moves the bytes itself — never both.

In unreleased 0.3 development source, finite workspace Action drivers share
`packages/sync-client/src/machines/finiteTransferHandshake.ts` for the existing
authenticated Account/client grant, ephemeral proof and exact target recheck.
The headless CLI uses the native ephemeral endpoint contract; it does not reuse
the daemon's persistent Machine endpoint identity. Both still use the prepared
`happier/machine/1` carrier and its existing transfer capabilities when Iroh is selected. Preparation
or export resource release is not proof of successful destination completion.

When the client-local policy permits Iroh, selection is automatic and narrow. The browser carrier is chosen only on a plain browser host
(never Tauri or Electron, which run the same bundle but keep the native direct-or-relay carrier),
and only when the canonical Home descriptor names an exact EndpointId plus at least one explicitly
configured relay and a Home-scoped credential exists. The canonical owners are unchanged:
`apps/ui/sources/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport.ts` and the
focused-Home switch in `connectionManager.ts` resolve the carrier;
`apps/ui/sources/sync/http/client.ts` keeps auth, compatibility, credential invalidation, generation
checks, timeouts, reachability, and error classification, handing the carrier only a composed
request; Engine.IO/Socket.IO keeps lifecycle, authentication, reconnect, and event de-duplication and
merely receives a different underlying socket. An absolute cross-origin URL never uses the carrier,
so a Home bearer cannot leave its Home. The wasm/worker path is loaded lazily behind one dynamic
import, so HTTPS-only public use does not pay for it, and an architecture guard pins the exact
approved consumers.

The browser HTTP parser uses the worker's existing per-operation byte budget
for stream reads and the single request-head write. That operation boundary is
not an aggregate response-header, line or trailer quota: a valid response head
may span several reads. Framing errors still fail explicitly; unsupported
64 KiB/1 MiB aggregate response quotas are not imposed. Retained response data
and parsed `Headers` remain subject to the browser's actual allocation limits.

Browser Iroh is relay-only: its UI says `Secure relay`, never `Direct`, and an unproven path stays
`unknown`. It introduces no gateway, no fake loopback origin, no JavaScript relay, no second
HTTP/Socket.IO owner, and no browser Mutagen / workspace-sync engine. Independently trusted HTTPS
ingress remains eligible before the fail-closed identity/auth boundary; after a carrier is selected
and its EndpointId proven, failure never retargets the request.

The shared managed relay is the pinned stock `iroh-relay` with forwarding and QAD enabled. It
authenticates Iroh EndpointIds and forwards opaque encrypted transport; Home authentication and V2
Machine grants remain the application authority at the endpoints. Happier does not add a shared
relay endpoint registry. A private callback is available only to a custom composition that already
owns one complete allowlist for every endpoint class it intends to carry.

The stock local relay used by the Chromium development proof remains a test fixture:
`test_relay.rs#LocalTestRelay` is compiled only with `test-relay-fixture`. Separately, current
unreleased 0.3 `hstack start` and `hstack dev` ensure one persistent native relay per server host.
`apps/stack/scripts/utils/server/infra/iroh/runtime.mjs` owns that host process, reusing the
`deploy/iroh-relay` version pin and forwarding-plus-QAD configuration. Stack stop and restart leave it
running. `HAPPIER_STACK_IROH_RELAY=0` opts only that stack out of the relay;
it never stops the host process or removes its Serve/Funnel mapping. An explicit
`hstack tools iroh-relay stop` stops the host relay and removes only its matching HTTPS
route. Home/UI HTTPS 443 and database mappings remain owned by their existing paths.
On the server host, `hstack tools iroh-relay status --json` also re-ensures a
previously started managed relay after an unexpected exit, making one attempt through
that same locked lifecycle owner. Failed preparation and status recovery expose
`failure: { phase, code }` from that owner, retaining the lifecycle stage and a
closed relay/system code or JavaScript error class without exception messages or
captured tool output. Unknown failures retain the outer `relay_start_failed` reason.
Tailscale operator refusal is classified once by the shared Tailscale command owner as
`tailscale_operator_authorization_refused`, with `retryable: false` and static local
remediation. Relay diagnostics retain that cause without native stderr, and optional
relay failure leaves ordinary Home readiness available. Published Machine transfer
listeners carry only the optional closed `{ code, retryable: false }` diagnostic;
the client cause presenter supplies localized recovery copy. See the
[Serve troubleshooting note](../apps/stack/docs/remote-access.md#serve-change-refused).
An explicit host stop is
respected; a failed recovery returns a typed degraded reason. This adds no background
supervisor or timer. Stack info and doctor continue to observe current readiness.

The native relay runs stock `iroh-relay` 1.1.0 with `--dev`: forwarding uses a loopback HTTP
listener behind Tailscale Serve HTTPS on a host-selected port, while QAD uses a real Tailscale
certificate and tailnet UDP 7842. Serve does not tunnel UDP; the host firewall and tailnet policy must admit
that UDP listener. The exact-pin binary comes from `HAPPIER_STACK_IROH_RELAY_BIN`, the host's
tool cache or PATH, otherwise a locked, server-enabled Cargo installation outside repository
dependency inputs. Cargo discovery shares the Stack Rust toolchain resolver, including
`CARGO_HOME` and the operating user's rustup installation when a non-login worker's PATH omits it.
Placed preparation installs on the server target with its Stack home; it never forwards the
controller's binary path. A verified ready relay projects its HTTPS URL and policy `automatic` into
stack-managed Home, Machine daemon and UI processes, including placed runtimes and later CLI
wrappers/service installation. Disabled or degraded managed relay preparation clears the URL
and sets relay policy `disabled`, leaving standard Home HTTPS available. Explicit external
relay configuration retains its own values. `info.runtime.irohRelay` and `doctor.irohRelay`
report this optional host dependency; they do not prove an end-to-end carrier journey.

At ensure, the relay reads the host's current Serve JSON inventory, reuses its own existing
listener or retained port, and otherwise allocates from 8443 while skipping occupied listeners.
The selected port remains in the existing per-host runtime state across explicit stops and
restarts and travels in the advertised relay URL. Foreign routes are never reassigned.

This development relay is not a production deployment. For temporary Lume/cloud enrollment
replays, explicitly set `HAPPIER_STACK_IROH_RELAY_FUNNEL=1` on the requesting stack. The same
host relay owner selects a free Funnel-capable HTTPS port from the node's advertised
`funnel-ports` capability (or Tailscale's documented 443/8443/10000), preserving foreign
listeners and refusing to expose a port carrying other routes. Funnel makes the relay's
HTTP endpoints and forwarding service public; it does not expose Home/UI routes or tailnet
UDP QAD. The public URL is also reachable from the tailnet and is projected through the
existing `HAPPIER_IROH_RELAY_URLS` path. `irohRelay.exposure` comes from the observed
Tailscale Serve JSON `AllowFunnel` map. A refused or ineffective enable reports
`degraded` with reason `funnel_unavailable` and retains the working tailnet relay URL;
retry ensure after resolving the Tailscale refusal.
The host relay records the explicit request as `relayFunnel` in its own
`iroh-relay/stack.runtime.json`, alongside its retained HTTPS port. This is one host-level
decision: other stacks inherit the same exposure and advertised URL. An ensure with the
variable absent, empty, or unrecognized preserves it; removing the variable does not turn
Funnel off. Process recovery also preserves it. The observed `irohRelay.exposure` remains
separate from this requested state, so a refused enable can be retried without losing the request.

On: set `HAPPIER_STACK_IROH_RELAY_FUNNEL=1` on the requesting stack before its next ensure.
Off: set `HAPPIER_STACK_IROH_RELAY_FUNNEL=0` on that same stack and ensure again. The owner
disables its public mapping and restores tailnet-only forwarding on the retained port.
Another stack's `0` does not clear the enabling stack's request. For an explicit host-level
override, run `hstack tools iroh-relay stop` on the server host with the same Stack home;
this removes the owned mapping, stops the relay, and clears the request. A later ordinary
ensure starts it tailnet-only. A stack that still explicitly supplies `1` can enable it again.
Older public host records preserve their request; an explicit `1` records the enabling
stack identity before that stack can clear it with `0`.
The separate `HAPPIER_STACK_IROH_RELAY=0`, policy `disabled`, and sandbox
opt-outs only disable relay use in the requesting stack. They leave the shared host
process, exposure decision, and mapping untouched, including for placed servers.
A restart inherits the existing host relay rather than retiring it. The host tools
stop command owns explicit process teardown; Funnel opt-out remains owned by the
stack that enabled public exposure.
Ordinary stack stop leaves the shared host relay running. Outside-tailnet enrollment
reachability remains a live replay/release check. File-based Tailscale
certificates expire after 90 days and require owner renewal, followed by an explicit relay
stop and activation at the owner's next stack start; there is no renewal timer. See the
[stack remote-access guide](../apps/stack/docs/remote-access.md#development-iroh-relay).
Outside stack-managed composition, `packages/iroh-native/src/relayConfig.ts#readIrohRelayConfigFromEnv`
still supplies an empty relay set when neither relay variable is configured. Derived grant
signing does not supply a relay or make an unavailable native endpoint active.

Finite Machine selection and Home selection have different descriptor inputs. The browser Home
carrier above requires the Home's Iroh descriptor; browser finite transfers instead require the
target Machine's current `irohMachineEndpoint` with a non-empty relay set for the Iroh fast path.
`resolveMachineCarrierPreselection.ts#resolveMachineCarrierPreselection` also requires an
application-carrier policy that permits Iroh, enabled transfer/direct-peer/peer-mediation bits and the Machine's
declared finite-transfer application. A Home descriptor is not an additional Machine-transfer
predicate when Home control requests use an independently reachable Standard route.

Under IR-105 (2026-10-13), a browser with current declared finite-transfer support
and the enabled transfer feature selects the Home's server-mediated encrypted
RPC phases when Iroh is unusable (including absent endpoint or relay hints).
In 0.3 development, iOS and Android clients select those existing Home RPC phases
from their platform identity before any direct Machine carrier acquisition, including
recording previews. Phones have no direct Machine carrier; native desktop clients
retain their Iroh carrier selection.
`machineCarrierHttpLease.ts#resolveMachineCarrierRoute` captures that decision
before preparation for every finite Machine family. It first demands the target
through Sync's Machine inventory owner, which opens a cold or pending row before
the route reads its finite-transfer declaration. An inventory still opening is
not an undeclared daemon; settled rows do not trigger another inventory read.
Its Home requester sends
only the canonical init/chunk/finalize/abort phases to the existing daemon
prepared-transfer handler in-process, retaining the same capability, encrypted
chunk schemas, import state and filesystem destination settlement. The Home
verifies the operation root, exact installed target and signed phase body;
an undeclared daemon remains unavailable. This creates neither a second byte
store nor a raw filesystem RPC bypass. Like the HH Machine-RPC policy, it may
fall back after a failed Iroh acquisition only when custody cleanup succeeds
and no transfer HTTP phase was sent. It consumes the shared request-disposition
classification; cancellation and Account retirement remain refused. An HTTP
request failure never switches carriers or replays an unknown-delivery phase.
Disabling the optional direct listener leaves this Home prepared-transfer owner
available, but does not admit finite Iroh traffic through an endpoint used by
other Machine applications.

In 0.3 development, remote Session handoff uses the existing
`happier/machine/1` finite-transfer carrier for the Agent bundle and the
managed-directory seed. The receiving daemon creates an ephemeral proof key
and sends its public key with its installation signature to Home. Home uses
the same bounded carrier-grant minter as Workspace Sync seed, then asks the
source to prepare the retained export for that grant. The source checks the
admitted Session, handoff, requester, Machines and installations. The
prepared HTTP listener accepts the export token only on a stream verified
for that grant. The proof private key stays on the receiver.

When the receiving daemon cannot acquire the finite Iroh carrier, both
same-Account and cross-Account handoffs return `transport_unavailable`.
Browser finite transfers keep the Home RPC phases described above.

In current 0.3 development source, import finalization carries a closed domain
or filesystem `errorCode` from the transfer lifecycle through the HTTP response
to the requester. Exception messages and filesystem paths are replaced with
fixed failure text; unknown exception codes become `TRANSFER_FINALIZE_FAILED`.
The browser reads bounded failure JSON on HTTP 400/404/409 as an authoritative
precommit refusal. The separate retained-session recovery response still owns
uncertain destination recovery. The headless prepared-file client preserves a
confirmed refusal's code, including `EEXIST`/`EISDIR`, even when retained staging
keeps its custody status `unknown`; retained custody does not make the received
cause `indeterminate`. It leaves retained recovery staging with the receiver.
An untyped or malformed older failure keeps the
existing generic failure classification; a status acknowledgement alone does
not establish that the file committed.

Bounded viewer reads are a separate operation in current unreleased 0.3 source.
`fileReadWrite.ts#workspaceReadFile` invokes `daemon.filesystem.readFile` through the existing
filesystem Action admission and guarded Machine RPC, validates the response and enforces the
caller's inline byte ceiling. `refreshWorkspaceFileDetails.ts#refreshWorkspaceFileDetails`
consumes that owner. This read needs neither a finite-transfer lease nor an Iroh relay; workspace
Search likewise reads through its own authorized Machine RPC. Browser downloads and other prepared
finite operations use the selection contract above. A served UI built before the
bounded-read change can therefore still show the transfer refusal until its UI export is rebuilt
and loaded.

The same read Action accepts a byte `length` with an optional `offset` (default zero),
including slices of files above the daemon's whole-file read ceiling. The existing
daemon inline-read ceiling bounds each requested length. Ranged replies report
the total `sizeBytes` and `eof`; a read beyond EOF returns the available bytes,
including an empty result. An offset without a length is invalid. The predecessor
`readFile` RPC alias delegates to this same owner. Current 0.3 UI and daemon ship
together; ranged requests add no older-daemon negotiation path.
The read fails if the open file's size changes while its slice is being read;
clients validate the returned slice length and EOF against its total size.

Endpoint identity continuity follows the authority that depends on it. A Home endpoint is durable
first-contact descriptor authority, so lost or changed Home key material fails closed through the
canonical descriptor continuity record and requires an explicit descriptor recovery/update. A
Machine may replace wholly absent key material only by publishing its new EndpointId through its
existing authenticated Machine connection; fresh grants bind that current publication and old
grants do not migrate. A native Account client likewise receives no authority from a previous
EndpointId: every new finite-transfer grant binds its current identity. Browser identity remains
ephemeral per live SharedWorker. Corrupt, unreadable, or partially retained native key material
fails explicitly rather than being overwritten. These role-specific rules avoid a second endpoint
registry or universal pairing ledger.

Finite CLI authentication helpers borrow a Home tunnel lease from the daemon's
existing process publication only when its descriptor exactly matches. Releasing
that lease never shuts down the daemon endpoint or replaces its HTTP/Socket.IO
publication. A helper outside that matching process publication creates a fresh,
keyless Account-client endpoint through the same native session owner; it does
not reuse the Machine's persisted key across processes.

In the current 0.3 development source, the authenticated Machine capability projection carries
the current Machine EndpointId and optional bounded relay URLs and direct-address hints under
`irohMachineEndpoint`. Its server-assigned projection revision establishes currentness; the hints
only help a client reach the authenticated EndpointId. The daemon publishes these facts from its
Iroh runtime state, while a restricted Session Runner publishes them from its own native endpoint
in the same complete capability projection as its Session services. A Runner has no daemon state
for browser clients to inspect, so its relay hints must travel with that Machine projection.
Workspace openers read this same current capability authority both before grant
minting and before dialing, not the diagnostic daemon-state endpoint. A withdrawn
or replaced target is refused; current hints may be refreshed without changing
the EndpointId already bound into the signed grant.

Workspace Sync's native Mutagen stream uses a V2 `iroh_peer` grant with the
`workspace_sync` operation binding and the existing single-operation
`machine_rpc` scope. Its sole `workspace.sync` method label identifies that
carrier; it is not a dispatchable Machine RPC. In 0.3 development,
`mintDirectRouteGrantV1.ts#validateDirectRouteGrantV2MintInput` admits only that
exact carrier scope (Machine initiator, no Session binding, and the matching
`workspace.sync` high-risk single-use method). Ordinary RPC grants retain the canonical RPC
classification checks. The signed scope id must match the handshake operation
id. For this native carrier, Home binds the authenticated requester and each
Machine's current endpoint without repeating the admitted job's Machine-role
decision. The receiver consumes that signed requester identity and opens only
the prepared job matching its Account, operation, source, and target; a grant
alone does not authorize workspace access. Ordinary RPC carriers retain their
custodian requirement. CLI grant refusals retain the existing
`peer_unavailable` error with the server's structured `reasonCode`; raw HTTP
responses and credential-bearing request configuration are not projected.

In 0.3 development, the native Home and Machine carriers retain the pinned
Iroh transport's keepalives and 30-second connection idle timeout. Keepalives
preserve healthy connections without application traffic; a peer that disappears
without sending a QUIC close is detected by the transport. Workspace Sync then
uses its existing carrier-close and engine-reconnection path. This is transport
liveness, not a deadline on a Script, Move, copy, or otherwise healthy idle stream.
Existing native consumers require an addon rebuild and process restart to load
the correction.

### Workspace inspection and reviewed resolution

The 0.3 development Workspace Sync extension uses the existing authenticated Machine RPC
composition to reach the relationship's actual controller, including a request originating on
a linked spoke. The controller derives the linked set from current Account settings; each
target resolves its own WorkspaceRef and retained root authority. A reachable Machine, a cached
endpoint label, or membership in the set does not itself authorize another root read or write.

Inspection returns current entry observations and separately requested bounded previews.
Reviewed resolution captures exact approved content into file-backed, operation-owned material
and uses the existing finite peer transfer to stage it. The target still checks the executing
Action receipt and the explicit destination expectation before applying it. This adds no
preview-sized file-transfer limit, browser synchronization engine, new carrier, or server-side
conflict-content store. Private stage/apply/release operations retain their explicit classifications
in `packages/protocol/src/machines/peer/mediation/rpc/routePolicyV1.ts`; transport reachability is
not a replacement for approval or root authority.

Before starting or resuming the engine, the existing controller settles confined
entry-replacement recovery through `workspaceSyncTargetAuthority.ts`. Initial
relationship preparation keeps its durable graph disabled until commit. Settings
reconciliation retains the live definition admitted by successful
transient engine preparation; an unchanged disabled row remains restart intent,
not a request to revoke that live transaction's fences. A cold controller without
the live preparation marker still treats the disabled row as paused. Recovery
may consume that disabled definition only with the current controller's exact
retained member fence or the target's exact retained transient bootstrap and root
identity. A remote controller proves its local member custody before routing; the
receiver independently proves the selected target's custody. Even an empty
recovery journal does not waive that proof. A paused row without custody, a changed
definition or a replaced root cannot acquire recovery authority from its path.
This development-source rule neither enables the relationship nor changes
committed-READY cleanup into rollback.

A controller recovery refusal holds the link paused across unchanged Project
snapshots and native status reads. A changed runtime definition or explicit
disable/re-enable permits a new recovery attempt; timestamp-only refreshes do
not. Explicit recovery commands retain their existing admission and custody
checks. The hold uses the controller's existing definition and status, without
an automatic retry timer or additional registry.

## 1. The model

Every mediated session is a **flow kind** (what the bytes mean) crossed with a **route kind** (how
they physically travel).

| Axis | Members | Declared at |
| --- | --- | --- |
| Flow kind | `bounded_transfer`, `tcp_tunnel`, `live_stream`, `machine_rpc`, `voice_media` | `packages/protocol/src/machines/peer/mediation/**` |
| Route kind | `loopback_direct`, `lan_direct`, `tailscale_serve_direct`, `server_relay`, `iroh_peer` | same |

In unreleased 0.3, direct Machine RPC authenticates each request's signed grant,
ephemeral proof, endpoint binding and listed method scope. Home admits ordinary
RPC grants only for the Machine custodian and signs the verified
`callerAuthority`; a shared-Machine requester stays on the server route.
The UI reuses an admitted grant and proof until its signed expiry or socket
disconnect, segregated by Home, credential, Account, Machine, method and endpoint.
Concurrent requests share the same mint. The ephemeral signing key is disposed
after producing the proof; no renewal timer runs. A new mint enters current
admission again. `maxCalls` is removed from the closed scope schema;
`maxIdleMs` remains in the wire shape without an idle limiter.

The five moving parts and their canonical owners:

| Part | Owner |
| --- | --- |
| Route decision (pure fold of feature bits, account preferences, daemon policy, grant state → a route or a typed refusal) | `packages/peer-mediation/src/route/**`, `.../flows/**` |
| Route grants (Ed25519, bound to account + machine + flow + route + destination + expiry) | `packages/protocol/src/machines/peer/mediation/**`; minted at `apps/server/sources/app/machines/peer/mediation/**` |
| `iroh_peer` machine/1 grant binding | `IrohPeerInitiatorV2Schema`, `IrohPeerTargetV2Schema`, and `SignedDirectRouteGrantV2Schema` in `packages/protocol/src/machines/peer/mediation/directRouteGrantV2.ts`; minted by `mintDirectRouteGrantV2` and verified by `verifyDirectRouteGrantV2`. Finite-transfer grants bind an authenticated Account/client or Machine initiator EndpointId to one target Machine + EndpointId and the `finite_transfer` carrier purpose for a bounded lifetime; the prepared-transfer capability remains the exact operation and byte authority. Workspace-sync grants retain the signed operation identity consumed by rooted workspace ingress. The authenticated Iroh transport EndpointId and ephemeral proof are checked before fixed-target ingress. A V1 grant cannot authorize `happier/machine/1` |
| Direct transport (daemon loopback HTTP server, signed grant + ephemeral caller proof) | `apps/cli/src/daemon/peer/mediation/**`; `verifyDirectRouteGrant.ts` is the shared verification owner |
| Relay transport (framed envelopes over the existing Socket.IO connection) | `apps/server/sources/app/api/socket/peer/mediation/**` |
| Observability (retained flow aggregates and sequenced event details, with metadata redaction) | **One** engine: `createPeerMediationObservabilityFlowStore` in `packages/protocol/src/machines/peer/mediation/observability/`. The daemon and server modules named `observability/store.ts` only adapt their own call signature to it (DEC-8) — they are not second owners. Aggregates use the shared `flowSnapshotFold`, preserve original start/counters/terminal state when details are evicted, and expire when the flow leaves the existing retained-event scope. The UI keeps its own read-side store for subscriptions and selectors. |

Development 0.3 direct admission uses current V2 ephemeral proofs for machine RPC,
live-stream start and TCP/Voice tunnel opens. The old account-signed V1 direct
routes and loopback probe are not registered. The listener publishes its base URL;
current clients select their operation's route without probing an older daemon.
The UI machine-RPC preflight rejects a loopback advertisement whose `expiresAt`
has passed before requesting a grant. Fresh Machine presence and a new grant do
not by themselves renew that advertisement; the existing per-method server fallback applies.
In current 0.3 development source, `productionRoute.ts#resolveProductionMachineRpcDirectRoute`
also requires an already observed desktop daemon status matching the target Machine,
Account and Home before considering loopback RPC. A browser or native client without
that same-host proof uses the Home baseline with `loopback_locality_unproven`, without
probing the advertised port or minting a direct grant. A loopback URL alone proves no locality.
The daemon's existing 20-second Machine heartbeat also republishes the live
listener's advertisement. `startPeerMediationLoopback` renews its expiry at half
the existing lifetime (the maximum enabled flow's grant-policy TTL), preserving
the bound URL and fingerprint. `bootstrapMachineSyncRuntime` uses that same live
owner for heartbeat and reconnect publication, withdraws the loopback advert at
stop, and never renews a closed listener. A crash or disconnected publication
path leaves the last advert to expire; renewal does not extend signed grants.
The same preflight owns passive Voice direct-route readiness.
Readers still accept both secret and data-key credentials created by 0.2, but
those stored-data formats do not select a transport-proof version or require an
Account signing seed at daemon startup. Current native-machine handshakes,
server-relay envelopes and tunnel response/frame formats retain their own
purpose-specific versions; they are not old-component negotiation adapters.

In 0.3 development source, daemon verifiers for direct and Provider-broker
route grants accept an issue timestamp up to 30 seconds ahead of their local
clock, using Protocol's signed Account Directory assertion skew budget.
Grant expiry and signing-root expiry are still enforced at their existing
boundaries.

In 0.3 development, Home checks its current Machine drive reach before issuing
peer grants to Machine callers. Direct grants and TCP, voice, and Live Stream
relays must stay within the caller's [Home drive reach](actions.md#session-spawn-model-choices-03-development-source)
for every Machine in the grant. A reach refusal returns `machine_reach_denied` before signing. Existing grant
checks still apply, including current resource access and endpoint proofs.

### 1.1 Machine-RPC route policy, and the restricted Runner's authority

The `machine_rpc` flow has one extra classifier, because "may this method leave the server
path at all" is a per-method decision rather than a per-flow one.
`packages/protocol/src/machines/peer/mediation/rpc/routePolicyV1.ts` is that owner. Each
deployed method carries one row naming its **route class**:

| Route class | Meaning |
| --- | --- |
| `server_required` | Must travel the server path. The row also carries a `serverRequiredReason` — durable or transcript writes, pending-queue and sequence assignment, reconnect catch-up, cross-device fanout, auth, sharing, billing, automation, account change, destructive or recovery mutations, or simply `unclassified`. |
| `direct_ephemeral` | May go direct under the signed method scope until its expiry; methods explicitly listed in `highRiskSingleUseMethods` reserve the grant once before dispatch. |

`resolveMachineRpcRoutePolicy` **fails closed for an unknown method**: a method with no
deployed row resolves to `server_required` with reason `unclassified`, so adding an RPC method
without classifying it denies direct routing rather than inheriting a neighbour's answer.
`isMachineRpcDirectRoutePolicy` is the one predicate callers use, and the relay fallback for
`daemon_voice_audio` is declared on the row rather than negotiated per call.

In unreleased 0.3, direct RPC has no command-receipt hashes, per-request replay-key
cache, per-grant concurrency/idle limiter or latched verification quarantine.
Every request still verifies its signed grant, ephemeral proof, Account, Machine,
endpoint and method scope; invalid or expired proofs do not prevent a later valid
request. Ordinary RPC calls do not enter the single-use ledger. The existing
atomic grant reservation remains the one-use owner only when the requested
method is listed in `highRiskSingleUseMethods`; handler failure still consumes
that admission. Native Workspace Sync keeps its exact single-operation carrier
scope and prepared-target owner, and finite transfers keep their distinct bounded
scopes. The requester currently mints one listed ordinary method per cached grant;
the receiver accepts repeated calls to every method that Home validated and listed
at mint. Matching development Protocol, UI, server and daemon readers reload
together for this direct cut.

In 0.3 development, contribution-registry projection describes use the authenticated
Home route. These reads admit Session creation and plugin surfaces on every client;
a Machine's loopback advertisement does not prove that the requesting device can
reach it. The daemon remains the projection authority.

In 0.3 development, Machine RPC fallback preserves the outcome of the whole invocation.
Route preparation failures and bound direct refusals before handler execution may use the
authenticated relay. Once direct HTTP is issued for a mutation, a lost, unreadable or
mismatched response is `outcomeUnknown` and does not replay the payload through the relay.
For read-only RPCs classified by `actionSpecs.ts#isReadOnlyMachineRpcMethod`, a wrong
content type, invalid envelope or mismatched request/method instead uses the existing
Home baseline with a typed local fallback reason. Cancellation and captured Account
retirement still prevent that fallback. The daemon's
`handler_unavailable` response is also ambiguous because it can follow a handler exception.
A later unsent attempt cannot erase an
earlier unresolved dispatch; a proven pre-effect refusal, including relay method unavailability,
retains its no-effect meaning.

After proving same-host eligibility, the 0.3 development client checks the
advertised endpoint through its existing harmless `OPTIONS` ingress, using the
caller's remaining setup deadline and cancellation signal. A failed connection at
this stage falls back through the normal per-method relay policy without sending
the RPC. This is a connectivity check, not an older-daemon or proof-version probe.
Browser network errors after a POST remain ambiguous even when no response arrived.
The existing Home/Account/Machine reachability observation owner also retains the
direct-route outcome, separately from overall Machine reachability. A successful
relay call does not retry that failed direct route; an authenticated Machine or
Account socket reconnect clears it through the existing recovery owner.

The same module carries the restricted Runner's authority map, and it augments the route
policy rather than replacing it. `resolveEphemeralRunnerMachineRpcAuthority` answers which
Session capability a reusable Machine service installed in a restricted Runner needs —
`readTranscript` for reads (filesystem listing, stat, downloads, terminal stream reads, local
service inventory), `submitAgentInput` for writes (file mutation, uploads, terminal input and
lifecycle, preview open/revoke), `manageAccess` for public-preview create and revoke,
`stopSession`, and `followSourceKeyPreparation`. Two rules follow from the map's shape and are
worth stating plainly: a method **absent** from the map acquires no Runner authority at all,
and a method present in it does **not** thereby become direct — its route class still decides
that. Both the daemon ingress (`apps/cli/src/ephemeralRunner/**`) and the server socket
admission (`apps/server/sources/app/api/socket/**`) consult this single map.

The Runner's own principal is a Session-scoped credential, not a sharing relationship: it
projects as a capped `edit` recipient with no sources, and the server revalidates the
persisted activation, Session, Machine and AccessKey binding on every sensitive operation
through `verifyCurrentMaterializedRunnerPrincipalInTx`, so teardown, Machine replacement, or
AccessKey revocation takes effect without waiting for a reconnect. See
[session-collaboration.md](session-collaboration.md) for the access half.

A Runner admits input for its own Session over its Machine socket, as the daemon does. The Home
accepts it only as an Action it signed for that Session and Machine; unsigned input and every
other Session are refused. In an encrypted Session the Runner seals the message with the Session
key it received at start, never with its Machine content key.

### 1.2 Direct-route preferences and stored credentials (0.3 development)

`peerMediationPreferencesV1` is the existing Account Settings authority. Protocol exports
`PeerMediationPreferencesV1Schema`, `PeerDirectPreferenceV1Schema`, and
`DEFAULT_PEER_MEDIATION_PREFERENCES_V1` from `account/settings/peerMediationPreferencesV1.ts`.
`flows[flowKind].direct` is the Account default; `byMachineId[machineId].flows[flowKind].direct`
is its per-Machine override. Values are `inherit`, `enabled`, and `disabled`; the persisted flow
keys are `bounded_transfer`, `tcp_tunnel`, `live_stream`, and `machine_rpc`. Voice uses the TCP
tunnel preference. These are one Account document, not a second daemon-owned Settings store.
The definition is registered in Protocol's `ACCOUNT_SETTING_ARTIFACTS`; UI screens read it
through `useSetting('peerMediationPreferencesV1')` and write the existing root through the
scope-captured `useApplySettings` in `sync/store/settingsWriters.ts`.

The UI reads the exact Home/Account scope through `readAccountSettingsForScope` before RPC,
live-stream, or Voice direct admission. The canonical direct-policy fold gives explicit daemon
`false` a hard deny. When no daemon policy is specified, it selects Machine override, Account
default, and product default; a
preference never bypasses server policy or grant/security checks. The unconsumed daemon route,
flow, and global environment-policy resolver has been removed. The native finite-transfer Home
carrier retains its own existing admission owner; these preferences do not create another Iroh
admission policy.

Current RPC, live-stream, and Voice direct authentication uses ephemeral V2 proof regardless of
the credential's encryption format. Readers still accept the secret and data-key credentials
created by 0.2; that stored-data obligation does not require an older-component proof fallback
or advertised proof-version arrays. Preview snapshots likewise use only current `previews`
rows, not an older daemon's `resources` snapshot.

### 1.3 Live-stream lifecycle (0.3 development)

Simulator log sidebands in development use the capture session's encrypted frame relay.
The daemon starts `simctl spawn <device> log stream` on iOS and device-scoped
`adb logcat` on Android; capture stop or a terminal receipt stops that child process.
Log lines share the admitted frame byte budget, travel as metadata, and never enter
the video decoder. The Tools panel shows the latest log sideband; the sideband
Action reads that same active producer's latest message. Closing the viewer retires
the producer and its snapshot. This is live device logging, without retained history. In 0.3
development, the log producer keeps the latest observation in that same snapshot while an
offered log is unacknowledged. The existing capture ACK releases the newest pending log;
superseded lines are never offered to the relay. Home retains network-credit ownership and
its image retention policy; opaque codec metadata and Browser input results are unchanged.

The direct HTTP start endpoint is not a complete live-stream carrier. It verifies signed grants,
proofs and scope, then returns `direct_stream_channel_unavailable` before starting capture or
consuming the grant. Frames, receipts, acknowledgements, control and stop must all have a connected
consumer before a direct carrier can be admitted. Home keeps the direct feature bit off for older
clients and exposes the server relay as the live-stream delivery option.
The direct refusal owner is `registerMachineLiveStreamRoutes` in
`apps/cli/src/daemon/peer/mediation/stream/registerRoutes.ts`.

The daemon relay owns capture lifetime, including pending starts. Stop or disposal closes the exact
pending stream; a capture that finishes opening afterward is stopped rather than orphaned. Signed
renewal preserves stream/source identity, viewer, codecs and admitted caps, changing only grant
expiry. An explicit maximum duration remains anchored to the original start. Idle capture also
expires when its grant expires. These decisions belong to `createMachineLiveStreamRelayTerminator`
in `apps/cli/src/daemon/peer/mediation/stream/relay.ts`, not the capture producer.
Server relay admission rechecks signed expiry after reading Account mode, before retaining stream
state. An authorization that expires during that read cannot open a stream.
When server admission refuses a start, it stops capture on the authenticated source
socket. After verifying the grant signature and viewer ownership, it also sends the
existing rejected `start_response` with the refusal reason to that viewer, so the UI
leaves its opening state. Unverified viewer ids never receive this response.

The server owns relay credit and clamps viewer acknowledgements to its admitted network window.
In 0.3 development, cumulative acknowledgements may trail the latest sent frame; only
regression behind the last accepted acknowledgement is stale. Metadata delivery must not
prevent a slower viewer from replenishing image credit. The relay subtracts still-unacknowledged
media counts and payload bytes from that window: an ACK for an older prefix, including a
repeated ACK, cannot grant capacity already occupied by later frames. Metadata keeps its
byte charge until acknowledged, without consuming image-count credit.
After admitting an acknowledgement, `machineLiveStreamRelayHandler` forwards it to the source's
verified installation. The daemon passes it to the existing capture session so demand-driven
Computer capture can produce its next frame. Rejected acknowledgements never wake capture;
forwarding an acknowledgement does not move relay credit ownership into the daemon.

Daemon browser views register `sourceKind: 'browser'` and stream family `browser.streamed` in the
same live-stream capture registry. Their exact source id is the protocol `browserViewKey` for the
Happier session and view. `daemon.browser.view.list` projects that session's current views from the
control broker, including navigation events and capture metadata only when the source is actually
registered; CDP handles stay daemon-local. Browser starts require that exact source id, and the
signed relay authorization binds it. A family-only registry lookup refuses ambiguous matches.
The shared viewer ingestion hook carries that source id through both initial admission and renewal.
The registry-backed capture adapter returns the exact admitted source's capabilities with its
session. The relay consumes those facts for input policy; it has no independent registry lookup
that can disagree with capture admission. Adapters without source facts retain lease enforcement.

`apps/cli/src/daemon/browser/capture/cdpScreencast.ts` owns one CDP screencast and one frame ACK per
view. Recording and live viewers subscribe to that producer independently: closing either consumer
does not stop the other, while closing the view retires both. Viewer tap, keyboard and swipe input
uses the existing stream control path and daemon automation/controller owner for human takeover;
it does not acquire a simulator lease. Capture acknowledgement and viewer network credit remain
separate authorities.

In unreleased 0.3 development source, `browser_input` carries a page-scoped Protocol
`BrowserInputEventV1` as `event` plus the current `controlEpoch`. The browser automation
runtime claims the controlling viewer at admission; another viewer or a stale epoch is
refused before input dispatch. Disconnect releases that viewer claim. Wheel, clipboard,
file-chooser, download and dialog operations use the same automation owner as Actions.
Human-only `BrowserEventBatchV1.interactionState` carries pending dialog/chooser and download
progress through the sealed view stream. `inputResult` goes only to the originating stream;
its typed `interactionResult` carries selected clipboard text or a requested download byte
range. These contents are excluded from automation timelines. Popup `viewOpened` events
include `openerViewId`, so a parent's stream can announce its newly adopted tab.

In unreleased 0.3 source, `daemon/browser/capture/registration.ts` paces each viewer's
images from the existing forwarded viewer acknowledgements. While an image awaits
acknowledgement, new CDP pictures replace that subscriber's pending picture; the next
acknowledgement sends the newest one without waiting for another repaint. Metadata still
flows independently. A slow viewer does not delay other viewers or recording, and the
last subscription closing stops capture. CDP acknowledgements remain immediate at the
shared producer; the server remains the network-credit owner. Viewer acknowledgements
currently represent transport ingestion, not image decode completion.

The shared CDP producer also owns encoding in unreleased 0.3 source. Viewer-only
capture uses the controlling viewer's applied viewport/DPR from the browser viewport
owner as `maxWidth`/`maxHeight`. Passive viewers fit that picture. During repeated
repaints it targets 0.75 of the CSS dimensions at JPEG quality 65 (including high-DPR
emulation); after 250 ms without a frame it
restarts the same screencast at full viewer size and quality 80 to push a detailed
still. This is one settling deadline, with no polling or idle recapture. Recording
and observation subscribers retain native-sized quality-80 capture and suppress
motion adaptation while attached. Capture restart/stop and CDP ACKs remain owned
by that one producer; there is no additional encoder or quality protocol field.

In 0.3 development, controller and navigation metadata uses that same scoped frame carrier
without requiring a new CDP picture. The server uses the Protocol stream meter for both image
and metadata delivery. Metadata consumes byte credit and the signed byte budgets, but not image
FPS, image-count credit or the image queue's frame-count budget. Its ordered delivery does not
wait for a keyframe; only dependent image deltas do. Byte-pressure coalescing retains newer
metadata and does not request image recovery when no image was lost. Viewer ingestion
acknowledges metadata without decoding pixels or replacing its held picture.

Receipts distinguish terminal outcomes explicitly with `terminal: true` and a `stopped` or `error`
outcome. Temporary backpressure is nonterminal. The relay owns network acknowledgement credit;
acknowledgements do not rewrite producer sequence numbers. Pause, resume and keyframe requests
reach the existing capture-producer controls. After dropping dependent H264 deltas, capture waits
for a fresh keyframe instead of forwarding an undecodable chain.

Quality ceilings are optional: omitted bitrate, frame rate, frame bytes, total bytes and duration
leave quality to the source and viewer. The server-routed switch defaults on; an explicit Home
ceiling still constrains the signed grant. `resolveMachineLiveStreamRelayCaps` in
`apps/server/sources/app/machines/peer/mediation/stream/relayCaps.ts` is the shared grant/relay fold.
Relay buffering derives its byte budget from the actual Socket.IO transport budget, including the
serialized envelope; network credit never becomes capture-producer acknowledgement authority.

Simulator input has one controller per physical source, even when several viewer streams watch it.
The existing lease manager in `apps/cli/src/daemon/devices/simulator/lease.ts` binds renewal, reads
and release to the controlling stream and holder. This does not make transport-only test evidence
proof of rendered pixels or a launched daemon/device journey.

## 2. The enablement contract

In 0.3 development, every Home derives its grant signer from its existing master secret by default:
generic, Team/shared, dev, QA, preview, self-hosted and managed Personal Homes. No separate signer
configuration or secret store is needed. Explicit operator configuration overrides that derivation.

### 2.1 Grant signing is the master switch

`resolvePeerMediationGrantSigningConfig`
(`apps/server/sources/app/machines/peer/mediation/mintDirectRouteGrantV1.ts`) is the sole signer
owner. Complete explicit operator configuration is authoritative. If any explicit signer field is
present, the resolver parses the same four variables strictly and returns a typed refusal when the
configuration is partial or invalid:

| Variable | Absent → | Notes |
| --- | --- | --- |
| `HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_KEY_ID` | `missing_key_id` | any short label; travels with the grant so machines can select a trust root |
| `HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PRIVATE_KEY` | `missing_private_key` | 32-byte Ed25519 seed or 64-byte secret key, strict unpadded base64url (`decodeBase64Url` / `normalizeSigningSecretKey`) |
| `HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_PUBLIC_KEY` | *(optional)* | cross-checked against the key derived from the seed; mismatch → `invalid_public_key` |
| `HAPPIER_PEER_MEDIATION_ROUTE_GRANT_SIGNING_EXPIRES_AT` | *(optional)* | epoch **milliseconds** |

When all four fields are absent, the resolver
derives a stable Ed25519 key from `HANDY_MASTER_SECRET` under the distinct
`happier.machine-route-grant.v1` domain, independently of `HAPPIER_MANAGED_RELAY_PURPOSE`.
The existing server master-secret owner loads or creates `handy-master-secret.txt` for local-data
runtimes; managed full stacks retain their master secret through the existing infrastructure owner.
External-backend servers already require `HANDY_MASTER_SECRET` for authentication. A missing or
blank master secret still returns `missing_key_id`; it never creates a separate signing secret.
Restarts with the same master secret preserve the derived public key. Personal Home backup,
restore, relocation and reinstall preserve that secret without another archive field.

The derived key ID uses the same SHA-256-of-public-key convention as the Account Directory signer,
but the two domains produce different keys. There is no overlapping-key rotation registry: changing
the Home master secret changes the derived authority, while explicit signer configuration
remains the operator-owned rotation and expiry mechanism.

An explicit signing key is usable only while its expiry is in the future. The same resolver
returns `signing_key_expired` at or after that instant; capability publication and preview
`pmsRelayReady` consume that result rather than treating configured key bytes as readiness.

Two consequences, both observable:

- `isPeerMediationGrantSigningAdvertisedForRequest`
  (`apps/server/sources/app/features/catalog/serverFeatureGate.ts`) is
  `capabilities.machines.peerMediation.grantSigningKeys.length > 0`, and
  `readPeerMediationFeatureEnv` (`catalog/readFeatureEnv.ts`) returns an empty list when signing does
  not resolve. The grant-mint route's pre-handler
  (`createPeerMediationGrantSigningGatePreHandler` in
  `apps/server/sources/app/api/routes/machines/peer/mediation/registerPeerMediationGrantRoutes.ts`)
  therefore replies **`404 {"error":"not_found"}`**.
- The local-service preview tunnel opener throws
  `local_service_preview_tunnel_unavailable:grant_signing_unavailable`
  (`createTunnelUnavailableError` in `apps/server/sources/app/local/services/preview/tunnel.ts`).
  `proxyLocalServicePreviewHttpRequest` (`preview/httpAdapter.ts`) classifies that rejection into
  the same typed failure the routes already define for a missing transport — **503**
  `{"error":"preview_transport_unavailable","reasonCode":"pms_tunnel_unavailable"}` — and logs the
  specific prerequisite (`module: local-service-preview`, `level: error`, the tunnel's own
  `reasonCode`). The error carries its reason code as a property, so no caller parses the message.
  Until 2026-08-24 the call was unwrapped and reached the global handler
  (`apps/server/sources/app/api/utils/enableErrorHandlers.ts`) as an untyped **500**
  `An unexpected error occurred` (`F-PREVIEW-1`).
- In current 0.3 development source, the shared preview HTTP adapter also returns that typed
  503 when an admitted byte stream fails before upstream response headers arrive. Stream admission
  does not prove the daemon connected the destination: a stopped local listener can fail later.
  The existing authorized collector-state probe can therefore report transport unavailability to
  the pane rather than leaving it with a browser-generated empty-response document. Once response
  headers have started, an interrupted stream is aborted, never replaced or appended with JSON.
  An admitted request's typed 503 also emits the existing HTTP-finished observation with its actual
  status and response-byte count. A pre-header upload quota refusal finishes with 413; quotas crossed
  after response headers abort instead. These terminal observations retain the request's existing
  private/public scope. Failures before tunnel admission have no started HTTP request to finish.
- The development macOS desktop projects the proxy's reserved
  `x-happier-preview-transport-unavailable: 1` response marker into the existing native load-failure
  fact for a local-preview main document. The shared response rewriter removes application-supplied
  copies. Ordinary application 503s remain application pages. If the original detected PID and start
  identity still exist but its listener is closed, access returns transport-unavailable without ending
  the registration; Retry may recover when that same process listens again. Process exit or identity
  replacement still ends the occurrence. This source behavior needs a rebuilt desktop and daemon;
  it is not a released availability claim.
- In current 0.3 development source, `destination_port_not_allowed` is a distinct, non-retryable
  **403** `preview_access_denied` refusal carrying only `reasonCode` and the refused `port`.
  Server-preview URL admission checks the same relay authorization predicate before minting a URL;
  the shared HTTP/WebSocket adapters preserve the refusal for retained grants too. The Browser pane
  names that port and the Machine sharing policy through `resolveReasonCopy`, without a Retry action.
  This does not relax the destination policy or expose the allowlist. Application-owned response
  bodies cannot publish this proxy refusal through the collector-state probe.
- `capabilities.localServices.preview.pmsRelayReady` **includes this switch**. Before the same fix it
  did not, so a server with the two tunnel variables set and no signing key advertised a ready relay
  whose data path returned 500 on every request. An unmet signing prerequisite now reports
  `peer_mediation_grant_signing_unavailable` on both the `preview` and `publicPreview` nodes — the
  same code `resolvePeerMediationFeature` already emits for the same fact.

Machines need no configuration: the daemon takes public keys from the authenticated, last-known-good
server feature snapshot and drops expired entries. Long-lived Machine openers and target admission
resolve those roots when each operation is verified, so feature readiness and signing-key rotation
do not require rebuilding the workspace runtime (`createWorkspaceMachineCarrierTunnelOpen` and
`maybeStartPeerMediationLoopback` in `apps/cli/src/daemon/**`).

### TCP and preview transport lifetime (0.3 development)

TCP admission creates one signed mux authority, not an unused parent TCP connection.
Each child opens its own connection at the admitted destination. The shared
`createPeerTcpTunnelStreamSession` owner carries native EOF, error and close events: queued
bytes drain in order before directional EOF, and a stalled write leaves sibling connections
free to proceed. Receive credit returns when the child delivers bytes to TCP. Reverse writes remain
available, and both completed halves or a reset release the child. Parent close, abort or carrier loss releases its children.
The Provider broker's consumed application stream remains a distinct, intentional parent path.

TCP tunnels live with their consumer. Grant expiry bounds admission, not the lifetime of an
already admitted tunnel. Frame/message size and credit-window bounds protect in-flight
resources. Concurrent tunnel/substream counts apply only when the operator explicitly
configures them; no default of eight tunnels or 32 substreams, or hard count ceiling of
128, is imposed. Elapsed idle/duration, cumulative byte and lifetime child-count
quotas are not TCP tunnel policy. Explicit budgets owned by voice or public-preview application
policy remain enforced at those application boundaries.

Speech transcription grants bind the Account, target Machine, relay socket (for relay),
application attempt and authority digest. They authorize the daemon speech application,
not an arbitrary TCP destination, so TCP destination-port allowlists do not admit or reject
speech. Direct speech follows its application/attempt lifecycle without TCP lifetime quotas.
Server-relayed speech uses the optional duration and total-byte caps advertised by the
canonical voice relay policy; configured server caps are signed even when omitted by the
request. Neither path invents an idle or duration budget when the application owner has none.
Generic TCP opens still require their signed destination and the operator's port allowlist.

Machine-to-Machine service exports use the same V2 Iroh TCP grant. Its optional
`scope.serviceExport` contains only a SHA-256 commitment; `allowedPorts` contains
one exact port. A chooses a random 256-bit nonce and commits to its hexadecimal
encoding concatenated with the canonical JSON of `TcpTunnelServiceExportBindingV1`.
A sends the binding (Environment/service identity, export key, installation,
deployment, generation and loopback destination) and nonce only in the encrypted
Iroh inner open, as `serviceExport: { binding, nonce }`. Home cannot read these fields.
Home admits the authenticated requester's access to both Machines through
`resolveMachineAdmission` at grant issue and preserves that requester in the signed grant.
Team membership alone does not authorize guests; they need a direct Account or explicit
Group grant as described in [Teams](teams.md). Generic shared-Machine TCP grants remain refused.
Machine Use on B admits every Iroh export on B; Environments do not establish confidentiality between Accounts sharing that Machine.

Machine B's inner tunnel-open owner consumes `resolvePrivateServiceExportAdmissionForHost`
through `resolveServiceExport`, compares its applied/served binding with the inner
opening, and recomputes its commitment against the signed digest before TCP IO.
B uses its applied deployment content and current local service row;
it does not fetch Environment content using the requester or custodian's credentials.
Home does not verify exports. A missing resolver, changed occurrence,
undeclared export or different destination cannot open a service tunnel. Existing authenticated
Machine access-loss custody calls close that requester's open forwarding streams; a downgrade
that retains Use access leaves them running. New grants consume the current access decision.
The existing custody reconnect census includes requester IDs from the active forward/tunnel
owners, so Home can recover an access-loss delivery missed while disconnected.
These are 0.3 development contracts; native composed forwarding validation belongs to NET-FWD.

Preview HTTP and WebSocket adapters use native HTTP framing over the same PMS-backed Duplex.
HTTPS targets layer native TLS over that Duplex with normal certificate and hostname verification;
there is no insecure certificate fallback. Native HTTP decodes chunked responses before forwarding
body bytes, including SSE. Isolated-origin application traffic shares one host-route registration,
dispatching through the private preview or public exposure runtime for the requested host. This
also covers absolute application assets, navigation and origin-root public WebSockets. The public
viewer cookie covers the isolated host's root; API-origin exchange cookies retain their prefix
scope. Public application traffic is bound to the exposure's host, including prefixed links.
Application routes use an encapsulated raw stream parser to preserve request bytes and methods;
registration, status and revoke control routes retain ordinary API JSON parsing in their parent scope.

Both adapters use `buildPreviewRequestHeaders` for application credentials and origin policy:
application cookies pass unless the preview explicitly drops them, while Happier authority cookies,
Authorization and caller-supplied forwarding metadata do not. Same-preview Origin/Referer values
map to the upstream authority; unrelated origins remain unchanged. Forwarded host/protocol are
rebuilt from the admitted request boundary. HTTP uses Fastify's request protocol; raw upgrades
use the TLS socket or the canonical configured server URL, not visitor forwarding headers.
Response cookie rewriting keeps cookies within the
preview origin/path and suppresses reserved Happier cookie names.

### 2.2 The relay half adds two more gates

`readMachineTunnelFeatureEnv` (`apps/server/sources/app/features/catalog/readFeatureEnv.ts`):

- `HAPPIER_FEATURE_MACHINES_TUNNEL_SERVER_ROUTED__ENABLED` defaults **true**, like the relays for live streams and files.
- `HAPPIER_FEATURE_MACHINES_TUNNEL_ALLOWED_PORTS` defaults **`[]`** — `parsePortList` returns an
  empty array for an unset value, denying arbitrary destination ports. In unreleased 0.3,
  a product-started declared service's owner-verified bound port is admitted independently.
- `HAPPIER_FEATURE_MACHINES_TUNNEL_DIRECT_PEER__ENABLED` defaults **true** and feeds the
  `machines.tunnel.directPeer` gate (`resolveMachineTunnelFeature` in
  `apps/server/sources/app/features/machineTunnelFeature.ts`). Native private-preview admission
  uses this same direct TCP decision. The isolated server URL continues to use the relay transport
  (`apps/server/sources/app/api/routes/local/services/registerRoutes.ts` →
  `apps/server/sources/app/local/services/preview/tunnel.ts`).

Both gates are enforced when the relay authorization is minted
(`apps/server/sources/app/machines/peer/mediation/tunnel/authorization.ts`):

| Condition | Reason code |
| --- | --- |
| `serverRoutedEnabled` false | `blocked_by_server_policy` |
| destination host not loopback | `destination_host_not_allowed` |
| port absent from the scope, or neither operator-listed nor the admitted product-service port | `destination_port_not_allowed` |
| requested caps exceed server caps | `relay_cap_exceeded` |

The Home's relay port decision is `isPeerTcpTunnelRelayPortAllowed`. The daemon applies
its own destination policy on both direct and relayed routes. TCP tunnels use local preview
registrations or service-export bindings. Voice dispatches to the speech application
in process without dialing the destination port.
The preview registration
and access routes obtain the exact managed occurrence and endpoint through
`readLocalServicePreviewAdmission` (`app/local/services/preview/admission.ts`), which asks
the Machine's existing declared-service owner and preserves viewer/starter Machine admission.
In unreleased 0.3, the daemon preview lifecycle selects an admitted guest's forwarded
Account credential to mint that guest's viewer access. Native UI Open and Revoke retain
the UI's existing confirmation, then use the same Account Action transport as agent
execution; they do not send an effect through the credential-free metadata RPC path.
The native registration channel
retains the daemon credential. Guest preview metadata uses the existing requester Service
projection and omits viewer URLs; observing it does not require forwarding credentials
or minting access. An inventory preview belongs to the Account that opened it. The custodian
opens any listener of the Machine; a guest opens only a listener whose process belongs to
their own Session, and publishes it with their own credential. The daemon serves it while that
Session runs there, and the Home drops it when the guest's Machine access is withdrawn.
For isolated server previews in unreleased 0.3, the runtime retains the Machine custodian
from that admission separately from the Service starter and viewer. The Home opens its
internal relay as the custodian, with the exact registered Service binding and destination;
the viewer token remains scoped to the admitted viewer. Relay admission refusals settle
pending preview reads with the producer's reason instead of waiting for Machine bytes.

Only that admitted service binding supplies the product-service exception. Passive inventory
and caller-supplied ports do not. Both native and server-preview access use this port decision
before issuing access. The generic route-grant endpoint rejects preview bindings;
the internal preview tunnel opener signs the registered binding and exact destination.
The relay socket verifies this signature and destination binding without re-evaluating the
operator list. Stream frames add no inventory reads or port-policy checks. No wire shape or
persistence changes are required; reload the server for this policy change. Older servers
retain the restrictive list behavior with the same clients and daemons.

### 2.3 Local-service preview gates

`readLocalServicesFeatureEnv` (`apps/server/sources/app/features/catalog/readFeatureEnv.ts`):
private `preview` defaults **on** (authenticated access to a Machine loopback service);
`publicPreview` defaults **on**: each share is the person's own press, and the Home's operator or a Team can turn it off. There is no separate
"until review" activation condition in the current 0.3 development contract (AMD-2026-09-30).
Signing, isolated-origin DNS/TLS, audit and abuse-control prerequisites remain fail-closed.
In 0.3 development source, creation reports unavailable prerequisites as HTTP 503 with
`public_preview_unavailable` and a bounded `reasonCode`; policy and authorization refusals
remain HTTP 403. A JSONL audit path must be writable by the serving process on the server's
actual host. Forwarding a controller-local path to a remote server does not provision it.

The server preview runtime (`apps/server/sources/app/local/services/preview/runtime.ts`) is the
private access-URL authority. The daemon registers the resource through
`POST /v1/local-services/preview` and publishes the returned URL and token expiry in its preview
row. The daemon does not mint a viewer loopback URL; a remote browser or phone must never interpret
the Machine's `127.0.0.1` as its own service destination. Native clients instead bind their own
guest listener after signed Machine admission, as described below. The same registration is resolved when
creating a public exposure. Requested paths belong to the registration, not to a second launcher
URL builder.

**People shares (`mode: 'people'`).** A public exposure may name an audience of
resource-grant principals (`PrincipalRefV1[]`) instead of a secret. The audience lives on the
in-memory exposure record in `public/runtime.ts` — exposures are never persisted, so there is no
grant table — and its rules come from the resource-grant owner: `validateResourceGrantPrincipalInTx`
(share eligibility) at create, and `resolveResourceGrantAccessFromFacts` over
`readResourceGrantPrincipalRowsInTx` (Team grants exclude guests; explicit Group grants admit them) at
admission (`public/peopleAudience.ts`). A Team that asks for its own sign-in admits nobody without it, and the
refusal names it (`signInTeamId`). The link is the app landing `/preview-link/:exposureId`.
The signed-in app calls `POST /v1/local-services/public-admission/:exposureId`; the runtime's
`admitViewer` decides once — exposure active, viewer in the audience (the sharer counts as owner),
and the shared preview is still current: a Session preview's current registration, and for a declared
Service also the sharer's Machine and starter via `readLocalServicePreviewAdmission` — and
mints a one-use admission token on the exposure's isolated origin. The existing `publicToken`
exchange consumes it and sets a viewer-bound `happier_public_token` cookie. Later requests check
only that the exposure is active and the cookie is one this exposure minted; revoke and expiry end
access at the next request, and the sharer losing the Machine revokes it through
`retireMachineAccess`. The viewer needs no Machine admission. This replaced the 0.3-development
`authenticated` mode, which required the viewer's Machine/Session admission.

Services and the Browser launchpad use the same Open action. A detected listener first registers
through the daemon preview lifecycle; an already registered preview also requests a fresh URL
admission on Open. Preview snapshot reads only project the current rows and never mint admissions.
A registration failure stays on its own row as a typed diagnostic, so healthy previews remain
visible and usable.

In 0.3 development, the Machine Action `localServices.actions.openPreview` delegates to
that same lifecycle as `localServices.preview.openOrCreate`. Both return the Protocol-owned
`DaemonLocalServicePreviewOpenOrCreateResponseV1` (registration status, preview row and
snapshot). Detected targets retain their requested Session; source-qualified managed Services
retain their Service binding without adopting the invoking Session. The older audited-control
aggregate does not admit Preview Open; UI callers use the canonical Machine Action transport.

In current 0.3 development, a scoped registration without an isolated private origin is retained
with null `accessUrl`/`expiresAt` and `accessUnavailableReasonCode: preview_private_route_unavailable`.
The web Browser uses that explicit reason for its runs-elsewhere state; native viewers try the
registered direct option first. An absent URL alone does not establish the runs-elsewhere state.
Session-bound Browser previews reuse the Services public-link controls and Action
front door for consent, create, copy and revoke. Signing, malformed URL and HTTPS failures still
fail closed; a retained resource does not by itself establish public-link availability.

Private access URLs require a per-resource isolated origin under the configured preview domain.
In 0.3 development, `preview/origin.ts` admits HTTPS, or HTTP when both the Home hostname
and isolated preview hostname are `localhost` or its subdomains. Raw IP addresses and `.local`
names still require HTTPS. Derived private and public preview origins retain the Home's scheme
and explicit port; the preview domain may be `localhost` itself.
Current 0.3 development registrations, including hosted plugin assets, declare `originMode: 'host'`;
the strict resource schema rejects retired path mode and the `rewrite_path_mode` policy.
The shared response-header owner keeps same-target redirects on that origin with relative
locations and scopes application cookies to its paths, without API-route prefixes. The proxy
and cooperative collector use the same Location serializer to preserve the destination path,
query, and fragment on the preview origin.
The origin resolver refuses path mode on the API origin, and refuses a preview hostname equal to
that origin; native direct access does not weaken this server-origin boundary.
`hostOriginAvailable` and public exposure readiness use that same origin resolver;
`pathModeAvailable` is false.
One-use URL admissions have a short expiry. An exchanged viewer cookie has no elapsed-time
expiry: the server authorizes it against the live registration until that resource is unregistered.
Every server HTTP admission and WebSocket upgrade also checks the current Home preview feature
decision before exchange or forwarding. Disabling it refuses fresh admissions and subsequent
cookie-authenticated requests without retiring registrations. A failed Home configuration read
during an upgrade closes that request's socket; its rejection never escapes the preview ingress.
WebSocket upgrades have no CORS, and a browser attaches a resource's host-only viewer cookie
to an upgrade opened by any same-site page, including another preview. Private and public
upgrades therefore refuse a browser `Origin` whose host differs from the request's resource
host (`isLocalServiceUpgradeOriginAdmitted` in `app/local/services/preview/origin.ts`);
requests without `Origin` (non-browser clients) keep token admission.
Private and public viewer cookies share `app/local/services/viewerCookie.ts`: host-only,
HttpOnly, with each route's existing path scope. Embedded and unknown request contexts
use Secure, `SameSite=None; Partitioned`. An explicit `Sec-Fetch-Dest: document` request
on an admitted HTTP localhost origin instead uses `SameSite=Lax` without Secure or
Partitioned, so native WebKit can retain the cookie. Configured HTTPS termination keeps
the secure defaults. This context selects delivery attributes only; the token, admission,
registration binding and access checks are unchanged. API token exchanges retain the
secure defaults.
The shared response rewriter gives service cookies `SameSite=None; Secure; Partitioned`
when the browser sends `Sec-Fetch-Storage-Access`, which it does only inside a page of another
site. Every other request keeps `SameSite=Lax`, including a frame in the preview's own tab that
returns through another site. Safari doesn't send that header, so sign-ins inside the frame
don't stick there.
Those default admission attributes also apply to embedded loopback HTTP previews: Chromium's
[cookie access policy](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/net/cookies/cookie_util.cc)
treats localhost names as trustworthy, including subdomains, and its
[partitioned-cookie change](https://chromium.googlesource.com/chromium/src/+/0f684d1f369ddfaa15266b233cf13e138cddc0c0%5E%21/)
permits those origins. Embedded previews retain Secure and partitioning.
WebKit support is platform-dependent: its
[loopback-cookie change](https://github.com/WebKit/WebKit/commit/aa297f89b9a6)
is Cocoa-only, requires macOS 26 or newer there, and explicitly depends on underlying
cookie-storage support. [Tauri uses the OS WebKit on macOS and WebKitGTK on Linux](https://v2.tauri.app/reference/webview-versions/).
HTTP preview cookie exchange in embedded or unknown contexts still needs validation
on the actual OS/runtime; where unsupported, use HTTPS or the existing native
direct-preview transport.
The cross-site Browser frame can retain its exchanged admission, while browsers supporting
partitioned cookies confine it to the embedding top-level site. Opening the preview under
another top-level site requires its own URL admission; URL tokens remain one-use.
Opening another viewer preserves existing viewer cookies; unregistering revokes them together.
Hosted static-asset teardown uses the same daemon revoke route: it revokes the server registration
before removing the local preview row, rather than leaving remote viewer access registered.
An exact server 404/`preview_not_found` confirms cleanup is already complete, including when no
viewer ever published the hosted preview. Other revocation failures retain the local row.

In current 0.3 development, preview access is bound to the registered occurrence, not just
its loopback endpoint. Server-relay authorizations carry the same strict preview binding as
native access; relay session reuse includes that binding. The daemon preview registry checks
the occurrence before and after each application TCP connection, including reloads through an
already retained native adapter. Detected listeners use fresh process-generation and socket
ownership evidence; native Project Services inspect their exact managed resource through the
existing lifecycle owner, including external plugin adapters. An ended occurrence returns
404 `preview_not_found` without forwarding application bytes; an unavailable observation fails
closed as unavailable rather than claiming the occurrence ended. Declared-Service restart
requires explicit re-open of its new managed occurrence. Machine views can still reuse a
Session-owned preview of the same live occurrence. This is the unreleased 0.3 relay contract;
older strict verifiers reject the added authority field rather than ignore it.

Web panes opt in to the [cooperative collector bootstrap](./browser-automation-verb-matrix.md#browser-context-and-model-images-development)
on isolated host-origin previews. The server adapter authorizes loader requests through the same
preview access route, strips collector configuration before forwarding upstream, and transforms
HTML responses for those pane navigations. It decodes supported upstream compression using the preview's
existing response-body budget, retains only the HTML head for CSP admission, then streams the shell
and subsequent body without waiting for EOF. Non-HTML transport bytes remain streaming.
Same-preview redirects retain the navigation identity; external redirects never receive it.
The injected loader tag is root-relative: it is requested from the document it is injected into, so it carries no scheme
that a TLS terminator could get wrong, and the CSP admission compares against the preview's
configured external scheme and request authority, including its port. The collector does not
independently infer the scheme from forwarded headers.
The loader and UI/native/desktop injection share one collector generator rather than copies.
The relay loader executes during parsing, before the upstream response ends, so the same
collector can receive Stop while a streamed document is still loading.
The navigation reporter also observes title-only document changes. In 0.3 development source,
the browser workspace renderer projects that canonical view title into the existing tab label
without replacing its view identity or reloading the frame.
Later admitted iframe HTML documents carry only the navigation reporter. It requests its identity
from its actual embedding pane; the host checks the exact iframe window and preview origin before
returning the current collector identity. No origin-wide cookie selects a pane. Retired development
collector cookies remain stripped from upstream requests; preview admission cookies keep their
separate access role. The reporter sends history position, loading and its page URL to the embedding
host and obeys back, forward and stop from that host only, while
page automation and diagnostics stay with the pane's own document. A web iframe offers
Back, Forward and Stop for relay previews through that reporter; every other framed page keeps Reload.

#### Sessionless managed-Service admission (0.3 development)

Project Service previews reuse this registration and access owner rather than
manufacturing a Session. The strict `serviceTarget` routes to the existing Local
Services managed occurrence, retaining its Machine, workspace, declaration and
cwd. Those caller fields are not authority: the protected
`daemon.localServices.preview.admission` read/wait method verifies the current
starter, exact service instance and current Machine installation through the
same supervisor. Only a proof-attested current daemon can register that method;
ordinary clients and an older installation cannot supply its witness.
Each fresh registration, access or publication request admits the viewer and starter once.
Public-exposure HTTP and WebSocket data requests consume that admission only in
`authenticated` mode. People and secret-link shares use their own access contract;
an incidental Account Bearer does not trigger a daemon admission. Forbidden
session-runtime credentials are still refused at the shared auth boundary.
Forwarding retains the exact-installation socket match without replaying Machine permission
reads, and daemon publication retains its admitted requester credentials through the reply.
Local cancellation and exact registration/occurrence checks still prevent stale publication.
Machine access-loss pushes retire the affected viewer's tokens, native registrations and
open streams; loss of the starter's access unregisters the resource.
The same push reaches every API process through the existing Redis/Socket.IO server-side
path. Registration, access and public-exposure creation requests retain a mint attempt before admission begins;
the runtime sweep aborts matching viewer/starter attempts even before a preview exists.
URL, native credential and public-exposure insertion check that lifetime synchronously, so a revoke during
admission cannot leave a credential or exposure minted after the sweep. Attempts end with the request;
a later, freshly admitted request can succeed after access is restored.
The retirement wait explicitly follows the registration's cancellation lifetime;
the Home's ordinary RPC deadline must not unregister a still-current Service.

Private open/revoke and public-preview Actions keep an explicitly supplied,
strict `serviceTarget` instead of inheriting the invoking Session's scope.
Public status accepts that same qualifier with its registered `previewId`,
checks the current service registration and returns only that occurrence's
exposures. Existing Session-scoped preview requests retain their contextual
defaults and Session-by-id status behavior.

Machine-wide public status in 0.3 development also accepts just `machineId`,
including when no private previews are registered. The Home admits that read
through the canonical Machine-access resolver and filters exposures through
their existing Session or current service authorization before returning URLs
or exposure diagnostics. Machine custody alone grants no Session access.
The strict version-1 response remains unchanged; the HTTP status selector and
its daemon/client readers use the same contract.
`localServices.publicPreview` governs Home audience shares. If it is disabled,
creating a Home share returns HTTP 403 with `public_preview_disabled`. Tailnet
can still be offered when `localServices.temporaryPreview` is enabled and Tailscale
Serve is available on the target Machine. Sharing controls use one admission
boundary and read the selected Home's explicit feature decisions. Missing or
malformed bits fail closed. Policy and authorization refusals retain their typed
codes through the daemon. Public application traffic retains its concealed 404
when unavailable.

Final effective access loss retires serving authority immediately, even when a
native Stop is unsupported or unconfirmed and custody remains. Another valid
overlapping grant does not trigger retirement. Existing private/public streams
close for the affected viewer, while unrelated viewers remain authorized; loss
of the starter's serving admission retires the resource's exposures. Stop
settlement and serving disclosure are separate facts.

An already registered Browser target can request fresh `server_preview` access
using its preview and Machine ids as routing identity, without a daemon snapshot
or native descriptor. `BrowserViewHost`, `useNativeDirectPreview` and
`nativeDirectAccess.ts#acquireServerPreviewAccess` retain the captured viewer's
Account/Home credential; the server resolves and authorizes the registration.
Web and native server fallback do not replay the custodian's snapshot URL.
Native Iroh still requires the actual matching registration descriptor and its
ordinary signed grant/proof. External navigation does not acquire preview access.

Daemon operations needing requester HTTP credentials fail with
`requester_credentials_unavailable` when a shared actor has no genuine private
credential carrier; the custodian's bearer never substitutes for that actor.
These owner and nonvisual caller contracts are source-tested, not a completed
loaded Project journey, native-device qualification or released availability.

#### Preview recovery and declaration observation (0.3 development)

`useBrowserPreviewRecovery` supplies the existing frame with the Service and Machine
names, retained page title (display-address fallback), and the canonical Services
Start/Open actions. Ended offers Start for an eligible stopped Service even outside
a Services pane, then Open again for the running occurrence. Can't reach names the
Machine when known and retries Reload; it does not assert that the Machine is offline.
`BrowserShell` renders the shared external-open refusal for stopped, failed or ended
targets. External open acquires fresh preview access and never starts a Service.
Pushed native Service lifetime settles only an uncertain Start result through the
existing Action runner; an unrelated Open/Stop failure remains visible.

`launch/declarationWatch.ts` owns declaration observation under Machine inventory
demand. Missing roots follow ancestor creation through the existing event watcher,
while present roots retain topology observation. Actual failures publish
`local_services_declaration_observation_unavailable` with sanitized class, code,
errno, syscall and role facts, never raw paths/messages/stacks. The inventory owner
preserves this diagnostic across native scans and clears it on successful declaration
refresh. It is distinct from listener-scan failure; the current UI still renders its
generic scan-attention copy and does not display those cause facts.

Broad inventory and requester-owned launcher reads have different scopes. An admitted
guest receives `RPC_METHOD_NOT_AVAILABLE` for broad inventory, while the existing
launcher snapshot and projected watch disclose only that requester's managed bindings.
The UI preserves that unavailable inventory result and parks no broad watch for it.
After the last own Service ends, a healthy settled empty launcher shows empty Services;
it does not turn the expected scope refusal into a failed scan. Check again reads that
launcher projection. Project native binding recovery also refreshes its qualified
launcher keys directly. Genuine scan, transport and custody failures keep their Retry.

#### Native private-preview access (0.3 development)

This development implementation is not yet verified as a complete native preview flow.
Package validation and loaded Tauri validation remain open. The daemon publishes
`localServicePreviewNativeAccess` through its complete Machine capability projection only after
the Iroh acceptor and TCP preview application are installed, and withdraws it when either
transport owner stops. A failed acknowledgement does not restore retired local readiness;
reconnect republishes the current projection. The server refuses native access without that
declared Machine capability. The current evidence
and remaining work belong to
`.project/plans/2026-08-23-ru2-surfaces-finalization/impl-2026-09-30/lanes/W14-IROH-PREVIEW.md`.

The intended Tauri, iOS and Android flow prefers app → daemon Iroh when the existing Machine
carrier is available and the client-local policy permits it. Web viewers keep the isolated server URL.
The snapshot's optional `nativeDirect` descriptor contains only the preview and Machine ids;
reading a snapshot does not mint authority. The authenticated
`POST /v1/local-services/preview/:previewId/access` route resolves the same registration and
Session access owner, then returns its initial path, exact Machine endpoint and a fresh signed
generic TCP grant. Signing, current Machine capability and the canonical direct TCP gate remain
mandatory; no new preview gate or endpoint registry is introduced.

The grant binds exactly one registered loopback target and its HTTP policy. Only this
preview-bound Iroh TCP scope permits `exp: null`: admission still requires the signed ephemeral
proof and live registration authority. The daemon retains an authenticated
`POST /v1/local-services/preview/:previewId/native-registration` control stream in that server
resource's existing lifetime. Unregister, policy-binding replacement, server shutdown or control
connection loss closes the adapter and its active mux sockets. Viewer release cancels the stream.
There is no independent preview timeout or heartbeat.
HTTP forwarding and WebSocket upgrades share the hop parser and five-hop loop
stop in `packages/peer-mediation/src/localServices/preview/headers.ts`; a service
proxying back to its preview is refused with HTTP 508 before another tunnel opens.
The signed grant id keys pending and claimed custody in that registration's existing collection.
Unregistering clears it, so an unused grant cannot revive after the same preview id is registered
again. The pending daemon HTTP carrier owns cleanup until the exact tunnel-id WebSocket attaches;
attachment transfers custody before any guest frame, preserving idle close and revocation.

`NativeHttpLease` in `packages/iroh-native/rust/happier-iroh-core/src/native_http_lease.rs` consumes
the existing Machine handshake and generic binary TCP mux. Its `nativeHttpLease.openJson`
option on `startMachineTunnel` binds a distinct `127.0.0.1:<port>` guest origin per viewer lease.
Native code retains the private Machine-listener capability, grant and proof; none enters guest
headers, URLs or WebSocket protocols. HTTP and WebSocket/HMR bytes reach
`startLocalServicePreviewNativeAdapter` in `apps/cli/src/daemon/local/services/preview/nativeAdapter.ts`.
That adapter uses the same Node-only HTTP/WebSocket policy owner under
`packages/peer-mediation/src/localServices/preview/` as the server's thin adapters, including
credential filtering, allowed methods, safe request-target parsing, cookie and redirect rewriting,
and TLS validation.
It is not a raw destination-port policy bypass.

`useNativeDirectPreview` in `apps/ui/sources/sync/domains/local/services/preview/` retains the lease
across snapshot and navigation updates. The existing Machine native lease custody handles failed
release, runtime suspension and shutdown. Closing or suspending the viewer releases its lease;
hidden/parked views keep it. The viewer renders through the selected native WebView engine, not a
host iframe on Tauri. Native admission reads the captured requester Account's effective Machine
TCP preferences before minting and before dialing. The logical view identity bounds lease custody;
server-only `previewToken` admissions are removed from native navigation.
An unavailable native carrier falls back to the canonical server URL where one exists. A native
guest's terminal mux signal also retires an already-acquired UI lease and enters that same fallback
owner, preserving the current in-preview path. `waitMachineTunnelClosed` observes the guest task's
existing lifetime through the native lifecycle boundary; it adds no polling or retry timer. Native
bindings without terminal observation cannot serve this guest-preview path and use server fallback.
A native
viewer obtains a fresh one-use URL through the same access route's strict `server_preview` mode
when it enters active fallback, rather than replaying an expired snapshot admission. This mode
uses current registration authorization (Session READ or the exact current Service witness),
not custodian-only Machine RPC authority. Native and
fallback requests retain the captured requester Account scope; a switched credential cannot
silently admit another Account. Active web viewers acquire fresh server-preview access through
that same captured Account/Home owner; they do not acquire the native carrier.
Without either route, the existing typed runs-elsewhere state remains available.

In current development source, Browser workspace tabs retain the committed location alongside
their target identity. Preview locations contain only path, query and hash, with `previewToken`
removed; reopening acquires fresh access and resolves that location against its current origin.
The iframe's identity-bound navigation report feeds the control reducer and the existing tab
persistence owner. Saving an observed same-document location retains the live iframe, collector
readiness and automation owner. Their lifetime follows the assigned document/navigation identity;
document replacement and Reload still retire the old automation owner. Older
tabs without a saved location still open at their target's initial page.
These are current development-source contracts, not iOS/Android device or release certification.
The current guest listener has no allocated-Origin admission check. Foreign WebSocket Origins
remain visible to the upstream application rather than being rewritten as trusted; upstream
rejection is therefore still effective, but an Origin-permissive application may admit a foreign
browser caller that can reach the listener. Browser-level cross-preview isolation is not verified
by the native byte-transport tests and remains part of the activation review.

The public fixed-window limiter tracks clients within each exposure. Its established 10,000-client
memory boundary and elapsed-window reclamation are retained per exposure; overflowing one share
uses only that share's overflow bucket, never the quota of an unrelated share.

`resolveLocalServicesFeature` (`apps/server/sources/app/features/localServicesFeature.ts`) turns
unmet prerequisites into reason codes, carried on
`capabilities.localServices.preview.disabledReasons` and
`capabilities.localServices.publicPreview.disabledReasons`. The client renders them — see §4.

| Code | Node | Emitted when |
| --- | --- | --- |
| `disabled_by_server_policy` | `preview` | `…LOCAL_SERVICES_PREVIEW__ENABLED` is false |
| `disabled_by_server_policy` | `publicPreview` | `…LOCAL_SERVICES_PUBLIC_PREVIEW__ENABLED` is false; short-circuits the rest |
| `pms_server_relay_disabled` | both | `…MACHINES_TUNNEL_SERVER_ROUTED__ENABLED` is false |
| `peer_mediation_grant_signing_unavailable` | both | route-grant signing does not resolve (§2.1), so the relay tunnel opener would throw on every request |
| `mode_unconfigured` | `publicPreview` | the configured mode list names no mode this Home serves |
| `audit_sink_unavailable` | `publicPreview` | the configured audit sink is not one this Home has |
| `rate_limit_checker_unavailable` | `publicPreview` | the configured rate-limit checker is not one this Home has |

Unset, each of these has a working default (`featureReaderDefaults.ts`, `readFeatureEnv.ts`): both modes, a
24-hour maximum, an audit file in the Home data folder and a fixed-window limiter. Turning
`publicPreview` on is therefore the only decision an operator has to make once the relay is on.

`publicPreview.enabled` is `publicPreviewEnabled && publicDisabledReasons.length === 0`, so **every**
public prerequisite is hard. Two of them became hard in the 2026-08-23 hardening pass and are worth
naming because their older behaviour is still described in the packets:

- **An isolated origin** is unconditional. A public exposure is minted on its own origin: under the
  host-origin base domain when one and an `https:` canonical server URL are configured, otherwise on
  the share's own Cloudflare quick tunnel (`localServices.temporaryPreview.quickTunnel`, owner ruling
  2026-12-14). The create route opens that tunnel through `createLocalServicePublicQuickTunnelOpener`
  (`apps/server/sources/app/local/services/public/quickTunnel.ts`), and the runtime owns it from then
  on: `retireExposure` ends it, and a tunnel that ends on its own retires the share as `stopped`
  with `stopReason: connector_exited`. The tunnel forwards to a listener for that one share
  (`relayIngress.ts`): a Unix socket in a fresh 0700 directory on Linux and macOS, removed when the
  share ends, and a loopback port on Windows. cloudflared starts a quick tunnel only for `--url`, so
  a socket origin is passed as a one-rule config file beside the socket, whose `ingress:` rule
  replaces the `--url` origin. The listener accepts only origin-form targets, resolves dot segments,
  always adds `/v1/local-services/public/<exposureId>` and sets the tunnel host before the Home's
  router or Engine.IO sees the request, so only that share's proxy and link-exchange routes are
  reachable. The share link is the tunnel root and the browser never sees the prefix. A host
  constraint is not enough: the router still matches unconstrained API routes on a share host, and
  Engine.IO matches its path before routing. The listener fixes `request.ip` from
  `cf-connecting-ip` through the API's early ingress hook (`net/requestIngress.ts`), so limits,
  logs and the share's bucket see the visitor. A tunnel that cannot start refuses the create
  with `cloudflared_setup_required`, `cloudflared_unsupported_platform`, `cloudflared_install_conflict`
  or `quick_tunnel_start_failed`. The `dnsTlsRequired` policy bit still governs the per-exposure
  check in `apps/server/sources/app/local/services/public/policy.ts`, which a relayed share passes.
- **The rate-limit checker** is now unconditional. It previously failed *open* behind a helper that
  could not observe the one case that mattered; abuse control is now a prerequisite for the gate,
  matching the runtime's own refusal.

There is no operator switch for the audit requirement. A public exposure always requires a durable
audit sink; the former `auditRequired` knob had exactly one non-default value, it emitted a reason
code that disabled the feature, and it has been removed.

## 3. Reachability, measured

The historical counts below come from the 2026-08-18 audit
(`.project/reviews/2026-08-18-21-34-57-ru2-browser-local-services-completion-audit-e62cd7/REPORT-TUNNELS.md`)
and were spot-checked, not re-measured, on 2026-08-23. They are not a current Settings or
enablement catalogue; current Account preferences and signing prerequisites are described above.
The configuration table reflects the 0.3 development signer default as of 2026-10-11.

| Configuration | What runs |
| --- | --- |
| Defaults with the Home master secret | The derived signer enables the peer-mediation substrate and the loopback-direct half (`directPeerEnabled` is already true), and the preview relay, whose tunnel gate is on by default. The daemon accepts destinations from its local product bindings. Observability is off (fail-closed). |
| Explicit signing override | A complete, valid override replaces the derived authority. Partial, invalid or expired configuration refuses signing, disables peer mediation and makes the mint route return 404. |
| + `…PEER_MEDIATION_OBSERVABILITY__ENABLED` with a usable signer | PMS-9 observability, readable through the socket subscription and the daemon snapshot action. |
| + `…TUNNEL_SERVER_ROUTED__ENABLED` and a non-empty `…TUNNEL_ALLOWED_PORTS` | Historical ~16,000 LOC inventory: voice tunnel, private preview, simulator relay, direct machine RPC. This is not the current speech enablement contract. |
| Any configuration | ~5,500 LOC stays dark — see below. |

In 0.3 development, binary speech relay instead consumes the canonical voice relay feature
and application caps plus socket-bound grant signing. It does not require a non-empty TCP
port allowlist. Voice is dispatched inside the daemon.
Its payload privacy follows Account mode through a daemon-issued stream key; see
[Encryption: daemon speech stream payloads](encryption-wire.md#daemon-speech-stream-payloads-03-development).

Of the three subsystems the audit recorded as permanently dark, **one has been fixed, one is being
deleted, and one is still dark**:

- **PMS-9 observability (~3,031 LOC across four codebases)** — **no longer dark.** It was
  unreachable at every configuration because its gate had no writer. `resolvePeerMediationFeature`
  (`apps/server/sources/app/features/peerMediationFeature.ts`) is now registered in
  `apps/server/sources/app/features/catalog/serverFeatureRegistry.ts` and resolves
  `machines.peerMediation.observability` from
  `HAPPIER_FEATURE_MACHINES_PEER_MEDIATION_OBSERVABILITY__ENABLED`, failing closed when the variable
  is absent or malformed (`readPeerMediationFeatureEnv` in `catalog/readFeatureEnv.ts`).

  It is a **child gate**: grant signing must resolve first, or dependency closure forces it off
  regardless of the variable. Its `disabledReasons` name which half failed —
  `peer_mediation_grant_signing_unavailable` for the parent,
  `observability_disabled_by_server_policy` for the child variable.

  The two engine copies were also consolidated into the single protocol owner under DEC-8, which
  fixed two real drifts: the daemon copy collapsed every non-machine scope into one bucket, and both
  copies summed cumulative byte gauges instead of taking the latest sample.

  In the 0.3 development implementation, daemon collection consults the current cached, parsed Home
  `machines.peerMediation.observability` setting for every publication, using the same availability
  decision as reads. Missing or disabled settings retain no new events. One startup-owned store
  serves the relay writers and snapshot/subscription readers; bootstrap does not create an unread
  fallback store. Changing the setting does not replace that store or orphan existing subscriptions.

  Server collection uses the canonical live Home decision as well, including deployment locks and
  dependency closure. Its current writers emit lifecycle, denial, and HTTP/WebSocket boundary events,
  not an observation for every valid forwarded frame. Home reads and publication are ordered at the
  shared emitter: a delayed start decision must not publish after a terminal event and revive the
  flow projection. An unavailable Home decision drops that observation and logs a warning; the next
  event can recover. Socket subscription admission also reads the live Home setting; unsubscribe or
  disconnect cancels admission while its Home read is pending. Published deltas use the collector's
  Home decision and keep their synchronous principal/scope authorization, without a second Home read
  per subscriber. Existing scope and redaction adapters remain in place.

  **Honest limit:** the state is now reachable and readable, but **no first-party UI renders it**.
  Reaching it means the socket subscription (`peer:observability:subscribe:v1`) or the
  `peerMediation.observability.snapshot` daemon action — not a screen.
  In 0.3 development, Session Details does not subscribe automatically: its unused diagnostic
  state/scope threading, Profile subscription and preview-proxy selector chain have been removed.
  Explicit diagnostic Actions and the core collector remain available under their existing policy.
- **Managed local services (~554 LOC)** had no producer for any mutator, and `source:'managed'` is
  structurally impossible on the wire (`LocalServiceInventorySourceV1Schema` in
  `packages/protocol/src/local/services/inventory/v1.ts` is `z.enum(['detected'])`). The spine is
  being removed under DEC-6; the UI half
  (`apps/ui/sources/sync/domains/local/services/managed/**`) is gone — verified absent 2026-08-23.
- **`lan_direct`** is still declared in the route-kind enum with no producer anywhere.
  `tailscale_serve_direct`, by contrast, is live for bounded transfer
  (`apps/ui/sources/sync/domains/transfers/runtime/transferRuntime/availability/machineDaemonTransferState.ts`).

## 4. Surfacing: which prerequisite failed

`capabilities.localServices.{preview,publicPreview}.disabledReasons` had **zero** production readers
until 2026-08-23; the client showed one generic sentence for ten distinct causes (nine codes, with
`disabled_by_server_policy` meaning a different thing under each node). The reader is
now `useLocalServiceCapabilityDisabledReasons` in
`apps/ui/sources/components/sessions/localServices/useLocalServicePublicPreviewFeature.ts`, called
once by `LocalServicesSurfaceHost` and passed down to the rows; the copy owner is
`CAPABILITY_DISABLED_REASON_KEYS` in
`apps/ui/sources/sync/domains/local/services/publicPreview/presentation.ts`.

There are three separate reason vocabularies on this path, and they must not be merged:

| Vocabulary | Producer | Consumed by |
| --- | --- | --- |
| `LocalServicePreviewDiagnosticV1['code']` (closed enum) | daemon and server preview runtimes | `PUBLIC_PREVIEW_DIAGNOSTIC_REASON_KEYS` |
| `diagnostic.details.reasonCode` (free string) | e.g. `apps/server/sources/app/local/services/public/runtime.ts` | `PUBLIC_PREVIEW_POLICY_REASON_KEYS` |
| `capabilities.localServices.*.disabledReasons` (free string) | `resolveLocalServicesFeature` | `CAPABILITY_DISABLED_REASON_KEYS` |

The capability field is `z.array(z.string())` on the wire
(`packages/protocol/src/features/payload/capabilities/localServiceCapabilities.ts`), so a code from a
newer server is expected: the client drops what it does not recognise and falls back to its generic
sentence rather than rendering a raw identifier. The cost of that graceful degradation is that a
code added on the server and not mapped in the client is **silent**, which is what the
"covers every reason code the server can emit" test in `presentation.test.ts` exists to catch.

`disabled_by_server_policy` means "the private preview feature is off" under `preview` and "the
public exposure feature is off" under `publicPreview`, which is why the capability map is keyed by
node.

### Machine-local service annotations (0.3 development)

The daemon inventory registry owns Label and Forget. It publishes the complete
annotation file through the existing atomic JSON writer before acknowledging a
mutation or publishing its in-memory result. Write failures propagate without
changing the current annotations. Forget is scoped to the endpoint's address and
process run: elapsed time or the number of other forgotten entries does not undo
the user's choice. A proven different process run makes the endpoint visible again.
The persisted V1 annotation shape is unchanged.

Successful Forget returns the suppression key through the existing Forget action.
The Services surface offers Undo in the existing presentation notice; it sends that
key back to the same machine's action owner, even after the row disappears. Undo
uses that suppression key as its target identity, and mismatched keys are refused.
It persists removal of the suppression before publishing the latest scan, rather than
reviving the old row. A failed Undo remains visible through the notice owner.

Services Open uses the existing browser workspace binding's typed outcome. An
admitted target reports success to the shared service-action runner; an unmappable
target reports refusal without navigating. Admission is not a claim that the
preview page has loaded. Null or missing action results still fail in the shared
classifier.
The Project Services page opens into the Project's details pane on desktop and
its dedicated Browser workspace on phones. The Project details renderer consumes
the same live preview snapshot and Home as its opener.

### Cross-replica TCP relay ownership (0.3 development)

`machineSocketOwnershipRegistry.ts#readOwner` resolves the current Machine socket
before `relayCoordinator.ts` discovers its authenticated Account/type/installation
through `socketRoomDiscovery.ts#readSocketRoomSnapshot`. Only positive evidence for
that exact socket can admit a partial snapshot. A missing owner or an unanswered
target refuses OPEN; an unrelated silent replica cannot choose or veto the owner.
Viewer grants use the same snapshot owner to verify an exact user-scoped socket
and Account. Partial absence never proves viewer ownership.

The relay coordinator reserves the existing single-use Redis grant provisionally,
attaches that exact socket, rechecks ownership and commits the grant before OPEN.
Ownership is checked again after commit returns, so withdrawal during the Redis
command refuses OPEN and detaches the socket while retaining the spent grant.
The relay handler retains its current-installation checks before and after admission
and for subsequent frames. Attachment and shutdown settlement use correlated
server-only V2 control messages, matched to the attachment and owning coordinator;
they do not await a cluster-wide acknowledgement census. The existing five-second
peer-operation boundary is retained. Failed or late attachment unwinds through the
same detach owner. There is no discovery retry or additional ownership store.

These control messages require current participating API servers; older servers
without the V2 handler fail unavailable for this operation. Client tunnel envelopes,
grant signatures and stored data are unchanged. This does not change the native
Iroh Machine carrier or claim availability during a Redis outage.

## 5. Team Provider broker application path (development only)

The Team credential broker reuses the exact-Machine transport substrate, but it is not a generic
peer-mediation route and must never enter the same-Account peer control plane. The Home's Team
credential admission owner first binds the current resource, accountable Account, Session or
execution run, broker Machine, request facts, and one application target. The transport carries
that typed application request to the exact Machine; the broker handler may reach only the managed
Provider endpoint access selected by the binding. It cannot select an arbitrary loopback port,
open SVC09 directly, or reinterpret the request as a peer-mediation operation.

The server-relayed Provider application uses its request cancellation and operation
lifecycle. Its signed authorization accepts absent idle/duration budgets; framing
bounds and grant expiry still apply. Explicit application budgets remain readable,
but the transport does not manufacture a deadline for the containing operation.

The Home broker-open response carries the target's complete canonical endpoint
descriptor, including its relay URLs and direct-address hints. The strict
response requires its descriptor identity to equal the target EndpointId; the
shared ordinary-daemon/Runner opener also checks that target against the signed
broker authority. Hints select contact paths, never a different identity or
application authority.

Native `machine/1` ingress keeps same-Account grants, Team broker authority and
activation-readiness authorization distinct. After verification, one admission
owner validates the fixed application target, creates or retains its first-bytes
capability, tracks proxy custody and returns the bodyless authenticated endpoint
echo. Request cancellation covers proxy binding through the admission reply, so
an aborted, unclaimed stream cannot leave a listener behind. Prepared finite
transfers retain their own listener admission rather than acquiring a second
capability.

Authority is admitted per job, not captured once when a connection factory is constructed. Each
admitted stream rechecks its authenticated transport context, route grant and grant lifetime; the
broker open admitted resource, source, placement, Session/run binding, policy and accountable Account
for the job. Each request then checks only that the admitted job is still active (signed credential
epoch, resource revision, Session turn or Run occurrence) and admits its usage.
Reusing or multiplexing a connection must not exchange headers, identity, or usage attribution
between streams. An already admitted upstream request may finish after later revocation. Revocation
withdraws the custodian's route on the Team-change wake (retained revalidation), so a new request
cannot reach the source; every request still passes the active-job admission before the broker
starts or joins any managed source custody, so a refused request materializes nothing. A Home refusal that means the
operation itself lost its authority (`resource_forbidden`, or an ended/unknown execution run)
retires that operation's custody; a reached limit, turn boundary or unreachable Home does not.

The route grant signs the operation's identity only: resource, source revision, application,
initiator, consumer and target Machine. The model, reasoning effort and resource revision are
request facts, not signed identity: one open serves every model the resource currently allows, and
the broker's single request-policy owner evaluates each request's model against the resource policy
at the revision the Home confirms is current, so a model dropped from the allowlist is refused on
the next request. An execution run's operation is authorized on the provider-model selection its
own Run owner attests with its currentness, or on its parent Session's accepted selection when the
Run selected nothing and inherits it; the resource an open names never substitutes for either.

The route grant's expiry bounds new work, not the operation. A stream admitted after the grant
expired can only release the exact Session/run claim that grant names (the carrier's DELETE close);
every other request on it is refused with `grant_expired` before policy, admission or source
custody. A live operation that needs a new inference stream obtains a fresh grant from the Home.

Broker readiness is a content-free, non-inference activation exchange. It can establish only that
the exact application handler for the selected target is installed and eligible; it does not grant
resource access or prove a Provider request will succeed. Current 0.3 source still requires the
composed exact-Machine request, cancellation, recovery, and live UI gates before this development
path may be described as available.

The current Temporary-computer readiness carrier is a distinct
`provider_broker_readiness` arm of the strict `happier/machine/1` admission union. Its dual-signed
request is the exact broker-open witness: it binds the Home and activation, sealed launch-manifest
commitment, resource, Agent target and protocol, Runner installation plus native initiator EndpointId,
and broker Machine plus native target EndpointId. Native Iroh supplies the authenticated remote
EndpointId independently; target admission compares that observed identity and its own current
EndpointId with the signed witness before selecting the fixed readiness application. The readiness
arm cannot be passed to the inference handler.

Admission forwards the strict signed envelope to the Home's currentness owner once. The existing
readiness application returns that typed result to the Runner, including a request to reconnect
a credential. When the Home reports availability, the application checks local currentness before
replying. The exchange carries no prompt, model request, credential, local bearer,
or arbitrary destination. Closing it retains no tunnel or service lease for later Session use. Final
materialization consumes the same signed witness and independently rereads the current resource,
selection binding, broker endpoint, source revision, consent, and installation facts before
committing the Machine and Session. A later Provider open still performs its own current admission;
readiness is not a retained authorization for that effect.

## 6. Public exposure Settings and prerequisites

Public exposure follows the canonical Home Settings decision represented by
`localServices.publicPreview`; its transport, signing, origin, authorization and abuse-control
prerequisites still apply (§2). Access-time authorization and the dedicated public origin remain
runtime requirements, not optional review controls.

PLAN §9.3 AMD-2026-09-30 supersedes DEC-7's additional “off until independent review” availability
condition. Review and composed live validation provide evidence; they are not another runtime gate.
This page describes development-only 0.3 source, not a released availability claim.

## 7. Known spec/implementation divergences

Recorded here for lane D3, which owns the packet amendments. Each was checked against code:

| Packet claim | Code |
| --- | --- |
| PMS-6 §5.1 requires grant revocation | **Withdrawn.** The revocation registry and daemon revocation-id threading are removed. Direct admission uses the current `verifyDirectRouteGrantV2` owner in `verifyDirectRouteGrant.ts`, with signed scope, expiry, ephemeral possession and the existing consumption owner. `grant_revoked` remains passive reason vocabulary; it does not create a revocation mechanism or justify old-component negotiation. Amendment and reinstatement condition: the S-4 block in `PMS-6.md`. |
| PMS-9 REQ-9-08 requires subscription gap recovery | The UI subscription marks a sequence gap stale and requests a new snapshot through the existing `peer:observability:subscribe:v1` event. Further deltas wait for that snapshot; contiguous deltas then resume. Duplicate receipts are ignored. No recovery wire field or retry timer is added. |
| PMS-1 moves endpoint publication into the substrate | the substrate listener hard-codes `routeKind:'loopback_direct'`; the real Tailscale listener still lives at `apps/cli/src/machines/transfer/tailscaleTransferServeLifecycle.ts` |
| The protocol declares five flow kinds | the substrate package models four; `voice_media` is omitted from `activeFlows` |
| PMS acceptance gates | they are `test -f` / `rg` assertions, so they pass while the behaviour they name is skeletal |

## Live-stream payload privacy (0.3 development)

The `machines.liveStream.v1` socket carries explicit mode-bound payloads. Frames use
`payload: { t: 'plain', v: <base64> }` or `payload: { t: 'encrypted', c: <ciphertext> }`;
input sidebands use the same envelope with the complete typed input object inside the
plain branch or ciphertext. Raw `payloadBase64` and raw sideband input are process-local,
not accepted relay wire shapes.

Protocol's `stream/payloadV1.ts` is the sole framing and authenticated-binding owner.
The daemon seals before socket emission with its verified Machine content codec; active
and scoped viewers share `stream/socketTransport.ts` and the existing Machine encryption
owner. E2EE opening verifies the authenticated routing, viewer, stream and frame headers
before dispatching decoded content, including the optional typed `codecId` carried by capture.
Wrong mode, unavailable material, failed authentication
or substituted scope produces a typed failure and no frame/input delivery; a valid stream
scope receives a terminal stop rather than silently remaining frozen.

The relay reads persisted Account mode at stream admission, rejects mode/content
mismatches, routes opaque ciphertext and meters its actual decoded transport byte length.
It has no content key or frame/input decoder. Plain Accounts need no encryption material.
This is current development wire behavior, not a claim of released availability or completed
loaded-runtime certification. See [Encryption](encryption.md) for key ownership and framing.

## 8. Related

- `apps/docs/content/docs/self-hosting/local-service-previews.mdx` — the operator-facing guide.
- `docs/feature-gating.md` — how server gates and capabilities are resolved and consumed.
- `docs/compatibility.md` — wire and persistence compatibility rules for these seams.
