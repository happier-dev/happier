import type { AgentProviderBindingAdapter } from './providerBinding.js';
import type { AgentLaunchEnvironment, AgentSessionProviderBinding } from './session.js';
import type {
  AgentTerminalSessionStateUpdate,
  AttachSessionMetadata,
  RuntimeDescriptorV1,
} from './projections.js';
import type { ManagedExecutableRef, QualifiedConnectedAccountPurposeV1 } from '@happier-dev/protocol';
import type { AgentCloudPayerScopeV1, AgentCloudSupportV1 } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import type { AgentModelsProbeObservation } from '@happier-dev/protocol/capabilities';
import type { JsonValue } from '../identity.js';
import type { HttpService, PluginJsonRpcClient } from '../services/io.js';
import type { ManagedServiceHandle, ManagedServiceSpec } from '../managed-services/contract.js';
import type { AgentConnectedAccountContinuityV1 } from './connectedAccountContinuity.js';
import type { ConnectedAccountsService } from '../services/connectedAccounts.js';
import type { AgentSessionModelOption, AgentSessionModelsSnapshot } from './context.js';
import type { AgentAcpRuntimeOptions } from './acp.js';

/**
 * Secret-free connected-service selection supplied to an Agent daemon spawn
 * hook for the Session being launched. Credential material remains in the
 * bounded environment projection; this records only the selected source and
 * profile/group identity.
 */
export type AgentDaemonSpawnConnectedServiceBindingV1 =
  | Readonly<{ source: 'native' }>
  | Readonly<{
    source: 'connected';
    selection: 'profile';
    profileId: string;
  }>
  | Readonly<{
    source: 'connected';
    selection: 'group';
    groupId: string;
    profileId?: string;
  }>;

export type AgentDaemonSpawnConnectedServicesV1 = Readonly<{
  v: 1;
  bindingsByServiceId: Readonly<Record<string, AgentDaemonSpawnConnectedServiceBindingV1>>;
}>;

export type AgentDaemonResolvedToolV1 =
  | Readonly<{
    ok: true;
    command: string;
    args: readonly string[];
    source: 'system' | 'managed' | 'user_config' | 'unknown';
  }>
  | Readonly<{
    ok: false;
    reasonCode: 'tool_unavailable' | 'installable_unavailable' | 'unsupported' | 'aborted';
    errorMessage: string;
  }>;

export type AgentDaemonRunToolResultV1 =
  | Readonly<{
    ok: true;
    command: string;
    args: readonly string[];
    source: Extract<AgentDaemonResolvedToolV1, { ok: true }>['source'];
    exitCode: number | null;
    signal: string | null;
    stdout: string;
    stderr: string;
  }>
  | Readonly<{
    ok: false;
    reasonCode:
      | Extract<AgentDaemonResolvedToolV1, { ok: false }>['reasonCode']
      | 'execution_failed'
      | 'timeout';
    errorMessage: string;
    exitCode?: number | null;
    signal?: string | null;
    stdout?: string;
    stderr?: string;
  }>;

export type AgentDaemonSpawnDiagnosticV1 = Readonly<{
  code: string;
  message: string;
  detail?: Readonly<Record<string, unknown>>;
}>;

/**
 * Bounded host tools available while deciding whether an Agent spawn may
 * proceed. This is the complete tool surface for the hook; it does not expose
 * general daemon services or process custody.
 */
export type AgentDaemonSpawnToolResolutionContextV1 = Readonly<{
  signal: AbortSignal;
  resolveSystemTool(input: Readonly<{
    toolId: string;
    lookupNames?: readonly string[];
    sourcePreference?: 'system-first' | 'managed-first';
    reason: string;
  }>): Promise<AgentDaemonResolvedToolV1>;
  runSystemTool(input: Readonly<{
    toolId: string;
    lookupNames?: readonly string[];
    sourcePreference?: 'system-first' | 'managed-first';
    args?: readonly string[];
    cwd?: string;
    env?: Readonly<Record<string, string>>;
    timeoutMs?: number;
    maxStdoutBytes?: number;
    maxStderrBytes?: number;
    reason: string;
  }>): Promise<AgentDaemonRunToolResultV1>;
  resolveManagedInstallable(input: Readonly<{
    installableId: string;
    sourcePreference?: 'system-first' | 'managed-first';
    reason: string;
  }>): Promise<AgentDaemonResolvedToolV1>;
  diagnostics: Readonly<{
    info(input: AgentDaemonSpawnDiagnosticV1): void;
    warn(input: AgentDaemonSpawnDiagnosticV1): void;
  }>;
}>;

/**
 * Launch facts available to a registered Agent daemon spawn hook. The host
 * owns process creation and every supplied value is a bounded snapshot for
 * this one spawn decision.
 */
export type AgentDaemonSpawnRuntimeSelectionV1 = Readonly<{
  /**
   * Agent-owned runtime selection. The host transports this bounded snapshot
   * to the selected Agent but does not interpret its Agent-specific fields.
   */
  agentRuntimeSelection?: Readonly<Record<string, unknown>>;
  runtimeDescriptorV1?: Extract<
    AgentTerminalSessionStateUpdate,
    Readonly<{ fieldId: 'identity.runtimeDescriptor' }>
  >['value'];
  cwd?: string;
  directory?: string;
  env?: Readonly<Record<string, string>>;
  connectedServices?: AgentDaemonSpawnConnectedServicesV1;
  /** True only when this launch has an externally selected model binding. */
  hasExternalModelBinding?: true;
  /**
   * True when `env` can lack the Agent's sign-in because the Agent finds it at its own start: the
   * person exported it and picked nothing else, or typed it in their terminal. Never true for
   * another person's start that brings no sign-in.
   */
  readsSignInAtStart?: true;
  tools?: AgentDaemonSpawnToolResolutionContextV1;
}>;

export type AgentDaemonSpawnValidationResult =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; errorMessage: string; reasonCode?: string }>;

/**
 * Agent-owned spawn policy registered through `activate(api)`. The host binds
 * these callbacks to the active Agent generation before exposing them through
 * the catalog, so a retired generation cannot answer a later spawn.
 */
export type AgentDaemonSpawnHooks = Readonly<{
  resolveRuntimePrerequisites?: (
    params: AgentDaemonSpawnRuntimeSelectionV1,
  ) => Promise<AgentDaemonSpawnValidationResult>;
  augmentEnv?: (
    params: AgentDaemonSpawnRuntimeSelectionV1,
  ) => Record<string, string>;
}>;

/**
 * Plugin-produced facts used only by the host-owned provider CLI attach
 * surface. Session metadata remains the bounded attach projection; process,
 * health, credential, and connection custody remain with the host.
 */
export type AgentProviderCliAttachTargetV1 = Readonly<Record<string, string>>;

export type AgentProviderCliAttachTargetResolutionV1 =
  | Readonly<{
    ok: true;
    value: AgentProviderCliAttachTargetV1;
  }>
  | Readonly<{
    ok: false;
    reason: string;
  }>;

/**
 * Static Agent declaration for a host-created provider CLI attach surface.
 * All three callbacks are required so metadata and live reachability follow
 * one declaration rather than a plugin-owned executable surface.
 */
export type AgentProviderCliAttachReachabilityV1 =
  | Readonly<{ kind: 'http'; url: string }>
  | Readonly<{ kind: 'localSocket'; path: string }>;

export type AgentProviderCliAttachHostFactsV1 = Readonly<{
  /** Version text read from the exact CLI launch selected by the host. */
  cliVersion: string | null;
}>;

export type AgentSettingsSelectedSystemToolInputV1 = Readonly<{
  accountSettings: Readonly<Record<string, JsonValue>> | null;
  pluginSettings?: AgentCliSessionCommandPluginSettingsV1;
}>;

export type AgentSettingsSelectedSystemToolV1 = Readonly<{
  /** Static allowlist for a settings-dependent executable selection. */
  commandToolIds?: readonly string[];
  /** Selects one declared tool id; the host rejects values outside commandToolIds. */
  resolveCommandToolId?: (
    input: AgentSettingsSelectedSystemToolInputV1,
  ) => string | null | undefined;
}>;

export type AgentProviderCliAttachDeclarationV1 = Readonly<{
  resolveTarget(params: Readonly<{
    metadata: AttachSessionMetadata;
    fallbackServerBaseUrl?: string | null;
  }>): AgentProviderCliAttachTargetResolutionV1;
  /** Optional provider-owned argv used by the host to read the exact selected CLI version. */
  cliVersionArgs?: readonly string[];
  /** Non-secret values from the admitted Session launch for this Agent's attached CLI. */
  nonSecretLaunchEnvironmentKeys?: readonly string[];
  /** Static destinations for exact host-owned managed-service access. */
  managedServiceAccess?: Readonly<{
    /** Primary environment destination used to request the host-owned credential. */
    credentialEnvironmentKey: string;
    /** Additional provider-recognized destinations that receive the same exact credential. */
    credentialEnvironmentAliases?: readonly string[];
    resolveTargetBaseUrl(target: AgentProviderCliAttachTargetV1): string | null;
  }>;
  createArgs(
    target: AgentProviderCliAttachTargetV1,
    host: AgentProviderCliAttachHostFactsV1,
  ): readonly string[];
  resolveReachability(
    target: AgentProviderCliAttachTargetV1,
    host: AgentProviderCliAttachHostFactsV1,
  ): AgentProviderCliAttachReachabilityV1 | null;
}> & AgentSettingsSelectedSystemToolV1;

/**
 * Agent-owned CLI arguments after the host parser has consumed its generic
 * session flags. This remains data-only: an Agent can interpret its own
 * command arguments, but cannot receive raw argv, a dispatcher, or process
 * custody through this declaration.
 */
export type AgentCliSessionCommandParsedArgsV1 = Readonly<{
  startingMode?: string;
  directory?: string;
  resume?: string;
  agentArgs: readonly string[];
}>;

/** Exact non-secret Settings records owned by the Agent, kept scope-qualified. */
export type AgentCliSessionCommandPluginSettingsV1 = Readonly<Partial<Record<
  'account' | 'daemon',
  Readonly<Record<string, JsonValue>>
>>>;

/** Account intent applied to host-known native and materialized homes. */
export type AgentAccountSettingsContributionV1 = Readonly<{
  settingLocalIds: readonly string[];
  apply(input: Readonly<{
    pluginSettings: AgentCliSessionCommandPluginSettingsV1;
    targets: readonly Readonly<{ id: string; directory: string }>[];
  }>): Promise<JsonValue>;
}>;

export type AgentCliSessionCommandBuildInputV1 = Readonly<{
  isExplicitCliSubcommand: boolean;
  parsed: AgentCliSessionCommandParsedArgsV1;
  /**
   * Current Account settings already resolved by the host for this Session.
   * The Agent may interpret its own settings; it cannot read or mutate the
   * host settings store.
   */
  settings: Readonly<Record<string, unknown>>;
  /**
   * Exact Settings record for the owning Agent contribution. This projection
   * contains declaration defaults and persisted non-secret fields only; it is
   * intentionally separate from host Account settings so an Agent cannot
   * accidentally read a same-named field from the wrong scope.
   */
  pluginSettings: AgentCliSessionCommandPluginSettingsV1;
  /**
   * Current host-resolved launch environment for this Session. This is data,
   * not a process environment handle; process construction remains host-owned.
   */
  environment: Readonly<Record<string, string | undefined>>;
  /** Host-resolved source of the current Session start. */
  startOrigin: 'terminal' | 'daemon';
}>;

/**
 * Agent-specific Session options are a bounded JSON data projection. The
 * host still owns parsing, dispatch, Account/settings resolution, Session
 * creation, and process custody. `resume` opens that Agent conversation;
 * `startNotice` is one line the host prints in the terminal before the start.
 */
export type AgentCliSessionCommandOptionsV1 = Readonly<Record<string, JsonValue | undefined>>;

export type AgentCliSessionCommandBuildOptionsResultV1 =
  | Readonly<{
    ok: true;
    options: AgentCliSessionCommandOptionsV1;
  }>
  | Readonly<{
    ok: false;
    errorMessage: string;
  }>;

/**
 * Optional Agent declaration for the host-owned `happy <agent>` session
 * command. Static flags describe only Agent-native forwarding; the optional
 * callback turns parsed Agent arguments into bounded Session options.
 */
export type AgentCliSessionCommandDeclarationV1 = Readonly<{
  sessionRuntimeId?: string;
  deprecatedAliasAgentId?: string;
  accountSettingsAgentId?: string;
  implicitResumeDelegation?: Readonly<{
    resumeFlags: readonly string[];
  }>;
  directoryFlags?: readonly string[];
  forwardModelFlag?: boolean;
  forwardResumeFlag?: boolean;
  yoloAgentArgs?: readonly string[];
  versionFlags?: readonly string[];
  infoCommandPrefixes?: readonly (readonly string[])[];
  buildSessionOptions?: (
    input: AgentCliSessionCommandBuildInputV1,
  ) => AgentCliSessionCommandBuildOptionsResultV1 | Promise<AgentCliSessionCommandBuildOptionsResultV1>;
}>;

/** The normalized result of one Agent-owned CLI authentication probe. */
export type AgentCliAuthStatusV1 = Readonly<{
  state: 'logged_in' | 'logged_out' | 'unknown';
  method?: 'api_key_env' | 'auth_token_env' | 'credentials_file' | 'oauth_cli' | 'config_file' | 'gcloud_adc' | 'unknown' | null;
  accountLabel?: string | null;
  reason?: 'missing_credentials' | 'expired' | 'cli_missing' | 'probe_failed' | 'timeout' | 'unsupported' | 'interactive_blocked' | 'not_configured' | null;
  source?: 'env' | 'file' | 'command' | 'mixed' | null;
  /**
   * The Agent, as this person has set it up, answers without any sign-in, for example with a model
   * provider of their own. Report it with `unknown`: `logged_out` refuses the launch. For an Agent
   * that never needs a sign-in, declare `worksWithoutSignIn` instead.
   */
  signInRequired?: false;
  /** Qualification of the installed executable when Cloud was requested. */
  cloudSupport?: AgentCloudSupportV1;
  /** Effective payer for the selected Cloud executable and its admitted native profile. */
  cloudPayerScope?: AgentCloudPayerScopeV1;
}>;

/** Bounded result from a host-owned CLI-auth probe command. */
export type AgentCliAuthCommandResultV1 = Readonly<{
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
}>;

/**
 * Focused Agent-auth callback captured with the Agent registration. The host
 * owns environment construction and command execution; an Agent only
 * interprets its own bounded probe results.
 */
export type AgentCliAuthContributionV1 = Readonly<{
  /** Reports local credential inventory for display. The selected model route owns launch authentication. */
  observesLocalCredentials?: true;
  /** The installed Agent answers without any sign-in, for example with free models. Setup then offers an account as a choice. */
  worksWithoutSignIn?: true;
  /**
   * Where a terminal sign-in or sign-out is observable on disk, and on which platforms that holds.
   * The host reads only stat metadata of these home-relative paths (never contents) and remembers a
   * signed-out or unknown answer until they change. Omit a platform where the sign-in can live only
   * in an OS credential store (macOS Keychain, Windows Credential Manager, Secret Service): the host
   * then checks on every read. Declare only what the Agent's own documentation states.
   */
  signInState?: Readonly<{ paths: readonly string[]; platforms: readonly ('darwin' | 'linux' | 'win32')[] }>;
  detectAuthStatus(input: Readonly<{
    /** Scope an explicit readiness check to the Agent's vendor-hosted mode. */
    sessionSource?: 'cloud';
    runDeclaredSystemToolCommand(input: Readonly<{
      toolId: string;
      args: readonly string[];
      timeoutMs?: number;
    }>): Promise<AgentCliAuthCommandResultV1>;
    /** Asks the declared tool over JSON-RPC (one message a line) and stops it afterwards. An older host doesn't provide it. */
    withDeclaredJsonRpcClient?<TResult>(
      input: Readonly<{ toolId: string; args: readonly string[]; timeoutMs?: number }>,
      inspect: (client: AgentPreflightJsonRpcRequestClientV1, signal: AbortSignal) => Promise<TResult> | TResult,
    ): Promise<TResult>;
  }>): Promise<AgentCliAuthStatusV1> | AgentCliAuthStatusV1;
  /**
   * The arguments the installed version of the CLI needs for a declared `auth.loginLaunches` entry.
   * Provide it only when they differ between versions. When it fails, the host uses the declared ones.
   */
  resolveLoginArgs?(input: Readonly<{
    args: readonly string[];
    runDeclaredSystemToolCommand(input: Readonly<{
      toolId: string;
      args: readonly string[];
      timeoutMs?: number;
    }>): Promise<AgentCliAuthCommandResultV1>;
  }>): Promise<readonly string[]> | readonly string[];
}>;

/**
 * A relative native-home entry whose sharing behavior is selected by the
 * Account settings owner. It is declaration data only: the host retains every
 * path, filesystem, copy/link/import, and cleanup operation.
 */
export type AgentConnectedAccountStateSharingDescriptorEntryV1 = Readonly<{
  path: string;
  mode: 'linked' | 'copied' | 'linked_or_copied' | 'env_redirect' | 'force_copied';
  /** Establish native shared state on first launch; isolated mode never creates it. Existing files are not truncated. */
  createIfMissing?: 'directory' | 'file';
  /** Keep this directory physical because the Agent rejects symlinked session storage. */
  requiresRealDirectory?: boolean;
  envVar?: string;
  allowHardLinkFallback?: boolean;
  secret?: boolean;
}>;

export type AgentConnectedAccountStateSharingDescriptorTransformV1 = Readonly<{
  entry: string;
  kind: 'rewrite_toml';
  spec: Readonly<{
    setStringValues: Readonly<Record<string, string>>;
    /** Delete nested keys; a `*` segment matches each existing key at that table. */
    removeKeyPaths?: readonly (readonly string[])[];
    /** Project an explicit materialized environment fact into a nested string value. */
    setStringValuesFromEnvironment?: readonly Readonly<{
      path: readonly string[];
      environmentKey: string;
      values: Readonly<Record<string, string>>;
    }>[];
    /**
     * Retain entries from a profile-owned TOML table during rematerialization.
     * Matching keys begin with the promoted path of a declared config entry,
     * followed by the Agent's native key suffix. Staged paths never become keys.
     */
    preserveTableEntries?: readonly Readonly<{
      tablePath: readonly string[];
      keyPrefixEntry: string;
      keyPrefixSuffix: string;
      /** Relocate matching native-source keys before overlaying profile-owned entries. Values remain unchanged. */
      rebaseSourceKeys?: boolean;
    }>[];
  }>;
}>;

export type AgentConnectedAccountStateSharingDynamicEntryPatternV1 = Readonly<{
  scope: 'config' | 'state';
  pattern: string;
  mode?: AgentConnectedAccountStateSharingDescriptorEntryV1['mode'];
  envVar?: string;
  allowHardLinkFallback?: boolean;
}>;

/** Native source and optional bound-account home layout consumed by the host. */
export type AgentConnectedAccountNativeHomeV1 = Readonly<{
  environmentKey: string;
  /** Ordered native configuration aliases, after environmentKey. */
  fallbackEnvironmentKeys?: readonly string[];
  /** Preserve the original native home when the active environment selects a materialized home. */
  sourceEnvironmentKey?: string;
  defaultRelativePath: string;
  /** Native child settings when the launch cannot use Machine-owner state. Paths are relative to the private native home. */
  requesterEnvironment?: Readonly<{
    paths?: Readonly<Record<string, string>>;
    values?: Readonly<Record<string, string>>;
    /** The Agent's settings file in a project, and the variable that names it when the Agent's own search is off. */
    projectFile?: Readonly<{ environmentKey: string; names: readonly string[] }>;
    /** Where the Agent installs npm packages of its own. That folder uses the computer's npm download cache. */
    npmInstallFolder?: string;
  }>;
  /** Selected purpose IDs that need a private home even when credentials arrive through environment or request auth. */
  purposes?: readonly string[];
  /** Opts native credential-bound account/group launches into the host's durable home lifecycle. */
  materializedDirectoryName?: string;
  /** Link existing top-level native entries into the private root, except Agent-owned entries. */
  materializedRootOverlay?: Readonly<{
    privateEntries: readonly string[];
  }>;
  /** Group homes share state by default; account-bound agents opt into the selected member's home. */
  groupHome?: 'group' | 'selectedAccount';
  /** Agent-owned connected-service history location in the existing runtime descriptor. */
  runtimeDescriptorHome?: Readonly<{
    pathField: string;
    scopeField: string;
    scopeValue: string;
  }>;
}>;

/**
 * Static Agent-native classification of a materialized Connected Account
 * home. The Agent never receives a materialized root or filesystem capability
 * through this declaration; the existing host state-sharing owner consumes it.
 */
export type AgentConnectedAccountStateSharingDescriptorV1 = Readonly<{
  nativeHome?: AgentConnectedAccountNativeHomeV1;
  providerSupportStatus: 'supported' | 'unsupported';
  config: Readonly<{
    supported: boolean;
    modes: readonly ('linked' | 'copied' | 'isolated')[];
    entries: readonly AgentConnectedAccountStateSharingDescriptorEntryV1[];
    unavailableReason?: 'not_implemented' | 'dynamic_diagnostics_required';
  }>;
  state: Readonly<{
    supported: boolean;
    modes: readonly ('isolated' | 'shared')[];
    entries: readonly AgentConnectedAccountStateSharingDescriptorEntryV1[];
    /** Shared mode uses the native source's configured root; isolated mode uses the materialized home. */
    rootEnvironmentKey?: string;
    /** A top-level TOML path taking precedence over the environment root in shared mode. Relative values are based at the config file. */
    rootConfig?: Readonly<{ entry: string; key: string }>;
    sharedStatePrivacyRiskAcknowledgementRequired?: boolean;
    symlinkUnavailableDegradePolicy: 'block_continuity' | 'degrade_to_isolated';
    unavailableReason?: 'not_implemented' | 'dynamic_diagnostics_required';
  }>;
  authIsolation: Readonly<{
    mode: 'env_only' | 'materialized_home' | 'process_env';
    secretEntries: readonly string[];
  }>;
  transforms?: readonly AgentConnectedAccountStateSharingDescriptorTransformV1[];
  dynamicEntryPatterns?: Readonly<Record<string, AgentConnectedAccountStateSharingDynamicEntryPatternV1>>;
}>;

/**
 * Bounded declaration of one request-auth materialization an Agent uses at
 * launch. The host retains account selection, authorization, secret custody,
 * materialization, and final dispatch.
 */
export type AgentConnectedAccountRequestAuthUseV1 = Readonly<{
  purpose: string;
  materialization: Readonly<{
    kind: 'httpHeaders';
    origin: string;
    headerNames: readonly string[];
  }>;
}>;

/** One host-materialized credential file projected into an Agent environment variable. */
export type AgentConnectedAccountFileEnvironmentUseV1 = Readonly<{
  purpose: string;
  fileId: string;
  environmentKey: string;
}>;

/** One host-materialized credential value projected into an Agent environment variable. */
export type AgentConnectedAccountEnvironmentUseV1 = Readonly<{
  purpose: string;
  environmentKey: string;
  /** This variable alone signs the Agent in, so a person who brings it to a start needs no account. */
  signsIn?: true;
}>;

export type AgentConnectedAccountSwitchTransitionV1 =
  | 'native_to_connected'
  | 'connected_to_native'
  | 'connected_to_connected'
  | 'same_connected_group';

/**
 * Static Agent-owned facts used by the host's existing-Session account-switch
 * coordinator. The host remains the transition, restart, and Session lifecycle
 * owner; this declaration only classifies which native transitions preserve
 * continuity for this Agent.
 */
export type AgentConnectedAccountSwitchContinuityV1 = Readonly<{
  continuityMode: 'hot_apply' | 'restart_same_home' | 'restart_shared_state_required';
  supportedTransitions?: readonly AgentConnectedAccountSwitchTransitionV1[];
  providerStateSharingRequired?: Readonly<{
    serviceIds?: readonly string[];
    supportedTransitions: readonly AgentConnectedAccountSwitchTransitionV1[];
  }>;
}>;

/**
 * Focused pre-open Connected Account facts captured with one Agent runtime
 * registration. Manifest declarations remain the authority for service and
 * purpose identity; this contribution only supplies exact request-auth uses
 * and static state-sharing classification.
 */
export type AgentConnectedAccountLaunchContributionV1 = Readonly<{
  /** Reuses the native Agent's translation when an engine drives its selected account. */
  prepareEnvironment?: (input: Readonly<{
    purposes: readonly string[];
    launchEnvironment: AgentLaunchEnvironment;
    modelId?: string;
  }>) => Readonly<{
    /** Only this Agent's model-source purposes; unrelated tool accounts are excluded. */
    purposes: readonly string[];
    launchEnvironment: AgentLaunchEnvironment;
    materialization?: AgentSessionProviderBinding['materialization'];
  }>;
  requestAuthUses?: readonly AgentConnectedAccountRequestAuthUseV1[];
  fileEnvironmentUses?: readonly AgentConnectedAccountFileEnvironmentUseV1[];
  environmentUses?: readonly AgentConnectedAccountEnvironmentUseV1[];
  /** Exact inherited keys removed only while the declared Connected Account purpose is bound. */
  environmentUnsetUses?: readonly AgentConnectedAccountEnvironmentUseV1[];
  switchContinuity?: AgentConnectedAccountSwitchContinuityV1;
  stateSharingDescriptor?: AgentConnectedAccountStateSharingDescriptorV1;
  /**
   * Agent-owned interpretation required by host-owned account switching and
   * retained-session continuity. Registration generation currentness remains
   * enforced by the host before and after every callback.
   */
  continuity?: AgentConnectedAccountContinuityV1;
}>;

/**
 * Declared tool, selector arguments and environment policy for one preflight inspection.
 * An optional preparation callback receives settings, environment presence and refresh
 * facts only; it returns argument descriptors, never raw environment values or process
 * handles. The host materializes temporary text and allowlisted environment-root paths,
 * cleans artifacts, and owns the deadline and process lifecycle.
 * An Agent can narrow the environment by exact names
 * and opt out of the host's default `CI=1` projection when its native CLI
 * requires that behavior.
 */
export type AgentPreflightExecutableSelectorV1 =
  | Readonly<{ toolId: string; executable?: never }>
  | Readonly<{ toolId?: never; executable: Extract<ManagedExecutableRef, { kind: 'managedDependency' }> }>;

export type AgentPreflightSessionControlsCommandV1 = AgentPreflightExecutableSelectorV1 & Readonly<{
  args: readonly string[];
  /** Static native launch values, selected through the same declared environment policy. */
  environment?: Readonly<Record<string, string>>;
  /** JSON-RPC framing for this declared stdio peer. The default is JSON Lines. */
  jsonRpcFraming?: 'jsonLines' | 'contentLength';
  /** Static native protocol input; the host writes UTF-8 and closes stdin. */
  stdin?: string;
  /** Host materializes prepared arguments; the declared tool and environment policy remain authoritative. */
  prepareCommand?: (
    input: AgentPreflightSessionControlsProbeInputV1 & Readonly<{ bypassCache?: boolean }>,
  ) => Readonly<{
    args: readonly (string
      | Readonly<{ kind: 'temporaryTextFile'; suffix: string; contents: string }>
      | Readonly<{ kind: 'environmentPath'; key: string; relativePath: string }>
    )[];
    preferredPath?: string;
  }>;
  environmentKeys?: readonly string[];
  environmentExcludeKeys?: readonly string[];
  ci?: 'omit';
}>;

/** Bounded result from a host-owned preflight command invocation. */
export type AgentPreflightSessionControlsCommandResultV1 = Readonly<{
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
}>;

/**
 * Protocol-only view of a host-scoped JSON-RPC client. The host creates,
 * bounds, cancels, and disposes the backing process; the Agent can only issue
 * protocol requests, observe native notifications, and answer protocol requests.
 */
export type AgentPreflightJsonRpcRequestClientV1 = Readonly<{
  onNotification: PluginJsonRpcClient['onNotification'];
  onRequest: PluginJsonRpcClient['onRequest'];
  request(
    method: string,
    params?: JsonValue,
  ): Promise<JsonValue>;
  notify(
    method: string,
    params?: JsonValue,
  ): Promise<void>;
}>;

export type AgentPreflightSessionControlsProbeInputV1 = Readonly<{
  /** Identity and saved profile of the request Home, in preference order. Absent for managed placement. */
  homeServerIds?: readonly string[];
  runtimeDescriptorV1?: RuntimeDescriptorV1;
  /** Supported 0.2 preflight wire input; interpretation belongs to the Agent. */
  runtimeKindOverride?: string;
  accountSettings: Readonly<Record<string, JsonValue>> | null;
  environment: Readonly<Record<string, boolean>>;
  /** Exact nonblank values in the same host-selected environment; values remain private. */
  nonblankEnvironment?: Readonly<Record<string, boolean>>;
  /** Compare a native configuration flag without exposing the selected environment values. */
  matchesEnvironment?: (key: string, expected: string) => boolean;
  /** Persisted non-secret settings for the owning Agent, kept account/daemon qualified. */
  pluginSettings?: AgentCliSessionCommandPluginSettingsV1;
  /** Desired native configuration for this temporary Session; values retain their native scalar type. */
  configOptionOverrides?: Readonly<Record<string, AgentSessionModelOption['currentValue']>>;
}>;

/**
 * Host-bound tools for Agent-native preflight interpretation. Neither raw
 * environment values nor process/terminal handles cross this seam.
 */
export type AgentPreflightSessionControlsProbeContextV1 =
  AgentPreflightSessionControlsProbeInputV1 & Readonly<{
    /** Host-selected working directory used by the declared preflight process. */
    cwd: string;
    bypassCache?: boolean;
    /** Also read a native configured default, for this explicitly selected working directory. */
    includeConfiguredDefaultModel?: boolean;
    signal: AbortSignal;
    runDeclaredSystemToolCommand(input: Readonly<{
      toolId: string;
      args: readonly string[];
    }>): Promise<AgentPreflightSessionControlsCommandResultV1>;
    /** Inspect commands through the host's canonical ACP parser and declared process owner. */
    probeDeclaredAcpCatalogs(input: AgentPreflightExecutableSelectorV1 & Readonly<{
      args: readonly string[];
      authenticationMethodId?: string;
    }>): Promise<Readonly<{ commands: readonly unknown[] | null; skills: readonly unknown[] | null }>>;
    /** Optional host capability for an Agent selecting ACP at runtime. Uses the
     * same initial native snapshot and normalizers as declarative ACP controls.
     */
    probeDeclaredAcpSessionControls?(input: AgentPreflightExecutableSelectorV1 & Readonly<{
      args: readonly string[];
      authenticationMethodId?: string;
      modelConfigOptionId?: string;
      configOptionOverrides?: Readonly<Record<string, AgentSessionModelOption['currentValue']>>;
    }>): Promise<Readonly<{
      models: readonly unknown[] | null;
      modes: readonly unknown[] | null;
      configOptions: unknown;
      currentModelId?: string;
      modelConfigOptionId?: string;
      observedAt?: number;
      refreshError?: boolean;
      refreshErrorMessage?: string;
      failureCause?: AgentModelsProbeObservation['failureCause'];
    }>>;
    /** Resolves only a manifest-declared system tool; no executable or process handle is exposed. */
    resolveDeclaredSystemTool(input: Readonly<{ toolId: string }>): Promise<Readonly<{ executablePath: string }>>;
    /** Host supervises the statically declared spawn and disposes it after inspection. */
    withDeclaredManagedService<TResult>(
      spec: ManagedServiceSpec,
      inspect: (client: Pick<ManagedServiceHandle, 'request'>, signal: AbortSignal) => Promise<TResult> | TResult,
    ): Promise<TResult>;
    withDeclaredJsonRpcClient<TResult>(
      input: AgentPreflightExecutableSelectorV1 & Readonly<{
        args: readonly string[];
      }>,
      inspect: (
        client: AgentPreflightJsonRpcRequestClientV1,
        signal: AbortSignal,
      ) => Promise<TResult> | TResult,
    ): Promise<TResult>;
  }>;

export type AgentPreflightSessionControlsModelsV1 = Readonly<{
  command: Extract<AgentPreflightSessionControlsCommandV1, { toolId: string }>;
  parseOutput?: (
    result: AgentPreflightSessionControlsCommandResultV1,
  ) => Promise<unknown | null> | unknown | null;
  fallback?: Readonly<{
    command: Extract<AgentPreflightSessionControlsCommandV1, { toolId: string }>;
    parseOutput?: (
      result: AgentPreflightSessionControlsCommandResultV1,
    ) => Promise<unknown | null> | unknown | null;
  }>;
}> & AgentSettingsSelectedSystemToolV1;

/**
 * Focused Agent-native preflight declaration captured with Agent runtime
 * registration. The host remains the owner of tool resolution, settings and
 * connected-service materialization, execution, cancellation, cache policy
 * enforcement, dispatch, and result projection.
 */
export type AgentPreflightSessionControlsContributionV1 = Readonly<{
  /** A public catalog availability fact, or a read through the requester's declared HTTP purpose. */
  cloudModels?: Readonly<{ kind: 'unpublished' }> | Readonly<{
    kind?: never;
    purpose: QualifiedConnectedAccountPurposeV1;
    read(input: Readonly<{ http: Pick<HttpService, 'request'>; signal: AbortSignal }>): Promise<AgentModelsProbeObservation['availableModels']>;
  }>;
  /** Runtime turn-input limit in Unicode scalar values, independent of model
   * catalog evidence. Null means this runtime has no known limit.
   */
  resolveMaxInputUnicodeCharacters?: (
    input: Pick<AgentPreflightSessionControlsProbeInputV1, 'accountSettings' | 'runtimeDescriptorV1' | 'runtimeKindOverride'>,
  ) => number | null;
  /** Installed/enabled native plugin roots for Found only, never native masking.
   * A known download path may resolve its recorded project scope for revalidation.
   */
  resolveNativePluginSkillRoots?: (input: Readonly<{
    homeDirectory: string;
    directory?: string | null;
    skillPath?: string;
    signal?: AbortSignal;
  }>) => Promise<readonly Readonly<{
    path: string;
    pluginName: string;
    confinementRoot: string;
    layout: 'collection' | 'skill';
    status: 'ok' | 'failed';
  }>[]>;
  /** Effective native settings sources, interpreted only by the owning Agent.
   * Receives non-secret Settings; native files, environment and credentials remain host-owned.
   */
  resolveNativeCatalogSettingSources?: (input: Readonly<{
    pluginSettings: AgentCliSessionCommandPluginSettingsV1;
  }>) => readonly string[] | Promise<readonly string[]>;
  /** Extra launch directories whose project skill roots this Agent will load.
   * The host scans them using the Agent's declared nativeRoots.project patterns.
   */
  resolveNativeSkillDirectories?: (input: Readonly<{
    pluginSettings: AgentCliSessionCommandPluginSettingsV1;
    runtimeDescriptorV1?: RuntimeDescriptorV1;
  }>) => readonly string[] | Promise<readonly string[]>;
  /** Reuse the Agent's native account preparation for this exact operation.
   * Values stay private to launch preparation; catalog callbacks see presence facts only.
   * The host disposes prepared assets after native inspection, before retiring account custody.
   */
  prepareLaunchEnvironment?: (input: Readonly<{
    environment: Readonly<Record<string, string>>;
    /** The caller's current model selection; omission means no model has been chosen. */
    modelId?: string;
    connectedAccounts: Pick<ConnectedAccountsService, 'getBinding' | 'materialize' | 'watch'>;
    signal: AbortSignal;
  }>) => Promise<Readonly<{
    environment: Readonly<Record<string, string>>;
    unset?: readonly string[];
    /** Native command overrides, containing only public configuration and environment references. */
    commandArgsSuffix?: readonly string[];
    /** Reuse the runtime model publisher's account eligibility fact for preflight. */
    catalogConfidence?: AgentSessionModelsSnapshot['catalogConfidence'];
    dispose(): void | Promise<void>;
  }>>;
  resolveProbeVariant?: (
    input: AgentPreflightSessionControlsProbeInputV1,
  ) => string | null | undefined;
  models?: AgentPreflightSessionControlsModelsV1;
  catalogs?: (Readonly<{
    command: Extract<AgentPreflightSessionControlsCommandV1, { toolId: string }>;
    parseOutput(result: AgentPreflightSessionControlsCommandResultV1): unknown | Promise<unknown>;
  }> | Readonly<{
    kind: 'acp';
    command: AgentPreflightSessionControlsCommandV1;
    authenticationMethodId?: string;
    /** Use the opened Session's model picker negotiation when discovering native model IDs. */
    parameterizedModelPicker?: boolean;
    /** Reuse the native Session mode policy when inspecting a temporary ACP Session. */
    resolveSessionModeIds?: AgentAcpRuntimeOptions['resolveSessionModeIds'];
    sessionModesWhenOmitted?: AgentAcpRuntimeOptions['sessionModesWhenOmitted'];
    /**
     * `select_each_model`: the Agent reports model-scoped options (such as effort) only for the
     * selected model, so the models preflight selects each listed model in its temporary Session,
     * records that model's options and restores the original selection. Session controls only; no turn.
     */
    modelScopedOptionsDiscovery?: 'select_each_model';
    /** The model selector the Agent's opened Sessions declare (`AgentAcpRuntimeOptions.definition.modelConfigOptionId`). */
    modelConfigOptionId?: string;
    /**
     * Project the host-selected profile into the same environment and arguments used by a Session.
     * Receives scoped launch values after Profile and Connected Account materialization.
     */
    projectLaunchProfile?(environment: Readonly<Record<string, string>>): Readonly<{
      launchEnvironment: AgentLaunchEnvironment;
      commandArgsSuffix: readonly string[];
    }>;
    /** Provider-owned selection from the native handshake and host-selected probe facts. */
    selectAuthentication?(input: Readonly<{
      initializeResult: JsonValue;
      probe: AgentPreflightSessionControlsProbeInputV1;
    }>): Readonly<{ methodId: string; metadata?: JsonValue }> | null;
    /** Project an Agent-specific ACP session/new rejection to its existing typed startup failure. */
    projectSessionOpenError?(evidence: Readonly<{ code: number | null; message: string; data: unknown }>): Error | null;
  }>) & AgentSettingsSelectedSystemToolV1;
  probeCatalogs?: (context: AgentPreflightSessionControlsProbeContextV1) => unknown | Promise<unknown>;
  jsonRpcCommands?: readonly AgentPreflightSessionControlsCommandV1[];
  /** Static tool, argv, and private launch-environment policy for managed preflight servers. */
  managedServiceCommands?: readonly Extract<AgentPreflightSessionControlsCommandV1, { toolId: string }>[];
  /** The Agent can read its effective configured default with its live model catalog. */
  observesConfiguredDefaultModel?: true;
  probeModels?: (
    context: AgentPreflightSessionControlsProbeContextV1,
    /** Keep a usable partial model list if supplemental discovery reaches the probe deadline. */
    observePartialModels?: (models: unknown) => void,
  ) => Promise<unknown | null> | unknown | null;
  probeModes?: (
    context: AgentPreflightSessionControlsProbeContextV1,
  ) => Promise<unknown | null> | unknown | null;
  probeConfigOptions?: (
    context: AgentPreflightSessionControlsProbeContextV1,
  ) => Promise<unknown | null> | unknown | null;
  probePassiveRealtimeSetup?: (
    context: AgentPreflightSessionControlsProbeContextV1,
  ) => Promise<unknown | null> | unknown | null;
}>;

/**
 * Agent-native recognition of whether a prompt requires the host's existing
 * post-submit verification. The host retains terminal access, prompt
 * submission, retry, lifecycle, cancellation, and cleanup.
 */
export type AgentTerminalPromptSubmitVerificationPolicyV1 = Readonly<{
  imageStaging?: Readonly<{
    formatPaths(paths: readonly string[]): string;
    readComposer(input: Readonly<{
      promptText: string;
      imageCount: number;
      screenText: string;
    }>): 'empty' | 'matches' | 'pending' | 'foreign';
  }>;
  shouldVerifyAfterSubmit(promptText: string): boolean;
  verifyBeforeSubmitStaging?(input: Readonly<{
    promptText: string;
    screenText: string;
  }>): boolean;
  verifyAfterSubmit(input: Readonly<{
    promptText: string;
    screenText: string;
  }>): boolean;
}>;

/**
 * Bounded lifecycle facts for an Agent's eligibility decision for the
 * host-owned deferred Session bootstrap. The host retains Session creation,
 * buffering, attachment, cancellation, and cleanup.
 */
export type AgentDeferredStartupEligibilityInputV1 = Readonly<{
  startedBy: 'terminal' | 'daemon';
  startingMode: 'terminal' | 'remote' | 'local' | null;
  hasExistingSession: boolean;
  hasSessionAttachFile: boolean;
  hasProviderResumeId: boolean;
  hasExplicitPermissionMode: boolean;
  /** True when the host restored a compatible persisted permission-mode seed. */
  hasPersistedPermissionModeSeed: boolean;
  hasTerminalTty: boolean;
}>;

/**
 * Focused Agent policy for whether the host should use its canonical deferred
 * Session bootstrap. This does not give the Agent a startup lifecycle.
 */
export type AgentSessionStartupContributionV1 = Readonly<{
  shouldUseDeferredBootstrap(input: AgentDeferredStartupEligibilityInputV1): boolean;
  /** Opts into controller launch with only the supplied Session WorkspaceSource tools. */
  resolveControllerWorkspaceToolPolicy?(toolNames: readonly string[]): Readonly<{
    allowedTools: readonly string[];
    unlistedTools: 'deny';
  }>;
}>;

/**
 * Bounded runtime-selection snapshot available to an experimental vendor
 * resume predicate. Agent-specific selection remains opaque to the host.
 */
export type AgentExperimentalVendorResumeSupportInputV1 = Readonly<Pick<
  AgentDaemonSpawnRuntimeSelectionV1,
  'agentRuntimeSelection' | 'runtimeDescriptorV1'
>>;

/**
 * Focused Agent predicate used only after the manifest's canonical
 * `catalog.vendorResume.support` normalizes to `experimental`.
 */
export type AgentExperimentalVendorResumeSupportContributionV1 = Readonly<{
  supportsVendorResume(input: AgentExperimentalVendorResumeSupportInputV1): boolean;
}>;

/**
 * Immutable-generation-relative identity of the named Agent factory leaf that
 * a Session runner is allowed to load. The host validates the selected leaf
 * against the factory object registered through the one activation ABI.
 */
export type AgentSessionRunnerFactoryLocatorV1 = Readonly<{
  module: string;
  export: string;
  runtimeApiVersion: 1;
  /**
   * Optional named `AgentExternalSessionsContribution` export from the same
   * authenticated module as the primary Agent factory.
   */
  externalSessionsExport?: string;
}>;

/**
 * Static correspondence carried by the canonical Agent registration. A
 * registration-owned Session-capable Agent must supply `sessionRunnerFactory`;
 * an execution-only Agent must not. Host-owned declarative ACP runtimes have
 * no plugin registration. The registration transaction enforces that
 * declaration correspondence before publishing the generation.
 */
export type AgentRuntimeRegistrationOptions = Readonly<{
  providerBinding?: AgentProviderBindingAdapter;
  sessionRunnerFactory?: AgentSessionRunnerFactoryLocatorV1;
  daemonSpawnHooks?: AgentDaemonSpawnHooks;
  providerCliAttach?: AgentProviderCliAttachDeclarationV1;
  cliSessionCommand?: AgentCliSessionCommandDeclarationV1;
  cliAuth?: AgentCliAuthContributionV1;
  connectedAccountLaunch?: AgentConnectedAccountLaunchContributionV1;
  accountSettings?: AgentAccountSettingsContributionV1;
  preflightSessionControls?: AgentPreflightSessionControlsContributionV1;
  terminalPromptSubmitVerification?: AgentTerminalPromptSubmitVerificationPolicyV1;
  sessionStartup?: AgentSessionStartupContributionV1;
  vendorResumeSupport?: AgentExperimentalVendorResumeSupportContributionV1;
}>;
