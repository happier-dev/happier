import { ACCOUNT_SETTING_DEFINITIONS, MACHINE_TERMINAL_HOSTS, KeyboardShortcutRuleSchema, KeyboardShortcutRulesSchema, resolveNewSessionWizardSectionPresentation, type AccountSettings, type NewSessionWizardSelectionSectionId } from '../../account/settings/accountSettings.js';
import { resolveAutomaticUsageLimitWait } from '../../teams/managedDefaults.js';
import { GlassTintIntensitySchema } from '../../account/settings/glassTint.js';
import type { SettingDomainValueV1 } from './settingsOwnerActions.js';
import { normalizeActionsSettingsV1, setActionApprovalOverride, type ActionSurfaceKey } from '../actionSettings.js';
import { accountNotificationEventSoundStorageBinding, accountNotificationStorageBinding } from './notificationPreferenceMutations.js';
import { HAPPIER_NOTIFICATION_SOUNDS_BY_EVENT } from '../../account/settings/attentionDeliveryPolicy.js';
import { z } from '../../zodRuntimePolicy.js';
import { readDirectConnectionsEnabled, withDirectConnectionsEnabled, readMachineDirectConnectionChoice, withMachineDirectConnectionChoice } from '../../account/settings/peerMediationPreferencesV1.js';
import { MachineRetentionDefaultsV1Schema, updateMachineRetentionCategoryPreferenceV1, type MachineRetentionCategoryV1 } from '../../account/settings/machineRetentionDefaultsV1.js';
import type { FeatureId } from '../../features/catalog.js';
import { listUiFeatureToggleDefinitions, resolveUiFeatureToggleEnabled, buildUiFeatureToggleChange, buildUiFeatureExperimentsChange } from './featurePreferenceMutations.js';
import { GLASS_PRESETS, GLASS_BLUR_STEPS, GLASS_SURFACE_GROUPS, readGlassTintIntensity, resolveGlassTintSettingsDelta, readGlassMaterials, readGlassPreset, readGlassSurfaceMode, resolveGlassSurfaceModeSettingsDelta, resolveGlassPresetSettingsDelta, resolveGlassIntensitySettingsDelta, resolveGlassSurfaceSettingsDelta, type GlassSurfaceGroup } from './glassPreferenceMutations.js';
import { buildKeyboardShortcutResetDelta, buildKeyboardShortcutSetDelta, buildKeyboardShortcutToggleDelta } from './keyboardPreferenceMutations.js';
import { prepareDefaultProviderStateSharingChangeV1, prepareAgentProviderStateSharingChangeV1, AgentProviderStateSharingChangeV1Schema, type ProviderStateSharingMutationServicesV1 } from './providerStateSharingMutations.js';
import { BackendTargetKeyV2InputSchema, readBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import { LlmTaskRunnerChoiceV1Schema } from '../../llm/tasks/llmTaskRunnerConfigV1.js';
import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import { QualifiedConnectedAccountGroupRefSchema } from '../../connect/qualifiedConnectedAccountProjectionsV4.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { SessionReminderPresetIntentSchema, applySessionReminderPresetIntent } from '../../account/settings/sessionReminderPresetsV1.js';
import { buildScmGitRepoBackendPreferenceSettingsDelta, getFirstPartyScmBackendQualifiedId, getFirstPartyScmBackendLegacyLocalId, resolveScmGitRepoPreferredBackendId } from '../../scm/backendIdentity.js';
import { ScmDiffAreaSchema } from '../../scm/workingSnapshot.js';
import { artifactCollectionDisplayStorageBinding, collectionDisplayStorageBinding } from './collectionDisplaySettingBinding.js';
import { collectionColumnsStorageBinding } from './collectionColumnSettingBinding.js';
import { isConnectedAccountUsageReadsKey, updateConnectedAccountUsageReads } from '../../connect/connectedAccountUsageReads.js';
import { ExternalSessionsAutoLinkSourcePolicyIdentityV1Schema, ExternalSessionsAutoLinkSourcePolicyV1Schema, readExternalSessionsSettingsV1,
    removeExternalSessionsAutoLinkSourcePolicyV1, upsertExternalSessionsAutoLinkSourcePolicyV1 } from '../../sessions/external/followLifecycleV1.js';
export * from './featurePreferenceMutations.js';
export * from './glassPreferenceMutations.js';
export * from './keyboardPreferenceMutations.js';
export * from './providerStateSharingMutations.js';
import { THINKING_DISPLAY_CHOICES, isThinkingDisplayChoice, resolveThinkingDisplayChoice, resolveThinkingDisplayChoiceDelta,
    normalizeScmRemoteConfirmPolicy, shouldConfirmRemoteOperation, setRemoteConfirmationForKind,
    resolveQuotaGaugeWindowModes, isQuotaGaugeWindowMode, type ConnectedServiceQuotaGaugeWindowMode, readUsagePersonalPaceTarget, setUsagePersonalPaceTarget,
    resolveUsagePoolPaceTargets, setUsagePoolPaceTarget,
} from './accountSettingChoiceReducers.js';

type AgentPreferenceKey = 'sessionDefaultPermissionModeByTargetKey' | 'newSessionDefaultPersistenceModeByTargetKeyV1'
    | 'backendEnabledByTargetKey' | 'backendCliSourcePreferenceByTargetKey'
    | 'sessionIdleCompactionEnabledByTargetKey' | 'sessionIdleCompactionMinContextTokensByTargetKey' | 'sessionIdleCompactionCacheWindowOverrideMsByTargetKey';

type CoupledSettings = Pick<AccountSettings, 'codingPromptBehaviorV1' | 'usageLimitRecoverySettingsV1' | 'usagePacingTargetsV1'
    | 'scmRemoteConfirmPolicy' | 'attentionDeliveryPolicyV1' | 'sessionThinkingDisplayMode' | 'sessionThinkingInlinePresentation'
    | 'newSessionWizardSectionPresentationV1' | 'sessionProviderUsageGaugeWindowModes' | 'sessionProviderUsageGaugeWindowMode'
    | 'peerMediationPreferencesV1' | 'favoriteProfiles' | 'experiments' | 'featureToggles'
    | 'glassBlurEnabled' | 'glassBlurIntensity' | 'glassTintIntensity' | 'glassSurfaceMaterials' | 'scmCommitMessageGeneratorRunnerV1'
    | 'machineRetentionDefaultsV1' | 'connectedServicesProviderStateSharingSettingsV1'
    | 'keyboardShortcutDisabledCommandIdsV1' | 'keyboardShortcutOverridesV1'
    | 'sessionTerminalHost' | 'sessionUseTmux' | 'sessionTmuxByMachineId' | 'sessionTerminalHostByMachineId'
    | 'sessionTmuxSessionName' | 'sessionTmuxIsolated' | 'sessionTmuxTmpDir' | 'actionsSettingsV1'
    | AgentPreferenceKey
    | 'connectedAccountStatusEnabledByTargetKey' | 'connectedServicesAccountUsageReadsByServiceIdV1'
    | 'multiProviderPoolsV1' | 'defaultMultiProviderPoolIdV1'
    | 'scmGitRepoPreferredBackend' | 'scmGitRepoPreferredBackendQualifiedId' | 'scmDefaultDiffModeByBackend'
    | 'toolViewDetailLevelByToolName' | 'toolViewExpandedDetailLevelByToolName' | 'sessionReminderPresetsV1'
    | 'externalSessionsSettingsV1' | 'collectionDisplayPreferencesV1' | 'collectionColumnPreferencesV1' | 'sessionListIdentityDisplay' | 'sessionListLayoutV1'
    | 'sessionListStatusWords' | 'multiProviderPoolsV1' | 'defaultMultiProviderPoolIdV1'
    | 'sessionMessageSendMode' | 'sessionBusySteerSendPolicy'>;

export type PortableAccountSettingBindingV1 = Readonly<{
    scope: 'account'; kind: 'owner'; access: 'read_write' | 'read_only' | 'sensitive';
    /** The owner rebases one entry on the latest Account document, preserving its siblings. */
    entryMutation?: true | ((value: SettingDomainValueV1) => boolean);
    allowedValues?: readonly (string | number | boolean | null)[];
    read: (settings: CoupledSettings) => unknown;
    parse: (value: unknown) => Readonly<{ success: true; value: SettingDomainValueV1 }> | Readonly<{ success: false }>;
    mutate: (settings: CoupledSettings, value: SettingDomainValueV1) => Partial<CoupledSettings> | null;
    // For sparse intents whose storage schema preserves fields outside the read projection.
    mutatePersisted?: (settings: Readonly<Record<string, unknown>>, value: SettingDomainValueV1) => Partial<CoupledSettings> | null;
    reset?: (key: unknown) => Readonly<{ success: true; value: SettingDomainValueV1 }> | Readonly<{ success: false }>;
}>;
export type PortableAccountSettingPreparationResultV1 =
    | Readonly<{ status: 'prepared'; mutate: (settings: CoupledSettings) => Partial<CoupledSettings> | null }>
    | Readonly<{ status: 'confirmation_required'; agentIds: readonly string[] }>
    | Readonly<{ status: 'catalog_unavailable' | 'cancelled' | 'invalid_value' }>;
export type PreparedPortableAccountSettingBindingV1 = PortableAccountSettingBindingV1 & Readonly<{
    prepare: (settings: CoupledSettings, value: SettingDomainValueV1, services: ProviderStateSharingMutationServicesV1,
        context?: Readonly<{ signal?: AbortSignal; isCurrent(): boolean }>) => Promise<PortableAccountSettingPreparationResultV1>;
}>;

const boolean = (value: unknown) => typeof value === 'boolean' ? { success: true as const, value } : { success: false as const };
const owner = { scope: 'account', kind: 'owner', access: 'read_write' } as const;
function mutateMultiProviderPools(settings: Readonly<{ defaultMultiProviderPoolIdV1?: unknown }>, value: SettingDomainValueV1): Partial<CoupledSettings> | null {
    const parsed = ACCOUNT_SETTING_DEFINITIONS.multiProviderPoolsV1.parseMutationValue(value);
    if (!parsed.success) return null;
    const defaultId = settings.defaultMultiProviderPoolIdV1;
    const clearDefault = typeof defaultId === 'string' && !parsed.data.some(pool => pool.id === defaultId);
    return { multiProviderPoolsV1: parsed.data, ...(clearDefault ? { defaultMultiProviderPoolIdV1: null } : {}) };
}
const multiProviderPoolsStorage: PortableAccountSettingBindingV1 = { ...owner,
    read: settings => settings.multiProviderPoolsV1,
    parse: value => {
        const parsed = ACCOUNT_SETTING_DEFINITIONS.multiProviderPoolsV1.parseMutationValue(value);
        if (!parsed.success) return { success: false };
        const json = StrictJsonValueSchema.safeParse(parsed.data);
        return json.success ? { success: true, value: json.data } : { success: false };
    },
    mutate: mutateMultiProviderPools,
    mutatePersisted: mutateMultiProviderPools,
};
const ExternalSessionsAutoLinkSourceIntentSchema = z.union([
    ExternalSessionsAutoLinkSourcePolicyV1Schema, ExternalSessionsAutoLinkSourcePolicyIdentityV1Schema,
]);
function mutateExternalSessionsAutoLinkSource(settings: Readonly<{ externalSessionsSettingsV1?: unknown }>, value: SettingDomainValueV1): Partial<CoupledSettings> | null {
    const parsed = ExternalSessionsAutoLinkSourceIntentSchema.safeParse(value);
    if (!parsed.success) return null;
    return { externalSessionsSettingsV1: 'enabledAtMs' in parsed.data
        ? upsertExternalSessionsAutoLinkSourcePolicyV1(settings.externalSessionsSettingsV1, parsed.data)
        : removeExternalSessionsAutoLinkSourcePolicyV1(settings.externalSessionsSettingsV1, parsed.data) };
}
/** Upsert one complete policy, or remove its exact identity, against the latest Account value. */
export const externalSessionsAutoLinkSourceStorage: PortableAccountSettingBindingV1 = { ...owner, entryMutation: true,
    read: settings => readExternalSessionsSettingsV1(settings.externalSessionsSettingsV1)?.autoLinkSourcePolicies ?? [],
    parse: value => {
        const parsed = ExternalSessionsAutoLinkSourceIntentSchema.safeParse(value);
        return parsed.success ? { success: true, value: parsed.data } : { success: false };
    },
    mutate: mutateExternalSessionsAutoLinkSource,
    mutatePersisted: mutateExternalSessionsAutoLinkSource,
};
/**
 * The one user-facing answer to "when you send while the agent is working". It is a view over the
 * two persisted keys the delivery decision consumes, so older clients sharing the Account keep
 * reading values they understand. With a Pending-capable CLI, `agent_queue` and `server_pending`
 * take the same durable Pending path with the same requested action; only the busy policy and
 * `interrupt` change what a mid-turn send does, so both modes map onto the same answer.
 */
export const SESSION_BUSY_SEND_BEHAVIORS = ['add_to_turn', 'wait_for_turn', 'interrupt'] as const;
export type SessionBusySendBehavior = (typeof SESSION_BUSY_SEND_BEHAVIORS)[number];
type SessionBusySendSettings = Pick<AccountSettings, 'sessionMessageSendMode' | 'sessionBusySteerSendPolicy'>;
export function isSessionBusySendBehavior(value: unknown): value is SessionBusySendBehavior {
    return (SESSION_BUSY_SEND_BEHAVIORS as readonly unknown[]).includes(value);
}
export function resolveSessionBusySendBehavior(settings: Readonly<{
    messageSendMode: SessionBusySendSettings['sessionMessageSendMode'];
    busySteerSendPolicy: SessionBusySendSettings['sessionBusySteerSendPolicy'];
}>): SessionBusySendBehavior {
    if (settings.messageSendMode === 'interrupt') return 'interrupt';
    return settings.busySteerSendPolicy === 'server_pending' ? 'wait_for_turn' : 'add_to_turn';
}
/** Persisted writes for a chosen answer; `interrupt` leaves the irrelevant busy policy untouched. */
export function getSessionBusySendBehaviorSettings(behavior: SessionBusySendBehavior): Partial<SessionBusySendSettings> {
    switch (behavior) {
        case 'add_to_turn': return { sessionMessageSendMode: 'server_pending', sessionBusySteerSendPolicy: 'steer_immediately' };
        case 'wait_for_turn': return { sessionMessageSendMode: 'server_pending', sessionBusySteerSendPolicy: 'server_pending' };
        case 'interrupt': return { sessionMessageSendMode: 'interrupt' };
    }
}
export const sessionBusySendBehaviorStorage: PortableAccountSettingBindingV1 = { ...owner,
    allowedValues: SESSION_BUSY_SEND_BEHAVIORS,
    read: settings => resolveSessionBusySendBehavior({
        messageSendMode: settings.sessionMessageSendMode, busySteerSendPolicy: settings.sessionBusySteerSendPolicy,
    }),
    parse: value => isSessionBusySendBehavior(value) ? { success: true, value } : { success: false },
    // Equal writes return their patch too: a null patch means the owner refused the value.
    mutate: (_settings, value) => isSessionBusySendBehavior(value) ? getSessionBusySendBehaviorSettings(value) : null,
};
export const sessionReminderPresetStorage: PortableAccountSettingBindingV1 = { ...owner, entryMutation: true,
    read: settings => settings.sessionReminderPresetsV1,
    parse: value => {
        const parsed = SessionReminderPresetIntentSchema.safeParse(value);
        return parsed.success ? { success: true, value: parsed.data } : { success: false };
    },
    mutate: (settings, value) => {
        const parsed = SessionReminderPresetIntentSchema.safeParse(value);
        return parsed.success ? { sessionReminderPresetsV1: applySessionReminderPresetIntent(settings.sessionReminderPresetsV1, parsed.data) } : null;
    },
};
export const scmGitRoutingStorage: PortableAccountSettingBindingV1 = { ...owner,
    read: settings => resolveScmGitRepoPreferredBackendId({ legacyPreference: settings.scmGitRepoPreferredBackend,
        qualifiedPreference: settings.scmGitRepoPreferredBackendQualifiedId }),
    parse: value => typeof value === 'string' && buildScmGitRepoBackendPreferenceSettingsDelta(value)
        ? { success: true, value: value.trim() } : { success: false },
    mutate: (_settings, value) => buildScmGitRepoBackendPreferenceSettingsDelta(value),
};
const ScmBackendDiffIntentSchema = z.strictObject({ backendId: z.string().check(z.trim(), z.minLength(1)), mode: ScmDiffAreaSchema });
function parseScmBackendDiffIntent(value: unknown) {
    const parsed = ScmBackendDiffIntentSchema.safeParse(value);
    if (!parsed.success) return null;
    const record = ACCOUNT_SETTING_DEFINITIONS.scmDefaultDiffModeByBackend.parseMutationValue({ [parsed.data.backendId]: parsed.data.mode });
    return record.success ? parsed.data : null;
}
/** One backend-sized intent, merged over the current Account map by the Settings CAS owner. */
export const scmBackendDefaultDiffStorage = { ...owner, entryMutation: true,
    read: (settings: Pick<AccountSettings, 'scmDefaultDiffModeByBackend'>) => settings.scmDefaultDiffModeByBackend,
    parse: (value: unknown) => { const parsed = parseScmBackendDiffIntent(value); return parsed ? { success: true as const, value: parsed } : { success: false as const }; },
    mutate: (settings: Pick<AccountSettings, 'scmDefaultDiffModeByBackend'>, value: SettingDomainValueV1) => {
        const parsed = parseScmBackendDiffIntent(value);
        if (!parsed) return null;
        const backendId = getFirstPartyScmBackendQualifiedId(parsed.backendId) ?? parsed.backendId;
        const next = { ...settings.scmDefaultDiffModeByBackend, [backendId]: parsed.mode };
        const legacyId = getFirstPartyScmBackendLegacyLocalId(backendId);
        if (legacyId) delete next[legacyId];
        return { scmDefaultDiffModeByBackend: next };
    },
} satisfies PortableAccountSettingBindingV1;
const ToolDetailOverrideIntentSchema = z.strictObject({ toolName: z.string(), detailLevel: z.string() });
/** A single tool choice is merged into the latest map by the existing Account CAS owner. */
export function toolDetailOverrideStorage(kind: 'collapsed' | 'expanded'): PortableAccountSettingBindingV1 {
    const key = kind === 'collapsed' ? 'toolViewDetailLevelByToolName' : 'toolViewExpandedDetailLevelByToolName';
    function parse(value: unknown) {
        const intent = ToolDetailOverrideIntentSchema.safeParse(value);
        if (!intent.success) return null;
        // The Account's map schema owns both actual tool-key admission and each detail-level enum.
        // Clearing an override still validates its key using a detail level supported by both maps.
        const detailLevel = intent.data.detailLevel === 'default' ? 'summary' : intent.data.detailLevel;
        const record = ACCOUNT_SETTING_DEFINITIONS[key].parseMutationValue({ [intent.data.toolName]: detailLevel });
        if (!record.success || record.data === null || typeof record.data !== 'object' || Array.isArray(record.data)
            || !Object.entries(record.data).some(([toolName, value]: [string, unknown]) =>
                toolName === intent.data.toolName && value === detailLevel)) return null;
        return intent.data;
    }
    return { ...owner, entryMutation: true,
        read: settings => settings[key],
        parse: value => { const intent = parse(value); return intent ? { success: true, value: intent } : { success: false }; },
        mutate: (settings, value) => {
            const intent = parse(value);
            if (!intent) return null;
            const next: Record<string, string> = { ...settings[key] };
            if (intent.detailLevel === 'default') delete next[intent.toolName];
            else next[intent.toolName] = intent.detailLevel;
            const record = ACCOUNT_SETTING_DEFINITIONS[key].parseMutationValue(next);
            return record.success ? { [key]: record.data } : null;
        },
    };
}
const AgentPreferenceIntentSchema = z.strictObject({ agentTargetKey: BackendTargetKeyV2InputSchema, value: StrictJsonValueSchema });
/** One target-sized intent, revalidated and rebased by the existing Settings CAS owner. */
function agentPreferenceStorage(key: AgentPreferenceKey): PortableAccountSettingBindingV1 {
    function parse(value: unknown) {
        const intent = AgentPreferenceIntentSchema.safeParse(value);
        if (!intent.success) return null;
        if (intent.data.value === null) return { intent: intent.data, record: null };
        const record = ACCOUNT_SETTING_DEFINITIONS[key].parseMutationValue({ [intent.data.agentTargetKey]: intent.data.value });
        return record.success && record.data !== null && typeof record.data === 'object' && !Array.isArray(record.data)
            && Object.entries(record.data).some(([target, value]) => target === intent.data.agentTargetKey && value === intent.data.value)
            ? { intent: intent.data, record: { [intent.data.agentTargetKey]: intent.data.value } } : null;
    }
    return { ...owner, entryMutation: true, read: settings => settings[key],
        parse: value => { const admitted = parse(value); return admitted ? { success: true, value: admitted.intent } : { success: false }; },
        reset: key => { const target = BackendTargetKeyV2InputSchema.safeParse(key); return target.success
            ? { success: true, value: { agentTargetKey: target.data, value: null } } : { success: false }; },
        mutate: (settings, value) => {
            const admitted = parse(value);
            if (!admitted) return null;
            const next = { ...settings[key], ...admitted.record };
            if (admitted.record === null) delete next[admitted.intent.agentTargetKey];
            return { [key]: next };
        },
    };
}
const agentDefaultTranscriptStorage = agentPreferenceStorage('newSessionDefaultPersistenceModeByTargetKeyV1');
export const agentDefaultPermissionStorage = agentPreferenceStorage('sessionDefaultPermissionModeByTargetKey');
export const agentEnabledStorage = agentPreferenceStorage('backendEnabledByTargetKey');
export const agentExecutableSourceStorage = agentPreferenceStorage('backendCliSourcePreferenceByTargetKey');
export const agentIdleCompactionStorage = agentPreferenceStorage('sessionIdleCompactionEnabledByTargetKey');
export const agentIdleCompactionMinContextTokensStorage = agentPreferenceStorage('sessionIdleCompactionMinContextTokensByTargetKey');
export const agentIdleCompactionCacheWindowOverrideMsStorage = agentPreferenceStorage('sessionIdleCompactionCacheWindowOverrideMsByTargetKey');
const ConnectedServiceUsageReadsIntentSchema = z.strictObject({ serviceKey: z.string().check(z.maxLength(1024)), value: z.nullable(z.boolean()) });
/** One qualified service or account's "Read account usage" switch. */
export const connectedServiceUsageReadsStorage: PortableAccountSettingBindingV1 = { ...owner, entryMutation: true,
    read: settings => settings.connectedServicesAccountUsageReadsByServiceIdV1,
    parse: value => { const intent = ConnectedServiceUsageReadsIntentSchema.safeParse(value);
        return intent.success && isConnectedAccountUsageReadsKey(intent.data.serviceKey) ? { success: true, value: intent.data } : { success: false }; },
    reset: key => typeof key === 'string' && isConnectedAccountUsageReadsKey(key)
        ? { success: true, value: { serviceKey: key, value: null } } : { success: false },
    mutate: (settings, value) => {
        const intent = ConnectedServiceUsageReadsIntentSchema.safeParse(value);
        if (!intent.success) return null;
        const next = updateConnectedAccountUsageReads({ valuesByServiceKey: settings.connectedServicesAccountUsageReadsByServiceIdV1 ?? {},
            serviceKey: intent.data.serviceKey, value: intent.data.value });
        return next ? { connectedServicesAccountUsageReadsByServiceIdV1: next } : null;
    },
};
export const sharingPerAgentStorage: PreparedPortableAccountSettingBindingV1 = { ...owner, entryMutation: true,
    read: settings => settings.connectedServicesProviderStateSharingSettingsV1.byAgentId,
    parse: value => { const parsed = AgentProviderStateSharingChangeV1Schema.safeParse(value);
        return parsed.success ? { success: true, value: parsed.data } : { success: false }; },
    mutate: () => null,
    prepare: async (settings, value, services, context) => {
        const parsed = AgentProviderStateSharingChangeV1Schema.safeParse(value);
        if (!parsed.success) return { status: 'invalid_value' };
        if (context?.signal?.aborted || context?.isCurrent() === false) return { status: 'cancelled' };
        const prepared = await prepareAgentProviderStateSharingChangeV1(settings.connectedServicesProviderStateSharingSettingsV1, parsed.data, services);
        if (prepared.status !== 'prepared') return prepared;
        if (context?.signal?.aborted || context?.isCurrent() === false) return { status: 'cancelled' };
        return { status: 'prepared', mutate: current => {
            if (context?.signal?.aborted || context?.isCurrent() === false) return null;
            const next = prepared.mutate(current.connectedServicesProviderStateSharingSettingsV1);
            return next ? { connectedServicesProviderStateSharingSettingsV1: next } : null;
        } };
    },
};
const instructionsAgentEditsModes = ['off', 'default', 'ask_first', 'allowed'] as const;
function isInstructionsAgentEditsMode(value: unknown): value is typeof instructionsAgentEditsModes[number] {
    return value === 'off' || value === 'default' || value === 'ask_first' || value === 'allowed';
}
/** A scalar intent over one policy surface, rebased by the Account settings owner. */
export const instructionsAgentEditsStorage: PortableAccountSettingBindingV1 = { ...owner, allowedValues: instructionsAgentEditsModes,
    read: settings => {
        const policy = normalizeActionsSettingsV1(settings.actionsSettingsV1);
        const entry = policy.actions['prompt_doc.update'];
        if (entry?.disabledSurfaces.includes('agent')) return 'off';
        if (entry?.approvalRequiredSurfaces.includes('agent')) return 'ask_first';
        return policy.approvalWaivedSurfaces?.['prompt_doc.update']?.includes('agent') ? 'allowed' : 'default';
    },
    parse: value => isInstructionsAgentEditsMode(value) ? { success: true, value } : { success: false },
    mutate: (settings, value) => {
        if (!isInstructionsAgentEditsMode(value)) return null;
        const policy = normalizeActionsSettingsV1(settings.actionsSettingsV1);
        const prior = policy.actions['prompt_doc.update'];
        const disabledSurfaces: ActionSurfaceKey[] = prior?.disabledSurfaces.filter(surface => surface !== 'agent') ?? [];
        if (value === 'off') disabledSurfaces.push('agent');
        const selected = normalizeActionsSettingsV1({ ...policy, actions: { ...policy.actions,
            'prompt_doc.update': { ...prior, disabledSurfaces },
        } });
        return { actionsSettingsV1: setActionApprovalOverride({ settings: selected,
            actionId: 'prompt_doc.update', surface: 'agent',
            approvalRequired: value === 'ask_first' ? true : value === 'allowed' ? false : null,
        }) };
    },
};
export const directConnectionsStorage: PortableAccountSettingBindingV1 = { ...owner,
    read: settings => readDirectConnectionsEnabled(settings.peerMediationPreferencesV1), parse: boolean,
    mutate: (settings, value) => typeof value === 'boolean' ? { peerMediationPreferencesV1: withDirectConnectionsEnabled(settings.peerMediationPreferencesV1, value) } : null,
};
/** The keyed Action and the Machine row share the existing peer-preference mutation and Account CAS. */
const MachineDirectConnectionKeySchema = z.string().check(z.trim(), z.minLength(1), z.refine(value => value !== '__proto__'));
const MachineDirectConnectionChoiceSchema = z.enum(['default', 'direct', 'relay']);
export const machineDirectConnectionStorage = {
    scope: 'account', kind: 'machineDirectConnection', access: 'read_write',
    allowedValues: MachineDirectConnectionChoiceSchema.options,
    key: MachineDirectConnectionKeySchema,
    value: MachineDirectConnectionChoiceSchema,
    read: (settings: Pick<AccountSettings, 'peerMediationPreferencesV1'>, machineId: string) =>
        readMachineDirectConnectionChoice(settings.peerMediationPreferencesV1, machineId),
    mutate: (settings: Pick<AccountSettings, 'peerMediationPreferencesV1'>, machineId: string, value: unknown) => {
        const key = MachineDirectConnectionKeySchema.safeParse(machineId);
        const choice = MachineDirectConnectionChoiceSchema.safeParse(value);
        if (!key.success || !choice.success) return null;
        return { peerMediationPreferencesV1: withMachineDirectConnectionChoice(settings.peerMediationPreferencesV1, key.data, choice.data) };
    },
} as const;
export const defaultEnvironmentShowFirstStorage: PortableAccountSettingBindingV1 = { ...owner,
    read: settings => settings.favoriteProfiles.includes(''), parse: boolean,
    mutate: (settings, value) => typeof value === 'boolean' ? { favoriteProfiles: value
        ? [...settings.favoriteProfiles.filter(id => id !== ''), ''] : settings.favoriteProfiles.filter(id => id !== '') } : null,
};
export function featureToggleStorage(featureId: FeatureId): PortableAccountSettingBindingV1 { return { ...owner,
    read: settings => resolveUiFeatureToggleEnabled(settings, featureId), parse: boolean,
    mutate: (settings, value) => typeof value === 'boolean' ? buildUiFeatureToggleChange(settings, featureId, value) : null,
}; }
export const experimentalFeaturesStorage: PortableAccountSettingBindingV1 = { ...owner,
    read: settings => settings.experiments, parse: boolean,
    mutate: (settings, value) => typeof value === 'boolean' ? buildUiFeatureExperimentsChange(settings, value) : null,
};
export const glassPresetStorageBinding: PortableAccountSettingBindingV1 = { ...owner, allowedValues: GLASS_PRESETS,
    read: readGlassPreset,
    parse: value => GLASS_PRESETS.some(preset => preset === value) && typeof value === 'string' ? { success: true, value } : { success: false },
    mutate: (settings, value) => { const preset = GLASS_PRESETS.find(preset => preset === value); return preset ? resolveGlassPresetSettingsDelta(settings, preset) : null; },
};
export const glassIntensityStorageBinding: PortableAccountSettingBindingV1 = { ...owner, allowedValues: ['light', 'regular', 'strong'],
    read: settings => settings.glassBlurIntensity ?? 'regular',
    parse: value => value === 'light' || value === 'regular' || value === 'strong' ? { success: true, value } : { success: false },
    mutate: (settings, value) => value === 'light' || value === 'regular' || value === 'strong' ? resolveGlassIntensitySettingsDelta(settings, value) : null,
};
export const glassTintStorageBinding: PortableAccountSettingBindingV1 = { ...owner,
    read: settings => readGlassTintIntensity(settings.glassTintIntensity),
    parse: value => {
        const parsed = GlassTintIntensitySchema.safeParse(value);
        return parsed.success ? { success: true, value: parsed.data } : { success: false };
    },
    mutate: (settings, value) => {
        const parsed = GlassTintIntensitySchema.safeParse(value);
        return parsed.success ? resolveGlassTintSettingsDelta(settings, parsed.data) : null;
    },
};
export function glassSurfaceStorageBinding(group: GlassSurfaceGroup, field: 'blur' | 'opacity' | 'mode'): PortableAccountSettingBindingV1 {
    if (field === 'mode') return { ...owner, allowedValues: ['glass', 'solid'],
        read: settings => readGlassSurfaceMode(settings, group),
        parse: value => value === 'glass' || value === 'solid' ? { success: true, value } : { success: false },
        mutate: (settings, value) => value === 'glass' || value === 'solid' ? resolveGlassSurfaceModeSettingsDelta(settings, group, value) : null,
    };
    return { ...owner,
    ...(field === 'blur' ? { allowedValues: GLASS_BLUR_STEPS } : {}),
    read: settings => readGlassMaterials(settings)[group][field],
    parse: value => field === 'opacity'
        ? typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? { success: true, value } : { success: false }
        : value === 'off' || value === 'light' || value === 'regular' || value === 'strong' ? { success: true, value } : { success: false },
    mutate: (settings, value) => field === 'opacity'
        ? typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? resolveGlassSurfaceSettingsDelta(settings, group, { opacity: value }) : null
        : value === 'off' || value === 'light' || value === 'regular' || value === 'strong' ? resolveGlassSurfaceSettingsDelta(settings, group, { blur: value }) : null,
}; }
/**
 * The commit message runner choice: `{ v: 1, mode: 'auto' }` or one explicit runner
 * (LlmTaskRunnerConfigV1). A bare Agent id is accepted as that Agent on its default model.
 */
function parseCommitMessageRunner(value: unknown): Readonly<{ success: true; value: SettingDomainValueV1 }> | Readonly<{ success: false }> {
    const agentId = typeof value === 'string' ? value.trim() : null;
    const agentTargetKey = agentId ? readBackendTargetKeyV2({ kind: 'builtInAgent', agentId }) : null;
    if (agentId !== null && !agentTargetKey) return { success: false };
    const candidate = agentTargetKey
        ? { v: 1, modelSelection: { agentTargetKey, providerConnectionId: null, modelId: 'default' }, permissionMode: 'no_tools' } : value;
    const parsed = ACCOUNT_SETTING_DEFINITIONS.scmCommitMessageGeneratorRunnerV1.parseMutationValue(candidate);
    return parsed.success ? { success: true, value: StrictJsonValueSchema.parse(parsed.data) } : { success: false };
}
export const commitMessageAgentStorage: PortableAccountSettingBindingV1 = { ...owner,
    read: settings => settings.scmCommitMessageGeneratorRunnerV1,
    parse: parseCommitMessageRunner,
    mutate: (_settings, value) => {
        const parsed = parseCommitMessageRunner(value);
        return parsed.success ? { scmCommitMessageGeneratorRunnerV1: parsed.value === null ? null : LlmTaskRunnerChoiceV1Schema.parse(parsed.value) } : null;
    },
};
export const sharingConfigStorage: PortableAccountSettingBindingV1 = { ...owner,
    read: settings => settings.connectedServicesProviderStateSharingSettingsV1.defaults.configMode,
    parse: value => value === 'linked' || value === 'copied' || value === 'isolated' ? { success: true, value } : { success: false },
    mutate: (settings, value) => value === 'linked' || value === 'copied' || value === 'isolated' ? {
        connectedServicesProviderStateSharingSettingsV1: { ...settings.connectedServicesProviderStateSharingSettingsV1,
            defaults: { ...settings.connectedServicesProviderStateSharingSettingsV1.defaults, configMode: value } },
    } : null,
};
/** Shared-state admission remains the catalog-backed consent owner's responsibility. */
export const sharingStateStorage: PreparedPortableAccountSettingBindingV1 = { ...owner,
    read: settings => settings.connectedServicesProviderStateSharingSettingsV1.defaults.stateMode === 'shared', parse: boolean,
    mutate: () => null,
    prepare: async (settings, value, services, context) => {
        if (typeof value !== 'boolean') return { status: 'invalid_value' };
        if (context?.signal?.aborted || context?.isCurrent() === false) return { status: 'cancelled' };
        const prepared = await prepareDefaultProviderStateSharingChangeV1(settings.connectedServicesProviderStateSharingSettingsV1, value, services);
        if (prepared.status !== 'prepared') return prepared;
        if (context?.signal?.aborted || context?.isCurrent() === false) return { status: 'cancelled' };
        return { status: 'prepared', mutate: current => {
            if (context?.signal?.aborted || context?.isCurrent() === false) return null;
            const next = prepared.mutate(current.connectedServicesProviderStateSharingSettingsV1);
            return next ? { connectedServicesProviderStateSharingSettingsV1: next } : null;
        } };
    },
};
export function categoryBinding(category: MachineRetentionCategoryV1): PortableAccountSettingBindingV1 { return { ...owner, entryMutation: true,
    read: settings => settings.machineRetentionDefaultsV1[category] ?? null,
    parse: value => {
        if (value === null) return { success: true, value };
        const parsed = MachineRetentionDefaultsV1Schema.safeParse({ v: 1, [category]: value });
        const policy = parsed.success ? parsed.data[category] : undefined;
        return policy ? { success: true, value: policy } : { success: false };
    },
    mutate: (settings, value) => {
        if (value === null) return { machineRetentionDefaultsV1: updateMachineRetentionCategoryPreferenceV1(settings.machineRetentionDefaultsV1, category, null) };
        const parsed = MachineRetentionDefaultsV1Schema.safeParse({ v: 1, [category]: value });
        const policy = parsed.success ? parsed.data[category] : undefined;
        return policy ? { machineRetentionDefaultsV1: updateMachineRetentionCategoryPreferenceV1(settings.machineRetentionDefaultsV1, category, policy) } : null;
    },
}; }
export { MACHINE_TERMINAL_HOSTS };
export type MachineTerminalHost = typeof MACHINE_TERMINAL_HOSTS[number];
const terminalHostValueSchema = z.enum(MACHINE_TERMINAL_HOSTS);
type MachineTerminalSettings = Pick<CoupledSettings, 'sessionTerminalHost' | 'sessionUseTmux' | 'sessionTmuxByMachineId' | 'sessionTerminalHostByMachineId'>
    & Partial<Pick<AccountSettings, 'sessionTmuxOptionsByMachineId'>>;

export function readMachineTerminalHostOverride(settings: MachineTerminalSettings, machineId: string) {
    const tmuxByMachineId = settings.sessionTmuxByMachineId;
    const tmux = tmuxByMachineId && Object.hasOwn(tmuxByMachineId, machineId) ? tmuxByMachineId[machineId] : undefined;
    const hosts = settings.sessionTerminalHostByMachineId;
    const host = hosts && Object.hasOwn(hosts, machineId) ? hosts[machineId] : undefined;
    const machineOptions = settings.sessionTmuxOptionsByMachineId;
    const savedOptions = machineOptions && Object.hasOwn(machineOptions, machineId) ? machineOptions[machineId] : undefined;
    // Choosing a host copies the Account's folder into this record, so an empty one here is no choice.
    // A value that was never saved stays out: the answer's schema takes no empty one.
    const legacyOptions = tmux && {
        ...(tmux.sessionName === undefined ? {} : { sessionName: tmux.sessionName }),
        ...(tmux.isolated === undefined ? {} : { isolated: tmux.isolated }),
        ...(tmux.tmpDir ? { tmpDir: tmux.tmpDir } : {}),
    };
    return {
        host: tmux?.useTmux ? 'tmux' as const : host ?? (tmux ? 'none' as const : null),
        tmux: savedOptions ? { ...legacyOptions, ...savedOptions } : legacyOptions,
    };
}

export function resolveTerminalHost(params: { settings: MachineTerminalSettings; machineId: string | null }): MachineTerminalHost {
    const { settings, machineId } = params;
    const override = machineId ? readMachineTerminalHostOverride(settings, machineId).host : null;
    if (override !== null) return override;
    if (settings.sessionTerminalHost !== 'legacy') return settings.sessionTerminalHost ?? 'none';
    if (settings.sessionUseTmux) return 'tmux';
    return 'none';
}
/** Update only the host choice and its representation for older clients. */
export function buildMachineTerminalSettingsPatch(params: Readonly<{
    settings: Pick<CoupledSettings, 'sessionTmuxByMachineId' | 'sessionTerminalHostByMachineId' | 'sessionTmuxSessionName' | 'sessionTmuxIsolated' | 'sessionTmuxTmpDir'>;
    machineId: string;
    host: MachineTerminalHost | null;
}>): Pick<CoupledSettings, 'sessionTmuxByMachineId' | 'sessionTerminalHostByMachineId'> {
    const { settings, machineId, host } = params;
    const tmuxByMachineId = { ...settings.sessionTmuxByMachineId };
    const hostByMachineId = { ...settings.sessionTerminalHostByMachineId };
    delete hostByMachineId[machineId];
    if (host === null) {
        delete tmuxByMachineId[machineId];
    } else {
        const prior = (Object.hasOwn(tmuxByMachineId, machineId) ? tmuxByMachineId[machineId] : undefined) ?? {
            sessionName: settings.sessionTmuxSessionName,
            isolated: settings.sessionTmuxIsolated,
            tmpDir: settings.sessionTmuxTmpDir,
        };
        tmuxByMachineId[machineId] = { ...prior, useTmux: host === 'tmux' };
        if (host !== 'none' && host !== 'tmux') hostByMachineId[machineId] = host;
    }
    return { sessionTmuxByMachineId: tmuxByMachineId, sessionTerminalHostByMachineId: hostByMachineId };
}
export const terminalHostStorage: PortableAccountSettingBindingV1 = { ...owner, allowedValues: MACHINE_TERMINAL_HOSTS,
    read: settings => resolveTerminalHost({ settings, machineId: null }),
    parse: value => {
        const host = terminalHostValueSchema.safeParse(value);
        return host.success ? { success: true, value: host.data } : { success: false };
    },
    mutate: (_settings, value) => {
        const host = terminalHostValueSchema.safeParse(value);
        if (!host.success) return null;
        return {
            sessionTerminalHost: host.data,
            sessionUseTmux: host.data === 'tmux',
        };
    },
};
const commandValueSchema = z.strictObject({ enabled: z.boolean(), binding: z.optional(z.nullable(z.string().check(z.trim()))),
    bindings: z.optional(z.pipe(z.array(z.lazy(() => z.strictObject(KeyboardShortcutRuleSchema.shape))), KeyboardShortcutRulesSchema)) });
export function commandStorage(commandId: string): PortableAccountSettingBindingV1 { return { ...owner,
    entryMutation: value => {
        const parsed = commandValueSchema.safeParse(value);
        return parsed.success && parsed.data.binding === undefined && parsed.data.bindings === undefined;
    },
    read: settings => ({ enabled: !settings.keyboardShortcutDisabledCommandIdsV1.includes(commandId), binding: settings.keyboardShortcutOverridesV1[commandId]?.[0]?.binding ?? null }),
    parse: (value): ReturnType<PortableAccountSettingBindingV1['parse']> => {
        const parsed = commandValueSchema.safeParse(value);
        if (!parsed.success || parsed.data.binding !== undefined && parsed.data.bindings !== undefined) return { success: false };
        if (parsed.data.bindings !== undefined) {
            const delta = buildKeyboardShortcutSetDelta({ commandId, bindings: parsed.data.bindings, disabledCommandIds: [], overrides: {} });
            if (!delta || !ACCOUNT_SETTING_DEFINITIONS.keyboardShortcutOverridesV1.parseMutationValue(delta.keyboardShortcutOverridesV1).success) return { success: false };
            return { success: true, value: { enabled: parsed.data.enabled, bindings: parsed.data.bindings } };
        }
        if (parsed.data.binding != null && !buildKeyboardShortcutSetDelta({ commandId, binding: parsed.data.binding, disabledCommandIds: [], overrides: {} })) return { success: false };
        if (parsed.data.binding != null && !ACCOUNT_SETTING_DEFINITIONS.keyboardShortcutOverridesV1.parseMutationValue({ [commandId]: [{ binding: parsed.data.binding }] }).success) return { success: false };
        return { success: true, value: parsed.data.binding === undefined
            ? { enabled: parsed.data.enabled } : { enabled: parsed.data.enabled, binding: parsed.data.binding } };
    },
    mutate: (settings, value) => {
        const parsed = commandValueSchema.safeParse(value);
        if (!parsed.success || parsed.data.binding !== undefined && parsed.data.bindings !== undefined) return null;
        // An enabled-only intent preserves every platform-qualified override rule.
        if (parsed.data.binding === undefined && parsed.data.bindings === undefined) return buildKeyboardShortcutToggleDelta(settings.keyboardShortcutDisabledCommandIdsV1, commandId, !parsed.data.enabled);
        const current = { commandId, disabledCommandIds: settings.keyboardShortcutDisabledCommandIdsV1, overrides: settings.keyboardShortcutOverridesV1 };
        const bindingDelta = parsed.data.bindings !== undefined ? buildKeyboardShortcutSetDelta({ ...current, bindings: parsed.data.bindings })
            : parsed.data.binding === null ? buildKeyboardShortcutResetDelta(current)
            : parsed.data.binding !== undefined ? buildKeyboardShortcutSetDelta({ ...current, binding: parsed.data.binding }) : null;
        if (bindingDelta && !ACCOUNT_SETTING_DEFINITIONS.keyboardShortcutOverridesV1.parseMutationValue(bindingDelta.keyboardShortcutOverridesV1).success) return null;
        return bindingDelta ? { ...bindingDelta, ...buildKeyboardShortcutToggleDelta(bindingDelta.keyboardShortcutDisabledCommandIdsV1, commandId, !parsed.data.enabled) } : null;
    },
}; }

export const responseOptionsStorage: PortableAccountSettingBindingV1 = { ...owner,
    read: settings => settings.codingPromptBehaviorV1.responseOptions === 'agent', parse: boolean,
    mutate: (settings, value) => typeof value === 'boolean' ? { codingPromptBehaviorV1: { ...settings.codingPromptBehaviorV1, responseOptions: value ? 'agent' : 'disabled' } } : null,
};
export const autoWaitStorage: PortableAccountSettingBindingV1 = { ...owner,
    read: settings => resolveAutomaticUsageLimitWait(settings.usageLimitRecoverySettingsV1.mode), parse: boolean,
    mutate: (settings, value) => typeof value === 'boolean' ? { usageLimitRecoverySettingsV1: { ...settings.usageLimitRecoverySettingsV1, mode: value ? 'auto_wait' : 'ask' } } : null,
};
export const personalPaceTargetStorage: PortableAccountSettingBindingV1 = { ...owner,
    read: settings => readUsagePersonalPaceTarget(settings.usagePacingTargetsV1),
    parse: value => value === null || typeof value === 'number' && Number.isFinite(value) && value >= 0 ? { success: true, value } : { success: false },
    mutate: (settings, value) => value === null || typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? { usagePacingTargetsV1: setUsagePersonalPaceTarget(settings.usagePacingTargetsV1, value) } : null,
};
const PoolPaceTargetIntentSchema = lazyZodSchema(() => z.strictObject({
    group: QualifiedConnectedAccountGroupRefSchema,
    utilizationFraction: z.nullable(z.number().check(z.minimum(0))),
}));
export const poolPaceTargetStorage: PortableAccountSettingBindingV1 = { ...owner, entryMutation: true,
    read: settings => [...resolveUsagePoolPaceTargets(settings.usagePacingTargetsV1).values()],
    parse: (value) => {
        const intent = PoolPaceTargetIntentSchema.safeParse(value);
        return intent.success ? { success: true, value: intent.data } : { success: false };
    },
    mutate: (settings, value) => {
        const intent = PoolPaceTargetIntentSchema.safeParse(value);
        if (!intent.success) return null;
        const { group, utilizationFraction } = intent.data;
        return { usagePacingTargetsV1: setUsagePoolPaceTarget(settings.usagePacingTargetsV1, group, utilizationFraction) };
    },
};
export function remoteConfirmationStorage(kind: 'pull' | 'push'): PortableAccountSettingBindingV1 { return { ...owner,
    read: settings => shouldConfirmRemoteOperation(normalizeScmRemoteConfirmPolicy(settings.scmRemoteConfirmPolicy), kind), parse: boolean,
    mutate: (settings, value) => typeof value === 'boolean' ? { scmRemoteConfirmPolicy: setRemoteConfirmationForKind(normalizeScmRemoteConfirmPolicy(settings.scmRemoteConfirmPolicy), kind, value) } : null,
}; }
export function presentationStorage(sectionId: NewSessionWizardSelectionSectionId): PortableAccountSettingBindingV1 { return { ...owner,
    read: settings => resolveNewSessionWizardSectionPresentation(settings.newSessionWizardSectionPresentationV1, sectionId),
    parse: value => value === 'auto' || value === 'list' || value === 'dropdown' ? { success: true, value } : { success: false },
    mutate: (settings, value) => {
        if (value !== 'auto' && value !== 'list' && value !== 'dropdown') return null;
        const next = { ...settings.newSessionWizardSectionPresentationV1 };
        if (value === 'auto') delete next[sectionId]; else next[sectionId] = value;
        return { newSessionWizardSectionPresentationV1: next };
    },
}; }
export const thinkingDisplayStorageBinding: PortableAccountSettingBindingV1 = { ...owner, allowedValues: THINKING_DISPLAY_CHOICES,
    read: resolveThinkingDisplayChoice,
    parse: value => isThinkingDisplayChoice(value) ? { success: true, value } : { success: false },
    mutate: (_settings, value) => isThinkingDisplayChoice(value) ? resolveThinkingDisplayChoiceDelta(value) : null,
};
function isGaugeWindowModes(value: unknown): value is ConnectedServiceQuotaGaugeWindowMode[] {
    return Array.isArray(value) && value.every((mode: unknown) => typeof mode === 'string' && isQuotaGaugeWindowMode(mode));
}
export const gaugeWindowStorage: PortableAccountSettingBindingV1 = { ...owner,
    read: settings => resolveQuotaGaugeWindowModes(settings.sessionProviderUsageGaugeWindowModes, settings.sessionProviderUsageGaugeWindowMode),
    parse: value => {
        const parsed = ACCOUNT_SETTING_DEFINITIONS.sessionProviderUsageGaugeWindowModes.parseMutationValue(value);
        return parsed.success && isGaugeWindowModes(parsed.data) ? { success: true, value: resolveQuotaGaugeWindowModes(parsed.data) } : { success: false };
    },
    mutate: (_settings, value) => {
        const parsed = ACCOUNT_SETTING_DEFINITIONS.sessionProviderUsageGaugeWindowModes.parseMutationValue(value);
        return parsed.success && (parsed.data === null || isGaugeWindowModes(parsed.data)) ? { sessionProviderUsageGaugeWindowModes: parsed.data } : null;
    },
};

export function readPortableAccountSettingBindingV1(declaration: Readonly<{
    storage?: Readonly<{ owner?: string; options?: unknown; key?: string }>;
}>): PortableAccountSettingBindingV1 | PreparedPortableAccountSettingBindingV1 | null {
    const storage = declaration.storage;
    const args: readonly unknown[] = Array.isArray(storage?.options) ? storage.options : [];
    switch (storage?.owner) {
        case 'multiProviderPoolsStorage': return multiProviderPoolsStorage;
        case 'collectionDisplayStorageBinding': return collectionDisplayStorageBinding;
        case 'collectionColumnsStorageBinding': return collectionColumnsStorageBinding;
        case 'artifactCollectionDisplayStorageBinding': return artifactCollectionDisplayStorageBinding;
        case 'externalSessionsAutoLinkSourceStorage': return externalSessionsAutoLinkSourceStorage;
        case 'sessionReminderPresetStorage': return sessionReminderPresetStorage;
        case 'sessionBusySendBehavior': return sessionBusySendBehaviorStorage;
        case 'instructionsAgentEditsStorage': return instructionsAgentEditsStorage;
        case 'account.directConnections': return directConnectionsStorage;
        case 'profiles.defaultEnvironment.showFirst': return defaultEnvironmentShowFirstStorage;
        case 'features.experimentalFeatures': return experimentalFeaturesStorage;
        case 'featureToggle': {
            const definition = listUiFeatureToggleDefinitions().find(definition => definition.featureId === args[0]);
            return definition ? featureToggleStorage(definition.featureId) : null;
        }
        case 'glassPresetStorageBinding': return glassPresetStorageBinding;
        case 'glassIntensityStorageBinding': return glassIntensityStorageBinding;
        case 'glassTintStorageBinding': return glassTintStorageBinding;
        case 'glassSurfaceStorageBinding': {
            const group = GLASS_SURFACE_GROUPS.find(group => group === args[0]);
            return group && (args[1] === 'blur' || args[1] === 'opacity' || args[1] === 'mode') ? glassSurfaceStorageBinding(group, args[1]) : null;
        }
        case 'sourceControl.commitMessageAgent': return commitMessageAgentStorage;
        case 'permissions.agentStorage': return agentDefaultTranscriptStorage;
        case 'agents.defaultPermission': return agentDefaultPermissionStorage;
        case 'agents.idleCompaction': return agentIdleCompactionStorage;
        case 'agents.idleCompaction.minContextTokens': return agentIdleCompactionMinContextTokensStorage;
        case 'agents.idleCompaction.cacheWindowOverrideMs': return agentIdleCompactionCacheWindowOverrideMsStorage;
        case 'agents.accountStatus': return connectedServiceUsageReadsStorage;
        case 'agents.enabled': return agentEnabledStorage;
        case 'agents.executableSource': return agentExecutableSourceStorage;
        case 'connectedServicesAgentSignIn.sharingPerAgent': return sharingPerAgentStorage;
        case 'connectedServicesAgentSignIn.sharingConfig': return sharingConfigStorage;
        case 'connectedServicesAgentSignIn.sharingState': return sharingStateStorage;
        case 'terminalHostStorage': return terminalHostStorage;
        case 'categoryBinding': {
            const category = (['local', 'running-only', 'stopped-billed', 'unknown'] as const).find(category => category === args[0]);
            return category ? categoryBinding(category) : null;
        }
        case 'commandStorage': return typeof args[0] === 'string' && args[0] ? commandStorage(args[0]) : null;
        case 'responseOptionsStorage': return responseOptionsStorage;
        case 'autoWaitStorage': return autoWaitStorage;
        case 'personalPaceTargetStorage': return personalPaceTargetStorage;
        case 'poolPaceTargetStorage': return poolPaceTargetStorage;
        case 'thinkingDisplayStorageBinding': return thinkingDisplayStorageBinding;
        case 'gaugeWindowStorage': return gaugeWindowStorage;
        case 'accountNotificationStorageBinding': {
            const id = (['ready', 'permission_request', 'user_action_request', 'task_failed', 'follow_update', 'connected_service_account_switch',
                'connected_service_quota_blocked', 'connected_service_quota_recovered', 'pushEnabled', 'mutePhoneWhenComputerFocused',
                'readyPreview', 'requestPreview', 'messageContent', 'soundPreset', 'quietHours', 'encryptedContentOnly'] as const).find(key => key === args[0]);
            return id ? accountNotificationStorageBinding(id) : null;
        }
        case 'accountNotificationEventSoundStorageBinding': {
            const events = Object.keys(HAPPIER_NOTIFICATION_SOUNDS_BY_EVENT) as (keyof typeof HAPPIER_NOTIFICATION_SOUNDS_BY_EVENT)[];
            const event = events.find(event => event === args[0]);
            return event ? accountNotificationEventSoundStorageBinding(event) : null;
        }
        case 'scmGitRoutingStorage': return scmGitRoutingStorage;
        case 'scmBackendDefaultDiffStorage': return scmBackendDefaultDiffStorage;
        case 'toolDetailOverrideStorage': return args[0] === 'collapsed' || args[0] === 'expanded' ? toolDetailOverrideStorage(args[0]) : null;
        case 'remoteConfirmationStorage': return args[0] === 'pull' || args[0] === 'push' ? remoteConfirmationStorage(args[0]) : null;
        case 'presentationStorage': {
            const section = (['profiles', 'backends', 'models', 'machines', 'paths', 'permissions'] as const).find(key => key === args[0]);
            return section ? presentationStorage(section) : null;
        }
        default: return null;
    }
}
