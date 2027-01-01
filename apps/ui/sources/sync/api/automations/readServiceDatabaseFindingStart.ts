import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { DATABASE_FINDING_EVENT_REF, DATABASE_FINDING_SOURCE_CONTRACT_VERSION, DatabaseFindingEventSourceV1Schema,
    databaseFindingEventSourceInstanceId, deriveServiceDatabaseFindingReportKeyV1, type ServiceDatabaseFindingStartV1 } from '@happier-dev/protocol/automations/serviceDatabaseFindingEvidenceV1';
import type { AutomationTriggerListItem } from '@happier-dev/protocol/automations/automationTriggerProjectionV1';
import { AccountScopedContentRootRequiredError } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { DatabaseWorktreeTargetV1 } from '@happier-dev/protocol/databases/databaseTargetIdentityV1';
import { createAutomationDefinitionFromDetail } from '@/sync/domains/automations/automationDefinitionProjection';
import { createPluginEventAutomationPrivateDetailReader } from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { resolveAccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { listAutomationDefinitionDetails, listAutomationDefinitions } from './apiAutomations';

export function serviceDatabaseFindingSourceIds(target: DatabaseWorktreeTargetV1, machineId: string) {
    const sourceScope = { serverId: target.workspace.serverId, machineId };
    const subject = projectAutomationDatabaseFindingSubjectV1(sourceScope.serverId, target);
    return {
        exact: databaseFindingEventSourceInstanceId({ v: 1, subject, sourceScope }),
        wildcard: databaseFindingEventSourceInstanceId({ v: 1, sourceScope }),
    };
}

function isEnabledDatabaseFindingTrigger(trigger: AutomationTriggerListItem):
    trigger is Extract<AutomationTriggerListItem, { kind: 'pluginEvent' }> {
    return trigger.enabled && trigger.kind === 'pluginEvent'
        && trigger.eventRef.pluginId === DATABASE_FINDING_EVENT_REF.pluginId
        && trigger.eventRef.localId === DATABASE_FINDING_EVENT_REF.localId;
}

export async function readServiceDatabaseFindingStart(
    account: LazyActionAccountContext,
    targets: readonly DatabaseWorktreeTargetV1[],
    signal?: AbortSignal,
): Promise<ServiceDatabaseFindingStartV1 | undefined> {
    if (!targets.length) return undefined;
    const read = await resolveAccountScopedStorageContext(account.credentials, {
        request: account.request, serverId: account.serverId, serverUrl: account.endpointUrl, usage: 'fresh-authority', signal,
    });
    if (read.mode === 'plain') return undefined;
    const { contentRoot } = read.material;
    if (!contentRoot) throw new AccountScopedContentRootRequiredError();
    const reader = createPluginEventAutomationPrivateDetailReader(read);
    const triggers = new Map<string, ServiceDatabaseFindingStartV1['triggers'][number]>();
    try {
        const allowedSourceIds = new Set<string>();
        for (const target of targets) {
            const { machineId } = target.workspace;
            if (typeof machineId !== 'string') continue;
            const { exact, wildcard } = serviceDatabaseFindingSourceIds(target, machineId);
            allowedSourceIds.add(exact);
            allowedSourceIds.add(wildcard);
        }

        // The Account's own list includes editor triggers without a public subject.
        const requestContext = { ...account, invocationSignal: signal };
        let cursor: string | null | undefined;
        while (allowedSourceIds.size > 0 && cursor !== null) {
            account.assertCurrent();
            signal?.throwIfAborted();
            const page = await listAutomationDefinitions(account.credentials, cursor ? { cursor } : {}, requestContext);
            cursor = page.nextCursor;
            const selectedByAutomation = new Map<string, Set<string>>();
            for (const row of page.automations) {
                if (!row.enabled) continue;
                const selected = row.triggers.filter(isEnabledDatabaseFindingTrigger).map(trigger => trigger.id);
                if (selected.length) selectedByAutomation.set(row.id, new Set(selected));
            }
            if (!selectedByAutomation.size) continue;
            account.assertCurrent();
            signal?.throwIfAborted();
            const details = await listAutomationDefinitionDetails(account.credentials,
                { automationIds: [...selectedByAutomation.keys()] }, requestContext);
            for (const row of details.automations) {
                const selectedTriggerIds = selectedByAutomation.get(row.id);
                if (!row.enabled || !selectedTriggerIds) continue;
                const definition = createAutomationDefinitionFromDetail(row);
                for (const trigger of row.triggers) {
                    if (!selectedTriggerIds.has(trigger.id) || !isEnabledDatabaseFindingTrigger(trigger)
                        || trigger.sourceContractVersion !== DATABASE_FINDING_SOURCE_CONTRACT_VERSION
                        || trigger.observation.kind !== 'checkpointedPull') continue;
                    const detail = await reader.read(definition, trigger.id);
                    if (!detail) continue;
                    const { storedDefinition } = detail;
                    const source = DatabaseFindingEventSourceV1Schema.safeParse(storedDefinition.sourceConfig);
                    const { sourceInstanceId } = storedDefinition;
                    if (!source.success || !allowedSourceIds.has(sourceInstanceId)
                        || databaseFindingEventSourceInstanceId(source.data) !== sourceInstanceId) continue;
                    const key = deriveServiceDatabaseFindingReportKeyV1(contentRoot, {
                        triggerId: trigger.id, triggerRevision: trigger.revision, sourceInstanceId,
                    });
                    try {
                        triggers.set(trigger.id, {
                            binding: { v: 1, automationId: row.id, triggerId: trigger.id, triggerRevision: trigger.revision,
                                triggerKind: 'pluginEvent', eventRef: trigger.eventRef,
                                sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(trigger.sourceSelectorId) },
                            sourceInstanceId, reportKey: encodeBase64(key, 'base64url'),
                            filter: storedDefinition.filter, maximumObservationAgeMs: storedDefinition.maximumObservationAgeMs,
                        });
                    } finally {
                        key.fill(0);
                    }
                }
            }
        }
        account.assertCurrent();
        signal?.throwIfAborted();
        const publicKey = encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot));
        account.assertCurrent();
        signal?.throwIfAborted();
        return { publicKey, triggers: [...triggers.values()] };
    } finally {
        reader.dispose();
    }
}
