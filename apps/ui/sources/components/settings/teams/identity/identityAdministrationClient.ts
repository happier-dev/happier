import type { z } from 'zod/mini';
import {
    type TeamDirectoryActionIdV1,
    type TeamDirectoryGroupsListInputV1,
    type TeamDirectoryGroupPageV1,
    type TeamDirectoryPeopleListInputV1,
    type TeamDirectoryPeoplePageV1,
    type TeamDirectorySourceCreateInputV1,
    type TeamDirectorySourcePageV1,
    type TeamDirectorySourceRefInputV1,
    type TeamDirectorySourceRemoveResultV1,
    type TeamDirectorySourceRemovalPreflightV1,
    type TeamDirectorySourceSetupListInputV1,
    type TeamDirectorySourceSetupOptionsV1,
    type TeamDirectorySourceSummaryV1,
    type TeamDirectorySourceSyncResultV1,
    type TeamExternalGroupBindingActionIdV1,
    type TeamExternalGroupBindingRemoveInputV1,
    type TeamExternalGroupBindingRemoveResultV1,
    type TeamExternalGroupBindingSetInputV1,
    type TeamExternalGroupBindingV1,
    type TeamExternalGroupBindingsListInputV1,
    type TeamExternalGroupBindingsPageV1,
    TeamIdentityConnectionCreateInputV1Schema,
    TeamIdentityConnectionListInputV1Schema,
    TeamIdentityConnectionListResultV1Schema,
    TeamIdentityConnectionMutationResultV1Schema,
    TeamIdentityConnectionSettingsUpdateInputV1Schema,
    TeamIdentityConnectionRefInputV1Schema,
    TeamIdentityConnectionRemoveInputV1Schema,
    TeamIdentityConnectionRemoveResultV1Schema,
    TeamIdentityConnectionTestConsumeInputV1Schema,
    TeamIdentityConnectionTestConsumeResultV1Schema,
    TeamIdentityConnectionTestStartInputV1Schema,
    TeamIdentityConnectionTestStartResultV1Schema,
    TeamIdentityWorkosAdminPortalLinkCreateInputV1Schema,
    type WorkosBrokerConnectionV1,
    TeamIdentityWorkosConnectionSetInputV1Schema,
    TeamIdentityWorkosConnectionCreateInputV1Schema,
    TeamIdentityWorkosConnectionCreateResultV1Schema,
    TeamIdentityWorkosReconcileInputV1Schema,
    TeamIdentityWorkosReconcileResultV1Schema,
    TeamDirectorySourceRemovalPreflightV1Schema,
    TeamIdentityConnectionRemovalPreflightV1Schema,
} from '@happier-dev/protocol/teams';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { homeDomainActionInputSchemaV1, homeDomainActionOutputSchemaV1, type HomeDomainActionIdV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import type { TeamIdentityActionIdV1 } from '@happier-dev/protocol/teams/identity/actionIds';
import type { HomeIdentityActionIdV1, HomeIdentityConnectionListResultV1 } from '@happier-dev/protocol/home';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { homeDomainFailureCode, homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import type { HomeActionFailure as HomeDomainFailure } from '@/sync/ops/home/homeActionOutcome';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { prepareWorkosBrokerLinkPress, prepareWorkosBrokerPortal, type WorkosBrokerLinkSelection } from '@/sync/ops/workos/workosBrokerAdministration';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { resolveApprovalSettledReadFailure, resolveIdentityAdministrationFailureRetryable } from '@/components/settings/identity/identityAdministrationFailure';
import {
    awaitActionApprovalResult,
    createHomeActionApprovalContinuation,
    type ActionApprovalRegistration,
} from '@/components/approvals/actionApprovalContinuation';

type TeamIdentityActionInputMap = Readonly<{
    'teams.identity.connections.list': z.infer<typeof TeamIdentityConnectionListInputV1Schema>;
    'teams.identity.connections.create': z.infer<typeof TeamIdentityConnectionCreateInputV1Schema>;
    'teams.identity.connections.settings.update': z.infer<typeof TeamIdentityConnectionSettingsUpdateInputV1Schema>;
    'teams.identity.connections.enable': z.infer<typeof TeamIdentityConnectionRefInputV1Schema>;
    'teams.identity.connections.disable': z.infer<typeof TeamIdentityConnectionRefInputV1Schema>;
    'teams.identity.connections.remove.preview': z.infer<typeof TeamIdentityConnectionRefInputV1Schema>;
    'teams.identity.connections.remove': z.infer<typeof TeamIdentityConnectionRemoveInputV1Schema>;
    'teams.identity.connections.test.start': z.infer<typeof TeamIdentityConnectionTestStartInputV1Schema>;
    'teams.identity.connections.test.consume': z.infer<typeof TeamIdentityConnectionTestConsumeInputV1Schema>;
    'teams.identity.workos.adminPortalLink.create': z.infer<typeof TeamIdentityWorkosAdminPortalLinkCreateInputV1Schema>;
    'teams.identity.workos.connection.create': z.infer<typeof TeamIdentityWorkosConnectionCreateInputV1Schema>;
    'teams.identity.workos.reconcile': z.infer<typeof TeamIdentityWorkosReconcileInputV1Schema>;
    'teams.identity.workos.connection.set': z.infer<typeof TeamIdentityWorkosConnectionSetInputV1Schema>;
}>;

type TeamIdentityActionOutputMap = Readonly<{
    'teams.identity.connections.list': z.infer<typeof TeamIdentityConnectionListResultV1Schema>;
    'teams.identity.connections.create': z.infer<typeof TeamIdentityConnectionMutationResultV1Schema>;
    'teams.identity.connections.settings.update': z.infer<typeof TeamIdentityConnectionMutationResultV1Schema>;
    'teams.identity.connections.enable': z.infer<typeof TeamIdentityConnectionMutationResultV1Schema>;
    'teams.identity.connections.disable': z.infer<typeof TeamIdentityConnectionMutationResultV1Schema>;
    'teams.identity.connections.remove.preview': z.infer<typeof TeamIdentityConnectionRemovalPreflightV1Schema>;
    'teams.identity.connections.remove': z.infer<typeof TeamIdentityConnectionRemoveResultV1Schema>;
    'teams.identity.connections.test.start': z.infer<typeof TeamIdentityConnectionTestStartResultV1Schema>;
    'teams.identity.connections.test.consume': z.infer<typeof TeamIdentityConnectionTestConsumeResultV1Schema>;
    'teams.identity.workos.adminPortalLink.create': Readonly<{ url: string }>;
    'teams.identity.workos.connection.create': z.infer<typeof TeamIdentityWorkosConnectionCreateResultV1Schema>;
    'teams.identity.workos.reconcile': z.infer<typeof TeamIdentityWorkosReconcileResultV1Schema>;
    'teams.identity.workos.connection.set': z.infer<typeof TeamIdentityConnectionMutationResultV1Schema>;
}>;

type TeamDirectoryActionInputMap = Readonly<{
    'teams.directory.sourceSetup.list': TeamDirectorySourceSetupListInputV1;
    'teams.directory.sources.list': import('@happier-dev/protocol/teams').TeamDirectorySourcesListInputV1;
    'teams.directory.sources.get': TeamDirectorySourceRefInputV1;
    'teams.directory.people.list': TeamDirectoryPeopleListInputV1;
    'teams.directory.groups.list': TeamDirectoryGroupsListInputV1;
    'teams.directory.sources.create': TeamDirectorySourceCreateInputV1;
    'teams.directory.sources.sync': TeamDirectorySourceRefInputV1;
    'teams.directory.sources.pause': TeamDirectorySourceRefInputV1;
    'teams.directory.sources.resume': TeamDirectorySourceRefInputV1;
    'teams.directory.sources.remove.preview': TeamDirectorySourceRefInputV1;
    'teams.directory.sources.remove': TeamDirectorySourceRefInputV1;
}>;

type TeamDirectoryActionOutputMap = Readonly<{
    'teams.directory.sourceSetup.list': TeamDirectorySourceSetupOptionsV1;
    'teams.directory.sources.list': TeamDirectorySourcePageV1;
    'teams.directory.sources.get': TeamDirectorySourceSummaryV1;
    'teams.directory.people.list': TeamDirectoryPeoplePageV1;
    'teams.directory.groups.list': TeamDirectoryGroupPageV1;
    'teams.directory.sources.create': TeamDirectorySourceSummaryV1;
    'teams.directory.sources.sync': TeamDirectorySourceSyncResultV1;
    'teams.directory.sources.pause': TeamDirectorySourceSummaryV1;
    'teams.directory.sources.resume': TeamDirectorySourceSummaryV1;
    'teams.directory.sources.remove.preview': TeamDirectorySourceRemovalPreflightV1;
    'teams.directory.sources.remove': TeamDirectorySourceRemoveResultV1;
}>;

type TeamExternalGroupBindingActionInputMap = Readonly<{
    'teams.externalGroupBindings.list': TeamExternalGroupBindingsListInputV1;
    'teams.externalGroupBindings.set': TeamExternalGroupBindingSetInputV1;
    'teams.externalGroupBindings.remove': TeamExternalGroupBindingRemoveInputV1;
}>;

type TeamExternalGroupBindingActionOutputMap = Readonly<{
    'teams.externalGroupBindings.list': TeamExternalGroupBindingsPageV1;
    'teams.externalGroupBindings.set': TeamExternalGroupBindingV1;
    'teams.externalGroupBindings.remove': TeamExternalGroupBindingRemoveResultV1;
}>;

/** The same connection presentation is consumed by its Home or Team owner. */
export type ScopedIdentityConnectionV1 = import('@happier-dev/protocol/teams').IdentityConnectionV1
    // A Home connection also says which Teams accept it; omitted means an older Home that does not know.
    & Readonly<{ teamsUsingIt?: import('@happier-dev/protocol/home').HomeIdentityConnectionV1['teamsUsingIt'] }>;
type ScopedIdentityOutput<T> = T extends import('@happier-dev/protocol/teams').TeamIdentityConnectionV1
    ? ScopedIdentityConnectionV1
    : T extends readonly (infer TItem)[] ? ScopedIdentityOutput<TItem>[]
    : T extends object ? { [TKey in keyof T]: ScopedIdentityOutput<T[TKey]> } : T;
export type TeamIdentityActionInput<TActionId extends TeamIdentityActionIdV1> =
    Omit<TeamIdentityActionInputMap[TActionId], 'teamId'> & Readonly<{ teamId: string | null }>;
export type TeamIdentityActionOutput<TActionId extends TeamIdentityActionIdV1> =
    TActionId extends 'teams.identity.connections.list'
        ? ScopedIdentityOutput<TeamIdentityActionOutputMap[TActionId]> | HomeIdentityConnectionListResultV1
        : ScopedIdentityOutput<TeamIdentityActionOutputMap[TActionId]>;

/** Scope selects the declared transport; domain permission decisions stay server-owned. */
export function identityAdministrationActionId(actionId: TeamIdentityActionIdV1, teamId: string | null): TeamIdentityActionIdV1 | HomeIdentityActionIdV1 {
    return (teamId === null ? actionId.replace(/^teams\.identity\./, 'home.identity.') : actionId) as TeamIdentityActionIdV1 | HomeIdentityActionIdV1;
}
export type TeamExternalGroupBindingActionOutput<TActionId extends TeamExternalGroupBindingActionIdV1> =
    TeamExternalGroupBindingActionOutputMap[TActionId];

export type IdentityAdministrationExecuteOptions<TValue> = Readonly<{
    signal?: AbortSignal;
    workosBinding?: WorkosBrokerConnectionV1;
    workosRemovalConnectionId?: string;
    onApprovalSucceeded?: (value: TValue) => void | Promise<void>;
    onApprovalFailed?: (code: string, failure?: ActionExecuteFailure) => void;
}>;

function approvalCallbacks<TValue>(
    options: IdentityAdministrationExecuteOptions<TValue> | undefined,
): Readonly<{
    onSucceeded?: (value: TValue) => void | Promise<void>;
    onFailed?: (code: string, failure?: ActionExecuteFailure) => void;
}> | undefined {
    if (!options?.onApprovalSucceeded && !options?.onApprovalFailed) return undefined;
    return Object.freeze({
        ...(options.onApprovalSucceeded ? { onSucceeded: options.onApprovalSucceeded } : {}),
        ...(options.onApprovalFailed ? { onFailed: options.onApprovalFailed } : {}),
    });
}

export type IdentityAdministrationActionResult<TValue> =
    | Readonly<{ ok: true; value: TValue }>
    | Readonly<{ ok: false; failure: Readonly<{ code: string; retryable: boolean; domainFailure?: HomeDomainFailure }> }>
    | Readonly<{
        ok: false;
        approvalPending: true;
        artifactId: string;
        failure: Readonly<{ code: 'approval_pending'; retryable: false }>;
    }>;

export type IdentityAdministrationReadResult<TValue> = Exclude<IdentityAdministrationActionResult<TValue>, { approvalPending: true }>;

function workosPreparationFailure(error: unknown, signal?: AbortSignal) {
    const failure = parseActionExecuteFailure(error);
    if (!failure && !signal?.aborted) throw error;
    const domainFailure = homeDomainFailureFromActionFailure(failure ?? { errorCode: 'aborted' });
    const code = homeDomainFailureCode(domainFailure);
    return { ok: false as const, failure: { code, domainFailure, retryable: resolveIdentityAdministrationFailureRetryable(domainFailure, code) } };
}

/**
 * Keep a mounted read's ordinary Promise pending while its existing approval
 * continuation owns the result. The read executes once; cancellation releases
 * only this caller's interest, never the durable approval or its effect.
 * Callers name `TValue`: contextually typing the `options` lambda parameter
 * would otherwise fix it to `unknown` before the return type is inferred.
 */
export function executeIdentityAdministrationRead<TValue>(
    execute: (options: IdentityAdministrationExecuteOptions<TValue>) => Promise<IdentityAdministrationActionResult<TValue>>,
    signal?: AbortSignal,
): Promise<IdentityAdministrationReadResult<TValue>> {
    return awaitActionApprovalResult<TValue, IdentityAdministrationReadResult<TValue>>({
        execute,
        signal,
        succeeded: (value) => ({ ok: true, value }),
        aborted: () => ({ ok: false, failure: { code: 'aborted', retryable: false } }),
        failed: (code, actionFailure) => ({ ok: false, failure: resolveApprovalSettledReadFailure(code, actionFailure) }),
    });
}

export type IdentityAdministrationClient = Readonly<{
    execute: <TActionId extends TeamIdentityActionIdV1>(
        actionId: TActionId,
        input: TeamIdentityActionInput<TActionId>,
        options?: IdentityAdministrationExecuteOptions<TeamIdentityActionOutput<TActionId>>,
    ) => Promise<IdentityAdministrationActionResult<TeamIdentityActionOutput<TActionId>>>;
    executeWorkosAdminPortal: (
        input: TeamIdentityActionInput<'teams.identity.workos.adminPortalLink.create'>,
        projection: Readonly<{ binding?: WorkosBrokerConnectionV1; displayName: string }>,
        options?: IdentityAdministrationExecuteOptions<Readonly<{ url: string }>>,
    ) => Promise<IdentityAdministrationActionResult<Readonly<{ url: string }>>>;
    executeDirectory: <TActionId extends TeamDirectoryActionIdV1>(
        actionId: TActionId,
        input: TeamDirectoryActionInputMap[TActionId],
        options?: IdentityAdministrationExecuteOptions<TeamDirectoryActionOutputMap[TActionId]>,
    ) => Promise<IdentityAdministrationActionResult<TeamDirectoryActionOutputMap[TActionId]>>;
    executeExternalGroupBinding: <TActionId extends TeamExternalGroupBindingActionIdV1>(
        actionId: TActionId,
        input: TeamExternalGroupBindingActionInputMap[TActionId],
        options?: IdentityAdministrationExecuteOptions<TeamExternalGroupBindingActionOutputMap[TActionId]>,
    ) => Promise<IdentityAdministrationActionResult<TeamExternalGroupBindingActionOutputMap[TActionId]>>;
}>;

export function createIdentityAdministrationClient(
    scope: ServerAccountScope,
    options?: Readonly<{ onApprovalPending?: (registration: ActionApprovalRegistration) => void }>,
): IdentityAdministrationClient {
    const executeHomeAction = scopedHomeActionExecutor(scope);
    const executeDeclared = async <TValue>(
        actionId: HomeDomainActionIdV1,
        input: unknown,
        signal?: AbortSignal,
        approval?: Readonly<{
            onSucceeded?: (value: TValue) => void | Promise<void>;
            onFailed?: (code: string, failure?: ActionExecuteFailure) => void;
        }>,
        projectOutput?: (value: unknown) => TValue | null,
    ): Promise<IdentityAdministrationActionResult<TValue>> => {
        const parsedInput = homeDomainActionInputSchemaV1(actionId).safeParse(input);
        if (!parsedInput.success) {
            return { ok: false, failure: { code: 'invalid_parameters', retryable: false } };
        }

        const outcome = await executeHomeAction(actionId, parsedInput.data, {
            surface: 'ui',
            authority: 'present_user',
            serverId: scope.serverId,
            ...(signal ? { signal } : {}),
        });
        const actionOutcome = classifyHomeActionOutcome(outcome);
        if (actionOutcome.kind === 'failed') {
            const code = homeDomainFailureCode(actionOutcome.failure);
            return {
                ok: false,
                failure: {
                    code,
                    retryable: resolveIdentityAdministrationFailureRetryable(actionOutcome.failure, code),
                    domainFailure: actionOutcome.failure,
                },
            };
        }

        if (actionOutcome.kind === 'approval_pending') {
            const continuation = createHomeActionApprovalContinuation<TValue, typeof actionId>({
                artifactId: actionOutcome.artifactId,
                actionId,
                scope,
                expectedInput: parsedInput.data,
                ...(signal ? { signal } : {}),
                onSucceeded: async (value) => {
                    if (!projectOutput) return await approval?.onSucceeded?.(value);
                    const projected = projectOutput(value);
                    if (projected === null) return approval?.onFailed?.('invalid_action_output');
                    await approval?.onSucceeded?.(projected);
                },
                onFailed: (code, failure) => approval?.onFailed?.(code, failure),
            });
            options?.onApprovalPending?.(continuation);
            return {
                ok: false,
                approvalPending: true,
                artifactId: actionOutcome.artifactId,
                failure: { code: 'approval_pending', retryable: false },
            };
        }

        const parsedOutput = homeDomainActionOutputSchemaV1(actionId).safeParse(actionOutcome.result);
        if (!parsedOutput.success) {
            return { ok: false, failure: { code: 'invalid_action_output', retryable: false } };
        }
        if (!projectOutput) return { ok: true, value: parsedOutput.data as TValue };
        const value = projectOutput(parsedOutput.data);
        return value === null
            ? { ok: false, failure: { code: 'invalid_action_output', retryable: false } }
            : { ok: true, value };
    };
    const executeWithWorkosLink = async <TValue>(
        actionId: HomeDomainActionIdV1,
        input: object,
        teamId: string | null,
        selection: WorkosBrokerLinkSelection | undefined,
        execution?: IdentityAdministrationExecuteOptions<TValue>,
    ) => {
        if (selection && execution?.workosBinding) {
            try {
                const brokerJob = await prepareWorkosBrokerLinkPress({ scope, teamId, binding: execution.workosBinding,
                    selection, signal: execution.signal });
                input = { ...input, brokerJob };
            } catch (error) {
                return workosPreparationFailure(error, execution.signal);
            }
        }
        return executeDeclared(actionId, input, execution?.signal, approvalCallbacks(execution));
    };
    return Object.freeze({
        executeWorkosAdminPortal: async (
            input: TeamIdentityActionInput<'teams.identity.workos.adminPortalLink.create'>,
            projection: Readonly<{ binding?: WorkosBrokerConnectionV1; displayName: string }>,
            execution?: IdentityAdministrationExecuteOptions<Readonly<{ url: string }>>,
        ): Promise<IdentityAdministrationActionResult<Readonly<{ url: string }>>> => {
            const { teamId, ...homeInput } = input;
            const actionId = identityAdministrationActionId('teams.identity.workos.adminPortalLink.create', teamId);
            const portalInput = teamId === null ? homeInput : input;
            if (!projection.binding) {
                return executeDeclared(actionId, portalInput, execution?.signal, approvalCallbacks(execution));
            }

            try {
                const attempt = await prepareWorkosBrokerPortal({ scope, teamId, connectionId: input.connectionId,
                    intent: input.intent, directorySourceId: input.directorySourceId, displayName: projection.displayName,
                    binding: projection.binding, signal: execution?.signal });
                let awaitingApproval = false;
                let linkLost = false;
                const readCode = (code: string) => linkLost ? 'workos_portal_link_lost' : code;
                try {
                    const result = await executeDeclared(actionId, { ...portalInput, brokerJob: attempt.job }, execution?.signal, {
                        onSucceeded: execution?.onApprovalSucceeded,
                        onFailed: (code, failure) => {
                            attempt.close();
                            execution?.onApprovalFailed?.(readCode(code), failure);
                        },
                    }, value => {
                        try {
                            if (!value || typeof value !== 'object' || !('sealedAnswer' in value)
                                || typeof value.sealedAnswer !== 'string') return null;
                            const link = attempt.open(value.sealedAnswer);
                            linkLost = link === null;
                            return link;
                        } finally {
                            attempt.close();
                        }
                    });
                    awaitingApproval = 'approvalPending' in result && Boolean(options?.onApprovalPending && execution?.onApprovalSucceeded);
                    return linkLost && !result.ok ? { ok: false, failure: { code: readCode(result.failure.code), retryable: true } } : result;
                } finally {
                    if (!awaitingApproval) attempt.close();
                }
            } catch (error) {
                return workosPreparationFailure(error, execution?.signal);
            }
        },
        execute: async <TActionId extends TeamIdentityActionIdV1>(
            actionId: TActionId,
            input: TeamIdentityActionInput<TActionId>,
            options?: IdentityAdministrationExecuteOptions<TeamIdentityActionOutput<TActionId>>,
        ): Promise<IdentityAdministrationActionResult<TeamIdentityActionOutput<TActionId>>> => {
            const { teamId, ...homeInput } = input;
            let selection: WorkosBrokerLinkSelection | undefined;
            if (actionId === 'teams.identity.workos.connection.set' && 'workosConnectionId' in input
                && typeof input.workosConnectionId === 'string') {
                selection = { action: 'bindConnection', connectionId: input.workosConnectionId };
            }
            if (actionId === 'teams.identity.connections.remove' && options?.workosRemovalConnectionId) {
                selection = { action: 'deleteConnection', connectionId: options.workosRemovalConnectionId };
            }
            return executeWithWorkosLink(identityAdministrationActionId(actionId, teamId), teamId === null ? homeInput : input,
                teamId, selection, options);
        },
        executeDirectory: async <TActionId extends TeamDirectoryActionIdV1>(
            actionId: TActionId,
            input: TeamDirectoryActionInputMap[TActionId],
            options?: IdentityAdministrationExecuteOptions<TeamDirectoryActionOutputMap[TActionId]>,
        ): Promise<IdentityAdministrationActionResult<TeamDirectoryActionOutputMap[TActionId]>> => {
            const selection: WorkosBrokerLinkSelection | undefined = actionId === 'teams.directory.sources.create'
                && 'workosDirectoryId' in input && typeof input.workosDirectoryId === 'string'
                ? { action: 'bindDirectory', directoryId: input.workosDirectoryId }
                : undefined;
            return executeWithWorkosLink(actionId, input, input.teamId, selection, options);
        },
        executeExternalGroupBinding: async <TActionId extends TeamExternalGroupBindingActionIdV1>(
            actionId: TActionId,
            input: TeamExternalGroupBindingActionInputMap[TActionId],
            options?: IdentityAdministrationExecuteOptions<TeamExternalGroupBindingActionOutputMap[TActionId]>,
        ): Promise<IdentityAdministrationActionResult<TeamExternalGroupBindingActionOutputMap[TActionId]>> => (
            await executeDeclared<TeamExternalGroupBindingActionOutputMap[TActionId]>(
                actionId,
                input,
                options?.signal,
                approvalCallbacks(options),
            )
        ),
    });
}
