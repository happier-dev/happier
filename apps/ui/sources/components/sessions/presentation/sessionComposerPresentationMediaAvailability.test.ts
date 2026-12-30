import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { expect, it, vi } from 'vitest';

import { createWorkspaceFileDownloadHarness } from '@/dev/testkit/harness/workspaceFileDownloadHarness';

import { createComposerPresentationHostHandlers, createComposerPresentationTransactionApplier } from './sessionComposerPresentationTargets';

const documentPicker = vi.hoisted(() => ({ getDocumentAsync: vi.fn(async () => ({ canceled: true, assets: null })) }));
vi.mock('expo-document-picker', () => documentPicker);

it.each([true, false])('uses one Composer media capability answer (%s) before opening the picker', async available => {
    let capabilityRequests = 0;
    const harness = await createWorkspaceFileDownloadHarness({
        composerMediaAvailable: () => ++capabilityRequests === 1 && available,
    });
    const pluginId = 'acme.fixture';
    const occurrenceId = 'generation-1';
    const handlers = createComposerPresentationHostHandlers({
        owner: { identity: { pluginId, localId: 'composer-tools' }, occurrenceId, surfaceInstanceKey: 'mounted-1' },
        executionTarget: harness.scope,
        transactionApplier: createComposerPresentationTransactionApplier({
            composerAttachmentsById: {
                'acme.fixture/issue': {
                    id: 'acme.fixture/issue', pluginId, identity: { pluginId, localId: 'issue' }, occurrenceId,
                    definition: { id: 'issue', title: 'Issue', icon: 'file', cardinality: 'many', valueSchema: { type: 'object' } },
                    valueValidator: () => true,
                },
            },
        }),
    });
    try {
        const result = await handlers.pickComposerMedia!({
            version: 1, method: 'pickComposerMedia', requestId: 'pick-media',
            surface: { pluginId, contributionId: 'composer-tools', surfaceId: 'composer-tools:mounted',
                placement: 'composerSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] },
            payload: { ref: { kind: 'session', sessionId: 'session-1' }, request: { attachmentLocalId: 'issue', kinds: ['image'] } },
        });
        expect(harness.rpcRequests.filter(({ method }) => method === RPC_METHODS.DAEMON_TRANSFER_COMPOSER_MEDIA_CAPABILITY_GET_V1))
            .toHaveLength(1);
        if (available) {
            expect(documentPicker.getDocumentAsync).toHaveBeenCalledOnce();
        } else {
            expect(documentPicker.getDocumentAsync).not.toHaveBeenCalled();
            expect(result).toEqual({ code: 'unavailable', diagnostics: ['composer_media_capability_unavailable'] });
        }
    } finally {
        documentPicker.getDocumentAsync.mockClear();
        handlers.dispose();
        await harness.reset();
    }
});
