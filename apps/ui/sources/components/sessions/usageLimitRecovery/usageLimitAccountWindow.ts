import { SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { SelectedTargetOutcome } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionAddressV1';
import { teamResourceConnectedServiceSelectionKey } from '@happier-dev/protocol/connect/connected-service-bindings';
import { connectedEntitySubjectKeyV1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import {
    SessionConnectedServiceAuthSwitchOptionsResultSchema,
    SessionConnectedServiceAuthSwitchReceiptSchema,
    type SessionConnectedServiceAuthSwitchContinuationV1,
    type SessionConnectedServiceAuthSwitchOption,
    type SessionConnectedServiceAuthSwitchOptionsResult,
} from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { selectedTargetActionFailure } from '@/components/sessions/actions/selectedTargetOutcome';
import { executeBulkSessionChanges, type BulkSessionChangeRow } from '@/components/sessions/authoring/bulk/executeBulkSessionChanges';
import { resolveMachineControlTargetForSessionFromState } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent, captureServerProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { getStorage } from '@/sync/domains/state/storage';
import { readSessionConnectedServiceAuthOptions } from '@/sync/ops/connectedServices/sessionAuthSwitch';

export type UsageLimitAccountWorker = Readonly<{ key: string; title: string; agentId: string | null; address: ActionSessionAddressV1 }>;
type WorkerIdentity = UsageLimitAccountWorker;
type WorkerOptions = WorkerIdentity & Readonly<{ machineId: string; options: readonly SessionConnectedServiceAuthSwitchOption[] }>;
type AccountTarget = Omit<WorkerOptions, 'options'> & Readonly<{ routing: SessionConnectedServiceAuthSwitchOption['routing'] }>;

export type UsageLimitAccountChoice = Readonly<{
    key: string;
    label: string;
    scope: ServerAccountScope;
    targets: readonly AccountTarget[];
    /** A personal account can use the existing qualified quota observation. */
    accountRef: QualifiedConnectedAccountRef | null;
}>;

export type UsageLimitAccountChange = Readonly<{
    outcome: SelectedTargetOutcome<WorkerIdentity>;
    /** Null when the owner cannot confirm whether the credential changed. */
    changed: boolean | null;
    continuationV1?: SessionConnectedServiceAuthSwitchContinuationV1;
}>;

function readAccountOptionKey(option: SessionConnectedServiceAuthSwitchOption) {
    const serviceId = option.routing.selectedServiceId;
    const binding = option.routing.bindings.bindingsByServiceId[serviceId];
    const service = parseQualifiedPluginContributionKey(serviceId);
    if (!service || !binding) return null;
    if (binding.source === 'connected' && binding.selection === 'profile') {
        const account = { service, accountId: binding.profileId };
        return { key: connectedEntitySubjectKeyV1({ kind: 'account', account }), account };
    }
    if (binding.source === 'team_resource') {
        // The daemon already resolved the resource and permitted delivery leg for this Session.
        const key = JSON.stringify([serviceId, teamResourceConnectedServiceSelectionKey(binding)]);
        return { key, account: null };
    }
    return null;
}

/** Join only the options the daemon offers to every selected Session on this exact Home and Account. */
export function projectCommonUsageLimitAccountChoices(
    scope: ServerAccountScope, workers: readonly WorkerOptions[],
): readonly UsageLimitAccountChoice[] {
    if (!workers.length || workers.some(worker => worker.address.serverId !== scope.serverId)) return [];
    const byWorker = workers.map(({ options, ...worker }) => new Map(options.flatMap(option => {
        const identity = readAccountOptionKey(option);
        return identity ? [[identity.key, { identity, worker, option }] as const] : [];
    })));
    return [...byWorker[0]!.values()].flatMap(({ identity, option }) => {
        const matching = byWorker.flatMap(options => {
            const selected = options.get(identity.key);
            return selected ? [{ ...selected.worker, routing: selected.option.routing }] : [];
        });
        if (matching.length !== workers.length) return [];
        return [{ key: identity.key, label: option.label, scope, targets: matching, accountRef: identity.account }];
    });
}

/** Load the standing-still Workers' choices through their existing routed read. */
export async function readUsageLimitAccountWindow(input: Readonly<{
    scope: ServerAccountScope;
    workers: readonly UsageLimitAccountWorker[];
    signal?: AbortSignal;
}>) {
    const resolveHome = captureServerProfileScopeResolver();
    const { serverId, accountId } = input.scope;
    if (input.workers.some(worker => !areServerProfileIdentifiersEquivalent(worker.address.serverId, serverId, resolveHome))) {
        return { helpers: [], accounts: [] };
    }
    const state = getStorage().getState();
    const helpers = await Promise.all(input.workers.map(async worker => {
        const helper = { ...worker, address: { ...worker.address, serverId } };
        const machineId = resolveMachineControlTargetForSessionFromState(state, { ...helper.address, accountId })?.machineId;
        const unavailable = { ...helper, optionsResult: { ok: false, errorCode: 'unavailable' } satisfies SessionConnectedServiceAuthSwitchOptionsResult };
        if (!machineId) return unavailable;
        try {
            const result = await readSessionConnectedServiceAuthOptions({ ...helper.address, machineId, accountId }, { signal: input.signal });
            const parsed = SessionConnectedServiceAuthSwitchOptionsResultSchema.safeParse(result);
            return parsed.success ? { ...helper, machineId, optionsResult: parsed.data } : unavailable;
        } catch (error) {
            if (input.signal?.aborted) throw error;
            return unavailable;
        }
    }));
    const workers = helpers.flatMap(helper => 'machineId' in helper && helper.machineId && helper.optionsResult.ok
        ? [{ ...helper, machineId: helper.machineId, options: helper.optionsResult.options }] : []);
    return { helpers, accounts: helpers.length === workers.length ? projectCommonUsageLimitAccountChoices(input.scope, workers) : [] };
}

function projectChange(target: WorkerIdentity, row: BulkSessionChangeRow): UsageLimitAccountChange {
    if (row.state === 'approval_pending') {
        return { outcome: { target, status: 'pending', code: row.code }, changed: null };
    }
    const result = row.result;
    const receipt = SessionConnectedServiceAuthSwitchReceiptSchema.safeParse(result?.ok ? result.result : result?.details);
    if (receipt.success && receipt.data.ok) {
        return { outcome: { target, status: 'done' }, changed: receipt.data.action !== 'unchanged',
            ...(receipt.data.continuationV1 ? { continuationV1: receipt.data.continuationV1 } : {}) };
    }
    if (result && !result.ok) {
        const failure = selectedTargetActionFailure(target, result);
        if (receipt.success && !receipt.data.ok) {
            if (receipt.data.errorCode === 'hot_apply_succeeded_but_recovery_failed') return { outcome: failure, changed: true };
            if (receipt.data.errorCode === 'partial_applied_pending_reconciliation'
                || receipt.data.diagnostics?.application?.status === 'partial_applied_pending_reconciliation') {
                return { outcome: { ...failure, status: 'unconfirmed' }, changed: null };
            }
        }
        return { outcome: failure, changed: failure.status === 'refused' ? false : null };
    }
    return { outcome: { target, status: 'unconfirmed', code: 'invalid_action_output' }, changed: null };
}

/** One confirmed selection. Each target retains the daemon's complete routing for that Session. */
export async function changeUsageLimitAccounts(input: Readonly<{
    account: UsageLimitAccountChoice;
    executeConfirmed: Parameters<typeof executeBulkSessionChanges>[0]['executeConfirmed'];
    context: NonNullable<Parameters<typeof executeBulkSessionChanges>[0]['context']>;
}>): Promise<readonly UsageLimitAccountChange[]> {
    const { targets, scope } = input.account;
    const rows = await executeBulkSessionChanges({
        plan: { unsupportedFields: [], skippedTargets: [], stages: targets.map(({ address, machineId, routing }) => ({
            actionId: SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1,
            input: { machineId, serverId: address.serverId, routing },
            targets: [address],
        })) },
        executeConfirmed: input.executeConfirmed,
        context: { ...input.context, serverId: scope.serverId, expectedAccountId: scope.accountId },
    });
    const bySession = new Map(rows.map(row => [row.target.sessionId, row]));
    return targets.map(({ key, title, agentId, address }) => {
        const target = { key, title, agentId, address };
        const row = bySession.get(address.sessionId);
        if (row) return projectChange(target, row);
        return { changed: null, outcome: { target, status: 'unconfirmed', code: 'invalid_action_output' } };
    });
}
