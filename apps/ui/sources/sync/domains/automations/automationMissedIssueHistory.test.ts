import { describe, expect, it, vi } from 'vitest';
import { AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';

import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { TriageSourceConnectedAccountBindingV1Schema, type TriageGetInputV1 } from '@happier-dev/triage-protocol/v1';
import { readTriageExactEntryObservation } from '@happier-dev/plugins-triage';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../../../../../../packages/plugins/triage/src/corpus/collections/ids';
import { toCorpusStoredValue } from '../../../../../../packages/plugins/triage/src/corpus/collections/rowCodec';
import { createTestkitCorpusCollections } from '../../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support';
import { registeredTriageActionHandler } from '../../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support';

import { openAutomationMissedIssueForHistory } from './automationMissedIssueHistory';

const issue = {
    entryRef: {
        source: { pluginId: 'example.issues', localId: 'issues' },
        kindId: 'issue', collisionScope: 'project', entryId: '42',
    },
    sourceInstanceId: 'automation-webhook-binding',
};
const viewerInstanceId = '128eab01-e318-4fdb-99fc-d916b112f324';
const otherViewerInstanceId = '269e6314-49b0-4863-9c41-02f46fa545f7';
const signal = new AbortController().signal;
const plain = {
    mode: 'plain' as const, material: null,
    writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
};

describe('selected missed issue in History', () => {
    it('reopens predecessor evidence with a replacement key and the reader’s own exact connection', async () => {
        const original = new Uint8Array(32).fill(17);
        const replacement = new Uint8Array(32).fill(35);
        const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 4 });
        const envelope = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
            kind: AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1,
            payload: issue, writePolicy,
            material: { type: 'contentRoot', contentRoot: original },
            randomBytes: (length) => new Uint8Array(length).fill(19),
        }) };
        const rightAccount = {
            mode: 'e2ee' as const, writePolicy,
            material: { type: 'contentRoot' as const, contentRoot: replacement },
            readPredecessorHistory: async () => ({
                legacyContentKey: new Uint8Array(32).fill(83),
                predecessorContentRoots: [original.slice()],
            }),
        };
        const reader = async ({ entryRef, sourceInstanceId }: { entryRef: typeof issue.entryRef; sourceInstanceId: string }) =>
            sourceInstanceId === viewerInstanceId && entryRef.entryId === issue.entryRef.entryId;
        await expect(openAutomationMissedIssueForHistory(envelope, rightAccount, viewerInstanceId, reader, signal))
            .resolves.toEqual({ entryRef: issue.entryRef, sourceInstanceId: viewerInstanceId });
        await expect(openAutomationMissedIssueForHistory(envelope, rightAccount, otherViewerInstanceId, reader, signal))
            .resolves.toBeNull();
        const unrelatedReader = vi.fn(async () => true);
        await expect(openAutomationMissedIssueForHistory(envelope, {
            ...rightAccount, material: { type: 'contentRoot', contentRoot: new Uint8Array(32).fill(52) },
            readPredecessorHistory: async () => ({ legacyContentKey: new Uint8Array(32).fill(83), predecessorContentRoots: [] }),
        }, otherViewerInstanceId, unrelatedReader, signal)).resolves.toBeNull();
        expect(unrelatedReader).not.toHaveBeenCalled();
        await expect(openAutomationMissedIssueForHistory(envelope, rightAccount, viewerInstanceId, reader, signal))
            .resolves.toEqual({ entryRef: issue.entryRef, sourceInstanceId: viewerInstanceId });
    });

    it('uses the reader’s own credentials through the registered Triage Action on each open', async () => {
        const fixture = createTriageSourceV1Fixture();
        const { entryRef } = fixture.detailInput.observation;
        const { source } = entryRef;
        const { collections, control } = createTestkitCorpusCollections();
        const binding = TriageSourceConnectedAccountBindingV1Schema.parse(fixture.configuredInstance.binding);
        for (const [sourceInstanceId, accountId, tag] of [
            [viewerInstanceId, 'can-read', 'a'],
            [otherViewerInstanceId, 'cannot-read', 'b'],
        ] as const) {
            const configured = fixture.configuredInstance;
            control.sourceInstances.seed(toCorpusStoredValue({
                instanceTag: `${tag}${'0'.repeat(42)}`,
                sourceQualifiedId: `${source.pluginId}/${source.localId}`,
                lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
                configuredAtMs: 1,
                configured: {
                    ...configured, instance: { ...configured.instance, sourceInstanceId },
                    binding: { ...binding, account: { ...binding.account, accountId } },
                },
            }));
        }
        // Account Collection transport, contribution delivery and the provider are the boundaries.
        const observedAccounts: string[] = [];
        const context = { surface: 'ui', signal, services: {
            storage: { account: { collection: () => collections.sourceInstances } },
            targetedContributions: { observeForSelf: () => ({
                readCurrent: async () => ({ contributions: [{
                    contributor: { pluginId: source.pluginId, contributionId: source.localId },
                    descriptor: fixture.descriptor, operations: { get: {} },
                }] }),
                dispose() {},
            }) },
            actions: { executeAdmittedTargetedOperation: async (_handle: unknown, input: TriageGetInputV1) => {
                const { accountId } = TriageSourceConnectedAccountBindingV1Schema.parse(input.instance.binding).account;
                observedAccounts.push(accountId);
                return accountId === 'can-read'
                    ? fixture.getResult
                    : { kind: 'absent', localRef: input.localRef };
            } },
        } } as unknown as PluginInvocationContext;
        const envelope = { t: 'plain' as const, v: {
            entryRef, sourceInstanceId: 'original-automation-webhook-binding',
        } };
        const open = (sourceInstanceId: string) => openAutomationMissedIssueForHistory(
            envelope, plain, sourceInstanceId, async (selection, signal) =>
                (await readTriageExactEntryObservation({
                    executeAction: (action, input) => registeredTriageActionHandler(action)(input, context),
                }, selection.entryRef, { sourceInstanceId: selection.sourceInstanceId }, { signal })) !== null,
            signal,
        );

        await expect(open(viewerInstanceId)).resolves.toEqual({ entryRef, sourceInstanceId: viewerInstanceId });
        await expect(open(otherViewerInstanceId)).resolves.toBeNull();
        await expect(open(viewerInstanceId)).resolves.toEqual({ entryRef, sourceInstanceId: viewerInstanceId });
        expect(observedAccounts).toEqual(['can-read', 'cannot-read', 'can-read']);
    });

    it('preserves the reason when a plain address is refused or a historical row has no address', async () => {
        const refused = async () => false;
        await expect(openAutomationMissedIssueForHistory({ t: 'plain', v: issue }, plain,
            viewerInstanceId, refused, signal)).resolves.toBeNull();
        const reader = vi.fn(async () => true);
        await expect(openAutomationMissedIssueForHistory(null, plain, viewerInstanceId, reader, signal)).resolves.toBeNull();
        expect(reader).not.toHaveBeenCalled();
    });
});
