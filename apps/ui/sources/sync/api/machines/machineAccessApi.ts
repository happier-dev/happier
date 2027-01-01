import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { bindMachineAccessActionHttpRequestV1, classifyHomeDomainHttpMutationFailureV1, machineAccessHttpAnswerReaderV1, readHomeDomainActionErrorV1 } from '@happier-dev/protocol/actions';
import { MACHINE_OWNER_SHARE_WRITE_INCOMPLETE, MachineTargetV1Schema, MachineAccessRefusalV1Reader, MachineAccessRefusalV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { ServerScopedTransportUnavailableError } from '@/sync/runtime/homeCarrier';
import { MachineAccessHttpActionIdSchema } from '@happier-dev/protocol/actions/specs/machine/access';
import { readMachineOwnerShareChangeV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';

export class MachineAccessApiError extends Error {
    constructor(readonly code: string, readonly status?: number) {
        super(code);
        this.name = 'MachineAccessApiError';
    }
}

/** Captured Home/Account transport. Public grant Actions carry permissions, never key material. */
export async function executeMachineAccessHttpAction(params: Readonly<{
    scope: ServerAccountScope; actionId: ActionId; input: unknown;
    isCurrent?: () => boolean; signal?: AbortSignal;
}>): Promise<unknown> {
    const family = MachineAccessHttpActionIdSchema.safeParse(params.actionId);
    if (!family.success) throw new MachineAccessApiError('unsupported_action');
    const actionId = family.data;
    const spec = getActionSpec(actionId);
    const isRead = spec.sideEffectClass === 'read';
    const input = spec.inputSchema.parse(params.input);
    // serverId is routing authority, not a field forwarded to the permission endpoint.
    const target = MachineTargetV1Schema.parse({
        serverId: (input as Readonly<{ serverId: string }>).serverId,
        machineId: (input as Readonly<{ machineId: string }>).machineId,
    });
    if (!areServerProfileIdentifiersEquivalent(target.serverId, params.scope.serverId)) throw new MachineAccessApiError('machine_access_stale_scope');
    // A Home that is not answering (yet) fails before any request is issued, never as an unknown failure. A read
    // carries the code of a failed request; a change keeps the transport's own, which proves it was not sent.
    const transportFailure = (error: unknown) => error instanceof ServerScopedTransportUnavailableError
        ? new MachineAccessApiError(isRead ? 'machine_access_request_failed' : error.code) : error;
    // Home saves a change before the owner's record follows. Leaving the page must not stop it in between.
    const isChange = !isRead && actionId !== 'machines.access.prepareKeys';
    if (isChange && params.signal?.aborted) throw new MachineAccessApiError('cancelled');
    return runWithServerAccountScopeRequestGuard({
        scope: params.scope, isCurrent: params.isCurrent, signal: isChange ? undefined : params.signal,
        staleError: () => new MachineAccessApiError('machine_access_stale_scope'),
    }, async ({ check, signal, isCurrent }) => {
        check();
        const prepare = async (automatic = false) => {
            const owner = await import('./machineDataKeyEnvelopesApi');
            check();
            return owner.prepareMachineDataKeyEnvelopesDetachedForScope({ scope: params.scope,
                machineId: target.machineId, isCurrent, signal,
                ...(automatic ? { settleOnEmptyFirstPage: true } : {}) }, { startAfterInFlight: automatic });
        };
        if (actionId === 'machines.access.prepareKeys') return prepare(false);
        const bound = bindMachineAccessActionHttpRequestV1(actionId, input);
        const value = await runWithServerRequestAuthorityForServerAccountScope({
            scope: params.scope,
            activeRequest: async () => { throw new MachineAccessApiError('machine_access_stale_scope'); },
        }, async authority => {
            check();
            let issued = false;
            let response: Response;
            let payload: unknown;
            try {
                response = await authority.request(bound.path, { method: bound.method, signal,
                    ...(bound.body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(bound.body) }),
                }, { onIssued: () => { issued = true; } });
                check();
                payload = await response.json().catch(() => null);
                check();
            } catch (error) {
                if (!isRead) {
                    const failure = classifyHomeDomainHttpMutationFailureV1({ error, issued, aborted: signal.aborted });
                    if (failure !== 'not_dispatched') throw new MachineAccessApiError(failure);
                }
                if (signal.aborted) throw new MachineAccessApiError('cancelled');
                if (error instanceof MachineAccessApiError) throw error;
                if (isRead) throw new MachineAccessApiError('machine_access_request_failed');
                throw error;
            }
            if (!response.ok) {
                if (response.status === 403) {
                    const refusal = readHomeDomainActionErrorV1(payload);
                    if (refusal?.code === 'present_user_required') throw new MachineAccessApiError(refusal.code, response.status);
                }
                const refusalReader = actionId === 'machines.presence.read' ? MachineAccessRefusalV1Schema : MachineAccessRefusalV1Reader;
                const refusal = refusalReader.safeParse(payload);
                throw new MachineAccessApiError(refusal.success ? refusal.data.code
                    : response.status === 403 ? 'access_denied' : response.status === 404 ? 'machine_unavailable' : 'machine_access_request_failed', response.status);
            }
            const reader = machineAccessHttpAnswerReaderV1(actionId);
            if (!reader) throw new MachineAccessApiError('unsupported_action');
            const parsed = reader.safeParse(payload);
            if (!parsed.success) throw new MachineAccessApiError(isRead
                ? 'machine_access_invalid_response' : 'outcome_unknown');
            const change = readMachineOwnerShareChangeV1(actionId, input, parsed.data);
            if (change) {
                const { publishMachineOwnerShareChange } = await import('./machineOwnerShareStatementApi');
                const status = await publishMachineOwnerShareChange({ authority, machineId: target.machineId, change, signal, isCurrent })
                    .catch(() => 'unavailable');
                if (status !== 'not_required' && status !== 'applied' && status !== 'unchanged' && status !== 'satisfied') {
                    throw new MachineAccessApiError(MACHINE_OWNER_SHARE_WRITE_INCOMPLETE);
                }
            }
            return parsed.data;
        });
        // Permission is already committed. A pending physical continuation must not turn a
        // successful grant into a retryable permission failure, nor fabricate readiness.
        if (actionId === 'machines.access.grant.set' && value && typeof value === 'object'
            && 'kind' in value && value.kind === 'saved' && 'canPrepareKeys' in value && value.canPrepareKeys === true) {
            // An in-flight census may have read the audience before the signed share was published.
            await prepare(true).catch(() => undefined);
        }
        return value;
    }).catch((error: unknown) => { throw transportFailure(error); });
}
