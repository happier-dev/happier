import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { manifest as documentPreviewsManifest } from '@happier-dev/plugins-document-previews/manifest';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

import { HARD_OPENABLE_CONTENT_MAX_BYTES_V1, OpenableContentStatResultV1Schema } from '@happier-dev/protocol/plugins/openableContent';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import {
    cleanupWorkspaceFileDetailsActionBoundary,
    getWorkspaceFileDetailsActionBoundary,
    installWorkspaceFileDetailsActionBoundary,
    prepareWorkspaceFileDetailsActionBoundary,
} from '@/components/workspaces/files/details/workspaceFileDetails/workspaceFileDetailsTestHelpers';

import { PluginUiRendererV2Schema } from '@happier-dev/protocol/plugins/contributions/ui/v2';
import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPluginProjectContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import { resolvePluginUiRendererTechnicalAdmission } from '@/sync/domains/plugins/ui/artifactAdoption';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { createBoundPluginSurfaceController } from './boundPluginSurfaceController';
import { readPluginProjectTarget } from './pluginSurfaceContext';

const workspaceStatFileMock = vi.hoisted(() => vi.fn());
const randomUUIDMock = vi.hoisted(() => vi.fn(() => 'a4a01e88-0000-4000-8000-000000000001'));

vi.mock('@/sync/domains/transfers/runtime/transferRuntime', async importOriginal => ({
    ...(await importOriginal()),
    callDaemonWorkspaceStatFileRpc: (...args: unknown[]) => workspaceStatFileMock(...args),
}));
installWorkspaceFileDetailsActionBoundary();
const workspaceReadFileMock = getWorkspaceFileDetailsActionBoundary().read;

vi.mock('@/platform/randomUUID', () => ({
    randomUUID: () => randomUUIDMock(),
}));

import {
    createPluginSurfaceOpenableContentHandlers,
    createWorkspaceFileOpenableContentBinding,
    readMountedOpaqueWorkspaceFileViewerLaunch,
} from './pluginSurfaceOpenableContent';

const TARGET = {
    machineId: 'machine-1',
    serverId: 'server-1',
    rootPath: '/private/repository',
};
const HELLO_HASH = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
const WORLD_HASH = '486ea46224d1bb4fb680f34f7c9ad96a8f24ec88be73ea8e5a6c65260e9cb8a7';
const BINARY_HASH = 'aa5cd9acfab25f643fb1cedb67f8770417ac9ce0b02cfe72a62fa1ec20e9f60a';

function request(method: string, payload: unknown) {
    return {
        version: 1,
        requestId: `request:${method}`,
        surface: {
            pluginId: 'acme.viewer',
            contributionId: 'markdown-viewer',
            surfaceId: 'surface:viewer',
            placement: 'sessionPane',
            platform: 'web',
            channel: 'internal',
            resourceScope: [],
            diagnostics: [],
        },
        method,
        payload,
    } as never;
}

describe('plugin surface openable content', () => {
    it('opens an installed viewer from its root ref and keeps foreign checkout details private', async () => {
        const { target: project } = createPluginProjectContextFixture({ ...TARGET, id: 'my-checkout' });
        if (!project) throw new Error('Expected the checkout to have a project surface target');
        const target = readPluginProjectTarget(project);
        const account = { serverId: TARGET.serverId, accountId: 'reader-account' };
        const rootPath = TARGET.rootPath + '/prices';
        const binding = createWorkspaceFileOpenableContentBinding({
            target: { ...TARGET, rootPath },
            filePath: 'selected.xlsx',
        });
        const fileViewerPosition = { format: 'xlsx', sheet: 'Prices', range: 'B4:B9' };
        const launch = readMountedOpaqueWorkspaceFileViewerLaunch({ target, account, binding, fileViewerPosition, pageCodeForeign: false });
        const { kind, handle } = launch;
        const mounted = createPluginSurfaceOpenableContentHandlers({ binding: {
            ...binding,
            stat: async () => ({ status: 'ready', revision: 'opened-edition', sizeBytes: 4, contentClass: 'binary', mimeType: 'application/octet-stream' }),
        } });
        await expect(mounted.statOpenableContent?.(request('statOpenableContent', { ref: { kind, handle } }), {}))
            .resolves.toMatchObject({ status: 'ready', revision: 'opened-edition' });
        expect(launch).toEqual({
            ...binding.ref,
            ref: binding.ref,
            fileViewerPosition,
            workspaceFile: { workspaceId: 'my-checkout', machineId: TARGET.machineId, path: rootPath + '/selected.xlsx' },
        });
        expect(readMountedOpaqueWorkspaceFileViewerLaunch({ target, account, binding, fileViewerPosition, pageCodeForeign: true }))
            .toEqual({ ...binding.ref, ref: binding.ref, readOnlySnapshot: true });
        // Without a checkout the page waits, or shows the file to read once the App knows that there is none.
        const alone = { account, fileViewerPosition, pageCodeForeign: false, target: { kind: 'session' as const, sessionId: 'session-1' } };
        expect(readMountedOpaqueWorkspaceFileViewerLaunch({ ...alone, binding })).toEqual(binding.ref);
        expect(readMountedOpaqueWorkspaceFileViewerLaunch({ ...alone, binding: { ...binding, withoutCheckout: true } }))
            .toEqual({ ...binding.ref, ref: binding.ref, readOnlySnapshot: true, fileViewerPosition });
    });

    it('observes the mounted file only and releases that observation', async () => {
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'selected.xlsx' });
        const publish = vi.fn();
        const release = vi.fn();
        const watch = vi.fn((listener: () => void) => { listener(); return release; });
        const retain = vi.fn();
        const handlers = createPluginSurfaceOpenableContentHandlers({ binding: { ...binding, watch } });
        const subscription = { openableContentSubscription: { publish, retain } };
        await handlers.watchOpenableContent!(request('watchOpenableContent', { ref: { ...binding.ref, handle: 'other' } }), subscription);
        expect(watch).not.toHaveBeenCalled();
        await handlers.watchOpenableContent!(request('watchOpenableContent', { ref: binding.ref }), subscription);
        expect(publish).toHaveBeenCalledOnce();
        expect(retain).toHaveBeenCalledWith(release);
    });

    beforeEach(async () => {
        TARGET.serverId = await prepareWorkspaceFileDetailsActionBoundary(TARGET.machineId);
        workspaceStatFileMock.mockReset();
        workspaceReadFileMock.mockReset();
        randomUUIDMock.mockClear();
        workspaceStatFileMock.mockResolvedValue({
            success: true,
            exists: true,
            kind: 'file',
            sizeBytes: 5,
            modifiedMs: 100,
            changedMs: 100,
            contentHash: HELLO_HASH,
        });
        workspaceReadFileMock.mockResolvedValue({ success: true, content: 'aGVsbG8=' });
    });
    afterEach(cleanupWorkspaceFileDetailsActionBoundary);

    it('admits the bundled Archive viewer for a guest and reads only the Session file', async () => {
        const renderer = PluginUiRendererV2Schema.parse(
            documentPreviewsManifest.contributes?.ui?.renderers?.find(candidate => candidate.id === 'zip'),
        );
        if (renderer.kind !== 'reactNative') throw new Error('The bundled Archive renderer is missing');

        const previous = storage.getState();
        onTestFinished(() => storage.setState(previous));
        const ownerComputer = createMachineFixture({
            id: TARGET.machineId,
            isShared: true,
            access: { role: 'use', accessState: 'ready', resourceMode: 'plain', custodian: { accountId: 'owner', displayName: 'Owner' } },
        });
        storage.setState({ machineListByServerId: { [TARGET.serverId]: [ownerComputer] } });

        const bytes = new Uint8Array([80, 75, 3, 4, 0]);
        workspaceStatFileMock.mockResolvedValue({
            success: true, exists: true, kind: 'file', sizeBytes: bytes.length,
            contentHash: bytesToHex(sha256(bytes)), modifiedMs: 100,
        });
        workspaceReadFileMock.mockResolvedValue({ success: true, content: 'UEsDBAA=' });
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'selected.zip' });
        const controller = createBoundPluginSurfaceController({
            facts: {
                pluginId: documentPreviewsManifest.id,
                contributionId: 'zip-session-file',
                surfaceId: 'surface:guest-archive',
                sessionId: 'guest-session',
                serverId: TARGET.serverId,
                placement: 'sessionPane',
                platform: 'web',
                rendererKind: 'reactNative',
                accountLifetime: captureActiveServerAccountScopeLifetime(),
                interactionEnabled: true,
                daemonInteractionEnabled: false,
                supplyMachineIds: [ownerComputer.id],
            },
            binding: { openableContent: binding },
        });
        onTestFinished(() => controller.dispose());

        expect(resolvePluginUiRendererTechnicalAdmission({
            requiredHostMethods: renderer.requiredHostMethods ?? null,
            structuralHostMethods: controller.admissionMethods,
            resolveSourceAdmission: () => 'app-bundle',
        })).toEqual({ kind: 'available', sourceAdmission: 'app-bundle' });

        const call = (method: 'statOpenableContent' | 'readOpenableContent', payload: PluginUiJsonValueV1) =>
            controller.hostApi.handleRequest({ version: 1, requestId: method, surface: controller.surfaceContext, method, payload });
        const stat = OpenableContentStatResultV1Schema.parse(await call('statOpenableContent', { ref: binding.ref }));
        expect(stat).toMatchObject({ status: 'ready', mimeType: 'application/zip' });
        if (stat.status !== 'ready') throw new Error('The selected archive stat did not provide a revision');
        const read = { ref: binding.ref, expectedRevision: stat.revision, maxBytes: bytes.length };
        await expect(call('readOpenableContent', {
            ...read, ref: { kind: 'workspaceFile', handle: 'workspaceFile_another' },
        })).resolves.toEqual({ status: 'unsupported' });
        await expect(call('readOpenableContent', read)).resolves.toMatchObject({ status: 'ready' });
        expect(workspaceStatFileMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: TARGET.machineId, rootPath: TARGET.rootPath, request: { path: 'selected.zip' },
        }));

        workspaceReadFileMock.mockResolvedValueOnce({ success: false, error: 'Machine RPC timed out', errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE });
        await expect(call('readOpenableContent', read)).resolves.toEqual({ status: 'unavailable', errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE });
    });

    it.each([
        ['docs/spec.pdf', 'binary', 'application/pdf'],
        ['media/song.mp3', 'binary', 'audio/mpeg'],
        ['media/clip.mp4', 'binary', 'video/mp4'],
        ['assets/logo.svg', 'image', 'image/svg+xml'],
        ['notes/README.md', 'text', 'text/markdown'],
        ['reports/index.html', 'text', 'text/html'],
        ['src/app.ts', 'text', 'text/plain'],
    ])('exposes canonical viewer metadata for %s', async (filePath, contentClass, mimeType) => {
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath });
        const result = await binding.stat();
        expect(result).toMatchObject({ status: 'ready', contentClass, mimeType });
        expect(OpenableContentStatResultV1Schema.safeParse(result).success).toBe(true);
    });

    it('returns a typed refusal for a mounted file whose daemon omits the oversized revision', async () => {
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'workbook.xlsx' });
        const handlers = createPluginSurfaceOpenableContentHandlers({ binding });
        const sizeBytes = HARD_OPENABLE_CONTENT_MAX_BYTES_V1 + 1;
        workspaceStatFileMock.mockResolvedValue({ success: true, exists: true, kind: 'file', sizeBytes, modifiedMs: 100 });
        const result = await handlers.statOpenableContent!(request('statOpenableContent', { ref: binding.ref }));
        expect(OpenableContentStatResultV1Schema.parse(result)).toEqual({ status: 'tooLarge', sizeBytes });
        expect(workspaceReadFileMock).not.toHaveBeenCalled();
    });

    it('uses bytes already read by the classification probe for precise binary metadata', async () => {
        const bytes = new Uint8Array([80, 75, 3, 4, 0]);
        workspaceStatFileMock.mockResolvedValue({
            success: true, exists: true, kind: 'file', sizeBytes: bytes.length,
            contentHash: bytesToHex(sha256(bytes)), modifiedMs: 100,
        });
        workspaceReadFileMock.mockResolvedValue({ success: true, content: 'UEsDBAA=' });
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'download.asset' });
        expect(await binding.stat()).toMatchObject({ status: 'ready', contentClass: 'binary', mimeType: 'application/zip' });
    });

    it.each([
        ['with a UTF-8 BOM', '\xEF\xBB\xBF'],
        ['without a UTF-8 BOM', ''],
    ])('reads a terminal recording that prints a PDF header as UTF-8 %s', async (_description, prefix) => {
        const text = '{"version":2,"width":80,"height":24}\n[0.1,"o","%PDF-1.7"]\n';
        const bytes = Uint8Array.from(prefix + text, character => character.charCodeAt(0));
        workspaceStatFileMock.mockResolvedValue({
            success: true, exists: true, kind: 'file', sizeBytes: bytes.length,
            contentHash: bytesToHex(sha256(bytes)), modifiedMs: 100,
        });
        workspaceReadFileMock.mockResolvedValue({ success: true, content: btoa(prefix + text) });
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'session.cast' });

        const stat = await binding.stat();
        if (stat.status !== 'ready') throw new Error('Expected a recording revision');
        await expect(binding.read({
            ref: binding.ref, expectedRevision: stat.revision, maxBytes: HARD_OPENABLE_CONTENT_MAX_BYTES_V1,
        })).resolves.toMatchObject({ status: 'ready', content: { kind: 'utf8', text } });
    });

    it('holds the complete opened Office edition for export until the viewer reads the replacement', async () => {
        const first = new Uint8Array([80, 75, 3, 4, 0]);
        const second = new Uint8Array([80, 75, 3, 4, 1]);
        const revisionOf = (bytes: Uint8Array) => bytesToHex(sha256(bytes));
        const serve = (bytes: Uint8Array) => {
            workspaceStatFileMock.mockResolvedValue({
                success: true, exists: true, kind: 'file', sizeBytes: bytes.length, contentHash: revisionOf(bytes), modifiedMs: 100,
            });
            workspaceReadFileMock.mockResolvedValue({ success: true, content: btoa(String.fromCharCode(...bytes)) });
        };
        serve(first);
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'selected.xlsx', retainOpenedEdition: true });
        const read = async () => {
            const stat = await binding.stat();
            if (stat.status !== 'ready') throw new Error('Expected the file revision');
            await expect(binding.read({ ref: binding.ref, expectedRevision: stat.revision, maxBytes: first.length }))
                .resolves.toMatchObject({ status: 'ready' });
        };
        await read();
        // The header drew its menu before the page asked about this edition.
        const seen: unknown[] = [];
        const stop = binding.watchOpenedEdition?.(() => { seen.push(binding.readOpenedEdition?.()?.previousPictureMayRemain); });
        const edition = { previousPictureMayRemain: true as const };
        binding.recordOpenedPictureNotice?.(revisionOf(second), edition);
        binding.recordOpenedPictureNotice?.(revisionOf(first), edition);
        expect(seen).toEqual([true]);
        stop?.();
        expect(binding.readOpenedEdition?.()).toMatchObject(edition);
        serve(second);
        await binding.stat();
        expect(binding.readOpenedEdition?.()).toMatchObject({ bytes: first, sha256: revisionOf(first) });
        expect(workspaceReadFileMock).toHaveBeenCalledTimes(1);
        await read();
        expect(binding.readOpenedEdition?.()).toMatchObject({ bytes: second, sha256: revisionOf(second) });
        expect(binding.readOpenedEdition?.()).not.toHaveProperty('pictureInspectionSettled');
        expect(binding.readOpenedEdition?.()).not.toHaveProperty('previousPictureMayRemain');
        binding.recordOpenedPictureNotice?.(revisionOf(second), {});
        expect(binding.readOpenedEdition?.()).toMatchObject({ sha256: revisionOf(second), pictureInspectionSettled: true });
        expect(binding.readOpenedEdition?.()).not.toHaveProperty('previousPictureMayRemain');
    });

    it('changes the revision for an equal-size edit that preserved the modification time', async () => {
        // The failure this pins: a tool that rewrites a file in place and restores
        // its mtime — and any filesystem whose mtime granularity is coarser than
        // the edit — produced byte-identical size and mtime for different bytes.
        // The viewer then compared revisions, saw no change, and presented stale
        // content as current. The daemon's opt-in SHA-256 names the actual
        // bytes, so restoring all filesystem timestamps cannot hide the edit.
        const before = {
            success: true,
            exists: true,
            kind: 'file',
            sizeBytes: 5,
            modifiedMs: 100,
            changedMs: 100,
            contentHash: HELLO_HASH,
        } as const;
        const afterEqualSizeEdit = { ...before, changedMs: 240, contentHash: WORLD_HASH };

        workspaceStatFileMock.mockResolvedValueOnce(before);
        const binding = createWorkspaceFileOpenableContentBinding({
            target: TARGET,
            filePath: 'notes/README.md',
        });
        const first = await binding.stat();

        workspaceStatFileMock.mockResolvedValue(afterEqualSizeEdit);
        workspaceReadFileMock.mockResolvedValue({ success: true, content: 'd29ybGQ=' });
        const second = await binding.stat();

        expect(first.status).toBe('ready');
        expect(second.status).toBe('ready');
        expect(second.status === 'ready' && first.status === 'ready'
            ? second.revision === first.revision
            : true).toBe(false);

        // And the read guard must refuse the superseded revision rather than
        // handing back the new bytes under the old identity.
        await expect(binding.read({
            ref: binding.ref,
            expectedRevision: first.status === 'ready' ? first.revision : '',
            maxBytes: 1024,
        })).resolves.toEqual({ status: 'changed' });
    });

    it('refuses a timestamp-colliding byte replacement when the content digest changes', async () => {
        const before = {
            success: true,
            exists: true,
            kind: 'file',
            sizeBytes: 5,
            modifiedMs: 100,
            changedMs: 100,
            contentHash: HELLO_HASH,
        } as const;
        const after = { ...before, contentHash: WORLD_HASH };
        workspaceStatFileMock.mockResolvedValueOnce(before).mockResolvedValue(after);

        const binding = createWorkspaceFileOpenableContentBinding({
            target: TARGET,
            filePath: 'notes/README.md',
        });
        const initial = await binding.stat();
        expect(initial).toMatchObject({ status: 'ready', revision: `workspace-file:5:${HELLO_HASH}` });
        workspaceReadFileMock.mockResolvedValue({ success: true, content: 'd29ybGQ=' });

        await expect(binding.read({
            ref: binding.ref,
            expectedRevision: initial.status === 'ready' ? initial.revision : '',
            maxBytes: 1024,
        })).resolves.toEqual({ status: 'changed' });
    });

    it('refuses bytes from an ABA read even when the before and after stats return the old revision', async () => {
        const sameRevision = {
            success: true,
            exists: true,
            kind: 'file',
            sizeBytes: 5,
            modifiedMs: 100,
            changedMs: 100,
            contentHash: HELLO_HASH,
        } as const;
        workspaceStatFileMock.mockResolvedValue(sameRevision);
        workspaceReadFileMock.mockResolvedValue({ success: true, content: 'd29ybGQ=' });
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'notes/README.md' });

        await expect(binding.read({
            ref: binding.ref,
            expectedRevision: `workspace-file:5:${HELLO_HASH}`,
            maxBytes: 1024,
        })).resolves.toEqual({ status: 'changed' });
    });

    it('opens an Office file with one stat and one read', async () => {
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'notes/letter.docx' });
        const stat = await binding.stat();
        if (stat.status !== 'ready') throw new Error('Expected an openable revision');
        const read = () => binding.read({
            ref: binding.ref,
            expectedRevision: stat.revision,
            maxBytes: HARD_OPENABLE_CONTENT_MAX_BYTES_V1,
        });
        const opened = { status: 'ready', revision: stat.revision, content: { kind: 'base64', base64: 'aGVsbG8=' } };

        await expect(read()).resolves.toEqual(opened);
        expect(workspaceReadFileMock).toHaveBeenCalledTimes(1);
        expect(workspaceStatFileMock).toHaveBeenCalledTimes(1);
    });

    it('reads an already observed Office revision with one read and no stat', async () => {
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'notes/letter.docx' });

        await expect(binding.read({
            ref: binding.ref, expectedRevision: `workspace-file:5:${HELLO_HASH}`, maxBytes: HARD_OPENABLE_CONTENT_MAX_BYTES_V1,
        })).resolves.toMatchObject({ status: 'ready' });
        expect(workspaceReadFileMock).toHaveBeenCalledTimes(1);
        expect(workspaceStatFileMock).not.toHaveBeenCalled();
    });

    it('does not memoize unknown-extension classification for probe bytes that disagree with the stat digest', async () => {
        workspaceReadFileMock.mockResolvedValue({ success: true, content: 'd29ybGQ=' });
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'notes/README.qtz' });
        const handlers = createPluginSurfaceOpenableContentHandlers({ binding });

        await expect(handlers.statOpenableContent!(request('statOpenableContent', { ref: binding.ref })))
            .resolves.toEqual({ status: 'unsupported' });
    });

    it('refuses a weak old-daemon stat instead of treating size and mtime as byte identity', async () => {
        workspaceStatFileMock.mockResolvedValue({
            success: true,
            exists: true,
            kind: 'file',
            sizeBytes: 5,
            modifiedMs: 100,
        });
        const binding = createWorkspaceFileOpenableContentBinding({
            target: TARGET,
            filePath: 'notes/README.md',
        });
        const handlers = createPluginSurfaceOpenableContentHandlers({ binding });

        await expect(handlers.statOpenableContent!(request('statOpenableContent', { ref: binding.ref })))
            .resolves.toEqual({ status: 'unsupported' });
        await expect(handlers.readOpenableContent!(request('readOpenableContent', {
            ref: binding.ref,
            expectedRevision: 'workspace-file:5:100',
            maxBytes: 5,
        }))).resolves.toEqual({ status: 'changed' });
        expect(workspaceStatFileMock).toHaveBeenCalledTimes(1);
        expect(workspaceReadFileMock).not.toHaveBeenCalled();
    });

    it('keeps the workspace path in host custody and reads only the exact opaque reference', async () => {
        const binding = createWorkspaceFileOpenableContentBinding({
            target: TARGET,
            filePath: 'notes/README.MD',
        });
        const handlers = createPluginSurfaceOpenableContentHandlers({ binding });

        expect(binding.ref).toEqual({
            kind: 'workspaceFile',
            handle: 'workspaceFile_a4a01e88-0000-4000-8000-000000000001',
        });
        expect(JSON.stringify(binding.ref)).not.toContain('README');
        expect(JSON.stringify(binding.ref)).not.toContain('/private/repository');

        await expect(handlers.statOpenableContent!(request('statOpenableContent', { ref: binding.ref }))).resolves.toEqual({
            status: 'ready',
            contentClass: 'text',
            mimeType: 'text/markdown',
            extension: '.md',
            sizeBytes: 5,
            revision: `workspace-file:5:${HELLO_HASH}`,
        });
        expect(workspaceStatFileMock).toHaveBeenCalledWith({
            machineId: TARGET.machineId,
            serverId: TARGET.serverId,
            rootPath: TARGET.rootPath,
            agentRootPath: undefined,
            request: { path: 'notes/README.MD' },
            includeContentHash: true,
        });

        // The stat above classified `.MD` from content, so count reads from here:
        // a foreign ref must still not reach a reader.
        const readsBeforeForeignRef = workspaceReadFileMock.mock.calls.length;
        await expect(handlers.readOpenableContent!(request('readOpenableContent', {
            ref: { kind: 'workspaceFile', handle: 'workspaceFile_someone-else' },
            expectedRevision: `workspace-file:5:${HELLO_HASH}`,
        }))).resolves.toEqual({ status: 'unsupported' });
        expect(workspaceReadFileMock).toHaveBeenCalledTimes(readsBeforeForeignRef);

        await expect(handlers.readOpenableContent!(request('readOpenableContent', {
            ref: binding.ref,
            expectedRevision: `workspace-file:5:${HELLO_HASH}`,
            maxBytes: 5,
        }))).resolves.toEqual({
            status: 'ready',
            content: { kind: 'utf8', text: 'hello' },
            revision: `workspace-file:5:${HELLO_HASH}`,
        });
        expect(workspaceReadFileMock).toHaveBeenCalledWith(expect.objectContaining({
            machineId: TARGET.machineId,
            // The admitted Account Action reaches the Machine through the Home's server id, derived from its URL.
            serverId: 'workspace-file-details.test',
            method: 'daemon.filesystem.readFile',
            payload: { rootPath: TARGET.rootPath, path: '/private/repository/notes/README.MD' },
        }));
    });

    it('preserves whitespace in the exact selected workspace path', async () => {
        const filePath = ' notes/README.md';
        const binding = createWorkspaceFileOpenableContentBinding({
            target: TARGET,
            filePath,
        });
        const handlers = createPluginSurfaceOpenableContentHandlers({ binding });

        await expect(handlers.statOpenableContent!(request('statOpenableContent', { ref: binding.ref }))).resolves.toMatchObject({
            status: 'ready',
            revision: `workspace-file:5:${HELLO_HASH}`,
        });
        expect(workspaceStatFileMock).toHaveBeenCalledWith(expect.objectContaining({
            request: { path: filePath },
        }));

        await expect(handlers.readOpenableContent!(request('readOpenableContent', {
            ref: binding.ref,
            expectedRevision: `workspace-file:5:${HELLO_HASH}`,
            maxBytes: 5,
        }))).resolves.toMatchObject({ status: 'ready' });
        expect(workspaceReadFileMock).toHaveBeenCalledWith(expect.objectContaining({
            payload: { rootPath: TARGET.rootPath, path: `/private/repository/${filePath}` },
        }));
    });

    it('refuses a revision already larger than the requested ceiling without reading it', async () => {
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'notes/README.md' });
        workspaceStatFileMock.mockResolvedValue({
            success: true, exists: true, kind: 'file', sizeBytes: 6, modifiedMs: 100, contentHash: HELLO_HASH,
        });

        await expect(binding.read({
            ref: binding.ref, expectedRevision: `workspace-file:6:${HELLO_HASH}`, maxBytes: 5,
        })).resolves.toEqual({ status: 'tooLarge', sizeBytes: 6 });
        expect(workspaceReadFileMock).not.toHaveBeenCalled();
        expect(workspaceStatFileMock).not.toHaveBeenCalled();
    });

    it.each([
        ['equal-size replacement', 'd29ybGQ='],
        ['growth within the ceiling', 'aGVsbG8h'],
        ['shrinkage', 'aGVsbA=='],
    ])('refuses %s that happens during the read', async (_change, content) => {
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'notes/letter.docx' });
        const initial = await binding.stat();
        if (initial.status !== 'ready') throw new Error('Expected an openable revision');
        workspaceReadFileMock.mockResolvedValueOnce({ success: true, content });

        await expect(binding.read({
            ref: binding.ref, expectedRevision: initial.revision, maxBytes: 6,
        })).resolves.toEqual({ status: 'changed' });
        expect(workspaceStatFileMock).toHaveBeenCalledTimes(1);
    });

    it.each([
        'workspace-file:5:no-digest',
        `workspace-file:5:${HELLO_HASH}\n`,
    ])('refuses a noncanonical revision without asking the computer', async (expectedRevision) => {
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'notes/letter.docx' });

        await expect(binding.read({
            ref: binding.ref, expectedRevision, maxBytes: 5,
        })).resolves.toEqual({ status: 'changed' });
        expect(workspaceStatFileMock).not.toHaveBeenCalled();
        expect(workspaceReadFileMock).not.toHaveBeenCalled();
    });

    it('keeps growth past the byte ceiling unavailable when the bounded read refuses it', async () => {
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'notes/letter.docx' });
        const initial = await binding.stat();
        if (initial.status !== 'ready') throw new Error('Expected an openable revision');
        workspaceReadFileMock.mockResolvedValueOnce({ success: true, content: 'aGVsbG8h' });

        await expect(binding.read({
            ref: binding.ref, expectedRevision: initial.revision, maxBytes: 5,
        })).resolves.toEqual({ status: 'unavailable' });
        expect(workspaceStatFileMock).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['deleted', { success: false, error: 'File does not exist', errorCode: 'ENOENT' },
            { status: 'unavailable', errorCode: 'ENOENT' }],
        ['replaced by a directory', { success: false, error: 'Path is a directory' },
            { status: 'unavailable', errorCode: 'action_failed' }],
        ['unreachable', { success: false, error: 'Machine RPC timed out', errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE },
            { status: 'unavailable', errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE }],
    ])('keeps the typed answer for a file that is %s', async (_change, reply, expected) => {
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'notes/letter.docx' });
        const initial = await binding.stat();
        if (initial.status !== 'ready') throw new Error('Expected an openable revision');
        workspaceReadFileMock.mockResolvedValueOnce(reply);

        await expect(binding.read({
            ref: binding.ref, expectedRevision: initial.revision, maxBytes: 5,
        })).resolves.toEqual(expected);
        expect(workspaceStatFileMock).toHaveBeenCalledTimes(1);
    });

    it('settles an in-flight read when the computer has not responded and the caller cancels', async () => {
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'notes/letter.docx' });
        const controller = new AbortController();
        workspaceReadFileMock.mockImplementationOnce(() => {
            controller.abort();
            return new Promise(() => {});
        });

        await expect(binding.read({
            ref: binding.ref, expectedRevision: `workspace-file:5:${HELLO_HASH}`, maxBytes: 5,
        }, { signal: controller.signal })).resolves.toEqual({ status: 'cancelled' });
        expect(workspaceReadFileMock).toHaveBeenCalledTimes(1);
        expect(workspaceStatFileMock).not.toHaveBeenCalled();
    });

    it('keeps filesystem failures typed unavailable', async () => {
        const binding = createWorkspaceFileOpenableContentBinding({
            target: TARGET,
            filePath: 'notes/README.md',
        });
        const handlers = createPluginSurfaceOpenableContentHandlers({ binding });
        workspaceStatFileMock.mockResolvedValueOnce({
            success: false,
            error: 'workspace stat unavailable',
        });

        await expect(handlers.statOpenableContent!(request('statOpenableContent', { ref: binding.ref })))
            .resolves.toEqual({ status: 'unavailable' });
    });

    it('settles a cancelled stat without waiting for a stale workspace response', async () => {
        const binding = createWorkspaceFileOpenableContentBinding({
            target: TARGET,
            filePath: 'notes/README.md',
        });
        const handlers = createPluginSurfaceOpenableContentHandlers({ binding });
        workspaceStatFileMock.mockImplementationOnce(() => new Promise(() => {}));
        const controller = new AbortController();

        const pending = handlers.statOpenableContent!(request('statOpenableContent', { ref: binding.ref }), {
            signal: controller.signal,
        });
        controller.abort();

        await expect(pending).resolves.toEqual({ status: 'cancelled' });
    });

    it('forwards an openable stat cancellation into the guarded workspace RPC', async () => {
        const binding = createWorkspaceFileOpenableContentBinding({
            target: TARGET,
            filePath: 'notes/README.md',
        });
        const handlers = createPluginSurfaceOpenableContentHandlers({ binding });
        const controller = new AbortController();

        await expect(handlers.statOpenableContent!(request('statOpenableContent', { ref: binding.ref }), {
            signal: controller.signal,
        })).resolves.toMatchObject({ status: 'ready' });

        expect(workspaceStatFileMock).toHaveBeenCalledWith(expect.objectContaining({
            signal: controller.signal,
        }));
    });

    it('classifies an unknown-extension file from its content, not its filename', async () => {
        // [0x00, 0x01, 0x02, 0xff, 0xfe] -> not decodable as UTF-8.
        workspaceStatFileMock.mockResolvedValue({
            success: true,
            exists: true,
            kind: 'file',
            sizeBytes: 5,
            modifiedMs: 100,
            changedMs: 100,
            contentHash: BINARY_HASH,
        });
        workspaceReadFileMock.mockResolvedValue({ success: true, content: 'AAEC//4=' });
        const binding = createWorkspaceFileOpenableContentBinding({
            target: TARGET,
            filePath: 'artifacts/model.qtz',
        });
        const handlers = createPluginSurfaceOpenableContentHandlers({ binding });

        await expect(handlers.statOpenableContent!(request('statOpenableContent', { ref: binding.ref }))).resolves.toEqual({
            status: 'ready',
            contentClass: 'binary',
            mimeType: 'application/octet-stream',
            extension: '.qtz',
            sizeBytes: 5,
            revision: `workspace-file:5:${BINARY_HASH}`,
        });

        await expect(handlers.readOpenableContent!(request('readOpenableContent', {
            ref: binding.ref,
            expectedRevision: `workspace-file:5:${BINARY_HASH}`,
            maxBytes: 5,
        }))).resolves.toEqual({
            status: 'ready',
            content: { kind: 'base64', base64: 'AAEC//4=' },
            revision: `workspace-file:5:${BINARY_HASH}`,
        });
    });

    it('keeps an unknown-extension UTF-8 file text and probes each revision once', async () => {
        const binding = createWorkspaceFileOpenableContentBinding({
            target: TARGET,
            filePath: 'artifacts/notes.qtz',
        });
        const handlers = createPluginSurfaceOpenableContentHandlers({ binding });

        const ready = {
            status: 'ready',
            contentClass: 'text',
            mimeType: 'text/plain',
            extension: '.qtz',
            sizeBytes: 5,
            revision: `workspace-file:5:${HELLO_HASH}`,
        };
        await expect(handlers.statOpenableContent!(request('statOpenableContent', { ref: binding.ref }))).resolves.toEqual(ready);
        await expect(handlers.statOpenableContent!(request('statOpenableContent', { ref: binding.ref }))).resolves.toEqual(ready);
        expect(workspaceReadFileMock).toHaveBeenCalledTimes(1);

        // A new host revision is not described by the previous revision's bytes.
        workspaceStatFileMock.mockResolvedValue({
            success: true,
            exists: true,
            kind: 'file',
            sizeBytes: 5,
            modifiedMs: 101,
            changedMs: 101,
            contentHash: BINARY_HASH,
        });
        workspaceReadFileMock.mockResolvedValue({ success: true, content: 'AAEC//4=' });
        await expect(handlers.statOpenableContent!(request('statOpenableContent', { ref: binding.ref }))).resolves.toMatchObject({
            contentClass: 'binary',
            revision: `workspace-file:5:${BINARY_HASH}`,
        });
        expect(workspaceReadFileMock).toHaveBeenCalledTimes(2);
    });

    it('keeps filename-decided classes ready at the hard maximum and refuses every larger file before reading bytes', async () => {
        const atCap = {
            success: true,
            exists: true,
            kind: 'file',
            sizeBytes: HARD_OPENABLE_CONTENT_MAX_BYTES_V1,
            modifiedMs: 100,
            changedMs: 100,
            contentHash: HELLO_HASH,
        };
        workspaceStatFileMock.mockResolvedValue(atCap);
        const stat = (filePath: string) => {
            const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath });
            return createPluginSurfaceOpenableContentHandlers({ binding })
                .statOpenableContent!(request('statOpenableContent', { ref: binding.ref }));
        };

        await expect(stat('notes/preview.png')).resolves.toMatchObject({
            status: 'ready', contentClass: 'image', mimeType: 'image/png', sizeBytes: atCap.sizeBytes,
        });
        await expect(stat('notes/bundle.zip')).resolves.toMatchObject({
            status: 'ready', contentClass: 'binary', revision: `workspace-file:${atCap.sizeBytes}:${HELLO_HASH}`,
        });

        const sizeBytes = HARD_OPENABLE_CONTENT_MAX_BYTES_V1 + 1;
        workspaceStatFileMock.mockResolvedValue({ ...atCap, sizeBytes });
        for (const filePath of ['notes/bundle.zip', 'artifacts/large.qtz', 'notes/large.md']) {
            await expect(stat(filePath)).resolves.toEqual({ status: 'tooLarge', sizeBytes });
        }
        expect(workspaceReadFileMock).not.toHaveBeenCalled();
    });

    it('does not disclose a completed stat after its selected mount retires', async () => {
        const binding = createWorkspaceFileOpenableContentBinding({
            target: TARGET,
            filePath: 'notes/README.md',
        });
        let current = true;
        let resolveStat: ((value: unknown) => void) | undefined;
        workspaceStatFileMock.mockImplementationOnce(() => new Promise((resolve) => {
            resolveStat = resolve;
        }));
        const handlers = createPluginSurfaceOpenableContentHandlers({
            binding,
            isCurrent: () => current,
        });

        const pending = handlers.statOpenableContent!(request('statOpenableContent', { ref: binding.ref }));
        current = false;
        resolveStat?.({
            success: true,
            exists: true,
            kind: 'file',
            sizeBytes: 5,
            modifiedMs: 100,
            changedMs: 100,
            contentHash: HELLO_HASH,
        });

        await expect(pending).resolves.toEqual({
            code: 'stale_surface',
            diagnostics: ['plugin_surface_retired'],
        });
    });

    it.each([
        ['RPC_METHOD_NOT_AVAILABLE', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE, 'unavailable'],
        ['EACCES', 'EACCES', 'permission'],
    ] as const)('maps a refused inline workspace write from the real Action path (%s)', async (_label, errorCode, expected) => {
        workspaceReadFileMock.mockImplementation(async (call: { method: string }) => {
            if (call.method === 'daemon.filesystem.writeFile') {
                return { success: false, error: 'write failed', errorCode };
            }
            return { success: true, content: 'aGVsbG8=' };
        });
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'notes/README.md' });
        const handlers = createPluginSurfaceOpenableContentHandlers({ binding });
        const result = await handlers.saveOpenableContent!(request('saveOpenableContent', {
            ref: binding.ref, as: 'replace', base64: 'd29ybGQ=', expectedRevision: `workspace-file:5:${HELLO_HASH}`,
        }));
        expect(result).toEqual(expected === 'unavailable'
            ? { status: 'unavailable' }
            : { status: 'refused', errorCode: 'permission_denied' });
    });

    it.each([
        ['unchanged', { success: true, exists: true, kind: 'file', sizeBytes: 5, modifiedMs: 100, changedMs: 100, contentHash: HELLO_HASH },
            { status: 'unconfirmed', current: 'original', canApplyAgain: false }],
        ['new bytes on disk', { success: true, exists: true, kind: 'file', sizeBytes: 5, modifiedMs: 101, changedMs: 101, contentHash: WORLD_HASH },
            { status: 'saved', revision: `workspace-file:5:${WORLD_HASH}` }],
        ['computer still away', { success: false, error: 'computer away', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE },
            { status: 'unconfirmed', current: 'unknown', canApplyAgain: false }],
    ] as const)('reconciles an issued RPC_OUTCOME_UNKNOWN write when the post-write stat is %s', async (_label, statResult, expected) => {
        workspaceReadFileMock.mockImplementation(async (call: { method: string }) => {
            if (call.method === 'daemon.filesystem.writeFile') {
                return { success: false, error: 'ack lost', errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN };
            }
            return { success: true, content: 'aGVsbG8=' };
        });
        workspaceStatFileMock.mockResolvedValue(statResult);
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'notes/README.md' });
        const handlers = createPluginSurfaceOpenableContentHandlers({ binding });
        await expect(handlers.saveOpenableContent!(request('saveOpenableContent', {
            ref: binding.ref, as: 'replace', base64: 'd29ybGQ=', expectedRevision: `workspace-file:5:${HELLO_HASH}`,
        }))).resolves.toEqual(expected);
    });

    it.each([
        ['bytes on disk', WORLD_HASH, { status: 'saved', revision: `workspace-file:5:${WORLD_HASH}` }],
        ['old bytes on disk', HELLO_HASH, { status: 'unconfirmed', current: 'original', canApplyAgain: false }],
        ['computer away', null, { status: 'unconfirmed', current: 'unknown', canApplyAgain: false }],
    ] as const)('looks at the file after a write timed out (%s)', async (_label, contentHash, expected) => {
        workspaceReadFileMock.mockImplementation(async (call: { method: string }) => {
            if (call.method === 'daemon.filesystem.writeFile') {
                return { success: false, error: 'operation has timed out', errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE };
            }
            return { success: true, content: 'aGVsbG8=' };
        });
        workspaceStatFileMock.mockResolvedValue(contentHash
            ? { success: true, exists: true, kind: 'file', sizeBytes: 5, modifiedMs: 101, changedMs: 101, contentHash }
            : { success: false, error: 'computer away', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
        const binding = createWorkspaceFileOpenableContentBinding({ target: TARGET, filePath: 'notes/README.md' });
        const handlers = createPluginSurfaceOpenableContentHandlers({ binding });
        await expect(handlers.saveOpenableContent!(request('saveOpenableContent', {
            ref: binding.ref, as: 'replace', base64: 'd29ybGQ=', expectedRevision: `workspace-file:5:${HELLO_HASH}`,
        }))).resolves.toEqual(expected);
    });
});
