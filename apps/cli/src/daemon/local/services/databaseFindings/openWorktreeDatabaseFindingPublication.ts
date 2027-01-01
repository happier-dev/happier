import { databaseFindingEventSourceInstanceId } from '@happier-dev/database-protocol';
import type { PluginServiceLaunchEnvironmentInputV1 } from '@happier-dev/plugin-sdk';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ServiceDatabaseFindingStartV1 } from '@happier-dev/protocol/automations/serviceDatabaseFindingEvidenceV1';

import type { ApiMachineClient } from '@/api/apiMachine';
import { bindServiceDatabaseFindingEvidence } from './serviceDatabaseFindingEvidence';

export type ReplaceFindingContext = (start: ServiceDatabaseFindingStartV1) => boolean;

type PublicationStart = Readonly<{
    workspace: Pick<PluginServiceLaunchEnvironmentInputV1['workspace'], 'serverId' | 'machineId'>;
    authorization: Readonly<{
        token: ExternalActionExecutionAuthorizationV1['token'];
        binding: Pick<ExternalActionExecutionAuthorizationV1['binding'], 'accountId' | 'accountEncryptionMode' | 'requestId'>;
    }>;
    sealedFindingStart: ServiceDatabaseFindingStartV1 | undefined;
    onFindingContext?: (replace: ReplaceFindingContext) => void;
}>;

export function createWorktreeDatabaseFindingPublisher(
    openFindingPublication: ApiMachineClient['openServiceDatabaseFindingPublication'],
) {
    return ({ workspace, authorization, sealedFindingStart, onFindingContext }: PublicationStart):
        NonNullable<PluginServiceLaunchEnvironmentInputV1['openWorktreeDatabaseFindingPublication']> =>
        async (member, signal) => {
            const report = await openFindingPublication({ kind: 'open', member,
                authorizationToken: authorization.token, requestId: authorization.binding.requestId }, signal);
            if (!report) return;
            if (authorization.binding.accountEncryptionMode === 'plain' && !sealedFindingStart) {
                return async finding => { await report(finding); };
            }
            const sourceScope = { serverId: workspace.serverId, machineId: workspace.machineId };
            const sourceInstanceId = databaseFindingEventSourceInstanceId({ v: 1, sourceScope,
                subject: projectAutomationDatabaseFindingSubjectV1(sourceScope.serverId, member) });
            const seal = bindServiceDatabaseFindingEvidence({
                accountId: authorization.binding.accountId, sourceInstanceId, sourceScope, ...(sealedFindingStart ? { start: sealedFindingStart } : {}), signal: report.signal,
            });
            if (!seal) return;
            onFindingContext?.(seal.replace);
            return async (finding, normalizedShape) => {
                const sealed = await seal(finding, normalizedShape);
                if (sealed) await report(sealed);
            };
        };
}
