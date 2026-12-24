# Managed Lima networking and file watching

`apps/stack/scripts/utils/managed_lima/profiles.mjs` owns network policy for
both controller and worker VZ guests. New instances include `vzNAT`; retained
instances change only through the explicit `network apply --force` command.
`lifecycle.mjs#applyManagedLimaNetworking` owns stop → network-only edit → start
and native configuration/power readback. The controller command wraps that
owner with its existing SSHFS and service-tunnel teardown/startup. Ordinary
start, recovery, doctor, and resource edits leave retained networks unchanged;
missing native NAT is not a new health failure that blocks existing commands.

The external basis is [Lima's VMNet contract](https://lima-vm.io/docs/config/network/vmnet/)
and the installed v2.0.3/v2.1.0/v2.2.0 source: added networks default to metric 100,
usernet uses 200, and VZ retains its usernet device beside native NAT. The
usernet subnet still carries host/DNS access. The forwarding configuration is
preserved, and Stack service/Mutagen SSH transport keeps its existing owners.
The installed versions pin gvisor-tap-vsock v0.8.7/v0.8.8/v0.8.9, whose TCP forwarder
admits 10 incomplete connection attempts; this is not an established-connection
limit. Incident counts alone do not prove its saturation.

CLI boundary fixtures cover network generation, explicit authorization,
idempotence, route-priority correction, retained configuration, and edit failure.
Live proof requires an owner-scheduled VM restart: record the Lima version and
instance/store, apply once, check the native default route plus usernet's
connected route, resolve DNS/`host.lima.internal`, probe SSH and actual Stack
tunnels, and confirm Mutagen reconnects. Do not restart a VM to satisfy a source
lane's tests. Operator steps and guest Tailscale identity are documented in the
[development VM guide](../../docs/content/docs/hstack/dev-vm.mdx) and
[worker guide](../../docs/content/docs/hstack/dev-targets.mdx).

`apps/stack/scripts/provision/linux-inotify.mjs` owns the owner-approved
inotify policy: `max_user_instances=1024`, `max_user_watches=2097152`, and
`max_queued_events=131072`, retaining any higher live limits. Managed guest provisioning invokes it outside
toolchain readiness; Linux/WSL `dev-targets host prepare --inotify` embeds it in
the existing one-sudo preparation session. The values provide headroom for the
measured 0.3 development fleet's 221,994 watches across 124 instances and a
16,803-watch CLI/server stack. OS-boundary fixtures execute the real shell policy against
isolated sysctl/file adapters and assert the persisted file, live value,
repeat behavior, and combined sudo scope. Live boot persistence still requires
the owner's post-restart readback; sysctl.d is a boot input on systemd guests,
not proof that every WSL init loads it. Removal is documented in both guides.

In 0.3 development, `devReloadCoordinator` owns one source observation service
per watch-mode stack. Native events invalidate `watchSignature` observations;
runtime source fingerprints consume those observations with their existing
encodings. A burst reaching half the actual Linux queue capacity recrawls once
after it settles. The default five-minute safety check stats known inputs
sequentially and only re-enumerates changed directories; generation activation
also checks known metadata. Successful server and daemon source snapshots close
their preparation watchers and retain no periodic source observation.

