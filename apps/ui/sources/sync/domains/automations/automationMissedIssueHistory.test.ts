import { describe, expect, it, vi } from 'vitest';
import { AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1 } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';

import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { TriageSourceConnectedAccountBindingV1Schema, type TriageGetInputV1 } from '@happier-dev/triage-protocol/v1';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../../../../../../packages/plugins/triage/src/corpus/collections/ids';
import { toCorpusStoredValue } from '../../../../../../packages/plugins/triage/src/corpus/collections/rowCodec';
import { createTestkitCorpusCollections } from '../../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support';
import { registeredTriageActionHandler } from '../../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support';

import { openAutomationMissedIssueForHistory } from './automationMissedIssueHistory';

const viewerInstanceId = '128eab01-e318-4fdb-99fc-d916b112f324';
const otherViewerInstanceId = '269e6314-49b0-4863-9c41-02f46fa545f7';
const signal = new AbortController().signal;
const plain = {
    mode: 'plain' as const, material: null,
    writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
};

type TriageActionHost = Parameters<typeof openAutomationMissedIssueForHistory>[2];

function createIssueReader() {
    const fixture = createTriageSourceV1Fixture();
    const { entryRef } = fixture.detailInput.observation;
    const { source } = entryRef;
    const { collections, control } = createTestkitCorpusCollections();
    const binding = TriageSourceConnectedAccountBindingV1Schema.parse(fixture.configuredInstance.binding);
    for (const [sourceInstanceId, accountId, tag] of [
        [otherViewerInstanceId, 'cannot-read', 'a'],
        [viewerInstanceId, 'can-read', 'b'],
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
    const provider = { canRead: true };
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
            return provider.canRead && accountId === 'can-read'
                ? fixture.getResult
                : { kind: 'absent', localRef: input.localRef };
        } },
    } } as unknown as PluginInvocationContext;
    const host: TriageActionHost = {
        executeAction: async (action, input, options) => registeredTriageActionHandler(action)(input, {
            ...context, signal: options?.signal ?? signal,
        }),
    };
    return { entryRef, host, observedAccounts, provider };
}

describe('selected missed issue in History', () => {
    it('reopens predecessor evidence with a replacement key and the reader’s own exact connection', async () => {
        const { entryRef, host, observedAccounts } = createIssueReader();
        const original = new Uint8Array(32).fill(17);
        const replacement = new Uint8Array(32).fill(35);
        const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 4 });
        const envelope = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
            kind: AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1,
            payload: { entryRef, sourceInstanceId: 'original-automation-webhook-binding' }, writePolicy,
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
        const expected = {
            entryRef, sourceInstanceId: viewerInstanceId,
            title: 'Replace the duplicated normalizer', label: 'example/repository #17',
        };
        await expect(openAutomationMissedIssueForHistory(envelope, rightAccount, host, signal)).resolves.toEqual(expected);
        expect(observedAccounts.splice(0)).toEqual(['cannot-read', 'can-read']);
        const executeAction = vi.fn(host.executeAction);
        await expect(openAutomationMissedIssueForHistory(envelope, {
            ...rightAccount, material: { type: 'contentRoot', contentRoot: new Uint8Array(32).fill(52) },
            readPredecessorHistory: async () => ({ legacyContentKey: new Uint8Array(32).fill(83), predecessorContentRoots: [] }),
        }, { executeAction }, signal)).resolves.toBeNull();
        expect(executeAction).not.toHaveBeenCalled();
        await expect(openAutomationMissedIssueForHistory(envelope, rightAccount, host, signal)).resolves.toEqual(expected);
    });

    it('tries the viewer’s connections in order and returns the readable issue’s title and label', async () => {
        const { entryRef, host, observedAccounts, provider } = createIssueReader();
        const envelope = { t: 'plain' as const, v: {
            entryRef, sourceInstanceId: 'original-automation-webhook-binding',
        } };
        const open = () => openAutomationMissedIssueForHistory(envelope, plain, host, signal);
        const expected = {
            entryRef, sourceInstanceId: viewerInstanceId,
            title: 'Replace the duplicated normalizer', label: 'example/repository #17',
        };
        await expect(open()).resolves.toEqual(expected);
        expect(observedAccounts.splice(0)).toEqual(['cannot-read', 'can-read']);

        provider.canRead = false;
        await expect(open()).resolves.toBeNull();
        expect(observedAccounts.splice(0)).toEqual(['cannot-read', 'can-read']);

        provider.canRead = true;
        await expect(open()).resolves.toEqual(expected);
        expect(observedAccounts).toEqual(['cannot-read', 'can-read']);
    });

    it('preserves the reason without calling Triage when a historical row has no address', async () => {
        const executeAction = vi.fn(async () => null);
        await expect(openAutomationMissedIssueForHistory(null, plain, { executeAction }, signal)).resolves.toBeNull();
        expect(executeAction).not.toHaveBeenCalled();
    });
});
