import { describe, expect, it } from 'vitest';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

import { createHostedWebArtifactBinary } from './hostedWebArtifactBinary';

describe('hosted Artifact staged package custody', () => {
    it('never accepts a package for an Artifact the frame has not opened', async () => {
        const binary = createHostedWebArtifactBinary({
            pluginId: 'example.design',
            accountLifetime: {
                scope: { serverId: 'test-home', accountId: 'viewer' },
                isCurrent: () => true,
                onRetire: () => ({ dispose() {} }),
            },
        });
        const mount = binary.mount();
        await expect(mount.handle({
            kind: 'data',
            operation: 'artifact.blob.stage',
            arguments: [{
                artifactId: 'other-account-artifact',
                expectedRevision: { bodyVersion: 1, headerVersion: 1 },
                uploadHandle: '82b84c66-28d0-41bd-b5ac-e64ccfb7d2bb',
                mime: 'application/octet-stream',
                base64: 'AQID',
            }],
        })).rejects.toMatchObject({ code: 'artifact_blob_stage_unavailable' });
        mount.dispose();
    });

    it('releases a staged package when the operation is aborted', async () => {
        const accountLifetime = {
            scope: { serverId: 'home', accountId: 'account' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        };
        const binary = createHostedWebArtifactBinary({
            pluginId: 'example.design',
            accountLifetime,
        });
        const caller = {
            surface: 'plugin' as const, serverId: accountLifetime.scope.serverId, expectedAccountId: accountLifetime.scope.accountId,
            actionCaller: { kind: 'plugin' as const, pluginId: 'example.design', occurrenceId: 'installed', contributionLocalId: 'editor' },
        };
        const mount = binary.mount();
        const artifact = { id: 'draft', isDecrypted: true, headerVersion: 1, bodyVersion: 2, access: 'owner' } as DecryptedArtifact;
        const destination = { artifactId: artifact.id, expectedRevision: { headerVersion: 1, bodyVersion: 2 } };
        binary.captureFor(caller, artifact.id)?.(artifact);
        const uploadHandle = '82b84c66-28d0-41bd-b5ac-e64ccfb7d2bb';
        const controller = new AbortController();
        await expect(mount.handle({
            kind: 'data',
            operation: 'artifact.blob.stage',
            arguments: [{ ...destination, uploadHandle, mime: 'application/octet-stream', base64: 'AQID' }],
        }, controller.signal)).resolves.toBe(uploadHandle);
        controller.abort();
        expect(() => binary.consume(uploadHandle, destination, caller)).toThrow(expect.objectContaining({ code: 'artifact_blob_stage_unavailable' }));
        mount.dispose();
    });
});
