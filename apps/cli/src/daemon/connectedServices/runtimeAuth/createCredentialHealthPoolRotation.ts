import { listQualifiedConnectedAccountGroupsV4 } from '@/api/client/qualifiedConnectedAccountApi';
import type { ConnectedServiceRuntimeRegistry } from '../runtimeRegistry/registry';
import type { ConsumeCommittedAuthGroupGeneration } from '../quotas/ConnectedServiceQuotasCoordinator';
import { applyHealthSwitchGeneration } from '../accountGroups/generation/applyHealthSwitchGeneration';
import { rotateReauthPools, type ConnectedAccountReauthEvent } from '../accountGroups/switching/reauthPools';
import { logger } from '@/ui/logger';
import { sanitizeConnectedServiceDiagnosticError } from './sanitizeConnectedServiceDiagnosticString';
import { createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator } from './createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator';

type CoordinatorInput = Parameters<typeof createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator>[0];

/** Account-bound composition shared by the daemon and requester refresh runtimes. */
export function createCredentialHealthPoolRotation(input: Pick<CoordinatorInput,
    'token' | 'accountScope' | 'isCurrent' | 'leases' | 'nowMs' | 'prepareCandidateForSwitch' | 'api'> & Readonly<{
    runtimeRegistry: ConnectedServiceRuntimeRegistry;
    consumeCommittedGeneration?: ConsumeCommittedAuthGroupGeneration;
    listGroups?: typeof listQualifiedConnectedAccountGroupsV4;
}>): (event: ConnectedAccountReauthEvent) => Promise<void> {
    const assertCurrent = async () => {
        if (input.isCurrent && !await input.isCurrent()) throw new Error('connected_account_runtime_not_current');
    };
    const coordinator = createDaemonQualifiedConnectedAccountAuthGroupSwitchCoordinator({
        ...input,
        // The committed choice is what the caller needs. A live Session may take the new account only
        // after its turn, and that turn may itself wait for whoever asked for this move.
        applyGeneration: async generation => {
            void applyHealthSwitchGeneration(generation, {
                runtimeRegistry: input.runtimeRegistry,
                consume: async request => {
                    if (!input.consumeCommittedGeneration) throw new Error('connected_service_generation_consumer_unavailable');
                    return await input.consumeCommittedGeneration(request);
                },
            }).then(result => { if (!result.ok) throw new Error(result.errorCode); }).catch(error => {
                logger.warn('[DAEMON RUN] Live Sessions did not take the new Pool account', { service: generation.serviceId,
                    error: sanitizeConnectedServiceDiagnosticError(error, { redactedValues: generation.activeProfileId ? [generation.activeProfileId] : [] }) });
            });
            return { ok: true };
        },
    });
    return async event => {
        await assertCurrent();
        await rotateReauthPools(event, {
            listGroups: async service => {
                const result = await (input.listGroups ?? listQualifiedConnectedAccountGroupsV4)({ token: input.token, service });
                await assertCurrent();
                return result.groups;
            },
            switchAfterCredentialHealth: async event => {
                await assertCurrent();
                try {
                    await coordinator.switchAfterCredentialHealth({ serviceId: event.account.service,
                        groupId: event.groupId, profileId: event.account.accountId, credentialRevision: event.credentialRevision });
                } catch (error) {
                    logger.warn('[DAEMON RUN] Pool rotation after credential health failed', {
                        service: event.account.service, groupId: event.groupId,
                        error: sanitizeConnectedServiceDiagnosticError(error, { redactedValues: [event.account.accountId] }),
                    });
                }
            },
        });
    };
}
