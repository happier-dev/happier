export type { ConnectedServiceId } from '@happier-dev/protocol';
import {
    SESSION_PERMISSION_MODES,
    type ConnectedServiceId,
    type ConnectedServicesProviderConfigSharingModeV1,
    type ConnectedServicesProviderStateSharingModeV1,
} from '@happier-dev/protocol';
import type { AnyAgentRuntimeKindsManifest } from './runtimeKinds.js';

export const AGENT_IDS = ['claude', 'codex', 'opencode', 'gemini', 'auggie', 'qwen', 'kimi', 'kilo', 'kiro', 'devin', 'customAcp', 'pi', 'copilot', 'cursor', 'grok', 'agy', 'fx', 'droid', 'codebuddy', 'goose'] as const;
export type AgentId = (typeof AGENT_IDS)[number];

export const PERMISSION_MODES = SESSION_PERMISSION_MODES;

export type PermissionMode = (typeof PERMISSION_MODES)[number];

/**
 * Provider-agnostic permission intent.
 *
 * Internal and compatible-wire representation after user input normalization. User-facing
 * boundaries prefer `read_only`, `default`, `auto`, and `yolo`; the shared protocol parser
 * maps those names and legacy provider tokens into these retained values.
 */
export const PERMISSION_INTENTS = [
    'default',
    'read-only',
    'safe-yolo',
    'yolo',
    'plan',
] as const;

export type PermissionIntent = (typeof PERMISSION_INTENTS)[number];

export type VendorResumeSupportLevel = 'supported' | 'unsupported' | 'experimental';
export type VendorHandoffSupportLevel = 'supported' | 'unsupported' | 'experimental';
export type AgentToolsDelivery = 'native_mcp' | 'shell_bridge' | 'unsupported';
export type AgentToolsSupportLevel = 'supported' | 'experimental' | 'unsupported';
export type AgentMediaCapabilitySupportLevel = 'supported' | 'unsupported' | 'experimental';
export type AgentMediaCapabilityKey = 'acceptsImageInput' | 'emitsSessionMedia' | 'nativeImageGeneration';
export type AgentLocalControlTopology = 'exclusive' | 'shared';
export type AgentLocalControlAttachStrategy = 'tmux' | 'provider_attach' | 'unsupported';
export type AgentSessionStorage = Readonly<{
    direct: boolean;
    persisted: boolean;
}>;
export type AgentSessionCapabilitySupportLevel = 'supported' | 'unsupported' | 'experimental';
export type AgentSessionAuthSwitchTransition =
    | 'native_to_connected'
    | 'connected_to_native'
    | 'connected_to_connected'
    | 'same_connected_group';
export type AgentSessionCapabilities = Readonly<{
    sessionListing: AgentSessionCapabilitySupportLevel;
    /** Canonical generic transport for listing agent-owned sessions, when one exists. */
    sessionListingSource?: 'acp' | 'provider-native';
    sessionFork: Readonly<{
        conversation: AgentSessionCapabilitySupportLevel;
        fromMessage: AgentSessionCapabilitySupportLevel;
    }>;
    sessionRollback: Readonly<{
        conversation: AgentSessionCapabilitySupportLevel;
    }>;
    usageLimitRecovery?: Readonly<{
        checkNow: AgentSessionCapabilitySupportLevel;
    }>;
}>;

export type VendorResumeIdField =
    | 'claudeSessionId'
    | 'codexSessionId'
    | 'geminiSessionId'
    | 'opencodeSessionId'
    | 'auggieSessionId'
    | 'qwenSessionId'
    | 'kimiSessionId'
    | 'kiloSessionId'
    | 'kiroSessionId'
    | 'devinSessionId'
    | 'piSessionId'
    | 'copilotSessionId'
    | 'cursorSessionId'
    | 'grokSessionId'
    | 'agySessionId'
    | 'fxSessionId'
    | 'droidSessionId'
    | 'codebuddySessionId'
    | 'gooseSessionId';

export type CloudVendorKey = 'openai' | 'anthropic' | 'gemini' | 'antigravity';
export type CloudConnectTargetStatus = 'wired' | 'experimental';

export type ConnectedServiceKind = 'oauth' | 'token';
export type ConnectedServicesProviderStateSharingUnavailableReason =
    | 'not_implemented'
    | 'dynamic_diagnostics_required';

export type ConnectedServicesProviderStateSharingCapability = Readonly<{
    config: Readonly<{
        supported: boolean;
        modes: ReadonlyArray<ConnectedServicesProviderConfigSharingModeV1>;
        unavailableReason?: ConnectedServicesProviderStateSharingUnavailableReason;
    }>;
    state: Readonly<{
        supported: boolean;
        modes: ReadonlyArray<ConnectedServicesProviderStateSharingModeV1>;
        sharedStatePrivacyRiskAcknowledgementRequired?: boolean;
        unavailableReason?: ConnectedServicesProviderStateSharingUnavailableReason;
    }>;
}>;

export type AgentResumeConfig = Readonly<{
    vendorResume: VendorResumeSupportLevel;
    vendorResumeIdField?: VendorResumeIdField | null;
    /**
     * Session-metadata key where this Agent publishes its OWN on-disk session-log
     * path for the current vendor resume id, when it keeps one (Claude's
     * `claudeTranscriptPath`).
     *
     * A POINTER, never a gate (`AM-24`): its only consumer is the Agent-transition
     * brief, which offers the successor the predecessor's log. It gates nothing —
     * an Agent that declares no key still resumes natively, and a missing or
     * pruned log costs the seed one line.
     *
     * Declared here rather than named by any consumer so the one host that hands
     * the path to a successor Agent never branches on a vendor key, and a new
     * Agent's log becomes reachable by declaring it. It is a MACHINE-LOCAL path:
     * usable only by a successor running on the same machine.
     *
     * The NAME is predecessor vocabulary from the retired continuity-proof
     * mechanism and is kept deliberately: it is one key in a projection shared
     * with the successor tree, and renaming it on one side only would leave the
     * runtime reading an absent key and silently drop the pointer.
     */
    vendorResumeContinuityProofField?: string | null;
    experimentalResumePolicy?: 'disabled_by_default' | 'runtime_checked';
}>;

export type AgentHandoffConfig = Readonly<{
    vendorStateTransfer: VendorHandoffSupportLevel;
    existingState?: boolean;
    requiresExplicitSessionId?: boolean;
    /** Native transcript and checkpoint facts invalidated when the target binding is written. */
    sourcePlacementMetadataKeys?: readonly string[];
}>;

export type AgentLocalControlConfig = Readonly<{
    supported: boolean;
    topology?: AgentLocalControlTopology;
    attachStrategy?: AgentLocalControlAttachStrategy;
}>;

export type AgentRuntimeInputConfig = Readonly<{
    inFlightSteerSupported: boolean;
    terminalPromptInjectionSupported: boolean;
    /**
     * Where the reply to a steered message starts. `steer` (default): output after the steer belongs
     * to the steer's reply. `usage_report`: the agent first finishes the reply it was streaming and
     * ends it with a usage report; only later output answers the steer.
     */
    inFlightSteerReplyBoundary?: 'steer' | 'usage_report';
}>;

export type AgentToolsConfig = Readonly<{
    delivery: AgentToolsDelivery;
    support: AgentToolsSupportLevel;
    /** The agent's own tool for asking the user a structured question, when Happier renders it. */
    nativeQuestionTool?: 'AskUserQuestion';
}>;

export type AgentMediaCapabilities = Readonly<Record<AgentMediaCapabilityKey, AgentMediaCapabilitySupportLevel>>;

export type AgentCoreRuntimeControlSurface = Readonly<{
    resume: AgentResumeConfig;
    sessionStorage: AgentSessionStorage;
    sessionCapabilities: AgentSessionCapabilities;
    handoff: AgentHandoffConfig;
    localControl?: AgentLocalControlConfig | null;
    runtimeInput?: AgentRuntimeInputConfig | null;
    tools: AgentToolsConfig;
    media: AgentMediaCapabilities;
}>;

export type AgentCore = Readonly<{
    id: AgentId;
    /**
     * CLI subcommand used to spawn/select the agent.
     * For now this matches the canonical id.
     */
    cliSubcommand: AgentId;
    /**
     * CLI binary name used for local detection (e.g. `command -v <detectKey>`).
     * For now this matches the canonical id.
     */
    detectKey: string;
    /**
     * Optional alternative flavors that should resolve to this agent id.
     *
     * This is intended for internal variants (e.g. `codex-acp`) and UI legacy
     * strings; the canonical id should remain the primary persisted value.
     */
    flavorAliases?: ReadonlyArray<string>;
    /**
     * Optional cloud-connect config for this agent.
     *
     * When present, the CLI/app may offer a `happier connect <agentId>` flow.
     */
    cloudConnect?: Readonly<{ vendorKey: CloudVendorKey; status: CloudConnectTargetStatus }> | null;
    /**
     * Built-in slash commands (names without the slash) the agent runs when found anywhere in a prompt,
     * not only when they open it. Replayed history keeps these quoted commands inert; paths and other
     * `/word` text keep their exact bytes. Absent: only a command that opens the prompt runs.
     */
    promptSlashCommandsRunAnywhere?: ReadonlyArray<string>;
    /**
     * Optional Happier Connected Services compatibility for this agent.
     *
     * This is used by UI + daemon to offer "connect once, reuse everywhere" auth routing.
     */
    connectedServices?: Readonly<{
      supportedServiceIds: ReadonlyArray<ConnectedServiceId>;
      quotaResetServiceIds?: ReadonlyArray<ConnectedServiceId>;
      /**
       * The agent's own sign-in slash commands (e.g. `/logout`). Typed in a Happier session they would
       * change the agent's credentials underneath Happier's account state, so Happier answers them with
       * a notice instead of forwarding them; sign-in is managed through Happier's connected services.
       */
      accountSlashCommands?: ReadonlyArray<string>;
      /**
       * Connected services whose quota/usage Happier reads itself (polling and probes), declared by
       * the agent that owns the reader. Each gets one "Read account usage" switch. `defaultEnabled`
       * is its value when unset; a default-off service keeps provider-account features (quota
       * reads, onboarding, verification lookups, automatic switching) to pool members until the
       * switch is on, and `confirmBeforeEnabling` asks in a dialog before either. Resolved by
       * `packages/agents/src/connectedServices/poolConsent.ts`.
       */
      accountUsageReads?: ReadonlyArray<Readonly<{
        serviceId: ConnectedServiceId;
        defaultEnabled: boolean;
        confirmBeforeEnabling: boolean;
        consentNoticeKind?: 'native_cli_token';
        learnMoreUrl?: string;
        /**
         * Model families whose models share the service's usage windows (quota meters carry the
         * family ids in `modelFamilies`). A model id belongs to the first family with a matching
         * prefix; a model matching none keeps every family's windows. Resolved by
         * `packages/agents/src/connectedServices/quotaModelFamilies.ts`.
         */
        modelFamilies?: ReadonlyArray<Readonly<{ id: string; modelIdPrefixes: ReadonlyArray<string> }>>;
      }>>;
      providerStateSharing?: ConnectedServicesProviderStateSharingCapability;
      sessionAuthSwitch?: Readonly<{
        continuityMode: 'hot_apply' | 'restart_same_home' | 'restart_shared_state_required';
        /**
         * When an automatic account switch (a pool's preventive soft-threshold switch) reaches a
         * running session: `mid_turn` applies it to the next request of the current turn;
         * `turn_end` (default when absent) waits until the current turn ends. The CLI's
         * `runtimeAuthApply` lifecycle fact decides this at runtime; the backend catalog test keeps
         * this declaration equal to it.
         */
        accountSwitchTiming?: 'mid_turn' | 'turn_end';
        supportedTransitions?: ReadonlyArray<AgentSessionAuthSwitchTransition>;
        providerStateSharingRequired?: Readonly<{
          serviceIds?: ReadonlyArray<ConnectedServiceId>;
          supportedTransitions: ReadonlyArray<AgentSessionAuthSwitchTransition>;
        }>;
      }>;
      /**
       * Optional credential-kind compatibility per connected service id.
       *
       * When provided, consumers should only offer connected-service profiles whose `kind`
       * is in the allowed list for the target agent/backend.
       */
      supportedKindsByServiceId?: Readonly<Partial<Record<ConnectedServiceId, ReadonlyArray<ConnectedServiceKind>>>>;
    }> | null;
    runtimeKinds?: AnyAgentRuntimeKindsManifest | null;
}> & AgentCoreRuntimeControlSurface;
