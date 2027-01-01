import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { readSessionSpawnConfigurationSource } from '@happier-dev/protocol/actions/executor/sessionSpawn';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { loadManagedSessionDefaultsContextV1, readWorkspaceProjectLocalCheckoutV1, type ManagedSessionDefaultsContextLoaderV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import { buildManagedSessionDefaultsContext, resolveManagedSessionDefaults, retainSessionBirthSettingHoldV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { projectStoredAccountLeveledSettingsV1, SESSION_MESSAGE_COLLECT_SETTING_ID } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { projectDefaultSubagentsListV1 } from '@happier-dev/protocol/sessions/crews/openCrewStartDocumentsV1';
import type { QualifiedProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { getOrganizationPolicySessionDefaults } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { isManagedPresetAcquireInputV1, type ManagedAcquireInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ManagedControllerAccessV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { SessionSpawnNewMachineActionInputV2Schema, admitSessionSpawnNewActionInputV2, captureSessionSpawnMultiProviderPoolV1, projectSessionSpawnNewActionInputV2,
    type SessionSpawnNewInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { readAccountLocalCheckoutChoiceV1, readProjectLocalCheckoutChoiceV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';
import { prepareSessionSpawnStartV1, readSessionStartSetupConnectedAccountsV1 } from '@happier-dev/protocol/sessions/creation/projectSessionSpawnStartV1';
import type { SessionStartConnectedAccountLayersV1, SessionStartConnectedServiceFactsV1, SessionStartConnectedServiceOverridesV1 } from '@happier-dev/protocol/sessions/creation/sessionStartConnectedServicesV1';
import { readOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';
import { projectAccountManagedSessionDefaults } from '@/sync/ops/teams/managedSessionDefaults';
import type { Settings } from '@/sync/domains/settings/settings';

type AuthoringInput = ReturnType<typeof SessionSpawnNewMachineActionInputV2Schema.parse>;
type PreparationPorts = Readonly<{
    createLoader(context: ActionExecutorContext): ManagedSessionDefaultsContextLoaderV1;
    readSettings(): Promise<Settings>;
    readRawSettings?: () => Promise<Readonly<Record<string, unknown>>>;
    /** Raw Account settings already opened during Action admission. */
    capturedRawSettings?: Readonly<Record<string, unknown>>;
    readDefaultSubagentsCrewId?: () => Settings['defaultSubagentsCrewId'];
    /** A Project's name as this device lists it. */
    readProjectTitle?: (project: QualifiedProjectKeyV1) => string | null;
    readMultiProviderPoolSettings?: () => Pick<Settings, 'multiProviderPoolsV1' | 'defaultMultiProviderPoolIdV1'>;
    resolveDefaultAgentTarget?: (executionTarget: SessionSpawnNewInputV2['executionTarget'] | null, context: ActionExecutorContext) => Promise<AgentExecutionTargetV1 | null>;
    /** The model this person used last with an Agent, as New Session preselects it. */
    readRememberedModelSelection?: (agentTarget: AgentExecutionTargetV1, serverId: string) => SessionModelSelection | null;
    bindPreset?: (placement: Extract<NonNullable<SessionSpawnNewInputV2['sessionPlacement']>, { kind: 'preset' }>, context: ActionExecutorContext) => Promise<Readonly<{
        input: ManagedAcquireInputV1; controllerAccess?: ManagedControllerAccessV1;
    }>>;
    readSetupConnectedServiceFacts?: (choices: SessionStartConnectedAccountLayersV1, target: AgentExecutionTargetV1,
        executionTarget: SessionSpawnNewInputV2['executionTarget'], context: ActionExecutorContext, overrides: SessionStartConnectedServiceOverridesV1) => Promise<SessionStartConnectedServiceFactsV1>;
    resolveConnectedServices?: (intent: NonNullable<AuthoringInput['connectedServicesAuthIntent']>, target: AgentExecutionTargetV1,
        executionTarget: SessionSpawnNewInputV2['executionTarget'], context: ActionExecutorContext) => Promise<SessionSpawnNewInputV2['connectedServices']>;
}>;

function unavailable(reason: string): never {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
        details: { reason }, effectAttempted: false });
}

/** Settle authoring omissions before the existing native Machine/Agent admission. */
export function createUiPrepareSessionSpawnNewInput(ports: PreparationPorts): NonNullable<ActionExecutorDeps['prepareSessionSpawnNewInput']> {
    return async (rawInput, context, requestedDocuments, openProjectStart, openDefaultRoster) => {
        const request = SessionSpawnNewMachineActionInputV2Schema.parse(rawInput);
        const captured = context.sessionCreationDefaults;
        const retained = readSessionSpawnConfigurationSource(request) === 'retained';
        const [settings, rawSettings] = captured || retained ? [null, undefined] : await Promise.all([
            ports.readSettings(), ports.readRawSettings?.(),
        ]);
        const loader = retained || (captured && !request.fixCheckout) ? undefined : ports.createLoader(context);
        const loaded = captured ?? (!loader ? {
            context: buildManagedSessionDefaultsContext({
                memberDefaults: { settings: projectStoredAccountLeveledSettingsV1(
                    ports.capturedRawSettings, [SESSION_MESSAGE_COLLECT_SETTING_ID],
                ) },
            }),
            unavailableDefaults: undefined,
        }
            : await loadManagedSessionDefaultsContextV1({ ...request.projectContext, primaryTeamId: request.primaryTeamId,
                sharedTeamIds: [...new Set(request.initialAccess?.grants.flatMap(({ subject }) =>
                    subject.kind === 'account' ? [] : [subject.teamId]))],
                memberDefaults: settings ? projectAccountManagedSessionDefaults(settings, rawSettings) : undefined,
                policyDefaults: getOrganizationPolicySessionDefaults(readOrganizationPolicy()),
            }, loader));
        const projectStart = retained || (captured && context.externalActionExecutionAuthorization)
            ? undefined : await openProjectStart?.(loaded.context);
        const input = projectStart?.input ?? request;
        const documents = projectStart?.documents ?? requestedDocuments;
        let defaultsContext = loaded.context;
        // A submitted Agent is the one its model and connected services were chosen for, so every
        // later defaults decision (here and on the receiving Machine) keys by it.
        // A computer already made for this Session is its placement: the choice that made it is used up.
        const acquiredTarget = input.managedCreation && (input.executionTarget ?? unavailable('machine_target_unavailable'));
        const authoredChoices = {
            ...(acquiredTarget ? { executionTarget: acquiredTarget } : captured?.authoredChoices ?? {
                ...(input.executionTarget ? { executionTarget: input.executionTarget } : {}),
                ...(input.sessionPlacement ? { sessionPlacement: input.sessionPlacement } : {}),
            }),
            ...(input.agentTarget ? { agentTarget: input.agentTarget } : {}),
        };
        const authoredPlacement = 'sessionPlacement' in authoredChoices ? authoredChoices.sessionPlacement : undefined;
        const selected = prepareSessionSpawnStartV1({
            ...input,
            ...(acquiredTarget ? { sessionPlacement: undefined } : {}),
            ...(authoredPlacement ? { sessionPlacement: authoredPlacement } : {}),
            // A computer that is only sent along is nobody's choice, so the Project's own default goes first.
            executionTarget: authoredChoices.executionTarget,
        }, { documents, managed: defaultsContext, routingFor: () => undefined, deferredRouting: true,
            composerSources: retained ? undefined : context.sessionStartComposerSources });
        if (!selected.ok) throw createActionExecuteFailureError({ ok: false, errorCode: selected.refusal.code,
            error: selected.refusal.code, details: selected.refusal, effectAttempted: false });
        const placement = acquiredTarget ? { kind: 'machine' as const, target: acquiredTarget } : selected.placement.value;
        let executionTarget = input.executionTarget;
        let managedPresetAcquisition = acquiredTarget ? undefined : captured?.managedPresetAcquisition;
        let managedPresetControllerAccess = acquiredTarget ? undefined : captured?.managedPresetControllerAccess;
        if (placement?.kind === 'machine') executionTarget = placement.target;
        else if (placement?.kind === 'preset') {
            if (!managedPresetAcquisition) {
                const bound = ports.bindPreset ? await ports.bindPreset(placement, context)
                    : unavailable('controller_unavailable');
                managedPresetAcquisition = bound.input;
                managedPresetControllerAccess = bound.controllerAccess;
            }
            if (!isManagedPresetAcquireInputV1(managedPresetAcquisition) || !managedPresetAcquisition.controller) return unavailable('controller_unavailable');
            executionTarget = { serverId: placement.homeId, machineId: managedPresetAcquisition.controller.machineId };
        }
        if (!executionTarget) return unavailable('machine_target_unavailable');
        if (settings) defaultsContext = buildManagedSessionDefaultsContext({ context: defaultsContext,
            creationMachineApprovalProfileId: settings.actionsSettingsV1.machineApprovalProfiles?.[executionTarget.machineId] });
        const multiProviderPool = captured?.multiProviderPool !== undefined ? captured.multiProviderPool
            : captureSessionSpawnMultiProviderPoolV1(input, settings ?? (!retained ? ports.readMultiProviderPoolSettings?.() : null));
        if (multiProviderPool === undefined) return unavailable('multi_provider_pool_unavailable');
        const defaults = { context: defaultsContext, authoredChoices, multiProviderPool,
            ...(captured?.quietReport ? { quietReport: captured.quietReport } : {}),
            ...(captured?.sessionMessageCollect === undefined ? {} : { sessionMessageCollect: captured.sessionMessageCollect }),
            ...(captured?.startSettingsApplied ? { startSettingsApplied: captured.startSettingsApplied } : {}),
            ...(loaded.unavailableDefaults ? { unavailableDefaults: loaded.unavailableDefaults } : {}),
            ...(managedPresetAcquisition ? { managedPresetAcquisition } : {}),
            ...(managedPresetControllerAccess ? { managedPresetControllerAccess } : {}),
            ...(captured?.agentAccountSettingsByAgentTargetKey
                ? { agentAccountSettingsByAgentTargetKey: captured.agentAccountSettingsByAgentTargetKey } : {}) };
        const prepared = { ...input, executionTarget,
            ...(input.primaryTeamId === undefined && defaultsContext.primaryTeamId ? { primaryTeamId: defaultsContext.primaryTeamId } : {}),
            ...(acquiredTarget && input.sessionPlacement?.kind === 'managed' ? { sessionPlacement: input.sessionPlacement }
                : !acquiredTarget && selected.placement.source === 'request' && authoredPlacement ? { sessionPlacement: authoredPlacement }
                    : placement ? { sessionPlacement: placement } : {}),
        };
        if (!retained) openDefaultRoster?.(async () =>
            projectDefaultSubagentsListV1(resolveManagedSessionDefaults({ ...defaultsContext, agentTargetKey: '' }).subagentsCrewId,
                () => settings ? settings.defaultSubagentsCrewId : ports.readDefaultSubagentsCrewId?.(), {
                    project: ('source' in loaded ? loaded.source?.name : undefined)
                        ?? (request.projectContext?.projectRef && ports.readProjectTitle?.(request.projectContext.projectRef)) ?? undefined,
                    team: 'teamName' in loaded ? loaded.teamName : undefined,
                }));
        // The receiving Machine admits the actual Agent, model and account from this definition.
        if (multiProviderPool) {
            const capabilitySelection = (documents?.crewId || input.crewRowId) && documents?.row?.capabilitySelection !== undefined
                ? selected.readCapabilitySelectionWithoutParent() ?? undefined : prepared.capabilitySelection;
            const startProvenance = selected.presetProvenance && { ...selected.presetProvenance, target: 'account' as const };
            const nearerSettings = selected.readNearerSettings();
            return { input: { ...prepared, capabilitySelection }, defaults: { ...defaults, startProvenance,
                ...(nearerSettings.length ? { nearerSettings } : {}) } };
        }

        const agentTarget = selected.agentTarget
            ?? await ports.resolveDefaultAgentTarget?.(placement?.kind === 'preset' ? null : executionTarget, context);
        if (!agentTarget) return unavailable('agent_contribution_unavailable');
        const target = { target: agentTarget, key: buildBackendTargetKeyV2(agentTarget) };
        const choices = readSessionStartSetupConnectedAccountsV1(input, documents);
        const setupConnectedServiceFacts = choices === undefined ? undefined
            : ports.readSetupConnectedServiceFacts ? await ports.readSetupConnectedServiceFacts(choices, agentTarget, executionTarget, context, input)
                : unavailable('connected_services_unavailable');
        const savedProjectCheckout = input.fixCheckout && input.directory?.kind === 'path'
            ? await readWorkspaceProjectLocalCheckoutV1({ ...executionTarget, checkoutRootPath: input.directory.path }, loader)
            : undefined;
        context.signal?.throwIfAborted();
        const complete = (admitted: Pick<NonNullable<typeof captured>, 'quietReport' | 'sessionMessageCollect' | 'startSettingsApplied'> | undefined,
            modelSelection?: SessionModelSelection,
            admittedInitialWorkStart?: Readonly<{ preferences?: NonNullable<AuthoringInput['initialInput']>['workStartPreferencesV1'] }>) => selected.complete({
            ...(input.fixCheckout ? {
                projectCheckout: savedProjectCheckout === null ? null : readProjectLocalCheckoutChoiceV1(savedProjectCheckout),
                accountCheckout: settings ? readAccountLocalCheckoutChoiceV1(settings.newSessionDefaultCheckoutModeV1) : null,
            } : {}),
            ...(modelSelection ? { modelSelection } : {}),
            setupConnectedServiceFacts,
            admittedQuietReport: admitted?.quietReport,
            admittedSessionMessageCollect: admitted?.sessionMessageCollect,
            admittedStartSettingsApplied: admitted?.startSettingsApplied,
            admittedInitialWorkStart,
            selectedTarget: target, accountTarget: target,
            member: { memberDefaults: defaultsContext.memberDefaults, memberApprovalProfileSource: defaultsContext.memberApprovalProfileSource },
        });
        let selection = complete(context.admittedSessionBirthSettings ?? captured);
        // An Agent the start doesn't name comes with the model used last, as in New Session. An own model of the Preset,
        // the Project or the Home goes first.
        if (selection.ok && !input.agentTarget && !documents?.parent && selection.fields.modelSelection === undefined) {
            const remembered = ports.readRememberedModelSelection?.(agentTarget, executionTarget.serverId);
            if (remembered) selection = complete({ ...selection, startSettingsApplied: selection.startSettingsApplied ?? {} },
                remembered, { preferences: selection.input.initialInput?.workStartPreferencesV1 });
        }
        if (!selection.ok) throw createActionExecuteFailureError({ ok: false, errorCode: selection.refusal.code,
            error: selection.refusal.code, details: selection.refusal, effectAttempted: false });
        // The same refusal the receiving Machine gives, so the asker can choose a folder.
        if (!selection.input.directory) throw createActionExecuteFailureError({ ok: false, errorCode: 'invalid_parameters',
            error: 'invalid_parameters', details: { missing: 'directory' }, effectAttempted: false });
        const { connectedServicesAuthIntent, ...authoredInput } = selection.input;
        const connectedServices = connectedServicesAuthIntent
            ? ports.resolveConnectedServices ? await ports.resolveConnectedServices(connectedServicesAuthIntent, agentTarget, executionTarget, context)
                : unavailable('connected_services_unavailable') : undefined;
        const exact = admitSessionSpawnNewActionInputV2({ ...authoredInput, executionTarget,
            primaryTeamId: prepared.primaryTeamId, sessionPlacement: prepared.sessionPlacement,
            ...(connectedServices ? { connectedServices } : {}),
        });
        context.onSessionCreationPrepared?.({ agentTarget: exact.agentTarget, executionTarget: exact.executionTarget });
        const unavailableDefaults = retainSessionBirthSettingHoldV1(defaults.unavailableDefaults, selection.quietReport, selection.sessionMessageCollect);
        return { input: { ...projectSessionSpawnNewActionInputV2(exact),
            ...(request.reviewHandover ? { reviewHandover: request.reviewHandover } : {}),
        }, defaults: { ...defaults,
            ...(unavailableDefaults ? { unavailableDefaults } : {}),
            sessionMessageCollect: selection.sessionMessageCollect,
            startSettingsApplied: selection.startSettingsApplied ?? {}, quietReport: selection.quietReport,
            ...(selection.managed?.nearerSettings.length ? { nearerSettings: selection.managed.nearerSettings } : {}),
            startProvenance: selection.provenance } };
    };
}
