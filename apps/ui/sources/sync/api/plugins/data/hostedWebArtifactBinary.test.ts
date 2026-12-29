import { describe, expect, it, vi } from 'vitest';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
import { PluginHostedWebArtifactBinaryOperationV1Schema } from '@happier-dev/protocol/plugins/data/hostedWebAccountDataBridgeV1';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

import { DESIGN_HOME_ID, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { PluginUiSurfaceBindingV1Schema } from '@happier-dev/protocol/plugins/ui';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';

import { createHostedWebArtifactBinary, isNativeDesignHomeCoverSurface } from './hostedWebArtifactBinary';

describe('hosted Artifact staged package custody', () => {
    it('passes a new document package once to create without opening an existing revision', async () => {
        const accountLifetime = {
            scope: { serverId: 'home', accountId: 'account' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        };
        const binary = createHostedWebArtifactBinary({ pluginId: 'example.design', accountLifetime });
        const caller = {
            surface: 'plugin' as const, serverId: 'home', expectedAccountId: 'account',
            actionCaller: { kind: 'plugin' as const, pluginId: 'example.design', occurrenceId: 'installed', contributionLocalId: 'editor' },
        };
        const mount = binary.mount();
        const destination = { artifactId: 'new-document' };
        const uploadHandle = '82b84c66-28d0-41bd-b5ac-e64ccfb7d2bb';
        try {
            const stage = PluginHostedWebArtifactBinaryOperationV1Schema.parse({
                kind: 'data', operation: 'artifact.blob.stage',
                arguments: [{ ...destination, uploadHandle, mime: 'application/octet-stream', base64: 'AQID' }],
            });
            await expect(mount.handle(stage)).resolves.toBe(uploadHandle);
            expect(() => binary.consume(uploadHandle, { ...destination, expectedRevision: { bodyVersion: 1, headerVersion: 1 } }, caller))
                .toThrow(expect.objectContaining({ code: 'artifact_blob_stage_unavailable' }));
            expect(binary.consume(uploadHandle, destination, caller)).toMatchObject({
                bytes: Uint8Array.of(1, 2, 3), mime: 'application/octet-stream',
            });
            expect(() => binary.consume(uploadHandle, destination, caller))
                .toThrow(expect.objectContaining({ code: 'artifact_blob_stage_unavailable' }));
        } finally {
            mount.dispose();
        }
    });

    it('releases the previous guest demand as soon as the guest selects another Artifact', async () => {
        const accountLifetime = {
            scope: { serverId: 'home', accountId: 'account' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        };
        const binary = createHostedWebArtifactBinary({ pluginId: 'example.design', accountLifetime });
        const caller = {
            surface: 'plugin' as const, serverId: accountLifetime.scope.serverId, expectedAccountId: accountLifetime.scope.accountId,
            actionCaller: { kind: 'plugin' as const, pluginId: 'example.design', occurrenceId: 'installed', contributionLocalId: 'editor' },
        };
        const mount = binary.mount();
        const revision = { headerVersion: 1, bodyVersion: 2 };
        const artifact = { id: 'previous', isDecrypted: true, ...revision, access: 'owner' } as DecryptedArtifact;
        const capture = binary.captureFor(caller, { artifactId: artifact.id });
        const read = { kind: 'data', operation: 'artifact.blob.read', arguments: [{ artifactId: artifact.id, revision }] } as const;
        capture?.(artifact, async () => Uint8Array.of(1, 2, 3));
        binary.captureFor(caller, { artifactId: 'next' });
        capture?.(artifact, async () => Uint8Array.of(4, 5, 6));
        await expect(mount.handle({ ...read, arguments: [...read.arguments] }))
            .rejects.toMatchObject({ code: 'artifact_blob_stage_unavailable' });
        await expect(mount.handle({
            kind: 'data', operation: 'artifact.blob.stage',
            arguments: [{ artifactId: artifact.id, expectedRevision: revision, mime: 'application/octet-stream',
                uploadHandle: '82b84c66-28d0-41bd-b5ac-e64ccfb7d2bb', base64: 'AQID' }],
        })).rejects.toMatchObject({ code: 'artifact_blob_stage_unavailable' });
        mount.dispose();
    });

    it('keeps the packaged Work read while the same Design Home opens a System', async () => {
        const accountId = 'cover-reader';
        const page = await restoreServerAccountForTest({
            serverUrl: 'https://mixed-design-covers.test', accountId, retainFailedColdRestore: true,
        });
        const scope = { serverId: page.home.id, accountId };
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            schemaVersion: 2, id: DESIGN_PLUGIN_ID, version: '1.0.0', displayName: 'Design',
            engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 },
            contributes: { ui: {
                renderers: [{ id: 'home-renderer', kind: 'reactNative', artifact: 'home-native', requiredHostMethods: ['context'] }],
                views: [{ id: DESIGN_HOME_ID, container: 'appPage', title: 'Design', target: { kind: 'app' },
                    placement: { kind: 'rail' }, renderer: 'home-renderer' }],
            } },
        });
        const placement = Object.values(projectPluginPortableUiDeclarationsV1(manifest))
            .find(entry => entry.contributionKind === 'surfacePlacement');
        if (!placement) throw new Error('Expected the projected Design Home placement');
        const coverReads = isNativeDesignHomeCoverSurface(PluginUiSurfaceBindingV1Schema.parse(placement.binding));
        const binary = createHostedWebArtifactBinary({
            pluginId: DESIGN_PLUGIN_ID, retireMissingCover: coverReads, projectReadsOnly: !coverReads,
            accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        });
        const caller = {
            surface: 'plugin' as const, serverId: scope.serverId, expectedAccountId: scope.accountId,
            actionCaller: { kind: 'plugin' as const, pluginId: DESIGN_PLUGIN_ID, occurrenceId: 'installed', contributionLocalId: DESIGN_HOME_ID },
        };
        const mount = binary.mount();
        const revision = { headerVersion: 1, bodyVersion: 2 };
        const work = { id: 'packaged-work', isDecrypted: true, ...revision, access: 'owner' } as DecryptedArtifact;
        const system = { id: 'system', isDecrypted: true, ...revision, access: 'owner' } as DecryptedArtifact;
        // A visible Work has received its Artifact reply but has yet to pull its package.
        const captureWork = binary.captureFor(caller, { artifactId: work.id });
        const captureSystem = binary.captureFor(caller, { artifactId: system.id });
        captureSystem?.(system);
        captureWork?.(work, async () => Uint8Array.of(1, 2, 3));
        try {
            await expect(binary.mountedReader().read({ artifactId: work.id, revision })).resolves.toEqual(Uint8Array.of(1, 2, 3));
        } finally {
            mount.dispose();
            await page.dispose();
        }
    });

    it('does not replace a native Project System read with a Work card cover read', async () => {
        const accountLifetime = {
            scope: { serverId: 'home', accountId: 'account' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        };
        const options = { pluginId: 'example.design', accountLifetime, projectReadsOnly: true };
        const binary = createHostedWebArtifactBinary(options);
        const caller = {
            surface: 'plugin' as const, serverId: accountLifetime.scope.serverId, expectedAccountId: accountLifetime.scope.accountId,
            actionCaller: { kind: 'plugin' as const, pluginId: 'example.design', occurrenceId: 'installed', contributionLocalId: 'project' },
        };
        const mount = binary.mount();
        try {
            const system = 'project-system';
            const capture = binary.captureFor(caller, { artifactId: system, projectSourceId: 'project-source' });
            const coverCapture = binary.captureFor(caller, { artifactId: 'work-cover' });
            expect(capture).toBeTypeOf('function');
            expect(coverCapture).toBeUndefined();
        } finally {
            mount.dispose();
        }
    });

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
        binary.captureFor(caller, { artifactId: artifact.id })?.(artifact);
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
