import {
  changeLeveledSettingChoice, describeLeveledSettingChoice, describeLeveledAccountSettingChoice, executeBotSettingDeclaration, executeLeveledSettingAtTarget, prepareLeveledSettingIntent,
  type ReadBotSettingsMetadata, readLeveledAccountSettingChoices, readLeveledSettingDeclarationV1, readLeveledSettingHomeContext,
} from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import { parsePluginSettingsFieldQualifiedId } from '@happier-dev/protocol/plugins/contributions/ui';
import { LEVELED_SETTING_TARGETS_V1, resetStoredAccountLeveledSettingV1, type LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import type { createUiPluginSettingsAdministrationAction } from './pluginSettingsAdministrationAction';
import { z } from 'zod/mini';
import { ActionPolicyInputSchemas, isActionPolicyActionId, readActionAudiencePolicy,
    applyActionPolicyMutation, type ActionPolicyActionId, type ActionPolicySetResult } from '@happier-dev/protocol/actions';
import type { ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { SessionApprovalConsentsStoreV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';
import type { ActionPolicyOutputSchemas } from '@happier-dev/protocol/actions/actionPolicyActionFamily';
import { executeSessionApprovalConsentPolicyV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentPolicyV1';
import type { ApprovalProfileArtifactChangeV1, executeApprovalProfileArtifactChangeV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { SettingsDeclarationActionInputSchemasV1, SettingsDeclarationActionOutputSchemasV1, SettingsDeclarationValueV1Schema, SettingsDeclarationMutationReversalV1Schema, SettingsDeclarationCapturedMutationV1Schema, type SettingsDeclarationActionIdV1, type SettingsDeclarationDescriptorV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { projectSettingsDeclarationDescriptorV1, projectSettingsDeclarationDiscoveryV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarationDiscovery';
import { readSettingsCatalogSearchText } from '@happier-dev/protocol/actions/settings/settingsCatalogSearch';
import { AccountSettingMutationV1Schema, applyAccountSettingMutationV1 } from '@happier-dev/protocol/account/settings/accountSettingMutationV1';
import { SessionReminderPresetConflictError } from '@happier-dev/protocol/account/settings/sessionReminderPresetsV1';
import { captureSettingMutationV1, restoreSettingMutationV1 } from '@happier-dev/protocol/actions/settings/settingMutationReversal';
import { ACCOUNT_SETTING_DEFINITIONS } from '@happier-dev/protocol/account/settings/accountSettings';
import type { AutomationV3Settings } from '@happier-dev/protocol/automations/automationApiV3';
import { executeAutomationSettingDeclaration } from '@happier-dev/protocol/actions';
import type { FeatureId } from '@happier-dev/protocol/features/catalog';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { ActionExecuteFailureSchema, type ActionApprovalRequestCreatedResult, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { loadSettingsPagePresentation } from '@/components/settings/catalog/loadSettingsPagePresentation';
import { readVoiceSettingsDeclaration } from '@/voice/settings/voiceContributedSettingsDeclarations';
import { readDeclaredSettingHref } from '@/components/settings/catalog/settingAnchorHref';
import { findSettingDeclaration, readBuiltInSettingUiRef, settingRendersOnHost, settingTargetKinds, SETTING_VALUE_UNAVAILABLE, type SettingRef, type SettingsHost, type SettingsMutationServices } from '@/components/settings/catalog/settingDeclarations';
import { createSettingsCatalogSearch, readSettingRowLabel, readSettingRowSearchText } from '@/components/settings/catalog/runtime/settingsCatalogSearch';
import type { SettingsPageGate } from '@/components/settings/catalog/types';
import { readSettingsPageGateFeatureIds, resolveSettingsPageGateUnavailableReason } from '@/components/settings/catalog/settingsPageGateAvailability';
import { settingsParse, type Settings, type SettingsWriteDelta } from '@/sync/domains/settings/settings';
import { normalizeVoiceSettingsLocalDelta } from '@/sync/domains/settings/voiceSettingsPersistence';
import { clearVoiceAutoTargetMachineChoice } from '@/voice/persistence/voiceAutoTargetMachineSettings';
import type { LocalSettings } from '@/sync/domains/settings/localSettings';
import { LOCAL_SETTING_ARTIFACTS } from '@/sync/domains/settings/registry/local/localSettingDefinitions';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { executeHomeSettingDeclaration, homeSettingDeclarationUnavailable, readHomeSettingsDeclarationOwner,
    type HomeSettingsDeclarationRead } from '@happier-dev/protocol/actions';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { executeSessionAutoFollowSetting, executeTeamSettingDeclaration } from '@happier-dev/protocol/actions';
import type { RawSettingsMutationOptions } from './actionAccountContext';
import { reduceAccountSettingIntent } from './reduceAccountSettingIntent';
import type { OneShotAccountSettingsMutationResult } from '@/sync/engine/settings/syncSettings';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { MachineTerminalHostSettingKeySchema, MachineTerminalHostSettingChangeSchema,
    readMachineTerminalHostSetting, buildMachineTerminalHostSettingMutation } from '@happier-dev/protocol/actions/settings/machineTerminalHostSetting';
import { readMachinePreferenceSettingBinding } from '@happier-dev/protocol/actions/settings/machinePreferenceSettingBindings';
import { MachineOfflineAlertSettingKeySchema, MachineOfflineAlertSettingChangeSchema,
    readMachineOfflineAlertSetting, buildMachineOfflineAlertSettingMutation } from '@happier-dev/protocol/actions/settings/machineOfflineAlertSetting';
import { machineDirectConnectionStorage } from '@happier-dev/protocol/actions/settings/accountSettingBindings';
import { acceptsSettingsFallbackKeyV1, BUILT_IN_SETTINGS_DECLARATIONS_V1, readBuiltInSettingDeclarationV1, readBuiltInSettingsPermissionChangingV1, readSettingsDeclarationChoicesV1, resolveBuiltInAccountSettingResetValueV1, resolveSettingsDeclarationOperationApprovalPolicyV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { ProjectAtmosphereSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { normalizeProjectAtmosphere, readAtmospherePresentationSetting, editAtmospherePresentationSetting } from '@/components/atmosphere/atmosphereSettings';
import { readProjectAtmosphereSetting, mutateProjectAtmosphereSetting } from '@/components/atmosphere/projectAtmosphereSettings';
import { atmospherePresentation, DEFAULT_HOME_ATMOSPHERE } from '@happier-dev/protocol/account/settings/accountSettings';
import { MachineStorageViewSettingKeySchema, MachineStorageViewSettingChangeSchema,
    readMachineStorageViewSetting, writeMachineStorageViewSetting } from '@/sync/domains/machines/storage/machineStorageViewState';
import { MachineAdministrationSelectionKeyV1Schema, MachineAdministrationTargetV1Schema } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';
import { persistMachineAdministrationTargetSelection, readMachineAdministrationTargetSelection } from '@/sync/domains/machines/administration/selectionPreferences';
import { invokeCurrentUiContextSettingCommand } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';

type SettingsDeclarationOwner = Readonly<{
    host: SettingsHost;
    /** Exact Home captured by the Settings invocation, independent of focused UI state. */
    serverId?: string;
    /** Captured trusted owner scope, never a caller-supplied settings target. */
    accountScope?: AccountSettingsScope;
    readBotSettingsMetadata?: ReadBotSettingsMetadata;
    readPageGate: (pageId: string) => SettingsPageGate | undefined;
    isFeatureEnabled: (featureId: FeatureId) => Promise<boolean>;
    canUseRuntimeContributions?: () => boolean;
    /** Captured Account lifetime from the invocation host. */
    isCurrent?: () => boolean;
    mutationServices?: SettingsMutationServices;
    readAccountSettings: () => Promise<Settings>;
    openPluginWorkSetting?: ReturnType<typeof createUiPluginSettingsAdministrationAction>['openWorkSetting'];
    /** The Account Artifact transport for a Session's own approval rows ("allow for this Session"). */
    sessionApprovalConsents?: SessionApprovalConsentsStoreV1;
    approvalProfiles?: Readonly<{
        list: () => Promise<readonly ReadableApprovalProfileV1[]>;
        change: (change: ApprovalProfileArtifactChangeV1, signal?: AbortSignal) => ReturnType<typeof executeApprovalProfileArtifactChangeV1>;
    }>;
    setClientEncryptionRequirement?: (enabled: boolean) => Promise<'updated' | 'needs_e2ee'>;
    writeAccountSettings: (delta: SettingsWriteDelta, options?: RawSettingsMutationOptions) => Promise<void>;
    mutateAccountSettings: (mutate: (raw: Readonly<Record<string, unknown>>) => Record<string, unknown>, options?: RawSettingsMutationOptions)
        => Promise<void | OneShotAccountSettingsMutationResult<void>>;
    /** Keeps the person's own change on this device until the Home has it; false when it must go to the Home directly. */
    applyOwnAccountSetting?: (change: (settings: Settings, raw: Readonly<Record<string, unknown>>) => SettingsWriteDelta) => boolean;
    readAccountSettingsSnapshot?: () => Promise<Readonly<{ raw: Record<string, unknown>; version: number }>>;
    readLocalSettings: () => LocalSettings;
    writeLocalSettings: (delta: Partial<LocalSettings>) => void;
    openHumanInteraction?: (href: string, signal?: AbortSignal) => boolean | Promise<boolean>;
    automationSettings?: Readonly<{
        read(): Promise<AutomationV3Settings>;
        write(settings: AutomationV3Settings): Promise<AutomationV3Settings>;
    }>;
}>;

function refuse(errorCode: string) {
    return { ok: false as const, errorCode, error: errorCode };
}

class RejectedSettingMutation extends Error {
    constructor(readonly errorCode = 'setting_not_bound') { super(errorCode); }
}
type SettingsDeclarationActionResult = z.output<(typeof SettingsDeclarationActionOutputSchemasV1)[SettingsDeclarationActionIdV1]>
    | ActionPolicySetResult
    // The Session target's row listing (actions.policy.get { session }).
    | z.output<typeof ActionPolicyOutputSchemas['actions.policy.get']>
    | Readonly<{ profiles: readonly ReadableApprovalProfileV1[] }>
    | ActionExecuteFailure | ActionApprovalRequestCreatedResult;
class ConditionalSettingConflict extends Error {}

/**
 * Whether a change of this setting may wait on the device. A permission or other consequential setting may not: a
 * loosening that takes effect days later is worse than an error now. Nor may a setting that is one part of a stored
 * value: sent late, it would take back what another device decided in the rest of that value. Shortcuts share theirs
 * only with each other.
 */
export function isAccountSettingAllowedToWait(anchor: string): boolean {
    const declaration = readBuiltInSettingDeclarationV1(anchor);
    const storage = declaration?.storage;
    return storage?.scope === 'account' && storage.access === 'read_write' && !declaration?.sensitive
        && declaration?.agentSafety !== 'danger' && !readBuiltInSettingsPermissionChangingV1({ anchor })
        && (storage.owner === 'commandStorage' || Boolean(storage.key) && !storage.kind && !storage.path && !storage.owner);
}

/** An Agent, the CLI or an Automation hears only what the Home answered. */
function isOwnPress(context: ActionExecutorContext | undefined): boolean {
    return context?.surface === 'ui' && context.authority === 'present_user' && context.actionCaller?.kind === 'host';
}

/** The declared operation for an anchor across built-in and installed Settings pages. */
export function readSettingsDeclarationOperation(anchor: string, _settings: Settings) {
    return readVoiceSettingsDeclaration(anchor)?.operation;
}

/** The declaration is the operation's safety owner; unknown operations fail closed. */
export function resolveSettingsDeclarationOperationApprovalPolicy(anchor: string, settings: Settings, input?: unknown): ReturnType<typeof resolveSettingsDeclarationOperationApprovalPolicyV1> {
    return resolveSettingsDeclarationOperationApprovalPolicyV1(readSettingsDeclarationOperation(anchor, settings), input);
}

/** Only existing writable built-in device preferences admit a local UI interaction without an Account. */
export function isBuiltInLocalSettingMutation(actionId: string | undefined, input: unknown): boolean {
    if (actionId !== 'settings.set' && actionId !== 'settings.reset') return false;
    const parsed = SettingsDeclarationActionInputSchemasV1[actionId].safeParse(input);
    if (!parsed.success) return false;
    const declaration = readBuiltInSettingDeclarationV1(parsed.data.anchor);
    return declaration?.storage?.scope === 'local' && declaration.storage.access === 'read_write';
}

/** Storage readers recover malformed persisted values. Action writes must reject them, never save a fallback. */
function writeSchema(schema: z.core.$ZodType): z.core.$ZodType {
    return schema instanceof z.ZodMiniCatch ? writeSchema(schema._zod.def.innerType) : schema;
}

/** U4 declarations own discovery; existing preference and domain writers own every mutation. */
export function createSettingsDeclarationAction(owner: SettingsDeclarationOwner): (args: Readonly<{
    actionId: SettingsDeclarationActionIdV1 | ActionPolicyActionId;
    input: unknown;
    context?: ActionExecutorContext;
}>) => Promise<SettingsDeclarationActionResult> {
    function createDescriptorEvalCache(readHome?: () => Promise<HomeSettingsDeclarationRead>) {
        const featureDecisions = new Map<FeatureId, Promise<boolean>>();
        const pageUnavailable = new Map<string, Promise<ReturnType<typeof resolveSettingsPageGateUnavailableReason>>>();
        let localDevMode: boolean | undefined;
        let homeEntriesByKey: Promise<Map<string, Extract<HomeSettingsDeclarationRead, { ok: true }>['projection']['entries'][number]> | null> | undefined;

        const isFeatureEnabled = (featureId: FeatureId): Promise<boolean> => {
            let pending = featureDecisions.get(featureId);
            if (!pending) {
                pending = owner.isFeatureEnabled(featureId);
                featureDecisions.set(featureId, pending);
            }
            return pending;
        };

        const readPageUnavailableReason = (pageId: string) => {
            let pending = pageUnavailable.get(pageId);
            if (!pending) {
                pending = (async () => {
                    const pageGate = owner.readPageGate(pageId);
                    if (!pageGate) return undefined;
                    const devModeEnabled = pageGate.requiresDevMode
                        ? (localDevMode ??= owner.readLocalSettings().devModeEnabled)
                        : false;
                    return resolveSettingsPageGateUnavailableReason(pageGate, {
                        devModeEnabled,
                        host: owner.host,
                        features: Object.fromEntries(await Promise.all(readSettingsPageGateFeatureIds(pageGate)
                            .map(async featureId => [featureId, await isFeatureEnabled(featureId)] as const))),
                    });
                })();
                pageUnavailable.set(pageId, pending);
            }
            return pending;
        };

        const readHomeEntry = async (key: string) => {
            if (!readHome) return { ok: false as const };
            homeEntriesByKey ??= readHome().then(result => {
                if (!result.ok) return null;
                const entries = new Map<string, Extract<HomeSettingsDeclarationRead, { ok: true }>['projection']['entries'][number]>();
                for (const entry of result.projection.entries) {
                    if (!entries.has(entry.key)) entries.set(entry.key, entry);
                }
                return entries;
            });
            const entries = await homeEntriesByKey;
            return entries ? { ok: true as const, entry: entries.get(key) } : { ok: false as const };
        };

        return { isFeatureEnabled, readPageUnavailableReason, readHomeEntry };
    }

    async function descriptor(pageId: string, ref: SettingRef, context?: ActionExecutorContext,
        evalCache = createDescriptorEvalCache()): Promise<SettingsDeclarationDescriptorV1> {
        const declaration = readBuiltInSettingDeclarationV1(ref.anchor);
        const sensitive = ref.sensitive === true || ref.storage?.access === 'sensitive';
        const homeBinding = ref.storage?.scope === 'home' && ref.storage.kind === 'homeSettings' ? ref.storage : null;
        const homeEntry = homeBinding && !sensitive ? await evalCache.readHomeEntry(homeBinding.key) : null;
        const homeUnavailable = homeBinding ? !homeEntry?.ok ? 'not_bound' as const
            : homeSettingDeclarationUnavailable(homeBinding.key, homeEntry.entry) : undefined;
        const domainReadAction = ref.storage?.scope === 'home' ? homeBinding ? 'home.settings.get' : 'follow.preferences.get'
            : ref.storage?.scope === 'team' ? ref.storage.kind === 'teamIdentityConnection' ? 'teams.identity.connections.list' : 'teams.get' : null;
        const ownerSurfaceAllowed = !domainReadAction || !context?.surface
            || getActionSpec(domainReadAction).surfaces[context.surface] === true;
        const pageUnavailableReason = await evalCache.readPageUnavailableReason(pageId);
        const unavailableReason = !settingRendersOnHost(ref, owner.host) ? 'unsupported_host'
            : pageUnavailableReason ? pageUnavailableReason
            : ref.featureId && !await evalCache.isFeatureEnabled(ref.featureId) ? 'feature_disabled'
            : ref.contribution && owner.canUseRuntimeContributions?.() !== true ? 'not_bound'
            : declaration?.storage?.prerequisite === 'ui_account_encryption_requirement'
                && !owner.setClientEncryptionRequirement ? 'not_bound'
            : sensitive ? 'sensitive'
            : !ref.storage ? 'not_bound'
            : ref.storage.scope === 'local' && 'kind' in ref.storage && ref.storage.kind === 'localOwner'
                && ref.storage.requiresAccountScope && !owner.accountScope ? 'not_bound'
            : ref.storage.scope === 'local' && 'kind' in ref.storage && ref.storage.kind === 'atmospherePictureLibrary'
                && !owner.mutationServices?.readAtmospherePictureLibrary ? 'unsupported_host'
            : !ownerSurfaceAllowed ? 'not_bound'
            : (ref.storage.scope === 'home' || ref.storage.scope === 'team') && !owner.mutationServices?.executeSettingsOwnerAction ? 'not_bound'
            : ref.storage.scope === 'project' && !owner.mutationServices?.projectAccountRows ? 'not_bound'
            : homeUnavailable ? homeUnavailable
            : 'kind' in ref.storage && ref.storage.kind === 'automationSettings' && !owner.automationSettings ? 'not_bound'
            : ref.storage.access === 'read_only' ? 'read_only'
            : undefined;
        const { title, subtitle: description } = readSettingRowLabel(ref);
        const operation = ref.operation && (!ref.contribution || owner.canUseRuntimeContributions?.() === true)
            && (unavailableReason === undefined || unavailableReason === 'sensitive' || unavailableReason === 'not_bound' || unavailableReason === 'read_only')
            ? ref.operation : undefined;
        return projectSettingsDeclarationDescriptorV1({
            anchor: ref.anchor, pageId, title, description, sensitive, storage: ref.storage,
            targetKinds: settingTargetKinds(ref.storage, ref.anchor),
            allowedValues: ref.storage?.allowedValues ?? (declaration ? readSettingsDeclarationChoicesV1(declaration) : undefined),
            readUnavailable: unavailableReason === 'read_only' ? undefined : unavailableReason,
            writeUnavailable: unavailableReason === 'read_only' ? unavailableReason : undefined,
            operation,
        });
    }

    return async ({ actionId, input, context }) => {
        throwIfAborted(context?.signal);
        const currentOwner = () => !context?.signal?.aborted && owner.isCurrent?.() !== false;
        if (isActionPolicyActionId(actionId)) {
            if (!currentOwner()) return refuse('setting_not_bound');
            const policyRequest = ActionPolicyInputSchemas[actionId].parse(input);
            if ('session' in policyRequest || 'sessionConsentsMove' in policyRequest) {
                if (!owner.sessionApprovalConsents) return refuse('setting_not_bound');
                const sessionPolicy = await executeSessionApprovalConsentPolicyV1(owner.sessionApprovalConsents, actionId,
                    policyRequest, context?.signal);
                return currentOwner() ? sessionPolicy ?? refuse('invalid_parameters') : refuse('setting_not_bound');
            }
            if (actionId === 'actions.policy.get') {
                const requested = ActionPolicyInputSchemas[actionId].parse(input);
                if ('session' in requested) return refuse('invalid_parameters');
                if ('profiles' in requested) {
                    if (!owner.approvalProfiles) return refuse('setting_not_bound');
                    const profiles = await owner.approvalProfiles.list();
                    return currentOwner() ? { profiles } : refuse('setting_not_bound');
                }
                const current = await owner.readAccountSettings();
                if (!currentOwner()) return refuse('setting_not_bound');
                return readActionAudiencePolicy(current.actionsSettingsV1, requested.actionId, requested.audience,
                    'scope' in requested ? requested.scope : undefined);
            }
            const requested = actionId === 'actions.policy.set' ? ActionPolicyInputSchemas[actionId].parse(input)
                : { ...ActionPolicyInputSchemas[actionId].parse(input), mode: 'default' as const };
            if ('session' in requested || 'sessionConsentsMove' in requested) return refuse('invalid_parameters');
            if ('profileChange' in requested && requested.profileChange.kind !== 'machine_default') {
                if (!owner.approvalProfiles) return refuse('setting_not_bound');
                const changed = await owner.approvalProfiles.change(requested.profileChange, context?.signal);
                if (!changed.ok) return changed;
                if (requested.profileChange.kind !== 'delete') return changed.result;
                // The Artifact delete has committed. The existing Account CAS below
                // clears only this person's Machine preferences that referred to it.
            }
            let applied: ActionPolicySetResult | undefined;
            try {
                const result = await owner.mutateAccountSettings(raw => {
                    throwIfAborted(context?.signal);
                    if (!currentOwner()) throw new RejectedSettingMutation();
                    const mutation = applyActionPolicyMutation(normalizeActionsSettingsV1(raw.actionsSettingsV1), requested);
                    const candidate = applyAccountSettingMutationV1(raw, { operations: [
                        { op: 'set', key: 'actionsSettingsV1', value: mutation.settings },
                    ] });
                    if (candidate.status === 'invalid') throw new RejectedSettingMutation(candidate.reason === 'tooLarge'
                        ? 'settings_too_large' : 'account_settings_mutation_invalid');
                    applied = mutation.result;
                    return { ...candidate.raw };
                }, { signal: context?.signal });
                if (result && result.status !== 'applied') return refuse(result.status === 'invalid'
                    ? 'account_settings_mutation_invalid' : result.status === 'conflict'
                        ? 'account_settings_mutation_conflict' : 'account_settings_mutation_outcome_unknown');
            } catch (error) {
                if (error instanceof RejectedSettingMutation) return refuse(error.errorCode);
                throw error;
            }
            return applied ?? refuse('setting_not_bound');
        }
        let homeRead: Promise<HomeSettingsDeclarationRead> | undefined;
        const readHome = () => homeRead ??= owner.mutationServices?.executeSettingsOwnerAction
            ? readHomeSettingsDeclarationOwner(owner.mutationServices.executeSettingsOwnerAction, context ?? {}, currentOwner)
            : Promise.resolve({ ok: false as const, result: refuse('setting_not_bound') });
        const evalCache = createDescriptorEvalCache(readHome);
        // Static device-local declarations do not acquire Account data or sign-in requirements.
        const localDeclaration = input && typeof input === 'object' && 'anchor' in input
            && readBuiltInSettingDeclarationV1(input.anchor)?.storage?.scope === 'local';
        const [{ getSettingsPageDeclarations }, settings] = await Promise.all([
            loadSettingsPagePresentation(), localDeclaration ? undefined : owner.readAccountSettings(),
        ]);
        const declarations = getSettingsPageDeclarations(undefined, settings);
        if (actionId === 'settings.list') {
            const { query, ...parsed } = SettingsDeclarationActionInputSchemasV1[actionId].parse(input);
            const pageAnchors = new Set(declarations.flatMap(page => Object.values(page.settings).map(ref => ref.anchor)));
            const portablePreferences = BUILT_IN_SETTINGS_DECLARATIONS_V1.flatMap(declaration => {
                if (pageAnchors.has(declaration.anchor) || parsed.pageId && declaration.pageId !== parsed.pageId) return [];
                const ref = readBuiltInSettingUiRef(declaration.anchor);
                return ref ? [{ pageId: declaration.pageId, ref }] : [];
            });
            const refs = [
                ...declarations
                    .filter(page => !parsed.pageId || page.pageId === parsed.pageId)
                    .flatMap(page => Object.values(page.settings).map(ref => ({ pageId: page.pageId, ref }))),
                ...portablePreferences,
            ];
            const dedicatedMachineBindings = parsed.pageId && parsed.pageId !== 'machines' ? [] : [
                'machines.connection.direct', 'machines.terminal.host', 'machines.installables.policy',
                'machines.storage.view', 'machines.administrationTarget',
            ].flatMap(anchor => {
                const declaration = readBuiltInSettingDeclarationV1(anchor);
                return declaration ? [projectSettingsDeclarationDescriptorV1({
                    ...declaration, allowedValues: readSettingsDeclarationChoicesV1(declaration),
                    readUnavailable: anchor === 'machines.administrationTarget' && !owner.accountScope ? 'not_bound' : undefined,
                })] : [];
            });
            const dedicatedAnchors = new Set(dedicatedMachineBindings.map(item => item.anchor));
            const matchedAnchors = query ? new Set(createSettingsCatalogSearch([
                ...refs.map(({ ref }) => ({
                    anchor: ref.anchor, ...readSettingRowSearchText(ref),
                })),
                ...dedicatedMachineBindings.map(item => {
                    const ref = readBuiltInSettingUiRef(item.anchor);
                    return { anchor: item.anchor, ...(ref ? readSettingRowSearchText(ref)
                        : readSettingsCatalogSearchText(item, () => undefined)) };
                }),
            ])(query).map(match => match.item.anchor)) : null;
            const selected = await Promise.all(refs
                .filter(({ ref }) => !dedicatedAnchors.has(ref.anchor) && (!matchedAnchors || matchedAnchors.has(ref.anchor)))
                .map(({ pageId, ref }) => descriptor(pageId, ref, context, evalCache)));
            return projectSettingsDeclarationDiscoveryV1(
                selected.concat(dedicatedMachineBindings.filter(item => !matchedAnchors || matchedAnchors.has(item.anchor))), parsed,
            );
        }
        const parsed = SettingsDeclarationActionInputSchemasV1[actionId].parse(input);
        const setting = readLeveledSettingDeclarationV1(parsed.anchor);
        if (parsed.target?.kind === 'bot' && !setting) return refuse('setting_target_mismatch');
        const pluginSettingKey = parsePluginSettingsFieldQualifiedId(parsed.anchor);
        if (pluginSettingKey?.scope === 'account' && actionId !== 'settings.invoke') {
            if (!context || !currentOwner() || !owner.accountScope || !owner.openPluginWorkSetting) return refuse('setting_not_bound');
            if (parsed.target && parsed.target.serverId !== context.serverIdentityId
                && !areServerProfileIdentifiersEquivalent(owner.accountScope.serverId, parsed.target.serverId)) {
                return refuse('setting_target_mismatch');
            }
            const opened = await owner.openPluginWorkSetting(parsed.anchor, pluginSettingKey, context);
            const openingFailure = opened.status === 'refused' ? opened.failure : undefined;
            if (openingFailure && !parsed.target) return openingFailure;
            if (opened.status === 'ordinary' && !parsed.target) return refuse('setting_not_found');
            const setting = opened.status === 'available' ? opened.setting : { anchor: parsed.anchor, id: parsed.anchor, targetKinds: LEVELED_SETTING_TARGETS_V1 };
            const intent = prepareLeveledSettingIntent(setting, parsed, opened.status === 'refused' || opened.status === 'unavailable');
            if (!intent.ok) return intent;
            const { target, value, expectedRevision } = intent;
            if (target?.kind === 'bot') return refuse('setting_target_mismatch');
            const execute = owner.mutationServices?.executeSettingsOwnerAction;
            const readMember = async (choice: LeveledSettingChoicesV1 | undefined) => {
                if (openingFailure) return { failure: ActionExecuteFailureSchema.parse(openingFailure) };
                if (choice || opened.status !== 'available' || !opened.readReleasedChoice) return { settings: choice };
                const released = await opened.readReleasedChoice();
                return released.ok
                    ? { settings: released.value === undefined ? undefined : { [setting.id]: released.value } }
                    : { failure: ActionExecuteFailureSchema.parse(released) };
            };
            if (target) {
                if (!execute) return refuse('setting_not_bound');
                const snapshot = opened.status === 'available' ? await opened.read() : undefined;
                const member = snapshot?.ok === false ? { failure: ActionExecuteFailureSchema.parse(snapshot) }
                    : await readMember(snapshot?.value === undefined ? undefined : { [setting.id]: snapshot.value });
                const { settings: memberSettings, failure: memberReadFailure } = member;
                const params = { execute, context, actionId, setting, value, memberSettings, memberReadFailure };
                return executeLeveledSettingAtTarget({ ...params, target, expectedRevision });
            }
            if (opened.status === 'unavailable' && opened.reset && actionId === 'settings.reset') {
                const reset = await opened.reset(expectedRevision);
                if (!reset.ok) return reset;
                return describeLeveledSettingChoice(setting, undefined, { revision: reset.revision }, {}, 'member');
            }
            if (opened.status !== 'available') return refuse('setting_declaration_unavailable');
            const describe = async (choices: LeveledSettingChoicesV1 | undefined, revision: number | 'absent') => {
                const member = await readMember(choices);
                return describeLeveledSettingChoice(setting, choices, { revision }, {
                    ...(member.settings || member.failure ? {} : await readLeveledSettingHomeContext(execute, context)),
                    memberDefaults: { settings: member.settings },
                    ...(member.failure ? { readFailures: { member: member.failure } } : {}),
                }, 'member');
            };
            if (actionId === 'settings.get') {
                const snapshot = await opened.read();
                if (!snapshot.ok) return snapshot;
                return describe(snapshot.value === undefined ? undefined : { [setting.id]: snapshot.value }, snapshot.revision);
            }
            const result = await opened.update(value, expectedRevision);
            if (!result.ok) return result;
            return describe(value === undefined ? undefined : { [setting.id]: value }, result.revision);
        }
        if (setting && actionId !== 'settings.invoke') {
            const intent = prepareLeveledSettingIntent(setting, parsed);
            if (!intent.ok) return intent;
            const { target, value, expectedRevision } = intent;
            if (!currentOwner() || target && !owner.accountScope) return refuse('setting_not_bound');
            if (target && owner.accountScope && target.serverId !== context?.serverIdentityId
                && !areServerProfileIdentifiersEquivalent(owner.accountScope.serverId, target.serverId)) {
                return refuse('setting_target_mismatch');
            }
            const execute = owner.mutationServices?.executeSettingsOwnerAction;
            if (target?.kind === 'bot') {
                return executeBotSettingDeclaration({ actionId, setting, target, context: context ?? {}, execute, value,
                    expectedRevision, readMetadata: owner.readBotSettingsMetadata });
            }
            if (target) {
                if (!execute || !owner.readAccountSettingsSnapshot) return refuse('setting_not_bound');
                const current = await owner.readAccountSettingsSnapshot();
                if (!currentOwner()) return refuse('setting_not_bound');
                const memberSettings = readLeveledAccountSettingChoices(current.raw);
                return executeLeveledSettingAtTarget({ setting, execute, context: context ?? {}, actionId, target, value, memberSettings, expectedRevision });
            }
            const readHomeContext = () => readLeveledSettingHomeContext(execute, context ?? {});
            const describe = (choices: ReturnType<typeof readLeveledAccountSettingChoices>, version: number,
                home?: Awaited<ReturnType<typeof readHomeContext>>) =>
                describeLeveledAccountSettingChoice(setting, choices, version, readHomeContext, home);
            if (actionId === 'settings.get') {
                if (!owner.readAccountSettingsSnapshot) return refuse('setting_conditional_mutation_unsupported');
                const current = await owner.readAccountSettingsSnapshot();
                return currentOwner() ? describe(readLeveledAccountSettingChoices(current.raw), current.version) : refuse('setting_not_bound');
            }
            const expectedSettingsVersion = typeof expectedRevision === 'number' ? expectedRevision : undefined;
            try {
                const home = value === undefined ? await readHomeContext() : {};
                const written = await owner.mutateAccountSettings(raw => {
                    throwIfAborted(context?.signal);
                    if (!currentOwner()) throw new RejectedSettingMutation();
                    const current = readLeveledAccountSettingChoices(raw);
                    if (changeLeveledSettingChoice(setting, current, value) === current) return { ...raw };
                    if (value === undefined) return resetStoredAccountLeveledSettingV1(raw, setting.id);
                    return { ...raw, [setting.id]: value };
                }, { observeOutcome: true, signal: context?.signal,
                    ...(expectedSettingsVersion === undefined ? {} : { expectedSettingsVersion, rebaseOnConflict: false }) });
                if (!written) return refuse('setting_conditional_mutation_unsupported');
                if (written.status === 'invalid') return refuse('account_settings_mutation_invalid');
                if (written.status === 'conflict') return refuse('account_settings_mutation_conflict');
                if (written.status === 'outcomeUnknown') return refuse('account_settings_mutation_outcome_unknown');
                return describe(value === undefined ? undefined : { [setting.id]: value }, written.settingsVersion, home);
            } catch (error) {
                if (error instanceof RejectedSettingMutation) return refuse(error.errorCode);
                throw error;
            }
        }
        if ('expectedRevision' in parsed && parsed.expectedRevision !== undefined) return refuse('setting_conditional_mutation_unsupported');
        const versionedKeyedRead = 'includeVersion' in parsed && parsed.includeVersion === true;
        const conditionalKeyedWrite = 'expectedSettingsVersion' in parsed && parsed.expectedSettingsVersion !== undefined
            || 'reversal' in parsed && parsed.reversal !== undefined;
        if (parsed.anchor === 'machines.administrationTarget') {
            if (actionId !== 'settings.get' && actionId !== 'settings.set') return refuse('setting_reset_unsupported');
            if (!currentOwner() || !owner.accountScope) return refuse('setting_not_bound');
            if ('target' in parsed && parsed.target) return refuse('setting_target_mismatch');
            const key = MachineAdministrationSelectionKeyV1Schema.safeParse('key' in parsed ? parsed.key : undefined);
            if (!key.success) return refuse('setting_key_required');
            if (actionId === 'settings.get') {
                if (versionedKeyedRead) return refuse('setting_conditional_mutation_unsupported');
                const selected = readMachineAdministrationTargetSelection(owner.accountScope, key.data);
                return selected.available ? { anchor: parsed.anchor, value: selected.target } : refuse('setting_not_bound');
            }
            const requested = SettingsDeclarationActionInputSchemasV1['settings.set'].parse(input);
            if (conditionalKeyedWrite) return refuse('setting_conditional_mutation_unsupported');
            const target = z.nullable(MachineAdministrationTargetV1Schema).safeParse(requested.value);
            if (!target.success) return refuse('invalid_setting_value');
            throwIfAborted(context?.signal);
            return currentOwner() && persistMachineAdministrationTargetSelection({ selectionKey: key.data, target: target.data,
                expectedSettingsScope: owner.accountScope }) ? { anchor: parsed.anchor, value: target.data } : refuse('setting_not_bound');
        }
        if (parsed.anchor === 'machines.storage.view') {
            if (actionId !== 'settings.get' && actionId !== 'settings.set') return refuse('setting_reset_unsupported');
            if (!currentOwner()) return refuse('setting_not_bound');
            if ('target' in parsed && parsed.target) return refuse('setting_target_mismatch');
            const key = MachineStorageViewSettingKeySchema.safeParse('key' in parsed ? parsed.key : undefined);
            if (!key.success) return refuse('setting_key_required');
            if (actionId === 'settings.get') {
                if (versionedKeyedRead) return refuse('setting_conditional_mutation_unsupported');
                return { anchor: parsed.anchor, value: readMachineStorageViewSetting(key.data) };
            }
            const requested = SettingsDeclarationActionInputSchemasV1['settings.set'].parse(input);
            const change = MachineStorageViewSettingChangeSchema.safeParse(requested.value);
            if (!change.success) return refuse('invalid_setting_value');
            if (conditionalKeyedWrite) return refuse('setting_conditional_mutation_unsupported');
            throwIfAborted(context?.signal);
            if (!currentOwner()) return refuse('setting_not_bound');
            writeMachineStorageViewSetting(key.data, change.data);
            return { anchor: parsed.anchor, value: change.data };
        }
        if (parsed.anchor === 'notifications.machineOffline') {
            if (actionId !== 'settings.get' && actionId !== 'settings.set') return refuse('setting_reset_unsupported');
            if (!currentOwner()) return refuse('setting_not_bound');
            if ('target' in parsed && parsed.target) return refuse('setting_target_mismatch');
            const key = MachineOfflineAlertSettingKeySchema.safeParse('key' in parsed ? parsed.key : undefined);
            if (!key.success) return refuse('setting_key_required');
            if (actionId === 'settings.get') {
                if (versionedKeyedRead) return refuse('setting_conditional_mutation_unsupported');
                const settings = await owner.readAccountSettings();
                if (!currentOwner()) return refuse('setting_not_bound');
                return { anchor: parsed.anchor, value: readMachineOfflineAlertSetting(settings, key.data) };
            }
            const requested = SettingsDeclarationActionInputSchemasV1['settings.set'].parse(input);
            const change = MachineOfflineAlertSettingChangeSchema.safeParse(requested.value);
            if (!change.success) return refuse('invalid_setting_value');
            if (conditionalKeyedWrite) return refuse('setting_conditional_mutation_unsupported');
            try {
                await owner.mutateAccountSettings(raw => {
                    throwIfAborted(context?.signal);
                    if (!currentOwner()) throw new RejectedSettingMutation();
                    const patch = buildMachineOfflineAlertSettingMutation(settingsParse(raw), key.data, change.data);
                    if (!patch) throw new RejectedSettingMutation();
                    return { ...raw, ...patch };
                });
            } catch (error) {
                if (error instanceof RejectedSettingMutation) return refuse('invalid_setting_value');
                throw error;
            }
            return { anchor: parsed.anchor, value: change.data };
        }
        if (parsed.anchor === 'machines.connection.direct') {
            if (actionId !== 'settings.get' && actionId !== 'settings.set') return refuse('setting_reset_unsupported');
            if (!currentOwner()) return refuse('setting_not_bound');
            if ('target' in parsed && parsed.target) return refuse('setting_target_mismatch');
            const key = machineDirectConnectionStorage.key.safeParse('key' in parsed ? parsed.key : undefined);
            if (!key.success) return refuse('setting_key_required');
            if (actionId === 'settings.get') {
                if (versionedKeyedRead) return refuse('setting_conditional_mutation_unsupported');
                const settings = await owner.readAccountSettings();
                if (!currentOwner()) return refuse('setting_not_bound');
                return { anchor: parsed.anchor, value: machineDirectConnectionStorage.read(settings, key.data) };
            }
            const requested = SettingsDeclarationActionInputSchemasV1['settings.set'].parse(input);
            if (conditionalKeyedWrite) return refuse('setting_conditional_mutation_unsupported');
            const change = machineDirectConnectionStorage.value.safeParse(requested.value);
            if (!change.success) return refuse('invalid_setting_value');
            try {
                await owner.mutateAccountSettings(raw => {
                    throwIfAborted(context?.signal);
                    if (!currentOwner()) throw new RejectedSettingMutation();
                    const patch = machineDirectConnectionStorage.mutate(settingsParse(raw), key.data, change.data);
                    if (!patch) throw new RejectedSettingMutation();
                    return { ...raw, ...patch };
                });
            } catch (error) {
                if (error instanceof RejectedSettingMutation) return refuse('invalid_setting_value');
                throw error;
            }
            return { anchor: parsed.anchor, value: change.data };
        }
        if (parsed.anchor === 'machines.terminal.host') {
            if (actionId !== 'settings.get' && actionId !== 'settings.set') return refuse('setting_reset_unsupported');
            const key = MachineTerminalHostSettingKeySchema.safeParse('key' in parsed ? parsed.key : undefined);
            if (!key.success) return refuse('setting_key_required');
            if (actionId === 'settings.get') {
                if (versionedKeyedRead) return refuse('setting_conditional_mutation_unsupported');
                const settings = await owner.readAccountSettings();
                return { anchor: parsed.anchor, value: readMachineTerminalHostSetting(settings, key.data) };
            }
            const requested = SettingsDeclarationActionInputSchemasV1['settings.set'].parse(input);
            if (conditionalKeyedWrite) return refuse('setting_conditional_mutation_unsupported');
            const change = MachineTerminalHostSettingChangeSchema.safeParse(requested.value);
            if (!change.success) return refuse('invalid_setting_value');
            try {
                await owner.mutateAccountSettings(raw => {
                    throwIfAborted(context?.signal);
                    if (owner.isCurrent?.() === false) throw new RejectedSettingMutation();
                    const patch = buildMachineTerminalHostSettingMutation(settingsParse(raw), key.data, change.data);
                    if (!patch) throw new RejectedSettingMutation();
                    return { ...raw, ...patch };
                });
            } catch (error) {
                if (error instanceof RejectedSettingMutation) return refuse('invalid_setting_value');
                throw error;
            }
            return { anchor: parsed.anchor, value: change.data };
        }
        const machinePreference = readMachinePreferenceSettingBinding(parsed.anchor);
        if (machinePreference) {
            if (actionId !== 'settings.get' && actionId !== 'settings.set') return refuse('setting_reset_unsupported');
            if (!currentOwner()) return refuse('setting_not_bound');
            if ('target' in parsed && parsed.target) return refuse('setting_target_mismatch');
            const key = machinePreference.key.safeParse('key' in parsed ? parsed.key : undefined);
            if (!key.success) return refuse('setting_key_required');
            if (actionId === 'settings.get') {
                if (versionedKeyedRead) return refuse('setting_conditional_mutation_unsupported');
                const settings = await owner.readAccountSettings();
                const output = SettingsDeclarationActionOutputSchemasV1['settings.get'].safeParse({
                    anchor: parsed.anchor, value: machinePreference.read(settings, key.data),
                });
                return output.success ? output.data : refuse('invalid_action_output');
            }
            const requested = SettingsDeclarationActionInputSchemasV1['settings.set'].parse(input);
            if (conditionalKeyedWrite) return refuse('setting_conditional_mutation_unsupported');
            const change = machinePreference.value.safeParse(requested.value);
            if (!change.success) return refuse('invalid_setting_value');
            try {
                await owner.mutateAccountSettings(raw => {
                    throwIfAborted(context?.signal);
                    if (owner.isCurrent?.() === false) throw new RejectedSettingMutation();
                    const patch = machinePreference.mutate(settingsParse(raw), key.data, change.data);
                    if (!patch) throw new RejectedSettingMutation();
                    return { ...raw, ...patch };
                });
            } catch (error) {
                if (error instanceof RejectedSettingMutation) return refuse('invalid_setting_value');
                throw error;
            }
            return { anchor: parsed.anchor, value: change.data };
        }
        if ('key' in parsed && parsed.key !== undefined
            && !acceptsSettingsFallbackKeyV1(actionId, readBuiltInSettingDeclarationV1(parsed.anchor))) return refuse('setting_key_unsupported');
        const declared = findSettingDeclaration(declarations, parsed.anchor);
        // A mounted compound editor is an invocation, not a searchable scalar control.
        // Its private binding is acquired only for the captured host intent after admission.
        const mountedVoiceBinding = !declared && owner.mutationServices?.voiceSettingsEdit
            && readBuiltInSettingDeclarationV1(parsed.anchor)?.storage?.owner === 'voiceSettingsEditBinding'
            ? { owner: 'voiceSettingsEditBinding', storage: (await import('@/voice/settings/voiceSettingBinding')).voiceSettingsEditBinding }
            : undefined;
        const ref = declared ? declared.ref
            : readBuiltInSettingUiRef(parsed.anchor, mountedVoiceBinding);
        const pageId = declared?.pageId ?? readBuiltInSettingDeclarationV1(parsed.anchor)?.pageId;
        if (!pageId || !ref) return refuse('setting_not_found');
        const versionedRead = actionId === 'settings.get' && SettingsDeclarationActionInputSchemasV1['settings.get'].parse(input).includeVersion === true;
        const settingWrite = actionId === 'settings.set' ? SettingsDeclarationActionInputSchemasV1['settings.set'].parse(input) : undefined;
        const resetRequest = actionId === 'settings.reset' ? SettingsDeclarationActionInputSchemasV1[actionId].parse(input) : undefined;
        const { expected: resetExpected, key: resetKey, expectedRevision: _expectedRevision, ...resetInput } = resetRequest ?? {};
        const conditionalWrite = resetExpected !== undefined || settingWrite?.expectedSettingsVersion !== undefined || settingWrite?.reversal !== undefined;
        if ((versionedRead || conditionalWrite) && (ref.storage?.scope !== 'account'
            || !('key' in ref.storage || 'kind' in ref.storage && ref.storage.kind === 'owner'))) {
            return refuse('setting_conditional_mutation_unsupported');
        }
        const target = 'target' in parsed ? parsed.target : undefined;
        const targetKinds = settingTargetKinds(ref.storage, ref.anchor);
        if (target && (!targetKinds.includes(target.kind) || target.serverId !== (owner.serverId ?? context?.serverId))) {
            return { ...refuse('setting_target_mismatch'), details: { targetKinds } };
        }
        if (actionId !== 'settings.invoke' && (ref.storage?.scope === 'team' || ref.storage?.scope === 'project') && !target) return { ...refuse('setting_target_required'), details: { targetKinds } };
        const access = await descriptor(pageId, ref, context, evalCache);
        const draft = target?.kind === 'public_profile_draft' ? owner.mutationServices?.publicProfileAtmosphereDraft : undefined;
        const isCurrent = () => !context?.signal?.aborted && owner.isCurrent?.() !== false && context?.isPluginSettingsIntentCurrent?.() !== false
            && (!ref.contribution || owner.canUseRuntimeContributions?.() === true)
            && (target?.kind !== 'public_profile_draft' || Boolean(draft && draft.serverId === target.serverId && draft.isCurrent()));
        throwIfAborted(context?.signal);
        if (!isCurrent()) return refuse('setting_not_bound');
        if (target?.kind === 'public_profile_draft' && actionId !== 'settings.invoke') {
            if (!draft) return refuse('setting_not_bound');
            if (versionedRead || conditionalWrite) return refuse('setting_conditional_mutation_unsupported');
            if (!access.readable || !ref.storage) return refuse(`setting_${access.unavailableReason ?? 'not_bound'}`);
            if (actionId === 'settings.get') return { anchor: ref.anchor,
                value: SettingsDeclarationValueV1Schema.parse(readAtmospherePresentationSetting(draft.read(), ref.anchor)) };
            if (!access.writable) return refuse('setting_read_only');
            const value = actionId === 'settings.reset'
                ? readAtmospherePresentationSetting(atmospherePresentation(DEFAULT_HOME_ATMOSPHERE), ref.anchor) : settingWrite?.value;
            if (!editAtmospherePresentationSetting(draft.read(), ref.anchor, value)) return refuse('invalid_setting_value');
            await draft.update(current => {
                if (!isCurrent()) return current;
                const next = editAtmospherePresentationSetting(current, ref.anchor, value);
                if (!next) throw new RejectedSettingMutation();
                return next;
            });
            if (!isCurrent()) return refuse('setting_not_bound');
            return { anchor: ref.anchor, value: SettingsDeclarationValueV1Schema.parse(readAtmospherePresentationSetting(draft.read(), ref.anchor)) };
        }
        if (actionId === 'settings.reset') {
            if (!access.writable || !ref.storage) return refuse(`setting_${access.unavailableReason ?? 'read_only'}`);
            if (!isCurrent()) return refuse('setting_not_bound');
            const binding = ref.storage;
            if (binding.scope === 'project') {
                actionId = 'settings.set';
                input = { ...resetInput, value: 'home' };
            } else {
                let resetValue: z.infer<typeof SettingsDeclarationValueV1Schema>;
                if (binding.scope === 'account') {
                    if ('kind' in binding && binding.kind === 'owner' && binding.resetValue !== undefined) {
                        resetValue = binding.resetValue;
                    } else {
                        // A resolved scalar declaration is authoritative even when contributed rather than built in.
                        const declaration = 'key' in binding ? {
                            sensitive: ref.sensitive === true,
                            storage: { scope: 'account' as const, key: binding.key, access: binding.access,
                                invertBoolean: binding.invertBoolean, allowedValues: binding.allowedValues },
                        } : readBuiltInSettingDeclarationV1(ref.anchor);
                        if (!declaration) return refuse('setting_reset_unsupported');
                        const reset = resolveBuiltInAccountSettingResetValueV1(declaration, resetKey);
                        if (!reset.success) return refuse('setting_reset_unsupported');
                        resetValue = reset.value;
                    }
                } else if (binding.scope === 'local' && 'kind' in binding && binding.kind === 'localOwner' && binding.resetValue !== undefined) {
                    resetValue = binding.resetValue;
                } else if (binding.scope === 'local' && 'key' in binding) {
                    const storedValue = LOCAL_SETTING_ARTIFACTS.defaults[binding.key];
                    const reset = SettingsDeclarationValueV1Schema.safeParse(binding.invertBoolean && typeof storedValue === 'boolean' ? !storedValue : storedValue);
                    if (!reset.success) return refuse('setting_reset_unsupported');
                    resetValue = reset.data;
                } else {
                    return refuse('setting_reset_unsupported');
                }
                // Keep the original reset admission/confirmation; only its validated mutation intent is normalized.
                actionId = 'settings.set';
                input = { ...resetInput, value: resetValue };
            }
        }
        if (actionId === 'settings.invoke') {
            if (!access.operation || !ref.operation) return refuse(`setting_${access.unavailableReason ?? 'operation_unavailable'}`);
            if (!isCurrent()) return refuse('setting_not_bound');
            if (ref.operation.kind === 'interaction') {
                const href = await readDeclaredSettingHref(declared, pageId, ref);
                if (!href || !owner.openHumanInteraction) return { anchor: ref.anchor, status: 'unavailable' as const, reason: 'human_interaction_unavailable' };
                throwIfAborted(context?.signal);
                const opened = await owner.openHumanInteraction(href, context?.signal);
                throwIfAborted(context?.signal);
                if (!isCurrent()) return refuse('setting_not_bound');
                return { anchor: ref.anchor, status: opened ? 'interaction_opened' as const : 'unavailable' as const,
                    ...(!opened ? { reason: 'human_interaction_unavailable' } : {}) };
            }
            const operationInput = SettingsDeclarationActionInputSchemasV1['settings.invoke'].parse(input);
            const result = await ref.operation.invoke({ signal: context?.signal, actionContext: context, input: operationInput.input, target, isCurrent,
                accountScope: owner.accountScope,
                openMountedControl: anchor => invokeCurrentUiContextSettingCommand({ anchor, accountScope: owner.accountScope,
                    context: context ?? { surface: 'ui' } }),
                services: owner.mutationServices,
                isFeatureEnabled: owner.isFeatureEnabled,
                readSettings: owner.readAccountSettings,
                readLocalSettings: owner.readLocalSettings,
                writeLocalSettings: delta => {
                    throwIfAborted(context?.signal);
                    if (!isCurrent()) throw new RejectedSettingMutation();
                    owner.writeLocalSettings(delta);
                },
                mutateSettings: async (mutate, options) => {
                    await owner.mutateAccountSettings((raw) => {
                        throwIfAborted(context?.signal);
                        if (!isCurrent()) throw new RejectedSettingMutation();
                        const settings = settingsParse(raw);
                        const delta = mutate(settings);
                        if (!delta) throw new RejectedSettingMutation();
                        return { ...raw, ...normalizeVoiceSettingsLocalDelta(delta, settings) };
                    }, options);
                },
            });
            return { anchor: ref.anchor, ...result };
        }
        if (ref.storage?.scope === 'home') {
            const execute = owner.mutationServices?.executeSettingsOwnerAction;
            if (!isCurrent()) return refuse('setting_not_bound');
            if (!execute) return refuse('setting_not_bound');
            if (access.unavailableReason === 'sensitive' || access.unavailableReason === 'unsupported_host'
                || access.unavailableReason === 'feature_disabled') return refuse(`setting_${access.unavailableReason}`);
            if (ref.storage.kind === 'homeSettings') {
                const read = await readHome();
                if (!read.ok) return read.result;
                if (!access.readable) return refuse(`setting_${access.unavailableReason ?? 'not_bound'}`);
                if (actionId === 'settings.set' && !access.writable) return refuse('setting_read_only');
                return executeHomeSettingDeclaration({ actionId, anchor: ref.anchor, key: ref.storage.key,
                    ...(actionId === 'settings.set' ? { value: SettingsDeclarationActionInputSchemasV1['settings.set'].parse(input).value } : {}),
                    read, execute, context: context ?? {}, isCurrent });
            }
            if (!access.readable) return refuse(`setting_${access.unavailableReason ?? 'not_bound'}`);
            if (actionId === 'settings.set' && !access.writable) return refuse('setting_read_only');
            return executeSessionAutoFollowSetting({ actionId, anchor: ref.anchor, field: ref.storage.field,
                ...(actionId === 'settings.set' ? { value: SettingsDeclarationActionInputSchemasV1['settings.set'].parse(input).value } : {}),
                execute, context: context ?? {}, isCurrent });
        }
        if (!access.readable || !ref.storage) return refuse(`setting_${access.unavailableReason ?? 'not_bound'}`);
        const binding = ref.storage;
        const clearAutomaticVoiceMachine = (appliedValue: unknown) => {
            if (appliedValue === 'auto' && readBuiltInSettingDeclarationV1(ref.anchor)?.storage?.owner === 'voiceExecutionMachineBinding') {
                clearVoiceAutoTargetMachineChoice(owner.accountScope);
            }
        };
        if (binding.scope === 'local' && 'kind' in binding && binding.kind === 'atmospherePictureLibrary') {
            if (actionId !== 'settings.get') return refuse('setting_read_only');
            const read = owner.mutationServices?.readAtmospherePictureLibrary;
            if (!read) return refuse('setting_unsupported_host');
            const value = await read(context?.signal);
            return isCurrent() ? { anchor: ref.anchor, value } : refuse('setting_not_bound');
        }
        if (binding.scope === 'project') {
            const rowsOwner = owner.mutationServices?.projectAccountRows;
            if (!rowsOwner || !target || target.kind !== 'project' || !isCurrent()) return refuse('setting_not_bound');
            if (actionId === 'settings.set' && !access.writable) return refuse('setting_read_only');
            const requested = actionId === 'settings.set' ? SettingsDeclarationActionInputSchemasV1['settings.set'].parse(input).value : undefined;
            const admitted = requested === 'home' ? { success: true as const, data: 'home' as const } : ProjectAtmosphereSchema.safeParse(requested);
            if (actionId === 'settings.set' && !admitted.success) return refuse('invalid_setting_value');
            const projectContext = { rows: rowsOwner, scope: owner.accountScope, target, signal: context?.signal, isCurrent };
            if (actionId === 'settings.get') {
                const current = await readProjectAtmosphereSetting(projectContext);
                return current ? { anchor: ref.anchor, value: current.value } : refuse('setting_not_bound');
            }
            if (!admitted.success) return refuse('invalid_setting_value');
            const atmosphere = admitted.data === 'home' ? 'home' : normalizeProjectAtmosphere(admitted.data);
            const intent = actionId === 'settings.set' ? owner.mutationServices?.projectAtmosphereEdit : undefined;
            if (intent && (intent.target.serverId !== target.serverId || intent.target.projectKey !== target.projectKey)) {
                return refuse('setting_not_bound');
            }
            const result = await mutateProjectAtmosphereSetting({ ...projectContext,
                readHome: async () => (await owner.readAccountSettings()).homeAtmosphere,
                shownHomePicture: intent?.shownHomePicture,
                edit: intent?.edit ?? (atmosphere === 'home' ? 'home' : () => atmosphere) });
            return result.status === 'updated' ? { anchor: ref.anchor, value: result.value }
                : refuse(result.status === 'unavailable' ? 'setting_not_bound' : 'project_account_mutation_conflict');
        }
        if (binding.scope === 'team') {
            const execute = owner.mutationServices?.executeSettingsOwnerAction;
            if (!execute || !isCurrent()) return refuse('setting_not_bound');
            if (!target || target.kind !== 'team' && target.kind !== 'team_identity_connection') return refuse('setting_target_required');
            if (actionId === 'settings.set' && !access.writable) return refuse('setting_read_only');
            return executeTeamSettingDeclaration({ actionId, anchor: ref.anchor, binding, target,
                ...(actionId === 'settings.set' ? { value: SettingsDeclarationActionInputSchemasV1['settings.set'].parse(input).value } : {}),
                execute, context: context ?? {}, isCurrent });
        }
        if ('kind' in binding && binding.kind === 'automationSettings') {
            const automationOwner = owner.automationSettings;
            if (!automationOwner) return refuse('setting_not_bound');
            if (actionId === 'settings.set' && !access.writable) return refuse('setting_read_only');
            return executeAutomationSettingDeclaration({ actionId, anchor: ref.anchor, field: binding.field,
                ...(actionId === 'settings.set' ? { value: SettingsDeclarationActionInputSchemasV1['settings.set'].parse(input).value } : {}),
                owner: automationOwner, signal: context?.signal, isCurrent });
        }
        if (actionId === 'settings.set') {
            if (!access.writable) return refuse('setting_read_only');
            const requested = SettingsDeclarationActionInputSchemasV1['settings.set'].parse(input);
            const ownPress = isOwnPress(context);
            const analyticsSource = ownPress ? 'ui' as const : undefined;
            if (readBuiltInSettingDeclarationV1(ref.anchor)?.storage?.prerequisite === 'ui_account_encryption_requirement') {
                if (typeof requested.value !== 'boolean') return refuse('invalid_setting_value');
                if (resetExpected !== undefined || requested.reversal || requested.expectedSettingsVersion !== undefined) return refuse('setting_conditional_mutation_unsupported');
                if (!owner.setClientEncryptionRequirement || !isCurrent()) return refuse('setting_not_bound');
                throwIfAborted(context?.signal);
                const result = await owner.setClientEncryptionRequirement(requested.value);
                return result === 'needs_e2ee' ? refuse('client_encryption_requirement_needs_e2ee')
                    : { anchor: ref.anchor, value: requested.value };
            }
            if (resetExpected !== undefined || requested.reversal || requested.expectedSettingsVersion !== undefined) {
                if (binding.scope !== 'account' || (resetExpected !== undefined || requested.reversal) && !owner.accountScope) return refuse('setting_conditional_mutation_unsupported');
                const reversal = resetExpected === undefined ? requested.reversal : { kind: 'reset' as const, expected: resetExpected };
                if (reversal?.kind === 'restore' && (!owner.accountScope || reversal.scope.serverId !== owner.accountScope.serverId
                    || reversal.scope.accountId !== owner.accountScope.accountId)) return refuse('setting_reversal_scope_mismatch');
                if (binding.allowedValues && !binding.allowedValues.some(allowed => allowed === requested.value)) return refuse('invalid_setting_value');
                if (binding.invertBoolean && typeof requested.value !== 'boolean') return refuse('invalid_setting_value');
                const storedValue = binding.invertBoolean ? !requested.value : requested.value;
                const value = 'key' in binding ? ACCOUNT_SETTING_DEFINITIONS[binding.key].parseMutationValue(storedValue) : null;
                const ownerValue = 'key' in binding ? null : binding.parse(storedValue);
                if (value && !value.success || ownerValue && !ownerValue.success) return refuse('invalid_setting_value');
                const prepared = 'key' in binding ? undefined : binding.prepare
                    ? await binding.prepare(await owner.readAccountSettings(), ownerValue?.success ? ownerValue.value : storedValue,
                        owner.mutationServices ?? {}, { signal: context?.signal, isCurrent, actionContext: context })
                    : (settings: Settings) => binding.mutate(settings, ownerValue?.success ? ownerValue.value : storedValue);
                if (!('key' in binding) && !prepared) return refuse('setting_value_unavailable');
                const mutationFor = (raw: Readonly<Record<string, unknown>>) => {
                    const settings = settingsParse(raw);
                    const delta = 'key' in binding && value?.success ? { [binding.key]: value.data }
                        : reduceAccountSettingIntent({ anchor: ref.anchor, raw, settings, value: storedValue,
                            mutate: current => prepared?.(current) ?? null });
                    if (!delta) throw new RejectedSettingMutation();
                    return AccountSettingMutationV1Schema.parse({ operations: Object.entries(normalizeVoiceSettingsLocalDelta(delta, settings))
                        .map(([key, value]) => resetExpected !== undefined && 'key' in binding && binding.key === key
                            ? { op: 'reset', key } : { op: 'set', key, value }) });
                };
                let projected: unknown;
                let result: void | OneShotAccountSettingsMutationResult<void>;
                try {
                    result = await owner.mutateAccountSettings(raw => {
                        throwIfAborted(context?.signal);
                        if (!isCurrent()) throw new RejectedSettingMutation();
                        const mutation = mutationFor(raw);
                        const restore = reversal?.kind === 'restore' || reversal?.kind === 'reset'
                            ? restoreSettingMutationV1(raw, mutation, reversal, currentRaw => {
                                const settings = settingsParse(currentRaw);
                                return 'key' in binding
                                    ? binding.invertBoolean ? !settings[binding.key] : settings[binding.key]
                                    : binding.read(settings);
                            })
                            : undefined;
                        if (restore?.status === 'conflict') throw new ConditionalSettingConflict();
                        if (restore?.status === 'invalid') throw new RejectedSettingMutation();
                        const next = applyAccountSettingMutationV1(raw, restore?.status === 'prepared' ? restore.mutation : mutation);
                        if (next.status === 'invalid') throw new RejectedSettingMutation();
                        const settings = settingsParse(next.raw);
                        projected = 'key' in binding ? binding.invertBoolean ? !settings[binding.key] : settings[binding.key] : binding.read(settings);
                        return { ...next.raw };
                    }, { observeOutcome: true, signal: context?.signal, analyticsSource,
                        ...(requested.expectedSettingsVersion === undefined ? {} : { expectedSettingsVersion: requested.expectedSettingsVersion, rebaseOnConflict: false }),
                        ...(reversal?.kind === 'capture' ? { capture: transition => {
                            const captured = captureSettingMutationV1(transition.before, mutationFor(transition.before), transition.applied);
                            if (!captured) throw new RejectedSettingMutation();
                            return { beforeVersion: transition.beforeVersion, ...captured };
                        } } : {}) });
                } catch (error) {
                    if (error instanceof ConditionalSettingConflict) return refuse('account_settings_mutation_conflict');
                    if (error instanceof RejectedSettingMutation) return refuse('invalid_setting_value');
                    throw error;
                }
                if (!result) return refuse('setting_conditional_mutation_unsupported');
                if (result.status === 'invalid') return refuse('account_settings_mutation_invalid');
                if (result.status !== 'applied') return refuse(`account_settings_mutation_${result.status === 'conflict' ? 'conflict' : 'outcome_unknown'}`);
                clearAutomaticVoiceMachine(projected);
                const response = { anchor: ref.anchor, ...(projected === undefined ? { unset: true as const } : { value: SettingsDeclarationValueV1Schema.parse(projected) }),
                    settingsVersion: result.settingsVersion };
                if (resetExpected !== undefined) {
                    const { settingsVersion: _settingsVersion, ...resetResponse } = response;
                    return resetResponse;
                }
                if (reversal?.kind !== 'capture') return response;
                const captured = SettingsDeclarationCapturedMutationV1Schema.safeParse(result.captured);
                if (captured.success && result.settingsVersion === captured.data.beforeVersion) {
                    const unchanged = 'changes' in captured.data ? captured.data.changes.every(change => sameStrictJsonValue(change.before, change.applied))
                        : sameStrictJsonValue(captured.data.before, captured.data.applied);
                    if (unchanged) return { ...response, reversalUnavailableReason: 'no_change' as const };
                }
                const receipt = SettingsDeclarationMutationReversalV1Schema.safeParse({
                    ...(captured.success ? captured.data : {}), scope: owner.accountScope, appliedVersion: result.settingsVersion,
                });
                return receipt.success ? { ...response, reversal: receipt.data } : response;
            }
            const mayWait = ownPress && isAccountSettingAllowedToWait(ref.anchor);
            // Scalar choice descriptors remain useful even when a local domain owner also
            // accepts a strict compound intent (for example theme mode plus profile selection).
            const structuredLocalIntent = 'kind' in binding && binding.kind === 'localOwner'
                && requested.value !== null && typeof requested.value === 'object';
            if (binding.allowedValues && !structuredLocalIntent && !binding.allowedValues.some(allowed => allowed === requested.value)) return refuse('invalid_setting_value');
            if (binding.invertBoolean && typeof requested.value !== 'boolean') return refuse('invalid_setting_value');
            const storedValue = binding.invertBoolean ? !requested.value : requested.value;
            if (!('key' in binding)) {
                const parsedValue = binding.parse(storedValue);
                if (!parsedValue.success) return refuse('invalid_setting_value');
                if (binding.kind === 'localOwner') {
                    throwIfAborted(context?.signal);
                    if (!isCurrent()) return refuse('setting_not_bound');
                    if (await binding.read(owner.readLocalSettings(), { accountScope: owner.accountScope, readSettings: owner.readAccountSettings, signal: context?.signal }) === SETTING_VALUE_UNAVAILABLE) return refuse('setting_value_unavailable');
                    let committed: void | typeof SETTING_VALUE_UNAVAILABLE;
                    try {
                        committed = await binding.commit(owner.readLocalSettings(), parsedValue.value, owner.writeLocalSettings, {
                        signal: context?.signal, isCurrent, readLocalSettings: owner.readLocalSettings,
                        accountScope: owner.accountScope, readSettings: owner.readAccountSettings,
                        mutateSettings: async mutate => {
                            if (!owner.accountScope) throw new RejectedSettingMutation();
                            const result = await owner.mutateAccountSettings(raw => {
                                throwIfAborted(context?.signal);
                                if (!isCurrent()) throw new RejectedSettingMutation();
                                const settings = settingsParse(raw);
                                const delta = mutate(settings);
                                if (!delta) throw new RejectedSettingMutation('invalid_setting_value');
                                return { ...raw, ...normalizeVoiceSettingsLocalDelta(delta, settings) };
                            }, { signal: context?.signal });
                            if (result && result.status !== 'applied') throw new RejectedSettingMutation(result.status === 'invalid'
                                ? 'account_settings_mutation_invalid' : result.status === 'conflict'
                                    ? 'account_settings_mutation_conflict' : 'account_settings_mutation_outcome_unknown');
                        },
                        });
                    } catch (error) {
                        if (error instanceof RejectedSettingMutation) return refuse(error.errorCode);
                        throw error;
                    }
                    throwIfAborted(context?.signal);
                    if (!isCurrent()) return refuse('setting_not_bound');
                    if (committed === SETTING_VALUE_UNAVAILABLE) return refuse('setting_value_unavailable');
                    return { anchor: ref.anchor, value: parsedValue.value };
                }
                const mutate = binding.prepare
                    ? await binding.prepare(await owner.readAccountSettings(), parsedValue.value, owner.mutationServices ?? {}, { signal: context?.signal, isCurrent, actionContext: context })
                    : (settings: Settings) => binding.mutate(settings, parsedValue.value);
                throwIfAborted(context?.signal);
                if (!mutate) return refuse('setting_value_unavailable');
                const reduce = (settings: Settings, raw: Readonly<Record<string, unknown>>) => {
                    const delta = reduceAccountSettingIntent({ anchor: ref.anchor, raw, settings,
                        value: parsedValue.value, mutate });
                    if (!delta) throw new RejectedSettingMutation();
                    return delta;
                };
                try {
                    if (mayWait && owner.applyOwnAccountSetting?.(reduce)) return { anchor: ref.anchor, value: parsedValue.value };
                    const result = await owner.mutateAccountSettings((raw) => {
                        throwIfAborted(context?.signal);
                        const settings = settingsParse(raw);
                        return { ...raw, ...normalizeVoiceSettingsLocalDelta(reduce(settings, raw), settings) };
                    }, { analyticsSource });
                    if (!result || result.status === 'applied') clearAutomaticVoiceMachine(parsedValue.value);
                } catch (error) {
                    if (error instanceof SessionReminderPresetConflictError) return refuse('account_settings_mutation_conflict');
                    if (error instanceof RejectedSettingMutation) return refuse('invalid_setting_value');
                    throw error;
                }
                return { anchor: ref.anchor, value: parsedValue.value };
            }
            const value = binding.scope === 'account'
                ? ACCOUNT_SETTING_DEFINITIONS[binding.key].parseMutationValue(storedValue)
                : z.safeParse(writeSchema(LOCAL_SETTING_ARTIFACTS.shape[binding.key]), storedValue);
            if (!value.success) return refuse('invalid_setting_value');
            const scalarValue = SettingsDeclarationValueV1Schema.parse(value.data);
            if (binding.scope === 'account') {
                // The key and scalar value were admitted by the typed declaration and its exact canonical schema.
                const delta = { [binding.key]: scalarValue } as SettingsWriteDelta;
                if (!mayWait || !owner.applyOwnAccountSetting?.(() => delta)) {
                    await owner.writeAccountSettings(delta, { actionRequestId: context?.actionRequestId ?? undefined, analyticsSource });
                }
            } else {
                owner.writeLocalSettings({ [binding.key]: scalarValue } as Partial<LocalSettings>);
            }
            return { anchor: ref.anchor, value: binding.invertBoolean ? !scalarValue : scalarValue };
        }
        if (versionedRead && binding.scope === 'account' && ('key' in binding || binding.kind === 'owner')) {
            // One server revision cannot represent the answering client's independent local minimum.
            if (readBuiltInSettingDeclarationV1(ref.anchor)?.storage?.prerequisite === 'ui_account_encryption_requirement') return refuse('setting_conditional_mutation_unsupported');
            if (!owner.readAccountSettingsSnapshot) return refuse('setting_conditional_mutation_unsupported');
            const snapshot = await owner.readAccountSettingsSnapshot();
            if (!isCurrent()) return refuse('setting_not_bound');
            const settings = settingsParse(snapshot.raw);
            const value = 'key' in binding ? settings[binding.key] : binding.read(settings);
            if (value === SETTING_VALUE_UNAVAILABLE) return refuse('setting_value_unavailable');
            const output = SettingsDeclarationActionOutputSchemasV1['settings.get'].safeParse(value === undefined
                ? { anchor: ref.anchor, unset: true, settingsVersion: snapshot.version }
                : { anchor: ref.anchor, value: binding.invertBoolean ? !value : value, settingsVersion: snapshot.version });
            return output.success ? output.data : refuse('invalid_action_output');
        }
        const current = !('key' in binding)
            ? binding.kind === 'localOwner' ? await binding.read(owner.readLocalSettings(), { accountScope: owner.accountScope, readSettings: owner.readAccountSettings, signal: context?.signal }) : binding.read(await owner.readAccountSettings())
            : binding.scope === 'account'
            ? (await owner.readAccountSettings())[binding.key]
            : owner.readLocalSettings()[binding.key];
        if (current === undefined) return { anchor: ref.anchor, unset: true as const };
        const value = SettingsDeclarationValueV1Schema.safeParse(binding.invertBoolean ? !current : current);
        return value.success ? { anchor: ref.anchor, value: value.data } : refuse('setting_value_unavailable');
    };
}
