import type { ExternalSessionsAgentId, ExternalSessionsSource } from '@happier-dev/protocol';
import { resolveExternalSessionIndexedTagLookup } from '@/api/session/external/linking/ensureExternalSessionLink';
import { resolveExternalSessionTagLookupCandidates } from '@/api/session/external/linking/externalSessionTagLookupCandidates';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { PluginContributionIdentityV1, QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import {
    prepareRequesterOperationMaterial,
    reportRequesterMaterialCleanupFailure,
} from '@/daemon/connectedServices/purposeBindings/requesterOperationMaterial';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import type { ConnectedAccountPurposeOperationSelection } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';

export type ExternalSessionCloudReadScope = NonNullable<ReturnType<typeof openExternalSessionCloudReadScope>>;

/** The signed Action's requester Account travels with this finite external-session operation. */
export function openExternalSessionCloudReadScope(input: Readonly<{
    authorization: ExternalActionExecutionAuthorizationV1 | undefined;
    signal: AbortSignal;
}>) {
    const requester = readRequesterAccountActionContext(input.authorization);
    if (!requester) return null;
    const { target } = requester.authorization.binding;
    let material: Awaited<ReturnType<typeof prepareRequesterOperationMaterial>> | undefined;
    let selection: ConnectedAccountPurposeOperationSelection | undefined;
    return {
        credentials: requester.credentials,
        serverHttpBaseUrl: requester.serverHttpBaseUrl,
        accountEncryptionCurrentness: requester.accountEncryptionCurrentness,
        linkedSessionId: target.kind === 'session' ? target.sessionId : undefined,
        signal: input.signal,
        async select(inputSelection: Readonly<{
            consumer: PluginContributionIdentityV1;
            purpose: string;
            account: QualifiedConnectedAccountRef;
        }>) {
            try {
                material = await prepareRequesterOperationMaterial({
                    requesterAccount: requester, reloadController: pluginReloadController, signal: input.signal,
                });
                selection = await material.prepareConnectedAccountOperationSelection({
                    purpose: { consumer: inputSelection.consumer, purpose: inputSelection.purpose },
                    serviceRefs: [inputSelection.account.service], account: inputSelection.account,
                    operationId: requester.authorization.binding.requestId, signal: input.signal,
                });
                return selection.owner;
            } catch (error) {
                throw externalSessionCloudSelectionFailure(error);
            }
        },
        async dispose() {
            try { selection?.dispose(); } catch { reportRequesterMaterialCleanupFailure(); }
            // The material owner emits its private diagnostic before throwing a cleanup failure.
            await material?.dispose().catch(() => undefined);
        },
    };
}

/** Preserve the typed Connected Account refusal across the ordinary Action failure envelope. */
export function externalSessionCloudSelectionFailure(error: unknown): Error {
    const failureCause = projectActionFailureCauseV1(error, 'external_sessions.connected_account_selection');
    const errorCode = failureCause.errorCode ?? 'credential_unavailable';
    return createActionExecuteFailureError({
        ok: false, errorCode, error: errorCode, failureCause, effectAttempted: false,
    });
}

/** Cloud transcript reads consume the requester's exact persisted Link. */
export async function requireRequesterLinkedExternalSession(
    scope: ExternalSessionCloudReadScope,
    identity: Readonly<{ machineId: string; agentId: ExternalSessionsAgentId; remoteSessionId: string }>,
    resolved: Readonly<{
        source: ExternalSessionsSource;
        sourceKeyOwner: Readonly<{
            sourceKey: string;
            resolveSourceKey(source: ExternalSessionsSource): string | null;
            resolvePersistedSourceKeys(source: ExternalSessionsSource): readonly [string, ...string[]] | null;
        }>;
    }>,
): Promise<void> {
    const { source, sourceKeyOwner } = resolved;
    const tagCandidates = resolveExternalSessionTagLookupCandidates({ ...identity, source, releasedPersistedSource: source,
        sourceKey: sourceKeyOwner.sourceKey, releasedSourceKeys: sourceKeyOwner.resolvePersistedSourceKeys(source) ?? [sourceKeyOwner.sourceKey],
    });
    const lookup = await resolveExternalSessionIndexedTagLookup({ ...identity, source, tagCandidates,
        credentials: scope.credentials, accountEncryptionMode: scope.accountEncryptionCurrentness.mode,
        admittedCurrentness: scope.accountEncryptionCurrentness,
        resolveSourceKey: sourceKeyOwner.resolveSourceKey, signal: scope.signal,
    });
    if (lookup.state === 'available' && lookup.existing?.kind === 'external_link'
        && (scope.linkedSessionId === undefined || lookup.existing.sessionId === scope.linkedSessionId)) return;
    const code = lookup.state === 'available' ? 'candidate_not_found' : lookup.state === 'unavailable' ? 'source_unreachable' : 'source_invalid';
    throw externalSessionCloudSelectionFailure(new PluginError({ code }));
}
