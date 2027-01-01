# Organization policy

Organization policy supplies local defaults and locks for enrolled mobile clients, the Tauri desktop app, and the CLI/daemon. It keeps Account-service selection, Home selection, Personal Home admission, feature decisions, and local Iroh relay configuration at their existing owners.

**Release basis:** unreleased 0.3 development. The operator guide is [Organization policy](../apps/docs/content/docs/self-hosting/organization-policy.mdx).

## Scope and authority

The system administrator supplies a machine JSON file or a device-channel macOS managed preference. The desktop and CLI/daemon read local sources at startup. The mobile App reads its own OS-managed configuration before selecting a Home. The browser can read the selected Machine's published summary. Each full policy stays on the device that received it.

Policy does not distribute itself, protect against a modified binary, or replace filesystem administration. Administrators must control the file and its parent directory. The file contains no credentials, tokens, private keys, or other secrets.

Account service, Home, and Iroh transport relay remain separate destinations. Selecting an Account service does not select a Home. Configuring Iroh relays does not select either service or Home.

## File boundary and lifecycle

| Platform | Machine policy file |
| --- | --- |
| macOS | `/Library/Application Support/Happier/policy.json` |
| Linux | `/etc/happier/policy.json` |
| Windows | `<KnownFolder ProgramFiles>\Happier\policy.json` |

Windows resolves the operating system's Program Files known folder. On macOS, the CLI and desktop read `OrganizationPolicy` from the device-wide `/Library/Managed Preferences/dev.happier.app.plist` via `/usr/bin/plutil`. The process accepts a managed string containing policy JSON. Group Policy template output and registry ingestion remain pending the Windows Group Policy editor-to-registry verification.

The Rust desktop adapter supplies file and managed-preference observations through the existing `web_runtime_config.rs` initialization script. The CLI observes the same sources at `Configuration` construction. Both pass those observations to `resolveInstalledOrganizationPolicy`, which selects the effective source and decodes one policy document. The macOS managed source takes precedence when present, including when invalid. An existing fallback file is recorded as shadowed. Each process retains its startup result through reconnect.

If both sources are absent the Machine is unmanaged. A present unreadable or invalid source resolves to a typed invalid result. Reads occur at process startup and explicit operator inspection.

## Managed phone lifecycle

Android delivers `organizationPolicyJson` through app restrictions. iOS and iPadOS 18.4 or later deliver the same string in a ManagedApp configuration plist. Both feed `resolveInstalledOrganizationPolicy` with a mobile source observation. The App registers its native router synchronously and resolves the policy before selecting Home credentials or preparing a protected request. When the OS delivers a configuration change, the App reads the current observation again and refreshes the open certificate control for the affected Home origin. If policy locks the identity and the device grant is unavailable, the control shows IT recovery and clears its previous personal certificate display. A failed policy read surfaces the policy diagnostic.

An iOS simulator can't receive a ManagedApp deployment and its ManagedApp never answers the first read, so the App skips the read there, in development and Release builds. Verify managed configuration and managed identities on an enrolled physical device.

The certificate endpoint resolves the applicable Home or Account Service reference through the native grant provider. It scopes the association to the HTTPS origin and the policy entry. Android uses a KeyChain alias authorized for the app in its device profile. iOS uses the ManagedApp identity identifier. The native adapters retire access when the OS withdraws the grant and create a fresh endpoint when a new leaf is observed. Personal credentials remain under the local selection owner. The development implementation still requires enrolled-device verification and a managed proxy path.

## Schema owner

`packages/protocol/src/organizationPolicy/organizationPolicyV1.ts` owns the strict, versioned Zod schema, parsing result, errors, and lock metadata. Shared profile field definitions live alongside it in `buildDefaultProfile.ts`. The existing `resolveBuildDefaultProfile` API in `packages/cli-common/src/happierCloud.ts` consumes and re-exports those definitions; policy does not introduce a competing profile parser.

All versions require a nonempty `organization`. Optional `supportUrl` supplies the organization's support destination. Version 1 retains its shape. Version 2 requires `sessionDefaults: { values, locked }`, whose values use `ManagedSessionDefaultsV1Schema`. Version 3 supports optional `sessionDefaults` and optional Agent/permission `limits`. Unknown fields, feature ids, unsupported versions, malformed URLs, inconsistent relays, and locked permission defaults above the ceiling are invalid.

Version 4 adds the optional `signInMethod` and `clientCertificate` fields to each HTTPS Home or Account Service entry. The sign-in preference applies to the complete endpoint, including its mount path. The App and interactive Account Service CLI can suggest an offered login at that endpoint. The person chooses whether to sign in. It also adds `home.team` and `plugins`, described under [Home](#home) and [Plugins](#plugins).

The desktop and interactive CLI derive the certificate selector's origin from its entry, including its port. Home and Account Service resolve their own entries. The reference stays on the Machine and inspection projects only the lock. A locked managed selector whose identity is unavailable blocks the route before file selection. Follow the operating system's certificate recovery steps or contact IT.

The 0.3 native computer path resolves the local grant before opening an authenticated connection. The operating system or managed key provider signs the TLS handshake. Requests and sockets use the same scoped certificate transport. A separately authorized origin needs its own pairing. The native transport verifies the gateway and puts the Home TLS connection inside the selected CONNECT route when the operator's proxy configuration requires it. Proxy authentication uses the proxy connection and the Home key signs only the Home handshake.

The reference format depends on the signed-in user's certificate provider:

- Windows uses the 40-character hexadecimal certificate thumbprint in `CurrentUser\My`. The certificate must have an accessible CNG signing key.
- macOS uses `keychain:<absolute path>#<exact certificate label>`. Unlock that keychain and grant the Happier process access to the matching private key.
- Linux uses a PKCS#11 URI with `token` and `id` for a provider installed through p11-kit. Use `serial` to distinguish otherwise identical tokens. For a provider without a protected PIN prompt, a `pin-source=file:///...` URI can identify a local PIN file readable only by the operating user. The policy contains the reference, with the PIN provisioned independently on that computer.

The installed daemon continues to use the service identity and its file permissions. An interactive certificate grant cannot satisfy an unattended service's identity requirement. The policy observation is loaded at process startup. A new certificate behind a retained native reference is resolved at the transport's next refresh or reconnect.

For the exact accepted field shapes, use the schema owner rather than maintaining a separate settings catalog here. A complete deployment example appears in the operator guide.

## Precedence and projection

For fields with defaults and locks, effective precedence is:

```text
built-in < baked build default < organization policy default
         < explicit user choice < organization policy lock
```

A policy default fills an unset choice. Each supplied `accountService`, `home`, or `personalHome` field requires an explicit boolean `locked`: `false` supplies a default; `true` fixes that field's effective value and refuses selection changes at its existing owner. Policy does not overwrite saved user choices with its projected values; setting the lock to `false` or removing the field and restarting restores normal selection precedence. A completed sign-in is a choice of its own: signing in while an `accountService` is locked saves that service as the person's selection, so it stays selected after the lock is gone.

Feature denies and forced relay configuration have their own semantics below. They are not editable defaults.

### Session defaults

Version 2 uses the shared managed-defaults schema for Session placement, per-Agent permission intent and model selection, approval profiles, and per-purpose connected-service defaults. A declared field does not by itself establish a live consumer. Each consumed field resolves from highest to lowest priority: a locked organization policy value, an explicit caller or draft choice, the person's selected-project default, the selected project's shared default, a deliberately saved member default, an unambiguous Group value, a Team value, a Home value, then an unlocked organization policy value. The `settings` map holds work settings; a Team's fixed value and choices made on a step, Workflow, Bot or Preset also take part in their order, which [Managed Session defaults](teams.md#managed-session-defaults) describes. The two project layers are an unreleased 0.3 implementation; their storage and context owners are described in [Managed Session defaults](teams.md#managed-session-defaults). Conflicting Group values fall through to the Team and lower layers. A lock applies only to fields supplied by that policy. A locked `approvalInvolvement` level fixes how much the Agent asks; for the permission mode it is an upper limit, so a stricter mode or approval profile a person chose stays.

Team and Group defaults preselect choices without locking controls or writing Account preferences. The exception is a work setting the Team stores in `fixedSettings`: it outranks every choice except a locked policy value. Explicit draft, profile, and Account permission choices remain personal choices; an implicit permission fallback does not outrank managed defaults. The new-Session permission owner applies later-arriving managed context while preserving authored intent and enforcing policy locks. The policy file keeps its desktop-only startup lifecycle; browser and mobile clients do not acquire a machine policy through Team defaults.

The daemon applies Version 3 limits to the resolved Agent and permission intent at the new-process boundary. The pure protocol evaluator compares Agent identity through the catalog matcher and permission intent through the shared privilege comparison. A refusal carries the policy field and, for invalid policy, its issue code.

### Account service

`resolveSelectedAccountServiceEndpoint` owns the effective Account-service endpoint. An unlocked policy endpoint supplies its default; an explicit saved selection wins. A locked endpoint wins over saved or caller-supplied alternatives, and `setAccountServiceEndpoint` refuses a selection change while locked.

Selection continues through the existing Account-service discovery and sign-in flow. Policy does not migrate identity or grant access to an alternate service.

### Home

`readConfiguredServerUrlEnv` owns the configured Home URL input. A policy default participates below explicit choice; a locked URL feeds the existing setup policy's `enforcedServerUrl`. Home selection paths, including URL/QR entry, tabs, and environment configuration, consume that owner instead of deciding a separate exception.

The lock constrains selection. It does not stop or delete an existing Home, rewrite its identity, or remove its data.

`home.team` names a Team on that Home. It grants nothing: the file lies on the person's computer, so the Home's own Team admission (company sign-in, directory sync or invitation) stays the only authority. `readOrganizationTeamSignIn` turns the name into the existing Team sign-in route for the matching Home only. Welcome offers that route as a door, which also covers a Home whose only way in is the Team's, and `resolvePostAuthLanding` opens it after a sign-in that has no destination of its own.

### Plugins

`plugins.catalog` is one more source in `listRegistrySourcesV1`, with origin `organization`. The policy accessor normalizes its URL before any consumer derives the source ID. It is read from the policy and never written to the Account, so the Store, the CLI and Agents list it through the one registry host and it disappears with the file. The administrator's choice of catalogue also covers the npm registries its listings name, so `resolveMarketplaceArtifactAccess` asks for no registry profile there; a sign-in or a private network address still needs one.

`plugins.required` and `plugins.blocked` hold plugin ids; a plugin in neither is optional. `getOrganizationPolicyPluginRule` answers which rule applies, and two existing owners use it:

- `resolveBundledPluginEnablement` joins the Account's, the Machine's and the organization's facts when declarations are admitted. A blocked plugin, bundled or installed, is withdrawn with `organization_policy_plugin_blocked`. A required one is on whatever the Account or Machine switch says; and a "Who can use it" limit to some Projects doesn't apply here; the Account's own values stay, because they speak for the person's other computers.
- The daemon's plugin change service refuses a change once at admission, for the App, the CLI and Agents alike: `organization_policy_plugin_required` for turning off, uninstalling or removing trust, `organization_policy_plugin_blocked` for installing, updating or turning on. An invalid policy withdraws no plugin. It may block the very plugin somebody adds, so the service refuses only a plugin without a trusted installed record, with `organization_policy_invalid`; updating and turning on an installed plugin goes on. The preparers read that record (`alreadyInstalled`), never the request.

`requiredPlugins.ts` asks that same change service to install or turn on what is missing, at daemon start and at each Session start. The company's decision stands in for the person's trust review. A failure is a warning in the daemon log; it never stops the daemon or the Session.

Plugins are trusted code. These rules are a choice made at installation and at load. They are no sandbox.

### Personal Home

`resolvePersonalHomeAdmission` in `setupSurfacePolicy.ts` owns `auto`, `offer`, and `off`. It combines the existing platform and setup-policy facts with the effective profile/policy value. Automatic bootstrap requires `auto`; `offer` exposes the full Personal Home bootstrap when chosen; `off` prevents new local Personal Home installation.

Existing Home lifecycle and recovery remain available. A policy change does not stop or delete an already installed Home. Allowing organization policy to choose `off` is an owner assumption pending veto, recorded in the approved synthesis; its scope is new installs only.

The local `relayHostEngine` also consumes the startup policy through its existing `localInstallPolicy` input at the install boundary. It rejects a fresh Personal Home install for an invalid policy or effective `off`, while retained Home purpose or preserved data keeps existing-runtime lifecycle and recovery separate from new installation.

### Features

`features.deny` adds deny-only input to the existing UI and CLI build-policy owners. It cannot force a feature on or fabricate a server-enabled bit. The canonical feature decision engine still applies server narrowing and feature dependencies. See [Feature gating](feature-gating.md).

### Iroh relays

`relays` is forced configuration for the local Home/daemon, projected into the existing `IrohRelayEnvConfig` contract. `automatic` can carry a configured relay URL list; `disabled` cannot carry relay URLs. This does not disable ordinary Home/server connectivity.

`resolveDaemonServiceIrohRelayConfig` gives the startup policy priority over process and installed-service inputs. The local `relayHostEngine` applies the same forced relay settings to its install environment. Neither consumer reparses the policy file.

The policy does not implement relay defaults, editable user-added relay lists, or restrictions on the desktop's peer candidates when connecting to other people's Homes. The existing Iroh owner remains responsible for transport behavior.

## Invalid policy and locked presentation

Invalid policy produces a visible typed diagnostic. First-run installation and Account-service/Home selection fail closed until the file is corrected or removed and the owning process restarts. Other runtime and recovery paths continue; invalid policy is not a reason to exit the whole app or daemon.

Lock metadata comes from the owning projection. Governed fields show their effective value and omit choices that cannot succeed. The shared affordance displays **Managed by {organization}**, exposes an accessible explanation, and offers `supportUrl` when supplied. Consumers do not infer a lock from a URL or reparse the document.

Action diagnostics distinguish `organization_policy_invalid`, `organization_policy_locked`, `organization_policy_off`, `organization_policy_plugin_required` and `organization_policy_plugin_blocked`. Policy inspection and launch decisions project schema paths and issue codes. Native paths and rejected document values stay out of those results.

## Inspection and templates

`policy.show` and `policy.check` return the normalized projection with source provenance, lock keys, and limits. It includes endpoint origins and declared Session-default field names. The receiving Machine reads its startup snapshot; checking supplied draft JSON passes those bytes to the same parser. The local compiled CLI leaves run offline and load the effective installed policy only when the command needs it.

`policy.templates --format mobileconfig` serializes one validated document into the Apple managed-preferences payload. The CLI can emit it to stdout or create it in an operator-selected directory. It does not install profiles. The Windows formats remain unavailable until their Group Policy registry representation is verified.

## Verification boundary

Owner-level coverage must distinguish absent, default, locked, lock removal, invalid, and bypass attempts. The composed implementation check starts the Linux desktop with no file and then with a locked file, and exercises the reachable Account-service, Home, and Personal Home paths.

macOS/Windows startup absence cost and signed-installer behavior are named release checks. They are not implied by source tests or a Linux desktop run. There is no measured zero-cost startup claim.

## Related

- [Feature gating](feature-gating.md) — feature catalog and decision engine ownership.
- [CLI architecture](cli-architecture.md) — Configuration and daemon lifecycle.
- [Organization policy operator guide](../apps/docs/content/docs/self-hosting/organization-policy.mdx) — deployment and recovery.
