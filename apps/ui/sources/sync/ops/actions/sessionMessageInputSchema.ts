import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { createActionExecuteFailureError, isActionExecuteFailure, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readCompleteActionSpecV1 } from '@happier-dev/protocol/actions/actionInputJsonSchemaValidation';
import { log } from '@/log';
import {
    serverAccountScopeKeySuffix,
    type ServerAccountScopeLifetime,
} from '@/sync/domains/scope/serverAccountScope';
import { readHomeAccountDepartures } from '@/sync/runtime/orchestration/homeAccountChange';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { getMachineContributionRegistryProjectionAuthorityRevision } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import type { LazyActionAccountContext } from './actionAccountContext';
import { createUiAccountAction } from './accountActionDeps';

type OccurrenceSchema = {
    occurrence: string;
    inputSchema?: object;
    pending?: ReturnType<typeof createScopedResolutionSingleFlight<object>>;
};
const schemasByAccount = new Map<string, { departures: number; sessions: Map<string, OccurrenceSchema> }>();
const registeredRetirements = new WeakSet<ServerAccountScopeLifetime>();

/** Reuse the native host schema for sends on the same Session occurrence and surface. */
export async function readSessionMessageInputSchema(params: Readonly<{
    account: LazyActionAccountContext;
    sessionId: string;
    hostOccurrence: readonly [number | null, number | null, string | null];
    machineId: string;
    context: ActionExecutorContext;
    signal?: AbortSignal;
}>): Promise<object> {
    const { account, sessionId, hostOccurrence, machineId, context, signal } = params;
    account.assertCurrent();
    const accountKey = serverAccountScopeKeySuffix(account.accountLifetime.scope);
    const departures = readHomeAccountDepartures(account.serverId);
    let held = schemasByAccount.get(accountKey);
    if (!held || held.departures !== departures) {
        held = { departures, sessions: new Map() };
        schemasByAccount.set(accountKey, held);
    }
    if (!registeredRetirements.has(account.accountLifetime)) {
        registeredRetirements.add(account.accountLifetime);
        account.accountLifetime.onRetire(() => {
            const current = schemasByAccount.get(accountKey);
            if (current && current.departures === departures) {
                schemasByAccount.delete(accountKey);
            }
        });
    }
    const occurrence = JSON.stringify([machineId, ...hostOccurrence,
        getMachineContributionRegistryProjectionAuthorityRevision({ serverId: account.serverId, machineId })]);
    // Voice knows Send in a form of its own, but the App delivers its message in the ordinary one.
    const surface = context.surface === 'voice' ? 'ui' : context.surface;
    const schemaKey = JSON.stringify([sessionId, surface]);
    let entry = held.sessions.get(schemaKey);
    if (!entry || entry.occurrence !== occurrence) {
        entry = { occurrence };
        held.sessions.set(schemaKey, entry);
    }
    if (entry.inputSchema) return entry.inputSchema;
    const selected = entry;
    const pending = (selected.pending ??= createScopedResolutionSingleFlight<object>());
    return pending.run('session.message.send', async physicalSignal => {
        const execute = createUiAccountAction({ account });
        const advertised = await readCompleteActionSpecV1({ actionId: 'session.message.send', includeOutputSchema: false, signal: physicalSignal,
            read: async input => {
                const result = await execute({ actionId: 'action.spec.get', input,
                    context: { ...context, surface, signal: physicalSignal },
                    signal: physicalSignal });
                if (isActionExecuteFailure(result)) throw createActionExecuteFailureError(result);
                return result;
            } }).catch(error => {
            if (!physicalSignal.aborted) {
                log.log(`[session-input-schema] ${JSON.stringify(projectActionFailureCauseV1(error, 'session.message.input_schema'))}`);
            }
            throw error;
        });
        account.assertCurrent();
        selected.inputSchema = advertised.inputSchema;
        selected.pending = undefined;
        return advertised.inputSchema;
    }, { signal });
}
