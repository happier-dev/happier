import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { AutomationMissedIssueEvidenceV1Schema } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import type { AutomationStoredContentEnvelopeV1 } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { openAccountScopedBlobCiphertextWithHistory } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectAccountEncryptionIdentity } from '@happier-dev/sync-client';
import {
    TRIAGE_SOURCES_READ_CONFIGURED_ACTION_LOCAL_ID_V1,
    TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1,
    TriageReadConfiguredSourceInstancesResultV1Schema,
    type TriageEntryRefV1,
} from '@happier-dev/triage-protocol/v1';

import { readAutomationMissedIssueEvidenceEnvelope } from '@/sync/api/automations/apiAutomationRuns';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveAccountScopedStorageContext, type AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { captureLazyActionAccountContext, withActionAccountRequestSignal } from '@/sync/ops/actions/actionAccountContext';

export type MissedIssueHistorySelection = Readonly<{
    entryRef: TriageEntryRefV1;
    sourceInstanceId: string;
    title: string;
    label: string;
}>;

type TriageActionHost = Parameters<typeof import('@happier-dev/plugins-triage/entries').readTriageExactEntryObservation>[0];

/** The returned selection can be handed to the ordinary Triage issue detail and Fix flow. */
export async function openAutomationMissedIssueForHistory(
    envelope: AutomationStoredContentEnvelopeV1 | null,
    opening: AccountScopedStorageContext,
    host: TriageActionHost,
    signal: AbortSignal,
): Promise<MissedIssueHistorySelection | null> {
    if (envelope === null || signal.aborted) return null;
    try {
        const value = envelope.t === 'plain' && opening.mode === 'plain' ? envelope.v
            : envelope.t === 'encrypted' && opening.mode === 'e2ee' ? (await openAccountScopedBlobCiphertextWithHistory({
                kind: AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1,
                ciphertext: envelope.c, material: opening.material,
                readPredecessorHistory: opening.readPredecessorHistory,
            }))?.value : undefined;
        const evidence = AutomationMissedIssueEvidenceV1Schema.safeParse(value);
        if (!evidence.success || signal.aborted) return null;
        // The webhook's binding belongs to the event. Triage admits each of the reader's connections.
        const { entryRef } = evidence.data;
        const configured = TriageReadConfiguredSourceInstancesResultV1Schema.parse(await host.executeAction(
            TRIAGE_SOURCES_READ_CONFIGURED_ACTION_LOCAL_ID_V1, { v: 1, source: entryRef.source }, { signal },
        ));
        if (configured.kind !== 'read') return null;

        const { readTriageExactEntryObservation } = await import('@happier-dev/plugins-triage/entries');
        for (const connection of configured.instances) {
            if (signal.aborted) return null;
            if (connection.lifecycle !== 'active') continue;
            const { sourceInstanceId } = connection.configured.instance;
            const observation = await readTriageExactEntryObservation(host, entryRef, { sourceInstanceId }, { signal });
            if (observation === null) continue;
            const { snapshot, locator } = observation.outcome;
            return signal.aborted ? null : {
                entryRef, sourceInstanceId, title: snapshot.title,
                label: snapshot.designation ?? locator.displayPath ?? entryRef.entryId,
            };
        }
        return null;
    } catch {
        return null;
    }
}

/** Open one selected disposition for the current Account and its bound Triage Action host. */
export async function readAutomationMissedIssueForHistory(params: Readonly<{
    scope: ServerAccountScope;
    automationId: string;
    dispositionId: string;
    signal: AbortSignal;
}>): Promise<MissedIssueHistorySelection | null> {
    try {
        const account = await captureLazyActionAccountContext(params.scope.serverId, params.signal, undefined, params.scope);
        try {
            return await withActionAccountRequestSignal(account, params.signal, async (ownedSignal) => {
                const signal = ownedSignal ?? params.signal;
                const envelope = await readAutomationMissedIssueEvidenceEnvelope({
                    ...params, signal, credentials: account.credentials, requestContext: account,
                });
                if (envelope === null) return null;
                const opening = await resolveAccountScopedStorageContext(account.credentials, {
                    usage: 'identity', serverId: account.serverId, serverUrl: account.endpointUrl, signal,
                    readIdentity: async () => projectAccountEncryptionIdentity(await account.readBorrowedAccountEncryptionCurrentness(signal)),
                });
                const execute = createFrontDoorActionExecute();
                const selection = await openAutomationMissedIssueForHistory(envelope, opening, {
                    executeAction: async (localId, input) => {
                        const result = await execute(ACTION_INVOKE_ACTION_ID_V1, {
                            action: { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId }, input,
                        }, {
                            surface: 'ui', serverId: account.serverId, expectedAccountId: account.accountId, signal,
                        });
                        requireActionSuccess(result);
                        return result.result;
                    },
                }, signal);
                account.assertCurrent();
                return selection;
            });
        } finally {
            account.dispose();
        }
    } catch {
        return null;
    }
}
