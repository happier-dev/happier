import { readSessionStartCheckoutChoiceV1, UNATTENDED_FIX_DEFAULT_CHECKOUT_V1 } from '@happier-dev/plugin-sdk/protocol';
import { AgentTargetKeyV2Schema } from '@happier-dev/plugin-sdk/agents';
import type { TriageDataActionContext, TriageDataActionHandler } from './dataContext.js';
import { isPluginActionApprovalRequestCreated, type ActionsService } from '@happier-dev/plugin-sdk/actions';
import { prepareTriageActionDefaultsV1 } from './actionDefaults.js';
import { TRIAGE_DEFAULT_FIX_ACTION_ID_V1, TRIAGE_DEFAULT_INVESTIGATE_ACTION_ID_V1, type TriageSessionHandoffChoicesV1 } from '@happier-dev/triage-protocol/v1';

import { TRIAGE_AGENT_ACTIONS_CONTRIBUTION_POINT_REF_V1 } from '../targetedContributions.js';
import { mintTriageOpaqueIdV1 } from '../opaqueId.js';
import {
    applyTriageActionLaunchModeV1,
    mutateTriageAction,
    planTriageOfferedActionsV1,
    readTriageActionLaunchModeV1,
    readTriageActionButtonLaunchModeV1,
    readTriageActionTitleKeyV1,
    readTriageActions,
    readTriageContributedActionDeclarationsV1,
    TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1,
    type TriageActionCommandV1,
    type TriageActionV1,
    type TriageActionsDepsV1,
} from '../settings/actions.js';
import type {
    TriageAdministerActionInputV1,
    TriageAdministerActionResultV1,
    TriageReadActionsInputV1,
    TriageReadActionsResultV1,
    TriageReadActionsActionInputV1,
    TriageReadActionsActionResultV1,
} from './actionsCatalogProtocol.js';
import { createTriageAccountKvCatalogStore } from '../settings/accountKvCatalogStore.js';
import { requireTriageAccountStorage } from '../requiredAccountStorage.js';
import { readTriageEntrySessionStartTargetV1 } from '../sessions/entryStartChoices.js';
import { resolveTriageCallerSources } from './callerSource.js';
import { createTriageConfiguredActionExecutor } from './configuredActionHost.js';
import { readTriageActionProfileV1, resolveTriageActionPlacementFromRegistryV1 } from '../sessions/actionResolution.js';
import { createTriageActionCheckoutReadsV1, readTriageActionExecutionPlacementV1, readTriageActionLaunchDirectoryV1, resolveTriageActionCheckoutV1 } from '../sessions/actionLaunch.js';
import { readTriageInvestigationAgentV1 } from '../sessions/agentTarget.js';
import { readTriageProjectRegistryV1 } from '../sessions/projectCandidates.js';

/**
 * The two portable Account Actions for the mounted editor's
 * `triage.actions` CAS owner.
 *
 * Neither is a second authority. `settings/actions.ts` still mints the action
 * id, validates every bound and closed vocabulary before the write, decides the
 * conflict verdict, refuses a reorder that is not an exact permutation, and
 * declines to overwrite a stored value it cannot read. This module transports
 * the editor's intent to it and projects its answer back.
 */

export type TriageActionsCatalogDepsV1 = Readonly<{
    catalog: TriageActionsDepsV1['catalog'];
    contributed?: TriageActionsDepsV1['contributed'];
    mintActionId: () => string;
    actions?: Pick<ActionsService, 'execute'>;
    signal?: AbortSignal;
}>;

function projectActions(
    actions: readonly TriageActionV1[],
): TriageReadActionsResultV1['actions'] {
    return actions.map((action) => ({
        actionId: action.actionId,
        label: action.label,
        enabled: action.enabled,
        appliesTo: [...action.appliesTo],
        profileId: action.profileId,
        workspaceMode: action.workspaceMode,
        ...(action.takesTask === undefined ? {} : { takesTask: action.takesTask }),
        ...(action.unavailable === undefined ? {} : { unavailable: { ...action.unavailable } }),
        target: action.target.kind === 'reviewStart'
            ? {
                kind: 'reviewStart' as const,
                promptInvocationId: action.target.promptInvocationId,
                ...(action.target.promptArgsText === undefined
                    ? {}
                    : { promptArgsText: action.target.promptArgsText }),
                ...(action.target.seededFallbackInstruction === undefined
                    ? {}
                    : { seededFallbackInstruction: action.target.seededFallbackInstruction }),
            }
            : {
                kind: 'agent' as const,
                promptInvocationId: action.target.promptInvocationId,
                ...(action.target.promptArgsText === undefined
                    ? {}
                    : { promptArgsText: action.target.promptArgsText }),
                ...(action.target.seededFallbackInstruction === undefined
                    ? {}
                    : { seededFallbackInstruction: action.target.seededFallbackInstruction }),
                delivery: action.target.delivery,
            },
    }));
}

export async function readTriageActionsForSurface(
    input: TriageReadActionsInputV1,
    deps: Pick<TriageActionsCatalogDepsV1, 'catalog' | 'contributed' | 'signal'>,
): Promise<TriageReadActionsResultV1> {
    const read = await readTriageActions({
        catalog: deps.catalog,
        fresh: input.fresh,
        ...(deps.contributed ? { contributed: deps.contributed } : {}),
        ...(deps.signal ? { signal: deps.signal } : {}),
    });
    return {
        v: 1,
        // `unreadable` is reported as `unavailable` rather than collapsed into
        // `absent`: the editor must be able to say the catalog belongs to a
        // newer writer instead of offering the seed as a replacement for it.
        availability: read.kind === 'unreadable' ? 'unavailable' : read.kind,
        actions: projectActions(read.value.actions),
        ...(read.value.taskDefaults === undefined ? {} : { taskDefaults: read.value.taskDefaults }),
        ...(input.button && read.shippedFix ? { shippedFix: true as const } : {}),
        // Carried to the caller unread. It is what makes the NEXT write a
        // statement about the catalogue this reader is looking at, rather than
        // about whatever the record held a moment before that write.
        revision: read.revision,
    };
}

function commandFrom(input: Exclude<TriageAdministerActionInputV1, { kind: 'saveDefaults' }>): TriageActionCommandV1 {
    const expectedRevision = input.expectedRevision;
    if (input.kind === 'taskDefaults') return { kind: 'taskDefaults', expectedRevision, taskDefaults: input.taskDefaults };
    if (input.kind === 'reset') return { kind: 'reset', expectedRevision };
    if (input.kind === 'delete') {
        return { kind: 'delete', actionId: input.actionId, expectedRevision };
    }
    if (input.kind === 'reorder') {
        return { kind: 'reorder', actionIds: [...input.actionIds], expectedRevision };
    }
    const draft = {
        label: input.label,
        enabled: input.enabled,
        appliesTo: [...input.appliesTo],
        profileId: input.profileId,
        workspaceMode: input.workspaceMode,
        ...(input.takesTask === undefined ? {} : { takesTask: input.takesTask }),
        target: input.target.kind === 'reviewStart'
            ? {
                kind: 'reviewStart' as const,
                promptInvocationId: input.target.promptInvocationId,
                ...(input.target.promptArgsText === undefined
                    ? {}
                    : { promptArgsText: input.target.promptArgsText }),
            }
            : {
                kind: 'agent' as const,
                promptInvocationId: input.target.promptInvocationId,
                ...(input.target.promptArgsText === undefined
                    ? {}
                    : { promptArgsText: input.target.promptArgsText }),
                delivery: input.target.delivery,
            },
    };
    return input.kind === 'create'
        ? { kind: 'create', expectedRevision, ...draft }
        : { kind: 'update', actionId: input.actionId, expectedRevision, ...draft };
}

export async function administerTriageAction(
    input: TriageAdministerActionInputV1,
    deps: TriageActionsCatalogDepsV1,
): Promise<TriageAdministerActionResultV1> {
    let command: TriageActionCommandV1;
    if (input.kind === 'saveDefaults') {
        const prepared = await prepareTriageActionDefaultsV1(input, deps);
        if (!('command' in prepared)) return { v: 1, ...prepared };
        command = prepared.command;
    } else command = commandFrom(input);
    const result = await mutateTriageAction({
        catalog: deps.catalog,
        ...(deps.contributed ? { contributed: deps.contributed } : {}),
        mintActionId: deps.mintActionId,
        ...(deps.signal ? { signal: deps.signal } : {}),
    }, command);

    if (result.status !== 'applied') {
        return result.status === 'rejected'
            ? { v: 1, status: 'rejected', reason: result.reason }
            : { v: 1, status: result.status };
    }
    return {
        v: 1,
        status: 'applied',
        actions: projectActions(result.value.actions),
        ...(result.value.taskDefaults === undefined ? {} : { taskDefaults: result.value.taskDefaults }),
        revision: result.revision,
    };
}

/** The declarations plugins contribute right now, read from the host's admitted snapshot for this invocation. */
async function readContributedDeclarations(context: TriageDataActionContext): Promise<TriageActionsDepsV1['contributed']> {
    const observation = context.services.targetedContributions.observeForSelf(
        TRIAGE_AGENT_ACTIONS_CONTRIBUTION_POINT_REF_V1,
        { onInvalidated: () => {} },
    );
    try {
        const snapshot = await observation.readCurrent({ signal: context.signal });
        return readTriageContributedActionDeclarationsV1(snapshot.contributions);
    } finally {
        observation.dispose();
    }
}

async function readAssignmentFixChoices(
    actions: readonly TriageActionV1[],
    repositories: NonNullable<Extract<TriageReadActionsActionInputV1, { projection: 'sessionHandoff' }>['assignmentRepositories']>,
    context: TriageDataActionContext,
): Promise<NonNullable<Extract<TriageSessionHandoffChoicesV1, { kind: 'choices' }>['assignment']>> {
    const fix = planTriageOfferedActionsV1(actions, 'issue').find(action => action.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1);
    const start = fix && applyTriageActionLaunchModeV1(fix, 'start');
    if (!start) return { placements: [], responders: [] };

    const host = { executeAction: createTriageConfiguredActionExecutor(context) };
    const options = { signal: context.signal };
    const profileRead = start.profileId === null
        ? Promise.resolve(null) : readTriageActionProfileV1(host, start.profileId, options);
    const [profile, registry, inventory] = await Promise.all([
        profileRead,
        repositories.length ? readTriageProjectRegistryV1(host, options) : undefined,
        profileRead.then(profile => readTriageInvestigationAgentV1(host,
            profile?.status === 'read' ? profile.preferredAgentTargetKey : undefined, options)),
    ]);
    const responders = inventory.candidates.flatMap(({ targetKey, label, agentId }) => {
        const parsed = AgentTargetKeyV2Schema.safeParse(targetKey);
        return parsed.success ? [{ id: parsed.data, name: label, ...(agentId ? { agentId } : {}) }] : [];
    });
    if (profile !== null && profile.status !== 'read') return { placements: [], responders };
    const preferences = profile?.preferences;
    const checkout = resolveTriageActionCheckoutV1(start.workspaceMode, preferences);
    const readSavedCheckout = createTriageActionCheckoutReadsV1(host, options);
    const repositoryStart = start.workspaceMode === 'repository';
    const placements = (await Promise.all(repositories.map(async ({ sourceId, repository }) => {
        const placement = resolveTriageActionPlacementFromRegistryV1(start, preferences, repository, registry);
        const execution = readTriageActionExecutionPlacementV1(placement);
        const directory = readTriageActionLaunchDirectoryV1(execution, checkout, repositoryStart);
        if (!execution || directory?.kind !== 'path') return [];
        const target = { sourceId, ...execution.executionTarget, directory: directory.path };
        if (!repositoryStart) return [target];

        const preset = preferences?.checkout;
        const [project, account] = preset === undefined ? await readSavedCheckout(execution.project) : [];
        const choice = readSessionStartCheckoutChoiceV1({ preset, project, account });
        const selected = choice ? choice.value : UNATTENDED_FIX_DEFAULT_CHECKOUT_V1;
        if (selected === null) return [{ ...target, checkoutUnavailable: true as const }];
        const checkoutFact = { create_worktree: 'newWorktree', reuse_workspace: 'folder', ask: 'ask' } as const;
        return [{ ...target, checkout: checkoutFact[selected] }];
    }))).flat();
    const selected = AgentTargetKeyV2Schema.safeParse(inventory.selected?.targetKey);
    return { placements, responders, ...(selected.success ? { defaultResponderId: selected.data } : {}) };
}

async function readAssignmentStartDecision(
    actions: readonly TriageActionV1[],
    input: NonNullable<Extract<TriageReadActionsActionInputV1, { projection: 'sessionHandoff' }>['assignmentStart']>,
    context: TriageDataActionContext,
) {
    const fix = planTriageOfferedActionsV1(actions, 'issue').find(action => action.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1);
    const start = fix && applyTriageActionLaunchModeV1(fix, 'start');
    if (!start) return undefined;
    const host = { executeAction: createTriageConfiguredActionExecutor(context) };
    const options = { signal: context.signal };
    const profile = start.profileId === null ? null : await readTriageActionProfileV1(host, start.profileId, options);
    const requestedTargetKey = input.agentChoice.kind === 'target' ? input.agentChoice.targetKey : undefined;
    const inventory = await readTriageInvestigationAgentV1(host,
        requestedTargetKey ?? (profile?.status === 'read' ? profile.preferredAgentTargetKey : undefined), options);
    context.signal.throwIfAborted();
    if (inventory.selection.status !== 'resolved') return undefined;
    const selectedAgentId = inventory.candidates.find(candidate => candidate.targetKey === inventory.selected?.targetKey)?.agentId;
    if (!selectedAgentId) return undefined;
    try {
        const preview = await context.services.actions.execute('sessions.spawn.capabilities.preview', {
            machineId: input.machineId, directory: input.directory, agentId: selectedAgentId,
            startAgentTarget: inventory.selection.agentTarget,
            ...(start.profileId === null ? {} : { profileId: start.profileId }),
            outgoingAction: input.outgoingAction,
        }, options);
        context.signal.throwIfAborted();
        return !isPluginActionApprovalRequestCreated(preview) && preview.ok ? preview.startDecision : undefined;
    } catch (failure) {
        if (context.signal.aborted) throw failure;
        return undefined;
    }
}

export function createTriageReadActionsActionHandler(): TriageDataActionHandler<
    TriageReadActionsActionInputV1,
    TriageReadActionsActionResultV1
> {
    return async (input, context: TriageDataActionContext) => {
        const deps = {
            catalog: createTriageAccountKvCatalogStore(
                requireTriageAccountStorage(context).kv,
                TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1,
            ),
            contributed: await readContributedDeclarations(context),
            signal: context.signal,
        };
        if (!('projection' in input)) return await readTriageActionsForSurface(input, deps);
        const read = await readTriageActions(deps);
        if (read.kind === 'unreadable') return { v: 1, kind: 'unavailable', reason: 'catalogUnavailable' };
        if (input.assignmentStart !== undefined) {
            const startDecision = await readAssignmentStartDecision(read.value.actions, input.assignmentStart, context);
            return { v: 1, kind: 'choices', actions: [], defaultActionId: null,
                assignment: { placements: [], responders: [], ...(startDecision ? { startDecision } : {}) } };
        }
        const source = input.source === undefined ? null
            : await resolveTriageCallerSources(context, { signal: context.signal }, input.source);
        if (source?.kind === 'invalidCaller') return { v: 1, kind: 'unavailable', reason: 'sourceUnavailable' };
        // A handoff without an entry addresses a native record, whose declared source workflow subject is `other`
        // (triage-protocol investigationSubjects.ts). The one planner decides, so a pull-request-only or
        // subject-owned record (a deployment Environment's "Set it up") is never offered on an unrelated failure.
        // A page that names its own native subject also gets that subject's records, marked so it draws them.
        const shared = source === null ? planTriageOfferedActionsV1(read.value.actions, 'other') : [];
        const own = source === null
            ? input.subject === undefined ? [] : planTriageOfferedActionsV1(read.value.actions, input.subject)
            : [...new Set(source.callers.flatMap(caller => caller.contribution.descriptor.kinds.map(kind => kind.workflowSubject)))]
                .flatMap(subject => planTriageOfferedActionsV1(read.value.actions, subject));
        const sharedSet = new Set(shared);
        const ownSet = new Set(own);
        const defaultActionId = input.task === 'investigate' ? TRIAGE_DEFAULT_INVESTIGATE_ACTION_ID_V1 : TRIAGE_DEFAULT_FIX_ACTION_ID_V1;
        const defaultAction = input.button && defaultActionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1
            ? shared.find(action => action.actionId === defaultActionId && action.target.kind === 'agent') : undefined;
        const startsNow = defaultAction !== undefined
            && readTriageActionButtonLaunchModeV1(defaultAction, read.kind === 'absent' || read.shippedFix === true) === 'start';
        const target = input.assignmentRepositories === undefined && startsNow && defaultAction && context.ui
            ? await readTriageEntrySessionStartTargetV1(context.ui, defaultAction.profileId, { signal: context.signal }) : undefined;
        const agent = target?.status === 'ready' ? target.agent : null;
        const actions: Extract<TriageSessionHandoffChoicesV1, { kind: 'choices' }>['actions'] = read.value.actions
            .filter(action => action.target.kind === 'agent' && (sharedSet.has(action) || ownSet.has(action)))
            .flatMap(action => {
                const startable = applyTriageActionLaunchModeV1(action, 'start') !== null;
                if (source !== null && !startable) return [];
                const titleKey = readTriageActionTitleKeyV1(action);
                const buttonAgent = action === defaultAction ? agent : null;
                return [{ label: action.label, selection: {
                    configuredActionId: action.actionId,
                    sessionChoice: { kind: 'configured' },
                    agentChoice: buttonAgent ? { kind: 'target', targetKey: buttonAgent.targetKey } : { kind: 'configured' },
                    delivery: action !== defaultAction || !startsNow ? 'configured' : buttonAgent ? 'send' : 'compose',
                }, ...(buttonAgent ? { agentLabel: buttonAgent.label } : {}), launchMode: readTriageActionLaunchModeV1(action),
                startable,
                ...(titleKey === null ? {} : { titleKey }),
                ...(ownSet.has(action) ? { forSubject: true as const } : {}) }];
            });
        return { v: 1, kind: 'choices', actions,
            ...(input.assignmentRepositories === undefined ? {} : {
                assignment: await readAssignmentFixChoices(read.value.actions, input.assignmentRepositories, context),
            }),
            defaultActionId: actions.some(action => action.selection.configuredActionId === defaultActionId) ? defaultActionId : null };
    };
}

export function createTriageAdministerActionActionHandler(): TriageDataActionHandler<
    TriageAdministerActionInputV1,
    TriageAdministerActionResultV1
> {
    return async (input, context: TriageDataActionContext) => await administerTriageAction(input, {
        catalog: createTriageAccountKvCatalogStore(
            requireTriageAccountStorage(context).kv,
            TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1,
        ),
        contributed: await readContributedDeclarations(context),
        // Minted at the writer, never by a caller: a client-chosen id would let
        // two devices claim one action.
        mintActionId: () => mintTriageOpaqueIdV1(),
        actions: context.services.actions,
        signal: context.signal,
    });
}
