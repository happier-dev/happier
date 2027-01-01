import type { ReactNode } from 'react';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readAcpConfiguredBackendV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/acpConfiguredBackendV1';
import { SessionModelSelectionIntentV1Schema } from '@happier-dev/protocol/providers/model-selection';
import { isLegacyAdoptedHerdrCoreTerminal } from '@happier-dev/protocol/sessions/metadata/terminalMetadata';
import { SessionOwnerAgentRuntimeCapabilitiesV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionOwnerAgentRuntimeCapabilitiesV1';
import { isProviderAttachTerminalHost } from '@happier-dev/agents/runtime/terminal/inputInjection';
import { readSessionModelSelectionV2FromMetadata } from '@happier-dev/agents';
import { AccountProfile } from '@happier-dev/protocol/account/profile';
import { type ExternalSessionsAgentId, ExternalSessionLinkEnsureRequest, ExternalSessionsSource } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import type { AcpConfigOptionOverridesV1 } from '@happier-dev/protocol/sessions/metadata/overrides';
import type { PendingDeliveryDetailV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import type { AgentUiAccountingSourcePresentationV1, AgentUiCloudDeclarationV1, AgentUiConnectedServicePoolSettingV1, AgentUiSettingReferenceV1 } from '@happier-dev/protocol/plugins/contributions/agentUiGrammar';
import { RuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import type { DetailsTab } from '@/components/appShell/panes/model/appPaneReducer';
import type { AgentId, CanonicalAgentId } from './registryCore';
import {
    isBundledAgentId,
    resolveAgentIdFromFlavor,
    resolveAgentIdFromSessionMetadata,
} from './registryCore';
import type { CapabilityDetectResult, CapabilityId } from '@/sync/api/capabilities/capabilitiesProtocol';
import type { ResumeCapabilityOptions } from '@/agents/runtime/resumeCapabilities';
import type { TranslationKey } from '@/text';
import type { Settings } from '@/sync/domains/settings/settings';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { CurrentSessionRunnerProcessIdentity } from '@/sync/domains/models/resolveSessionModelSelectionDisposition';
import { readAgentUniverseBackendTargetKey } from '@/agents/catalog/agentUniverse';
import type { GoalActionCapabilities } from '@/components/sessions/workState/goalActionVisibility';
import type { SessionSubagent } from '@/sync/domains/session/subagents/types';
import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput';
import type { BooleanOptionActionChipDefinition } from './agentUiBehavior/booleanOptionChipPlacement';
import type { PendingInputServerWireMode } from '@/sync/engine/pending/pendingInputServerWireContract';
import { readOwnerMetadataFromSessionLike } from './agentUiBehaviorDescriptors';
import {
    CANONICAL_AGENTS_UI_BEHAVIOR,
    mergeAgentUiBehavior,
    resolveProjectedAgentUiBehaviorEntry,
    resolveProjectedAgentUiBehaviorTranslationSource,
    type ProjectedAgentUiBehaviorEntry,
    type ProjectedAgentUiBehaviorTranslationSource,
} from './agentUiBehaviorProjection';
import { LEGACY_COMPAT_PRIMARY_AGENT_ID } from '@/agents/backendCatalog/legacyCompatAgents';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { hasRuntimeSessionGoalControls, resolveSessionGoalExecutionCapabilities } from '@/sync/domains/session/control/sessionGoalExecutionCapabilities';
import {
    attachAgentPluginSettings,
    readAgentUiSetting,
    type AgentPluginSettingsScope,
    type AgentPluginSettingsSnapshot,
} from './agentUiSettingLookup';

type CapabilityResults = Partial<Record<CapabilityId, CapabilityDetectResult>>;

export type PendingDeliveryTransientAction = Readonly<{
    id: 'interrupt_and_run';
    localId: string;
    stateAtMs?: number;
}>;

// RU-02: allow legacy compat ids at ingress (never as canonical agents).
export type AgentLookupId = AgentId | typeof LEGACY_COMPAT_PRIMARY_AGENT_ID;

export type AgentExperimentSwitches = Readonly<Record<string, boolean>>;

export type AgentResumeExperiments = Readonly<{
    enabled: boolean;
    switches: AgentExperimentSwitches;
}>;

export type AgentSpawnSessionExtras = Readonly<{
    sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
}> & Readonly<Record<string, unknown>>;

export type AgentExperimentSwitchDef = Readonly<{
    id: string;
    settingKey?: AgentUiSettingReferenceV1;
    getValue?: (settings: Settings) => boolean;
}>;

/** Scoped values from the owning Agent Settings record. */
export type { AgentPluginSettingsScope, AgentPluginSettingsSnapshot } from './agentUiSettingLookup';

/**
 * Readiness of the one scoped Settings record that owns an Agent's behavior.
 * A declaration is not safe to consume while its exact target is still
 * loading, unavailable, or failed: the neutral/default snapshot is not an
 * equivalent to the user's configured value.
 */
export type AgentPluginSettingsReadiness = Readonly<{
    ready: boolean;
    settled: boolean;
    loading: boolean;
    error: 'unavailable' | 'failed' | 'outcomeUnknown' | null;
}>;

function mergeAgentBehaviorSettings(settings: Settings, pluginSettings?: AgentPluginSettingsSnapshot | null): Settings;
function mergeAgentBehaviorSettings(settings: Readonly<Record<string, unknown>>, pluginSettings?: AgentPluginSettingsSnapshot | null): Readonly<Record<string, unknown>>;
function mergeAgentBehaviorSettings(
    settings: Settings | Readonly<Record<string, unknown>>,
    pluginSettings?: AgentPluginSettingsSnapshot | null,
): Settings | Readonly<Record<string, unknown>> {
    if (!pluginSettings) return settings;
    return attachAgentPluginSettings(settings, pluginSettings);
}

export type AgentTranscriptStorageMode = 'persisted' | 'direct';
export type AgentAskUserQuestionDialogBehavior = Readonly<{
    dialogId: string;
    settingMutation?: Readonly<{
        settingId: AgentUiSettingReferenceV1;
        allowedValues: readonly string[];
    }>;
    terminalNotice?: Readonly<{
        headerKey: TranslationKey;
        questionKey: TranslationKey;
    }>;
    terminalSecondaryAction?: Readonly<{
        kind: 'openAttachedTerminal';
        labelKey: TranslationKey;
        descriptionKey: TranslationKey;
    }>;
}>;

/**
 * A closed, data-only declaration for host-owned AskUserQuestion behavior.
 * It can identify an exact dialog, allowlist one setting/value vocabulary, and
 * select the host's attached-terminal presentation. It cannot provide a
 * callback, route, or general effect.
 */
export type AgentAskUserQuestionBehavior = Readonly<{
    dialogs: readonly AgentAskUserQuestionDialogBehavior[];
}>;

export type ExternalSessionBrowseSourceOption = Readonly<{
    key: string;
    label: string;
    detail?: string;
    source: ExternalSessionsSource;
}>;

export type ExternalSessionBrowseLinkEnsureRequestExtras = Readonly<
    Partial<Omit<ExternalSessionLinkEnsureRequest, 'machineId' | 'providerId' | 'remoteSessionId' | 'titleHint' | 'directoryHint'>>
>;

export type AgentSessionHandoffProviderPatch = Readonly<{
    clearMetadataKeys?: readonly string[];
    metadataPatch?: Record<string, unknown>;
    runtimeDescriptor?: RuntimeDescriptorV1 | null;
    externalSessionRuntimeDescriptor?: RuntimeDescriptorV1 | null;
}>;

export type AgentSessionComposerNonSteerableReason = 'provider_config_change_refused';

export type AgentSessionComposerNonSteerablePayloadContext = Readonly<{
    agentId: AgentLookupId;
    agentTargetKey: string;
    session: Session;
    metaOverrides?: Record<string, unknown> | null;
    currentRunnerProcessIdentity: CurrentSessionRunnerProcessIdentity | null;
}>;

export type AgentContextWindowBehavior = Readonly<{
    getDefaultContextWindowTokens?: () => number | null;
    getContextWindowTokensForModel?: (ctx: Readonly<{
        modelId: string;
        description?: unknown;
    }>) => number | null;
    bumpContextWindowTokensForObservedUsage?: (ctx: Readonly<{
        contextWindowTokens: number;
        observedUsedTokens: unknown;
    }>) => number;
}>;

/**
 * Declarative data for a session-subagent launch surface. The registry owns
 * which declared surface applies; the session-subagent UI adapter owns its
 * physical React rendering and mount role.
 */
export type AgentSessionSubagentLaunchSurface = Readonly<{
    slotId: string;
    pluginId: string;
    surfaceId: string;
    sessionId: string;
    agentId: string;
    launchInput?: PluginUiJsonValueV1;
}>;

export type AgentUiPoolSetting = Readonly<AgentUiConnectedServicePoolSettingV1 & {
    pluginId: string;
    title?: string;
    subtitle?: string;
}>;

export type AgentUiBehavior = Readonly<{
    accountingSourcePresentation?: readonly Readonly<AgentUiAccountingSourcePresentationV1[number] & { translatedTitle?: string }>[];
    cloud?: AgentUiCloudDeclarationV1;
    cloudTranslation?: (key: string) => string | null;
    connectedServices?: Readonly<{ poolSettings: readonly AgentUiPoolSetting[] }>;
    /**
     * The bundled Agent that owns this behavior. It is deliberately absent
     * for the neutral unknown fallback so callers cannot mistake an unknown
     * external identity for a built-in Agent.
     */
    agentId?: CanonicalAgentId;
    /**
     * Presentation of the host's own pending-input custody facts. The host owns
     * both the decision and the state it reads (`agentState.capabilities`,
     * published by any Agent through the public SDK runtime context); an Agent
     * only declares that it participates and which label names it.
     */
    pendingDelivery?: Readonly<{
        /**
         * Label shown once the runner reports custody of a queued prompt.
         * Undeclared means the Agent publishes no custody evidence and the
         * generic queued presentation applies.
         */
        custodyLabelKey?: TranslationKey;
        /**
         * Whether the Agent's runner honours `interrupt_and_run` for the
         * prompt it currently holds. The host still requires the runner to have
         * published that local id before offering the action.
         */
        interruptAndRun?: boolean;
    }>;
    /**
     * Whether this Agent's sessions can be driven from the attached terminal
     * viewer. Serviceability itself is a host fact
     * (`metadata.terminal.controlServiceabilityV1`, written by the daemon for
     * whichever Agent runs inside a terminal host), so this is an opt-in, not a
     * second decision-maker.
     */
    attachedSessionTerminal?: Readonly<{
        supported?: boolean;
    }>;
    guidance?: Readonly<{
        includeInSessionGettingStartedCliExamples?: boolean;
    }>;
    askUserQuestion?: AgentAskUserQuestionBehavior;
    resume?: Readonly<{
        experimentSwitches?: readonly AgentExperimentSwitchDef[];
    }>;
    workState?: Readonly<{
        supportsEditableGoals?: (ctx: {
            agentId: AgentLookupId;
            session: Session;
            /** The goal's daemon executes goal changes for this session (closed, or no runtime goal controls). */
            daemonGoalControlsSupported?: boolean;
        }) => boolean;
        /**
         * Provider goal-action capability profile applied when no goal item carries its own
         * `goalCapabilities` yet (the "Set goal" form before any native goal is derived). Lets a
         * provider restrict the control surface (e.g. Claude: edit/clear only, no budget) at the
         * session level without the goal-item round-trip. Return null to fall back to the full legacy
         * control surface.
         */
        resolveGoalActionCapabilityProfile?: (ctx: {
            agentId: AgentLookupId;
            session: Session;
            /** The goal's daemon executes goal changes for this session (closed, or no runtime goal controls). */
            daemonGoalControlsSupported?: boolean;
        }) => GoalActionCapabilities | null;
    }>;
    sessionComposer?: Readonly<{
        classifyNonSteerablePayload?: (
            ctx: AgentSessionComposerNonSteerablePayloadContext
        ) => AgentSessionComposerNonSteerableReason | null;
    }>;
    contextWindow?: AgentContextWindowBehavior;
    message?: Readonly<{
        buildOverrides?: (ctx: Readonly<{
            session: unknown;
            settings?: Record<string, unknown>;
            metaOverrides?: Record<string, unknown>;
        }>) => Record<string, unknown> | undefined;
    }>;
    newSession?: Readonly<{
        /** Account dependencies are declared beside the descriptor interpreter that reads them. */
        configuredRuntimeSettingKeys?: readonly string[];
        /** Account reads made by installable dependency and resume experiment callbacks. */
        availabilitySettingKeys?: readonly string[];
        transcriptStorageSettingKeys?: readonly string[];
        /** Parsed native declarations for descriptive consumers; no chip factories or option-state reads. */
        agentInputExtraActionChipDefinitions?: readonly BooleanOptionActionChipDefinition[];
        /** Agent-authored portable runtime choice, bound to its declared setting. */
        runtimeDescriptorV1?: Readonly<{
            backendMode: Readonly<{
                settingKey: AgentUiSettingReferenceV1;
                values: readonly string[];
            }>;
        }>;
        resolveConfiguredRuntimeKind?: (ctx: {
            agentId: AgentLookupId;
            settings: Readonly<Record<string, unknown>>;
            pluginSettings?: AgentPluginSettingsSnapshot | null;
        }) => string | null;
        buildNewSessionOptions?: (ctx: {
            agentId: AgentLookupId;
            agentOptionState?: Record<string, unknown> | null;
        }) => Record<string, unknown> | null;
        canSelectWithoutDetectedCli?: (ctx: NewSessionCliSelectabilityContext) => boolean;
        getAgentInputExtraActionChips?: (ctx: {
            agentId: AgentLookupId;
            agentOptionState?: Record<string, unknown> | null;
            setAgentOptionState: (key: string, value: unknown) => void;
        }) => ReadonlyArray<AgentInputExtraActionChip> | undefined;
        supportsTranscriptStorageMode?: (ctx: {
            agentId: AgentLookupId;
            settings: Readonly<Record<string, unknown>>;
            storageMode: AgentTranscriptStorageMode;
        }) => boolean;
        getPreflightIssues?: (ctx: NewSessionPreflightContext) => readonly NewSessionPreflightIssue[];
        getRelevantInstallableDepKeys?: (ctx: NewSessionRelevantInstallableDepsContext) => readonly string[];
    }>;
    externalSessions?: Readonly<{
        browse?: Readonly<{
            order?: number;
            getSourceOptions?: (ctx: {
                agentId: ExternalSessionsAgentId;
                profile: Pick<AccountProfile, 'connectedServicesV2'> | null | undefined;
                labelsByKey: Readonly<Record<string, string | undefined>>;
            }) => readonly ExternalSessionBrowseSourceOption[];
            resolveLockedSourceOption?: (ctx: {
                agentId: ExternalSessionsAgentId;
                sourceOptions: readonly ExternalSessionBrowseSourceOption[];
                agentOptionState?: Record<string, unknown> | null;
                profile: Pick<AccountProfile, 'connectedServicesV2'> | null | undefined;
            }) => ExternalSessionBrowseSourceOption | null;
            buildLinkEnsureRequestExtras?: (ctx: {
                agentId: ExternalSessionsAgentId;
                source: ExternalSessionsSource;
                candidate: Readonly<{ details?: Record<string, unknown> }>;
            }) => ExternalSessionBrowseLinkEnsureRequestExtras;
            resolveCompatibleLinkSource?: (ctx: {
                agentId: ExternalSessionsAgentId;
                selectedSource: ExternalSessionsSource;
                candidateSource: ExternalSessionsSource;
            }) => ExternalSessionsSource | null;
        }>;
    }>;
    sessionHandoff?: Readonly<{
        buildProviderPatch?: (ctx: {
            agentId: AgentId;
            metadata: Record<string, unknown>;
            sourceMetadataForHandoff?: Record<string, unknown>;
            targetRemoteSessionId: string;
            targetDirectSource: ExternalSessionsSource | Record<string, unknown>;
            targetRuntimeDescriptor?: RuntimeDescriptorV1;
        }) => AgentSessionHandoffProviderPatch;
    }>;
    payload?: Readonly<{
        buildSpawnEnvironmentVariables?: (opts: {
            agentId: AgentLookupId;
            settings: Settings;
            pluginSettings?: AgentPluginSettingsSnapshot | null;
            environmentVariables: Record<string, string> | undefined;
            newSessionOptions?: Record<string, unknown> | null;
        }) => Record<string, string> | undefined;
        buildSpawnSessionExtras?: (opts: {
            agentId: AgentLookupId;
            settings: Settings;
            pluginSettings?: AgentPluginSettingsSnapshot | null;
            experiments: AgentResumeExperiments;
            resumeSessionId: string;
            newSessionOptions?: Record<string, unknown> | null;
            sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1 | null;
            updatedAt?: number;
        }) => AgentSpawnSessionExtras;
        buildResumeSessionExtras?: (opts: {
            agentId: AgentLookupId;
            experiments: AgentResumeExperiments;
            settings: Settings;
            pluginSettings?: AgentPluginSettingsSnapshot | null;
            session?: Session | null;
        }) => Record<string, unknown>;
        buildWakeResumeExtras?: (opts: {
            agentId: AgentLookupId;
            resumeCapabilityOptions: ResumeCapabilityOptions;
            session?: Session | null;
        }) => Record<string, unknown>;
    }>;
    sessionSubagents?: Readonly<{
        renderLaunchCards?: (ctx: {
            sessionId: string;
            scopeId: string;
            session: Session;
            subagents: readonly SessionSubagent[];
            renderInlineSurface: (surface: AgentSessionSubagentLaunchSurface) => ReactNode;
        }) => readonly ReactNode[];
        createTeammateLauncherDetailsTab?: (ctx: {
            session: Session;
            teamId: string;
            resolvePluginTranslation?: (pluginId: string, key: string) => string | null;
        }) => DetailsTab | null;
        /**
         * A Details tab that presents the Agent's launch surface (the same one `renderLaunchCards`
         * mounts), so a host can offer it from a menu instead of as a card in its pane.
         */
        createLaunchDetailsTab?: (ctx: {
            session: Session;
            subagents: readonly SessionSubagent[];
            resolvePluginTranslation?: (pluginId: string, key: string) => string | null;
        }) => DetailsTab | null;
    }>;
}>;

export type NewSessionPreflightContext = Readonly<{
    agentId: AgentLookupId;
    experiments: AgentResumeExperiments;
    resumeSessionId: string;
    results: CapabilityResults | undefined;
    /** The machine whose installed Agent declaration owns this read. */
    machineId?: string | null;
    pluginSettings?: AgentPluginSettingsSnapshot | null;
    pluginSettingsReadiness?: AgentPluginSettingsReadiness | null;
}>;

export type NewSessionCliSelectabilityContext = Readonly<{
    agentId: AgentLookupId;
    settings: Settings;
    agentOptionState?: Record<string, unknown> | null;
    /** The machine whose installed Agent declaration owns this decision. */
    machineId?: string | null;
    pluginSettings?: AgentPluginSettingsSnapshot | null;
}>;

export type NewSessionRelevantInstallableDepsContext = Readonly<{
    agentId: AgentLookupId;
    settings: Settings;
    experiments: AgentResumeExperiments;
    resumeSessionId: string;
    /**
     * The machine whose installables are being resolved. Omitted by the
     * explicitly machine-blind offline floor only; supplied whenever the
     * answer is about one selected machine's Agent.
     */
    machineId?: string | null;
    pluginSettings?: AgentPluginSettingsSnapshot | null;
}>;

export type NewSessionPreflightIssue = Readonly<{
    id: string;
    titleKey: TranslationKey;
    messageKey: TranslationKey;
    confirmTextKey: TranslationKey;
    action: 'openMachine';
}>;

/** The settings are still on their way: a start waits for them instead of reporting a problem. */
export function areAgentPluginSettingsPending(readiness: AgentPluginSettingsReadiness | null | undefined): boolean {
    return Boolean(readiness && !readiness.ready && !readiness.error && (readiness.loading || !readiness.settled));
}

export function resolveAgentPluginSettingsPreflightIssue(
    readiness: AgentPluginSettingsReadiness | null | undefined,
): NewSessionPreflightIssue | null {
    if (!readiness || readiness.ready) return null;
    const messageKey = readiness.error === 'unavailable'
        ? 'settingsPlugins.genericSettingsUnavailable'
        : readiness.error === 'failed' || readiness.error === 'outcomeUnknown'
            ? 'settingsPlugins.genericSettingsLoadError'
            : areAgentPluginSettingsPending(readiness)
                ? 'settingsPlugins.genericSettingsLoading'
                : 'settingsPlugins.genericSettingsUnavailable';
    return {
        id: `agent-plugin-settings-${readiness.error ?? (readiness.loading ? 'loading' : 'unavailable')}`,
        titleKey: 'settingsPlugins.genericSettingsTitle',
        messageKey,
        confirmTextKey: 'connect.openMachine',
        action: 'openMachine',
    };
}

export { CANONICAL_AGENTS_UI_BEHAVIOR };

export const AGENTS_UI_BEHAVIOR = CANONICAL_AGENTS_UI_BEHAVIOR;

const UNKNOWN_AGENT_UI_BEHAVIOR: AgentUiBehavior = Object.freeze({
    newSession: {
        supportsTranscriptStorageMode: () => false,
    },
});

function resolveKnownAgentUiBehavior(agentId: string | null | undefined): AgentUiBehavior | null {
    if (isBundledAgentId(agentId)) {
        return CANONICAL_AGENTS_UI_BEHAVIOR[agentId];
    }
    return null;
}

/**
 * The neutral fallback is the floor an installed Agent's own descriptor
 * builds on, so a declared field wins and an undeclared one keeps the safe
 * default. Interpreted entries are stable while published, so the merged
 * result is retained per entry rather than rebuilt on every read.
 */
const PROJECTED_AGENT_UI_BEHAVIOR_BY_ENTRY = new WeakMap<ProjectedAgentUiBehaviorEntry, AgentUiBehavior>();
const BUNDLED_PROJECTED_AGENT_UI_BEHAVIOR_BY_ENTRY = new WeakMap<ProjectedAgentUiBehaviorEntry, AgentUiBehavior>();

function resolveProjectedAgentUiBehavior(
    agentId: string | null | undefined,
    machineId: string | null | undefined,
    accountScope?: ServerAccountScope | null,
): AgentUiBehavior | null {
    const entry = resolveProjectedAgentUiBehaviorEntry(agentId, machineId, accountScope);
    if (!entry) return null;
    const retained = PROJECTED_AGENT_UI_BEHAVIOR_BY_ENTRY.get(entry);
    if (retained) return retained;
    const merged = Object.freeze(mergeAgentUiBehavior(UNKNOWN_AGENT_UI_BEHAVIOR, entry.behavior));
    PROJECTED_AGENT_UI_BEHAVIOR_BY_ENTRY.set(entry, merged);
    return merged;
}

/**
 * `machineId` narrows the projected half to the machine that owns the render.
 * A bundled Agent's behavior ships in this binary and is identical everywhere,
 * so it ignores the machine; an installed Agent's descriptor is a per-machine
 * fact and two machines can hold different versions of it. Callers that know
 * the owning machine — every Session-scoped read — pass it so a Session on one
 * machine can never render with another machine's declaration.
 */
export function resolveAgentUiBehavior(
    agentId: string | null | undefined,
    machineId?: string | null,
    accountScope?: ServerAccountScope | null,
): AgentUiBehavior {
    const behavior = resolveKnownAgentUiBehavior(agentId);
    if (behavior) {
        // A bundled Agent dogfoods the same machine-/Account-qualified public
        // descriptor seam as an installed Agent. The build-time declaration is
        // the offline floor; an exact current machine projection can refresh
        // localized/public declaration facts without granting a private UI
        // callback or falling back to another machine.
        const entry = machineId
            ? resolveProjectedAgentUiBehaviorEntry(agentId, machineId, accountScope)
            : null;
        if (entry) {
            const retained = BUNDLED_PROJECTED_AGENT_UI_BEHAVIOR_BY_ENTRY.get(entry);
            if (retained) return retained;
            const merged = Object.freeze(mergeAgentUiBehavior(behavior, entry.behavior));
            BUNDLED_PROJECTED_AGENT_UI_BEHAVIOR_BY_ENTRY.set(entry, merged);
            return merged;
        }
        return behavior;
    }
    // An Agent that ships a descriptor is projected from it; the neutral
    // fallback is reserved for one that ships none.
    return resolveProjectedAgentUiBehavior(agentId, machineId, accountScope) ?? UNKNOWN_AGENT_UI_BEHAVIOR;
}

export function resolveConfiguredAgentRuntimeKindFromUiBehavior(params: Readonly<{
    agentId: string;
    settings: Readonly<Record<string, unknown>>;
    pluginSettings?: AgentPluginSettingsSnapshot | null;
    machineId?: string | null;
    accountScope?: ServerAccountScope | null;
}>): string | null {
    return resolveAgentUiBehavior(params.agentId, params.machineId, params.accountScope)
        .newSession
        ?.resolveConfiguredRuntimeKind?.({
            agentId: params.agentId,
            settings: mergeAgentBehaviorSettings(params.settings, params.pluginSettings),
            pluginSettings: params.pluginSettings,
        }) ?? null;
}

export function resolveAgentUiBehaviorFromFlavor(flavor: unknown): AgentUiBehavior | null {
    const agentId = typeof flavor === 'string' ? resolveAgentIdFromFlavor(flavor) : null;
    return agentId ? resolveAgentUiBehavior(agentId) : null;
}

export function resolveAgentUiBehaviorFromSessionMetadata(
    metadata: unknown,
    accountScope?: ServerAccountScope | null,
): AgentUiBehavior | null {
    const agentId = resolveAgentIdFromSessionMetadata(metadata);
    // The Session's own metadata already carries the machine that runs it, so
    // the machine-scoped read costs no call-site change anywhere.
    return agentId ? resolveAgentUiBehavior(agentId, resolveSessionMachineId(metadata), accountScope) : null;
}

/** The descriptor's own qualified copy source for a mounted Session presentation. */
export function resolveAgentUiBehaviorTranslationSourceFromSessionMetadata(
    metadata: unknown,
    accountScope?: ServerAccountScope | null,
): ProjectedAgentUiBehaviorTranslationSource | null {
    const agentId = resolveAgentIdFromSessionMetadata(metadata);
    return agentId
        ? resolveProjectedAgentUiBehaviorTranslationSource(agentId, resolveSessionMachineId(metadata), accountScope)
        : null;
}

/**
 * The runner's own report that it now holds a queued prompt. Any Agent can
 * publish it through the public SDK runtime context
 * (`pendingInputInterruptAndRunLocalId`), so reading it is host work; the Agent
 * only declares the label and whether interrupt-and-run is honoured.
 */
function readCustodyObservedLocalId(session: Session): string | null {
    const value = session.agentState?.capabilities?.pendingInputInterruptAndRunLocalId;
    return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * The machine that owns a Session's render, read through the canonical owner
 * metadata view. Every Session-scoped behavior read passes it so a decision
 * about the Agent running on this machine can never be answered with another
 * machine's declaration.
 *
 * It accepts a session-like value because the outbound message path carries the
 * Session untyped; the narrowing is the same one the descriptor interpreter
 * already uses, so there is one owner-metadata reader rather than two.
 */
export function resolveOwningMachineIdForSession(session: unknown): string | null {
    return resolveSessionMachineId(readOwnerMetadataFromSessionLike(session));
}

function resolveSessionAgentUiBehavior(session: Session): AgentUiBehavior | null {
    const ownerMetadata = readSessionOwnerMetadataView(session);
    const agentId = resolveAgentIdFromSessionMetadata(ownerMetadata);
    if (!agentId) return null;
    return resolveAgentUiBehavior(agentId, resolveSessionMachineId(ownerMetadata));
}

export function resolvePendingDeliveryLabelKeyForSession(ctx: Readonly<{
    session: Session;
    localId: string | null;
    detail: PendingDeliveryDetailV1 | undefined;
}>): TranslationKey | null {
    const custodyLabelKey = resolveSessionAgentUiBehavior(ctx.session)?.pendingDelivery?.custodyLabelKey;
    if (!custodyLabelKey) return null;
    if (ctx.detail === 'custody_observed') return custodyLabelKey;
    const custodyObservedLocalId = readCustodyObservedLocalId(ctx.session);
    return ctx.localId !== null
        && ctx.localId.length > 0
        && ctx.localId === custodyObservedLocalId
        ? custodyLabelKey
        : null;
}

export function resolvePendingDeliveryTransientActionForSession(ctx: Readonly<{
    session: Session;
    localId: string;
    wireMode: PendingInputServerWireMode;
}>): PendingDeliveryTransientAction | null {
    if (ctx.wireMode !== 'pending_input_v1') return null;
    if (resolveSessionAgentUiBehavior(ctx.session)?.pendingDelivery?.interruptAndRun !== true) return null;
    if (readCustodyObservedLocalId(ctx.session) !== ctx.localId) return null;
    const stateAt = ctx.session.agentState?.capabilities?.pendingInputInterruptAndRunStateAt;
    return {
        id: 'interrupt_and_run',
        localId: ctx.localId,
        ...(typeof stateAt === 'number' ? { stateAtMs: stateAt } : {}),
    };
}

export type AttachedSessionTerminalRefusal = 'session_inactive' | 'session_not_attachable' | 'terminal_host_unavailable' | 'open_in_herdr';

/** The runner can publish a live provider presentation before it has an attachment ID. */
export function resolveAttachedSessionTerminalRefusal(session: Session): AttachedSessionTerminalRefusal | null {
    if (session.active !== true) return 'session_inactive';
    if (resolveSessionAgentUiBehavior(session)?.attachedSessionTerminal?.supported !== true) return 'session_not_attachable';
    const metadata = readSessionOwnerMetadataView(session);
    const terminal = metadata?.terminal;
    if (isLegacyAdoptedHerdrCoreTerminal(terminal)) return 'open_in_herdr';
    const serviceability = terminal?.controlServiceabilityV1;
    const hosted = terminal?.mode !== undefined && terminal.mode !== 'plain';
    if (hosted && serviceability?.v === 1 && serviceability.state === 'servable' && serviceability.retired !== true
        && serviceability.attachmentId?.trim()) return null;

    const selectedHost = terminal?.mode === 'plain' ? terminal.requested : terminal?.mode;
    if (metadata?.startedBy === 'daemon'
        && (selectedHost === undefined || selectedHost === 'plain' || isProviderAttachTerminalHost(selectedHost))) {
        const capabilities = metadata.agentRuntimeCapabilitiesV1;
        const rawLocalControl = capabilities && typeof capabilities === 'object' && 'localControl' in capabilities
            ? capabilities.localControl
            : undefined;
        const { data: localControl } = SessionOwnerAgentRuntimeCapabilitiesV1Schema.shape.localControl.safeParse(rawLocalControl);
        if (localControl?.supported === true && localControl.attachStrategy === 'provider_attach'
            && localControl.topology === 'shared') {
            return session.agentState?.localControl?.canAttach === true ? null : 'terminal_host_unavailable';
        }
    }
    return hosted ? 'terminal_host_unavailable' : 'session_not_attachable';
}

export function classifyAgentSessionComposerNonSteerablePayload(opts: {
    session: Session | null;
    agentTargetKey?: string | null;
    metaOverrides?: Record<string, unknown> | null;
    currentRunnerProcessIdentity?: CurrentSessionRunnerProcessIdentity | null;
}): AgentSessionComposerNonSteerableReason | null {
    const agentId = resolveAgentIdFromSessionMetadata(
        opts.session ? readSessionOwnerMetadataView(opts.session) : null,
    );
    if (!opts.session || !agentId) return null;
    const ownerMetadata = readSessionOwnerMetadataView(opts.session);
    const explicitAgentTargetKey = typeof opts.agentTargetKey === 'string'
        ? opts.agentTargetKey.trim()
        : '';
    const canonicalIntent = ownerMetadata
        && typeof ownerMetadata === 'object'
        && !Array.isArray(ownerMetadata)
        ? SessionModelSelectionIntentV1Schema.safeParse(
            (ownerMetadata as Readonly<Record<string, unknown>>).modelSelectionIntentV1,
        )
        : null;
    const configuredBackend = readAcpConfiguredBackendV1FromMetadata(ownerMetadata);
    const agentTargetKey = explicitAgentTargetKey
        || readSessionModelSelectionV2FromMetadata(ownerMetadata)?.ref.agentTargetKey
        || (canonicalIntent?.success
            ? canonicalIntent.data.selection?.agentTargetKey ?? ''
            : '')
        || (configuredBackend
            ? buildBackendTargetKeyV2({
                kind: 'backend',
                backendId: configuredBackend.backendId,
                configuredBackendId: configuredBackend.backendId,
                sourceKind: 'configured',
            })
            : '')
        || readAgentUniverseBackendTargetKey(agentId);
    if (agentTargetKey === null) return null;

    return resolveAgentUiBehavior(agentId, resolveSessionMachineId(ownerMetadata))
        .sessionComposer?.classifyNonSteerablePayload?.({
        agentId,
        agentTargetKey,
        session: opts.session,
        metaOverrides: opts.metaOverrides ?? null,
        currentRunnerProcessIdentity: opts.currentRunnerProcessIdentity ?? null,
    }) ?? null;
}

export function getAgentResumeExperimentsFromSettings(
    agentId: AgentLookupId,
    settings: Settings,
    machineId?: string | null,
    pluginSettings?: AgentPluginSettingsSnapshot | null,
): AgentResumeExperiments {
    const enabled = true;
    const defs = resolveAgentUiBehavior(agentId, machineId).resume?.experimentSwitches ?? [];
    if (defs.length === 0) return { enabled, switches: {} };
    // Normalize the scoped record exactly once at this legacy Settings
    // boundary. Every declaration callback below observes the same effective
    // snapshot, so a mixed global/scoped read cannot drift between switches.
    const effectiveSettings = mergeAgentBehaviorSettings(settings, pluginSettings);
    const switches: Record<string, boolean> = {};
    for (const def of defs) {
        if (typeof def.getValue === 'function') {
            switches[def.id] = def.getValue(effectiveSettings);
            continue;
        }
        switches[def.id] = readAgentUiSetting(effectiveSettings, def.settingKey) === true;
    }
    return { enabled, switches };
}

export function buildResumeCapabilityOptionsFromUiState(opts: {
    settings: Pick<Settings, 'backendEnabledByTargetKey'>;
    pluginSettings?: AgentPluginSettingsSnapshot | null;
    results: CapabilityResults | undefined;
}): ResumeCapabilityOptions {
    return {
        accountSettings: mergeAgentBehaviorSettings(opts.settings, opts.pluginSettings),
    };
}

export function getNewSessionPreflightIssues(ctx: NewSessionPreflightContext): readonly NewSessionPreflightIssue[] {
    const pluginSettingsIssue = resolveAgentPluginSettingsPreflightIssue(ctx.pluginSettingsReadiness);
    if (pluginSettingsIssue) return [pluginSettingsIssue];
    const fn = resolveAgentUiBehavior(ctx.agentId, ctx.machineId).newSession?.getPreflightIssues;
    return fn ? fn(ctx) : [];
}

export function buildNewSessionOptionsFromUiState(opts: {
    agentId: AgentLookupId;
    agentOptionState?: Record<string, unknown> | null;
    /** The machine the composer is about to spawn on; see `buildSpawnSessionExtrasFromUiState`. */
    machineId?: string | null;
}): Record<string, unknown> | null {
    const fn = resolveAgentUiBehavior(opts.agentId, opts.machineId).newSession?.buildNewSessionOptions;
    return fn ? fn(opts) : null;
}

export function canSelectAgentWithoutDetectedCli(ctx: NewSessionCliSelectabilityContext): boolean {
    const fn = resolveAgentUiBehavior(ctx.agentId, ctx.machineId).newSession?.canSelectWithoutDetectedCli;
    return fn ? fn({ ...ctx, settings: mergeAgentBehaviorSettings(ctx.settings, ctx.pluginSettings) }) : false;
}

export function getNewSessionAgentInputExtraActionChips(opts: {
    agentId: AgentLookupId;
    agentOptionState?: Record<string, unknown> | null;
    setAgentOptionState: (key: string, value: unknown) => void;
    /** The machine the composer is about to spawn on; see `buildSpawnSessionExtrasFromUiState`. */
    machineId?: string | null;
}): ReadonlyArray<AgentInputExtraActionChip> | undefined {
    const fn = resolveAgentUiBehavior(opts.agentId, opts.machineId).newSession?.getAgentInputExtraActionChips;
    return fn ? fn(opts) : undefined;
}

export function getNewSessionRelevantInstallableDepKeys(
    ctx: NewSessionRelevantInstallableDepsContext,
): readonly string[] {
    const fn = resolveAgentUiBehavior(ctx.agentId, ctx.machineId).newSession?.getRelevantInstallableDepKeys;
    return fn ? fn({ ...ctx, settings: mergeAgentBehaviorSettings(ctx.settings, ctx.pluginSettings) }) : [];
}

export function buildSpawnSessionExtrasFromUiState(opts: {
    agentId: AgentLookupId;
    settings: Settings;
    pluginSettings?: AgentPluginSettingsSnapshot | null;
    resumeSessionId: string;
    /**
     * The machine the composer is about to spawn on. An installed Agent's
     * descriptor is a per-machine fact, so the spawn envelope is built from the
     * declaration held by the machine that will run the Session.
     */
    machineId?: string | null;
    newSessionOptions?: Record<string, unknown> | null;
    sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1 | null;
    updatedAt?: number;
}): AgentSpawnSessionExtras {
    const fn = resolveAgentUiBehavior(opts.agentId, opts.machineId).payload?.buildSpawnSessionExtras;
    if (!fn) return {};
    const experiments = getAgentResumeExperimentsFromSettings(
        opts.agentId,
        opts.settings,
        opts.machineId,
        opts.pluginSettings,
    );
    return fn({
        agentId: opts.agentId,
        settings: mergeAgentBehaviorSettings(opts.settings, opts.pluginSettings),
        pluginSettings: opts.pluginSettings,
        experiments,
        resumeSessionId: opts.resumeSessionId,
        newSessionOptions: opts.newSessionOptions ?? null,
        sessionConfigOptionOverrides: opts.sessionConfigOptionOverrides ?? null,
        ...(opts.updatedAt === undefined ? {} : { updatedAt: opts.updatedAt }),
    });
}

export function buildSpawnEnvironmentVariablesFromUiState(opts: {
    agentId: AgentLookupId;
    settings: Settings;
    pluginSettings?: AgentPluginSettingsSnapshot | null;
    environmentVariables: Record<string, string> | undefined;
    /** The machine the composer is about to spawn on; see `buildSpawnSessionExtrasFromUiState`. */
    machineId?: string | null;
    newSessionOptions?: Record<string, unknown> | null;
}): Record<string, string> | undefined {
    const fn = resolveAgentUiBehavior(opts.agentId, opts.machineId).payload?.buildSpawnEnvironmentVariables;
    return fn ? fn({ ...opts, settings: mergeAgentBehaviorSettings(opts.settings, opts.pluginSettings) }) : opts.environmentVariables;
}

export function buildResumeSessionExtrasFromUiState(opts: {
    agentId: AgentLookupId;
    settings: Settings;
    pluginSettings?: AgentPluginSettingsSnapshot | null;
    session?: Session | null;
}): Record<string, unknown> {
    const owningMachineId = resolveOwningMachineIdForSession(opts.session);
    const fn = resolveAgentUiBehavior(opts.agentId, owningMachineId).payload?.buildResumeSessionExtras;
    if (!fn) return {};
    const experiments = getAgentResumeExperimentsFromSettings(
        opts.agentId,
        opts.settings,
        owningMachineId,
        opts.pluginSettings,
    );
    return fn({
        agentId: opts.agentId,
        experiments,
        settings: mergeAgentBehaviorSettings(opts.settings, opts.pluginSettings),
        pluginSettings: opts.pluginSettings,
        session: opts.session,
    });
}

export function buildWakeResumeExtras(opts: {
    agentId: AgentLookupId;
    resumeCapabilityOptions: ResumeCapabilityOptions;
    session?: Session | null;
}): Record<string, unknown> {
    const fn = resolveAgentUiBehavior(
        opts.agentId,
        resolveOwningMachineIdForSession(opts.session),
    )?.payload?.buildWakeResumeExtras;
    return fn ? fn(opts) : {};
}

export function supportsEditableSessionGoals(ctx: {
    agentId: AgentLookupId;
    session: Session;
    daemonGoalControlsSupported?: boolean;
}): boolean {
    const profile = resolveSessionGoalActionCapabilityProfile(ctx);
    return profile !== null && (
        profile.canEdit
        || profile.canStop
        || profile.canClear
        || profile.canConfigureBudget
    );
}

/**
 * Effective goal-action profile for a session. Provider semantics are intersected with the active
 * runner or target daemon's callable controls here so every goal surface consumes one decision.
 * Agents without native goals use the daemon's Session-owned objective for Keep going.
 */
export function resolveSessionGoalActionCapabilityProfile(ctx: {
    agentId: AgentLookupId;
    session: Session;
    daemonGoalControlsSupported?: boolean;
}): GoalActionCapabilities | null {
    const execution = resolveSessionGoalExecutionCapabilities({
        session: ctx.session,
        machine: {
            metadata: {
                daemonSessionGoalControlsSupported: ctx.daemonGoalControlsSupported,
            },
        },
    });
    const workState = resolveAgentUiBehavior(
        ctx.agentId,
        resolveOwningMachineIdForSession(ctx.session),
    ).workState;
    if (!workState?.supportsEditableGoals?.(ctx)) {
        if (hasRuntimeSessionGoalControls(ctx.session) || !execution.canSet || !execution.canClear) return null;
        // A Happier objective needs no native goal declaration. Keep going owns
        // continuation; its switch, rather than native pause/resume, controls it.
        return { canEdit: true, canStop: false, canClear: true, canConfigureBudget: true };
    }
    const semanticProfile = workState.resolveGoalActionCapabilityProfile?.(ctx) ?? {
        canEdit: true,
        canStop: true,
        canClear: true,
        canConfigureBudget: true,
    };
    return {
        canEdit: semanticProfile.canEdit && execution.canSet,
        canStop: semanticProfile.canStop && execution.canSet,
        canClear: semanticProfile.canClear && execution.canClear,
        canConfigureBudget: semanticProfile.canConfigureBudget && execution.canSet,
    };
}
