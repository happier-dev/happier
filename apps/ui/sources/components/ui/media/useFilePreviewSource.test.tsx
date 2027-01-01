import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ScmFileAtRevisionRequest } from '@happier-dev/protocol/scm';
import { gitFileAtRevision } from '../../../../../../packages/plugins/scm-git/src/operations/fileAtRevision';
import { runWithRealGitScmRuntime } from '../../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { Platform } from 'react-native';
import type { ComposerContentHandleV1 } from '@happier-dev/protocol/runtime/input/composerContentV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { FilesystemDownloadOutput } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';

import { createDeferred, renderHook, renderScreen } from '@/dev/testkit';
import { createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { createSessionFileNativeTransferBoundary } from '@/components/sessions/files/sessionFileNativeTransferTestkit';
import { createSessionFilesViewFixture, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { transferMachine } from '@/components/sessions/files/sessionFileTransferTestkit';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useFilePreviewSource, type FilePreviewSource } from './useFilePreviewSource';
import { buildWorkspacePreviewIdentity } from './buildWorkspacePreviewIdentity';
import { buildImageCompareModel, projectImageComparePreview } from '@/components/workspaces/scm/review/imageCompare/imageCompareModel';
import { useImageCompare } from '@/components/workspaces/scm/review/imageCompare/useImageCompare';

const revisionBoundary = vi.hoisted(() => ({ read: null as null | ((request: ScmFileAtRevisionRequest) => unknown) }));
vi.mock('@/sync/ops/scm/machineScm', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/ops/scm/machineScm')>();
    return { ...actual, machineScmFileRead: (...args: Parameters<typeof actual.machineScmFileRead>) =>
        revisionBoundary.read ? revisionBoundary.read(args[1]) : actual.machineScmFileRead(...args) };
});

const files = vi.hoisted(() => new Map<string, { exists: boolean; chunks: Uint8Array[]; closed: number; deletes: number }>());
const handoffs = vi.hoisted(() => ({ copies: [] as string[], shares: [] as number[][] }));
const nativeSharing = vi.hoisted(() => ({ wait: null as Promise<void> | null, onAvailable: () => {} }));
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' }, {
        Share: { sharedAction: 'shared', dismissedAction: 'dismissed', share: async ({ url }: { url: string }) => {
            handoffs.shares.push(files.get(url)!.chunks.flatMap(chunk => [...chunk]));
            return { action: 'shared' };
        } },
    });
});
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated'))
    .createReanimatedModuleMock({ settleTimingCallbacks: true }));
// Availability is the native share-sheet boundary; materialization and file handoff stay real.
vi.mock('expo-sharing', () => ({ isAvailableAsync: async () => { nativeSharing.onAvailable(); await nativeSharing.wait; return true; } }));
// Accept the real Action owner's in-place read confirmation at the modal boundary.
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true }).module;
});
// Expo's OS-backed file API is the sink boundary. The real preview source owns custody.
vi.mock('expo-file-system', () => ({
    Paths: { cache: 'file:///preview-cache' },
    Directory: class Directory {
        readonly uri: string;
        constructor(parent: string | { uri: string }, name?: string) { this.uri = (typeof parent === 'string' ? parent : parent.uri) + (name ? '/' + name : ''); }
        create() {}
    },
    File: class File {
        readonly uri: string;
        constructor(parent: string | { uri: string }, name?: string) {
            this.uri = (typeof parent === 'string' ? parent : parent.uri) + (name ? '/' + name : '');
            if (!files.has(this.uri)) files.set(this.uri, { exists: false, chunks: [], closed: 0, deletes: 0 });
        }
        create() { files.get(this.uri)!.exists = true; }
        delete() { const file = files.get(this.uri)!; file.exists = false; file.deletes++; }
        copy(destination: { uri: string }) {
            const source = files.get(this.uri)!;
            if (!source.exists) throw new Error('Preview was released before Save');
            handoffs.copies.push(this.uri);
            files.set(destination.uri, { exists: true, chunks: source.chunks.map(chunk => new Uint8Array(chunk)), closed: 0, deletes: 0 });
        }
        open() { const file = files.get(this.uri)!; return {
            offset: 0,
            writeBytes: (bytes: Uint8Array) => file.chunks.push(new Uint8Array(bytes)),
            close: () => { file.closed++; },
        }; }
    },
}));

vi.mock('expo-image', () => ({ Image: (props: object) => React.createElement('DecodedImage', props) }));

const readPosterFrame = vi.hoisted(() => vi.fn());
vi.mock('@/components/workspaces/files/file/videoFrameAccess', () => ({
    withVideoFrameSource: (_uri: string, read: (controls: { readFrame: typeof readPosterFrame }) => unknown) =>
        Promise.resolve().then(() => read({ readFrame: readPosterFrame })),
}));
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({
        original: await importOriginal<Record<string, unknown>>(), renderItems: true,
    }).module;
});

describe('useFilePreviewSource', () => {
    let transfer: ReturnType<typeof createSessionFileNativeTransferBoundary>;
    let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
    let machineOnline: boolean | null;
    let pendingMachineReads: Promise<void> | null;
    let downloadFailure: Extract<FilesystemDownloadOutput, { success: false }> | null;
    beforeAll(prepareSessionFilesViewTestkit);
    beforeEach(async () => {
        Platform.OS = 'ios';
        files.clear();
        handoffs.copies.length = 0;
        handoffs.shares.length = 0;
        nativeSharing.wait = null;
        nativeSharing.onAvailable = () => {};
        machineOnline = null;
        pendingMachineReads = null;
        downloadFailure = null;
        transfer = createSessionFileNativeTransferBoundary();
        const serverIdentityId = 'srv_file_preview_source';
        const boundary = await createExternalActionAccountHttpBoundary({
            serverUrl: 'https://session-file-views.test', serverIdentityId,
            accountId: 'alice', machineId: 'm1', actionId: 'daemon.filesystem.download', tokenEpoch: 0,
            execute: (input, { target }) => {
                if (target.kind !== 'machine') throw new Error('Expected a preview Machine');
                if (downloadFailure) return downloadFailure;
                return transfer.rpc({ targetId: target.machineId,
                    method: getActionSpec('daemon.filesystem.download').bindings!.rpcMethod!, payload: input });
            },
        });
        const machine = transferMachine({ id: 'm1', storageMode: 'plain', installationId: boundary.machine.installationId,
            installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey, replacedByMachineId: null, access: boundary.machine.access });
        const row = { ...boundary.machine, operationProtocolCapabilities: machine.operationProtocolCapabilities,
            operationProtocolCapabilitiesRevision: machine.operationProtocolCapabilitiesRevision,
            daemonState: encodePlainMachineStoredContent(machine.daemonState) };
        fixture = await createSessionFilesViewFixture({ rootPath: '/repo', machine, serverIdentityId,
            credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'alice', provenance: { v: 1, kind: 'account', authority: 'present_user' }, tokenEpoch: 0 })).toString('base64url')}.signature` },
            machineCarrierOrigin: transfer.origin, rpc: transfer.rpc, request: async (url, init) => {
                const parsed = new URL(String(url));
                if (parsed.pathname.startsWith('/v1/machines') && pendingMachineReads) await pendingMachineReads;
                const currentRow = machineOnline === null ? row
                    : { ...row, presenceProtocolVersion: 1 as const, active: machineOnline };
                if (parsed.pathname === '/v1/machines') return Response.json([currentRow]);
                if (parsed.pathname === '/v1/machines/read-batch' && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body,
                    id => id === currentRow.id ? currentRow : null);
                if (parsed.pathname === '/v1/machines/m1') return Response.json({ machine: currentRow });
                if (parsed.pathname.startsWith('/v1/actions/')) {
                    const response = await boundary.handle(parsed, init);
                    if (response) return response;
                }
                return transfer.request(url, init);
            } });
    });
    afterEach(async () => { await fixture.dispose(); });

    it.each([false, true])('compares the real Head, index and working images (renamed: %s)', async (renamed) => {
        const cwd = mkdtempSync(join(tmpdir(), 'image-compare-'));
        const path = 'drawing.svg';
        const previousPath = renamed ? 'old-drawing.svg' : path;
        const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
        const image = (color: string) => `<svg xmlns="http://www.w3.org/2000/svg"><rect fill="${color}" width="1" height="1"/></svg>`;
        const head = image('red');
        const index = image('green');
        const working = image('blue');
        try {
            git('init', '-q');
            writeFileSync(join(cwd, previousPath), head);
            git('add', previousPath);
            git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base');
            if (renamed) git('mv', previousPath, path);
            writeFileSync(join(cwd, path), index);
            git('add', path);
            writeFileSync(join(cwd, path), working);
            transfer.setPayload(readFileSync(join(cwd, path)), path);
            revisionBoundary.read = request => runWithRealGitScmRuntime(() => gitFileAtRevision({
                context: { cwd, projectKey: 'pictures', detection: { isRepo: true, rootPath: cwd, mode: '.git' } },
                request,
            }));

            const compare = await renderHook((area: 'included' | 'pending' | 'both') => useImageCompare({
                enabled: true, scope: fixture.scope, filePath: path,
                source: { kind: 'workingTree', changeKind: renamed ? 'renamed' : 'modified', area,
                    ...(renamed ? { previousPath } : {}) },
            }), { initialProps: 'included' });
            try {
                for (const [area, before, after] of [
                    ['included', head, index], ['pending', index, working], ['both', head, working],
                ] as const) {
                    await compare.rerender(area);
                    await vi.waitFor(() => {
                        const model = compare.getCurrent();
                        expect(model.before.kind).toBe('present');
                        expect(model.after.kind).toBe('present');
                        if (model.before.kind !== 'present' || model.after.kind !== 'present') return;
                        const bytes = (uri: string) => new TextDecoder().decode(new Uint8Array(files.get(uri)!.chunks.flatMap(chunk => [...chunk])));
                        expect(bytes(model.after.uri)).toBe(after);
                        expect(bytes(model.before.uri)).toBe(before);
                    });
                }
            } finally { await compare.unmount(); }
        } finally {
            revisionBoundary.read = null;
            rmSync(cwd, { recursive: true, force: true });
        }
    });

    it('does not serialize an undemanded repository revision, and still loads changed bytes on demand', async () => {
        const marker = 'fileopen-cost-revision';
        const signature = Array.from({ length: 54_849 }, (_, index) => `${marker}/src/file-${index}.ts|M`).join('\n');
        const stringify = JSON.stringify;
        let serializedRevisionCharacters = 0;
        // Instrument the real serializer: count repository-sized input, keeping every serialization real.
        const serialization = vi.spyOn(JSON, 'stringify').mockImplementation((...args) => {
            const value: unknown = args[0];
            if (Array.isArray(value)) {
                for (const entry of value) {
                    if (typeof entry === 'string' && entry.includes(marker)) serializedRevisionCharacters += entry.length;
                }
            }
            return Reflect.apply(stringify, JSON, args);
        });
        const hook = await renderHook(({ enabled, revision }: { enabled: boolean; revision: string }) => useFilePreviewSource({
            enabled, source: { kind: 'workspace', scope: fixture.scope, filePath: 'fileopen-cost.png' },
            cacheKey: revision, mimeType: 'image/png',
        }), { initialProps: { enabled: false, revision: signature } });
        try {
            for (let index = 0; index < 3; index++) await hook.rerender({ enabled: false, revision: signature + index });
            expect(hook.getCurrent().status).toBe('disabled');
            expect(transfer.prepares).toHaveLength(0);
            expect(serializedRevisionCharacters).toBe(0);

            await hook.rerender({ enabled: true, revision: 'fileopen-image-1' });
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('loaded'));
            const firstUri = hook.getCurrent().uri;
            transfer.setPayload(new Uint8Array([5, 6, 7, 8]), 'fileopen-cost.png');
            await hook.rerender({ enabled: true, revision: 'fileopen-image-2' });
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('loaded'));
            expect(hook.getCurrent().uri).not.toBe(firstUri);
            expect(transfer.prepares).toHaveLength(2);
            expect(files.get(hook.getCurrent().uri!)?.chunks.flatMap(chunk => [...chunk])).toEqual([5, 6, 7, 8]);
        } finally { serialization.mockRestore(); await hook.unmount(); }
    });

    it('does not prepare revisions for disabled comparison sides and loads the current image when enabled', async () => {
        const marker = 'fileopen-disabled-comparison';
        const revision = Array.from({ length: 2_000 }, (_, index) => `${marker}/${index}.ts|M`).join('\n');
        const stringify = JSON.stringify;
        let serializedRevisionCharacters = 0;
        const serialization = vi.spyOn(JSON, 'stringify').mockImplementation((...args) => {
            const value: unknown = args[0];
            if (Array.isArray(value)) for (const entry of value) {
                if (typeof entry === 'string' && entry.includes(marker)) serializedRevisionCharacters += entry.length;
            }
            return Reflect.apply(stringify, JSON, args);
        });
        const hook = await renderHook(({ enabled, signature }: { enabled: boolean; signature: string }) => useImageCompare({
            enabled, scope: fixture.scope, filePath: 'disabled-compare.png',
            source: { kind: 'workingTree', changeKind: 'added', area: 'both', signature },
        }), { initialProps: { enabled: false, signature: revision } });
        try {
            expect(transfer.prepares).toHaveLength(0);
            expect(serializedRevisionCharacters).toBe(0);
            await hook.rerender({ enabled: true, signature: 'demanded-comparison-1' });
            await vi.waitFor(() => expect(hook.getCurrent().after.kind).toBe('present'));
            expect(hook.getCurrent().before.kind).toBe('added');
            expect(transfer.prepares).toHaveLength(1);
            const first = hook.getCurrent().after;
            transfer.setPayload(new Uint8Array([4, 5, 6, 7]), 'disabled-compare.png');
            await hook.rerender({ enabled: true, signature: 'demanded-comparison-2' });
            await vi.waitFor(() => expect(hook.getCurrent().after.kind).toBe('present'));
            expect(hook.getCurrent().after).not.toEqual(first);
            expect(transfer.prepares).toHaveLength(2);
        } finally { serialization.mockRestore(); await hook.unmount(); }
    });

    it('reads qualified resource bytes only on demand, shares the stage acquisition and purges retirement', async () => {
        let reads = 0;
        let current = true;
        const retire = new Set<() => void>();
        const source = { kind: 'resource' as const, id: JSON.stringify(['home', 'account', 'discussion', 'message', 'blob']), name: 'resource.png',
            readBytes: async () => { reads++; return new Uint8Array([7, 8, 9]); },
            lifetime: { isCurrent: () => current, onRetire: (listener: () => void) => { retire.add(listener); return { dispose: () => { retire.delete(listener); } }; } } };
        const input = { source, cacheKey: 'verified-sha', mimeType: 'image/png', sizeBytes: 3 };
        const closed = await renderHook(() => useFilePreviewSource({ ...input, enabled: false }));
        expect(reads).toBe(0);
        const inline = await renderHook(() => useFilePreviewSource({ ...input, enabled: true }));
        await vi.waitFor(() => expect(inline.getCurrent().status).toBe('loaded'));
        const stage = await renderHook(() => useFilePreviewSource({ ...input, enabled: true }));
        await vi.waitFor(() => expect(stage.getCurrent().status).toBe('loaded'));
        expect(reads).toBe(1);
        const uri = inline.getCurrent().uri!;
        expect(files.get(uri)?.exists).toBe(true);
        act(() => { current = false; for (const callback of retire) callback(); });
        await vi.waitFor(() => expect(files.get(uri)?.exists).toBe(false));
        expect(inline.getCurrent().status).not.toBe('loaded');
        await closed.unmount();
        await inline.unmount();
        await stage.unmount();
    });

    it('downloads corrected bytes once when the inline picture is retried after decode failure', async () => {
        const { ImageWell } = await import('./ImageWell');
        const readBytes = vi.fn().mockResolvedValueOnce(new Uint8Array([0, 0, 0]))
            .mockResolvedValue(new Uint8Array([7, 8, 9]));
        const source = { kind: 'resource' as const, id: 'decode-retry', name: 'retry.png', readBytes,
            lifetime: { isCurrent: () => true, onRetire: () => ({ dispose() {} }) } };
        const picture = (title: string) => <ImageWell testID="retry-well" kind="image" title={title} alphaCapable={false} layout="inline"
            source={{ source, enabled: true, retryCount: 2, cacheKey: 'same-picture', mimeType: 'image/png', sizeBytes: 3 }} />;
        const screen = await renderScreen(picture('Picture'));
        const decoded = () => screen.findByTestId('retry-well-picture');
        try {
            await vi.waitFor(() => expect(decoded()?.type).toBe('DecodedImage'));
            expect(files.get(decoded()!.props.source.uri)?.chunks).toEqual([new Uint8Array([0, 0, 0])]);
            await act(async () => { decoded()!.props.onError({ error: 'Invalid image bytes' }); });
            const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
            const retry = screen.findAllByType(SurfaceStateCard)[0]?.props.action;
            expect(retry).toBeDefined();
            await act(async () => { await retry.onPress(); });
            await vi.waitFor(() => expect(files.get(decoded()?.props.source.uri)?.chunks).toEqual([new Uint8Array([7, 8, 9])]));
            await screen.update(picture('Updated title'));
            expect(files.get(decoded()?.props.source.uri)?.chunks).toEqual([new Uint8Array([7, 8, 9])]);
            expect(readBytes).toHaveBeenCalledTimes(2);
        } finally { await screen.unmount(); }
    });

    it('reads raw Office preview bytes on demand once for each retained edition', async () => {
        const first = new Uint8Array([1, 2, 3]);
        const second = new Uint8Array([4, 5, 6]);
        const readBytes = vi.fn().mockResolvedValueOnce({ rawBytes: first }).mockResolvedValueOnce({ rawBytes: second });
        const source = { kind: 'resource' as const, id: 'office-preview-editions', name: 'Prices.xlsx', readBytes,
            lifetime: { isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) } };
        const hidden = await renderHook(() => useFilePreviewSource({ source, cacheKey: 'first', enabled: false }));
        expect(readBytes).not.toHaveBeenCalled();
        await hidden.unmount();

        for (const [cacheKey, bytes] of [['first', first], ['first', first], ['second', second]] as const) {
            const preview = await renderHook(() => useFilePreviewSource({ source, cacheKey, enabled: true }));
            await vi.waitFor(() => expect(preview.getCurrent()).toMatchObject({ status: 'loaded', bytes }));
            await preview.unmount();
        }
        expect(readBytes).toHaveBeenCalledTimes(2);
    });

    it('retires cache-owned resource bytes after the last preview consumer unmounts', async () => {
        let current = true;
        const retire = new Set<() => void>();
        const source = { kind: 'resource' as const, id: 'unmounted-resource-cache', name: 'retired.png',
            readBytes: async () => new Uint8Array([1, 2, 3]),
            lifetime: { isCurrent: () => current, onRetire: (listener: () => void) => { retire.add(listener); return { dispose: () => { retire.delete(listener); } }; } } };
        const preview = await renderHook(() => useFilePreviewSource({ source, cacheKey: 'verified', mimeType: 'image/png', sizeBytes: 3, enabled: true }));
        await vi.waitFor(() => expect(preview.getCurrent().status).toBe('loaded'));
        const uri = preview.getCurrent().uri!;
        await preview.unmount();
        expect(files.get(uri)?.exists).toBe(true);
        current = false;
        for (const callback of retire) callback();
        await vi.waitFor(() => expect(files.get(uri)?.exists).toBe(false));
        expect(retire.size).toBe(0);
    });

    describe('a private preview and its Account', () => {
        const cachedSource = (kind: 'workspace' | 'session' | 'attachment' | 'composerStage' | 'bytes', content = [1, 2, 3]): FilePreviewSource => {
            const filePath = '.happier/uploads/messages/m1/private.png';
            switch (kind) {
                case 'workspace': return { kind, scope: fixture.scope, filePath };
                case 'session': return { kind, sessionId: fixture.session.id, filePath };
                case 'attachment': return { kind, handle: { v: 1, sessionId: fixture.session.id, id: 'private-attachment' }, fileName: 'private.png' };
                case 'composerStage': return { kind, handle: {
                    v: 1, id: 'private_stage', executionTarget: { serverId: fixture.scope.serverId, machineId: fixture.scope.machineId },
                    owner: { pluginId: 'acme.images', localId: 'image' }, mediaKind: 'image',
                    mimeType: 'image/png', name: 'private.png', sizeBytes: 3, sha256: 'c'.repeat(64),
                } };
                case 'bytes': return { kind, bytes: new Uint8Array(content), name: 'private.png' };
            }
        };
        const open = async (source: FilePreviewSource) => {
            const preview = await renderHook(() => useFilePreviewSource({ source, enabled: true, cacheKey: 'private-revision',
                cacheScopeId: 'private-previews', mimeType: 'image/png', sizeBytes: 3 }));
            await vi.waitFor(() => expect(preview.getCurrent()).toMatchObject({ status: 'loaded' }));
            return { preview, uri: preview.getCurrent().uri! };
        };

        /** The hosting daemon's Session RPC answers an attachment download using the real file sink. */
        const answerSessionAttachment = async () => {
            const { sync } = await import('@/sync/sync');
            const call = async <T,>(method: string): Promise<T> => {
                if (method === RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT) {
                    return { success: true, downloadId: 'private-download', chunkSizeBytes: 3, sizeBytes: 3, name: 'private.png' } as T;
                }
                if (method === RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK) return { success: true, isLast: true,
                    contentBase64: encodeBase64(new Uint8Array([1, 2, 3])) } as T;
                return { success: true } as T;
            };
            const context = vi.spyOn(sync, 'getSessionAttachmentTransferContext')
                .mockImplementation(sessionId => ({ kind: 'sessionBound', sessionId, call }));
            onTestFinished(() => context.mockRestore());
        };

        it.each(['workspace', 'session', 'attachment', 'composerStage', 'bytes'] as const)('removes the retained copy of a %s preview when its Account leaves', async kind => {
            // Composer inspection uses the direct Machine carrier. This test exercises its native host.
            if (kind === 'composerStage') Platform.OS = 'macos';
            if (kind === 'attachment') await answerSessionAttachment();
            const { preview, uri } = await open(cachedSource(kind));
            await preview.unmount();
            expect(files.get(uri)?.exists).toBe(true);
            retireActiveServerAccountScopeLifetime();
            await vi.waitFor(() => expect(files.get(uri)?.exists).toBe(false));
        });

        it('reads again when another Account opens the same preview', async () => {
            const first = await open(cachedSource('bytes', [1, 2, 3]));
            await first.preview.unmount();
            await act(async () => {
                retireActiveServerAccountScopeLifetime();
                fixture.storage.setState({ profileScope: { serverId: fixture.scope.serverId, accountId: 'bob' } });
            });
            const second = await open(cachedSource('bytes', [7, 8, 9]));
            expect(second.uri).not.toBe(first.uri);
            expect(files.get(second.uri)?.chunks.flatMap(chunk => [...chunk])).toEqual([7, 8, 9]);
            expect(files.get(first.uri)?.exists).toBe(false);
            await second.preview.unmount();
        });

        it('loads an open preview again after a Home switch instead of staying unavailable', async () => {
            const source = cachedSource('bytes');
            const { preview, uri } = await open(source);
            await act(async () => {
                retireActiveServerAccountScopeLifetime();
                fixture.storage.setState({ profileScope: { serverId: 'another-home', accountId: 'alice' } });
            });
            await vi.waitFor(() => {
                expect(preview.getCurrent()).toMatchObject({ status: 'loaded' });
                expect(preview.getCurrent().uri).not.toBe(uri);
            });
            expect(files.get(uri)?.exists).toBe(false);
            expect(files.get(preview.getCurrent().uri!)?.exists).toBe(true);
            await preview.unmount();
        });

        it('follows a changed revision while nobody is signed in', async () => {
            await act(async () => {
                retireActiveServerAccountScopeLifetime();
                fixture.storage.setState({ profileScope: null });
            });
            const bytes = new Uint8Array([1, 2, 3]);
            const preview = await renderHook(({ revision }: { revision: string }) => useFilePreviewSource({ enabled: true,
                source: { kind: 'bytes', bytes, name: 'private.png' }, cacheKey: revision, mimeType: 'image/png' }),
            { initialProps: { revision: 'first' } });
            await vi.waitFor(() => expect(preview.getCurrent()).toMatchObject({ status: 'loaded' }));
            const uri = preview.getCurrent().uri;
            await preview.rerender({ revision: 'second' });
            await vi.waitFor(() => {
                expect(preview.getCurrent()).toMatchObject({ status: 'loaded' });
                expect(preview.getCurrent().uri).not.toBe(uri);
            });
            await preview.unmount();
        });

        it('keeps no copy while nobody is signed in', async () => {
            await act(async () => {
                retireActiveServerAccountScopeLifetime();
                fixture.storage.setState({ profileScope: null });
            });
            const { preview, uri } = await open(cachedSource('bytes'));
            await preview.unmount();
            await vi.waitFor(() => expect(files.get(uri)?.exists).toBe(false));
        });
    });

    it('cancels a resource Save after native availability yields to retirement', async () => {
        const { MediaStage } = await import('./stage/MediaStage');
        const available = createDeferred<void>();
        const entered = createDeferred<void>();
        nativeSharing.wait = available.promise;
        nativeSharing.onAvailable = () => entered.resolve();
        let current = true;
        const retire = new Set<() => void>();
        const source = { kind: 'resource' as const, id: 'resource-handoff', name: 'private.png',
            readBytes: async () => new Uint8Array([7, 8, 9]),
            lifetime: { isCurrent: () => current, onRetire: (listener: () => void) => { retire.add(listener); return { dispose: () => { retire.delete(listener); } }; } } };
        const screen = await renderScreen(React.createElement(MediaStage, { initialIndex: 0, onClose: () => {}, items: [{ kind: 'image', title: 'private.png',
            source: { enabled: true, source, cacheKey: 'verified-handoff', mimeType: 'image/png', sizeBytes: 3 } }] }));
        try {
            await vi.waitFor(() => expect(screen.findByTestId('media-stage-image')).toBeTruthy());
            await act(async () => screen.findByTestId('media-stage-image')!.props.onLoad({ source: { width: 100, height: 60 } }));
            await act(async () => screen.findByTestId('media-stage-save')!.props.onPress());
            await entered.promise;
            await act(async () => { current = false; for (const callback of retire) callback(); available.resolve(); });
            expect(handoffs.copies).toHaveLength(1);
            expect(handoffs.shares).toEqual([]);
            expect([...files.entries()].filter(([uri]) => uri.includes('happier-downloads')).every(([, file]) => !file.exists)).toBe(true);
        } finally { available.resolve(); await screen.unmount(); }
    });

    it.each([
        { kind: 'workspace', cacheKey: null },
        { kind: 'workspace', cacheKey: 'stage-retry-sha' },
        { kind: 'session', cacheKey: null },
    ] as const)('retries a failed $kind byte read with key $cacheKey and saves the shown picture', async ({ kind, cacheKey }) => {
        const { MediaStage } = await import('./stage/MediaStage');
        transfer.failNextChunk();
        const source = kind === 'workspace'
            ? { kind, scope: fixture.scope, filePath: 'stage-retry.png' }
            : { kind, sessionId: fixture.session.id, filePath: '.happier/uploads/messages/m1/stage-retry.png' };
        const screen = await renderScreen(fixture.wrap(React.createElement(MediaStage, {
            initialIndex: 0, onClose: () => {}, items: [{ kind: 'image', title: 'stage-retry.png',
                source: { enabled: true, source, cacheKey, mimeType: 'image/png', sizeBytes: 3 } }],
        })));
        let shownUri: string | undefined;
        try {
            await vi.waitFor(() => expect(screen.findByTestId('media-stage-retry')).toBeTruthy());
            expect(screen.findByTestId('media-stage-save')).toBeFalsy();
            await act(async () => screen.findByTestId('media-stage-retry')!.props.onPress());
            await vi.waitFor(() => expect(screen.findByTestId('media-stage-image')).toBeTruthy());
            shownUri = screen.findByTestId('media-stage-image')!.props.source.uri;
            expect(files.get(shownUri!)?.chunks.flatMap(chunk => [...chunk])).toEqual([97, 98, 99]);
            await act(async () => screen.findByTestId('media-stage-image')!.props.onLoad({ source: { width: 100, height: 60 } }));
            expect(screen.findByTestId('media-stage-save')).toBeTruthy();
            await act(async () => screen.findByTestId('media-stage-save')!.props.onPress());
            await vi.waitFor(() => expect(handoffs.shares).toEqual([[97, 98, 99]]));
            expect(handoffs.copies).toEqual([shownUri]);
            expect(files.get(shownUri!)?.exists).toBe(true);
            // One current picture owner, not a second unkeyed read for flight/Save.
            expect(transfer.prepares).toHaveLength(2);
        } finally { await screen.unmount(); }
        if (shownUri) expect(files.get(shownUri)?.exists).toBe(cacheKey !== null);
    });

    it.each([true, false])('retains the size-limit reason when size is known before transfer: %s', async (knownSize) => {
        const hook = await renderHook(() => useFilePreviewSource({ enabled: true,
            source: { kind: 'workspace', scope: fixture.scope, filePath: 'too-large.png' },
            maxBytes: 2, ...(knownSize ? { sizeBytes: 3 } : {}),
        }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'error', errorCode: 'too_large' }));
            expect(buildImageCompareModel({ changeKind: 'added', before: { status: 'disabled' },
                after: projectImageComparePreview(hook.getCurrent()) }).after).toEqual({
                kind: 'unavailable', reason: { kind: 'tooLarge', sizeBytes: null },
            });
        } finally { await hook.unmount(); }
    });

    it('reports the unsupported owner verdict without reading bytes', async () => {
        const bytes = new Uint8Array([1]);
        const hook = await renderHook(() => useFilePreviewSource({ enabled: true,
            source: { kind: 'bytes', name: 'archive.zip', bytes },
            maxBytes: 0,
        }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'error', errorCode: 'unsupported' }));
            expect(transfer.prepares).toEqual([]);
            expect(files.size).toBe(0);
        } finally { await hook.unmount(); }
    });

    it.each([
        { code: 'not_found', reason: { kind: 'missing' } },
        { code: 'machine_carrier_transport_failed', reason: { kind: 'loadFailed', error: 'File does not exist' } },
        { code: undefined, reason: { kind: 'loadFailed', error: 'File does not exist' } },
        { code: undefined, message: "ENOENT: no such file or directory, stat '/tmp/recording.webm'", reason: { kind: 'loadFailed', error: "ENOENT: no such file or directory, stat '/tmp/recording.webm'" } },
    ])('preserves the owner failure $code through the preview and comparison projection', async ({ code, reason, message }) => {
        // The Machine Action response is a genuine external boundary. Identical messages must not classify the cause.
        downloadFailure = { success: false, status: 'failed', error: message ?? 'File does not exist', ...(code ? { errorCode: code } : {}) };
        const hook = await renderHook(({ enabled }: { enabled: boolean }) => useFilePreviewSource({ enabled,
            source: { kind: 'workspace', scope: fixture.scope, filePath: 'failed.png' }, cacheKey: 'failed-revision',
        }), { initialProps: { enabled: true } });
        try {
            await vi.waitFor(() => expect(hook.getCurrent().status).toBe('error'));
            // The Action boundary supplies its generic code for an untyped filesystem receipt.
            expect(hook.getCurrent()).toMatchObject({ errorCode: code ?? 'action_failed' });
            expect(buildImageCompareModel({ changeKind: 'added', before: { status: 'disabled' },
                after: projectImageComparePreview(hook.getCurrent()) }).after).toEqual({ kind: 'unavailable', reason });
            const state = hook.getCurrent();
            if (state.status !== 'error') throw new Error('Expected preview failure');
            const { previewUnavailableCard, resolvePreviewUnavailable } = await import('./previewUnavailable');
            expect(previewUnavailableCard(resolvePreviewUnavailable(state), 'failed.png')).toMatchObject(
                code === 'not_found' ? { kind: 'empty', retryable: false } : { kind: 'error', retryable: true });
            await hook.rerender({ enabled: false });
            expect(hook.getCurrent()).toEqual({ status: 'disabled', uri: null, error: null });
        } finally { await hook.unmount(); }
    });

    it.each([false, true])('settles two added-image Review consumers when one leaves an in-flight read (failure: %s)', async (failed) => {
        if (failed) transfer.failNextChunk();
        const gate = transfer.deferNextOpen();
        const input = { enabled: true, scope: fixture.scope, filePath: `added-compare-${failed}.png`,
            source: { kind: 'workingTree' as const, changeKind: 'added', area: 'both' as const, signature: `added-compare-${failed}` } };
        const first = await renderHook(() => useImageCompare(input));
        const second = await renderHook(() => useImageCompare({ ...input, scope: { ...fixture.scope } }));
        try {
            await vi.waitFor(() => expect(transfer.preparedPaths.some(path => path.endsWith('/open'))).toBe(true));
            expect(transfer.prepares).toHaveLength(1);
            expect(second.getCurrent().before).toEqual({ kind: 'added' });
            expect(second.getCurrent().after).toEqual({ kind: 'noPreview', reason: 'loading' });
            await first.unmount();
            await act(async () => { gate.resolve(); });
            if (failed) {
                await vi.waitFor(() => expect(second.getCurrent().after).toMatchObject({ kind: 'unavailable', reason: { kind: 'loadFailed' } }));
                expect(second.getCurrent().gallery).toHaveLength(0);
            } else {
                await vi.waitFor(() => expect(second.getCurrent().after.kind).toBe('present'));
                const after = second.getCurrent().after;
                if (after.kind !== 'present') throw new Error('Expected a settled Review image');
                expect(files.get(after.uri)?.chunks.flatMap(chunk => [...chunk])).toEqual([97, 98, 99]);
                expect(second.getCurrent().gallery).toHaveLength(1);
            }
            expect(transfer.prepares).toHaveLength(1);
        } finally {
            gate.resolve();
            await first.unmount();
            await second.unmount();
        }
    });

    it('does not read the controller image for a managed working-tree comparison', async () => {
        const scope = { ...fixture.scope, workspace: { v: 2 as const, kind: 'managed' as const, workspaceId: 'guest-workspace',
            serverId: fixture.scope.serverId, controller: { machineId: fixture.scope.machineId, installationId: 'controller-installation' },
            managedId: 'guest', rootPath: fixture.scope.rootPath } };
        transfer.setPayload(Uint8Array.of(52, 53, 54), 'guest-compare.png');
        const compare = await renderHook(() => useImageCompare({ enabled: true, scope, filePath: 'guest-compare.png',
            source: { kind: 'workingTree', changeKind: 'added', area: 'both' } }));
        try {
            await vi.waitFor(() => expect(compare.getCurrent().after.kind).toBe('present'));
            const after = compare.getCurrent().after;
            if (after.kind !== 'present') throw new Error('Expected the guest working-tree image');
            expect(files.get(after.uri)?.chunks.flatMap(chunk => [...chunk])).toEqual([52, 53, 54]);
            expect(transfer.prepares).toHaveLength(0);
        } finally { await compare.unmount(); }
    });

    it('does not reuse an unversioned Markdown image for a later working-tree comparison After', async () => {
        const path = 'assets/unversioned-compare.svg';
        const original = '<svg xmlns="http://www.w3.org/2000/svg" width="232" height="56"><rect width="232" height="56" fill="#fbfafc"/></svg>';
        const edited = '<svg xmlns="http://www.w3.org/2000/svg" width="2320" height="560"><rect width="232" height="56" fill="#ffdb99"/></svg>';
        transfer.setPayload(new TextEncoder().encode(original), path);
        const markdown = await renderHook(() => useFilePreviewSource({ enabled: true,
            source: { kind: 'workspace', scope: fixture.scope, filePath: path },
            ...buildWorkspacePreviewIdentity(fixture.scope, path),
        }));
        try {
            await vi.waitFor(() => expect(markdown.getCurrent().status).toBe('loaded'));
        } finally { await markdown.unmount(); }
        // The real Machine download boundary now holds the bytes saved through the editor.
        transfer.setPayload(new TextEncoder().encode(edited), path);
        const compare = await renderHook(() => useImageCompare({ enabled: true, scope: fixture.scope, filePath: path,
            source: { kind: 'workingTree', changeKind: 'added', area: 'both' },
        }));
        try {
            await vi.waitFor(() => expect(compare.getCurrent().after.kind).toBe('present'));
            const after = compare.getCurrent().after;
            if (after.kind !== 'present') throw new Error('Expected working-tree After bytes');
            const savedBytes = files.get(after.uri)!.chunks.flatMap(chunk => [...chunk]);
            expect(new TextDecoder().decode(new Uint8Array(savedBytes))).toBe(edited);
            expect(compare.getCurrent().before).toEqual({ kind: 'added' });
        } finally { await compare.unmount(); }
    });

    it.each([
        { recovered: false, signature: null },
        { recovered: true, signature: null },
        { recovered: true, signature: 'recovered-stage-version' },
    ])('shares the comparison After with its well and stage, recovered=$recovered signature=$signature', async ({ recovered, signature }) => {
        const { ImageCompare } = await import('@/components/workspaces/scm/review/imageCompare/ImageCompare');
        const { MediaStage } = await import('./stage/MediaStage');
        if (recovered) transfer.failNextChunk();
        const input = { enabled: true, scope: fixture.scope, filePath: 'shared-after.png',
            source: { kind: 'workingTree' as const, changeKind: 'added', area: 'both' as const, signature } };
        const compare = await renderHook(() => useImageCompare(input));
        if (recovered) {
            await vi.waitFor(() => expect(compare.getCurrent().after.kind).toBe('unavailable'));
            await act(async () => compare.getCurrent().retry('after'));
        }
        await vi.waitFor(() => expect(compare.getCurrent().after.kind).toBe('present'));
        const model = compare.getCurrent();
        if (model.after.kind !== 'present') throw new Error('Expected a loaded After');
        const shownUri = model.after.uri;
        const well = await renderScreen(fixture.wrap(<ImageCompare filePath={input.filePath} kind="image" alphaCapable
            before={model.before} after={model.after} beforePreviewInput={model.beforePreviewInput}
            afterPreviewInput={model.afterPreviewInput} />));
        const stage = await renderScreen(fixture.wrap(<MediaStage items={model.gallery} initialIndex={0} onClose={() => {}} />));
        try {
            await vi.waitFor(() => expect(stage.findByTestId('media-stage-image')?.props.source.uri).toBe(shownUri));
            await vi.waitFor(() => expect(well.findByTestId('image-compare-after-picture')?.props.source.uri).toBe(shownUri));
            expect(transfer.prepares).toHaveLength(recovered ? 2 : 1);
            await compare.unmount();
            expect(files.get(shownUri)?.exists).toBe(true);
            await well.unmount();
            expect(files.get(shownUri)?.exists).toBe(true);
        } finally { await compare.unmount(); await well.unmount(); await stage.unmount(); }
        expect(files.get(shownUri)?.exists).toBe(true);
    });

    it('reports the shared transfer progress while a workspace preview downloads', async () => {
        transfer.setPayload(new Uint8Array([1, 2, 3, 4, 5]), 'clip.mp4');
        const held = transfer.deferNextComplete();
        const input = {
            enabled: true, source: { kind: 'workspace' as const, scope: fixture.scope, filePath: 'clip.mp4' },
            mimeType: 'video/mp4', sizeBytes: 5, cacheKey: 'clip-revision',
        };
        const first = await renderHook(() => useFilePreviewSource(input));
        await vi.waitFor(() => expect(first.getCurrent()).toMatchObject({ status: 'loading', progress: { receivedBytes: 5, totalBytes: 5 } }));
        // A second consumer of the same fill (the stage over the body) reads the one transfer's bytes.
        const joined = await renderHook(() => useFilePreviewSource(input));
        expect(joined.getCurrent()).toMatchObject({ status: 'loading', progress: { receivedBytes: 5, totalBytes: 5 } });
        held.resolve();
        await vi.waitFor(() => expect(first.getCurrent().status).toBe('loaded'));
        expect(transfer.prepares).toHaveLength(1);
        await joined.unmount();
        await first.unmount();
    });

    it.each([true, false])('settles a gallery video tile after its platform decoder answers (supported: %s)', async (supported) => {
        const { GalleryGrid } = await import('@/components/workspaces/files/gallery/GalleryGrid');
        const { classifyGalleryFile, groupGalleryMedia } = await import('@/hooks/workspaces/files/gallery/galleryModel');
        const { HappierUiEnvironmentProvider, projectHappierUiEnvironment } = await import('@happier-dev/plugin-ui/environment');
        const { createSurfaceContextFixture } = await import('@happier-dev/plugin-sdk/testing');
        const name = supported ? 'good-clip.mp4' : 'unsupported-clip.mp4';
        transfer.setPayload(Uint8Array.of(1, 2, 3, 4), name);
        readPosterFrame.mockReset();
        if (supported) readPosterFrame.mockResolvedValue({ uri: 'data:image/png;base64,still', durationSeconds: 2 });
        else readPosterFrame.mockRejectedValue(new DOMException('Unsupported video', 'NotSupportedError'));
        const item = classifyGalleryFile({ name, path: name, sizeBytes: 4, modifiedMs: 1 }, fixture.scope, 'folder')!;
        const { sections } = groupGalleryMedia([item]);
        const environment = projectHappierUiEnvironment(createSurfaceContextFixture());
        const open = vi.fn();
        const screen = await fixture.render(<HappierUiEnvironmentProvider environment={environment}>
            <GalleryGrid folders={[]} sections={sections} loading={false} stale={false} insetPx={12}
                onOpenItem={open} />
        </HappierUiEnvironmentProvider>);
        try {
            const grid = screen.findAll(node => typeof node.props.onLayout === 'function')[0]!;
            await act(async () => grid.props.onLayout({ nativeEvent: { layout: { width: 340, height: 800, x: 0, y: 0 } } }));
            await vi.waitFor(() => expect(readPosterFrame).toHaveBeenCalledOnce());
            if (supported) {
                await vi.waitFor(() => expect(JSON.stringify(screen.tree.toJSON())).toContain('data:image/png;base64,still'));
            } else {
                await vi.waitFor(() => expect(screen.findAll(node => node.props.children === name).length).toBeGreaterThan(0));
            }
            await act(async () => screen.pressByTestId(`gallery-tile-${name}`));
            expect(open).toHaveBeenCalledWith(0);
        } finally { await screen.unmount(); }
    });

    it('does not take ownership of pre-materialized URIs', async () => {
        const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        const hook = await renderHook(() => useFilePreviewSource({ enabled: true, source: { kind: 'uri', uri: 'blob:plugin-owned' } }));
        expect(hook.getCurrent()).toMatchObject({ status: 'loaded', uri: 'blob:plugin-owned', error: null });
        await hook.unmount();
        expect(revoke).not.toHaveBeenCalled();
        expect(files.size).toBe(0);
    });

    it('observes cached thumbnails without materializing bytes and follows a later shared fill', async () => {
        const input = { enabled: true, source: { kind: 'bytes' as const, bytes: new Uint8Array([1, 2, 3]), name: 'thumbnail.png' },
            mimeType: 'image/png', cacheScopeId: 'thumbnail-gallery', cacheKey: 'revision' };
        const thumbnail = await renderHook(() => useFilePreviewSource({ ...input, cacheOnly: true }));
        expect(files.size).toBe(0);
        expect(thumbnail.getCurrent().status).toBe('disabled');
        const picture = await renderHook(() => useFilePreviewSource(input));
        await vi.waitFor(() => expect(picture.getCurrent().status).toBe('loaded'));
        await vi.waitFor(() => expect(thumbnail.getCurrent().uri).toBe(picture.getCurrent().uri));
        const uri = picture.getCurrent().uri!;
        await picture.unmount();
        expect(files.get(uri)?.exists).toBe(true);
        await thumbnail.unmount();
        expect(files.get(uri)?.exists).toBe(true);
    });

    it('reuses a cached image when the current byte limit admits the downloaded size', async () => {
        const hook = await renderHook(({ maxBytes }: { maxBytes: number }) => useFilePreviewSource({
            enabled: true,
            source: { kind: 'workspace', scope: fixture.scope, filePath: 'image.png' },
            mimeType: 'image/png',
            cacheKey: 'budget-test',
            maxBytes,
        }), { initialProps: { maxBytes: 16 } });
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'loaded', byteLength: 3 }));
        const uri = hook.getCurrent().uri;

        await hook.rerender({ maxBytes: 32 });
        expect(hook.getCurrent()).toMatchObject({ status: 'loaded', uri });
        await hook.rerender({ maxBytes: 2 });
        expect(hook.getCurrent()).toMatchObject({ status: 'error', errorCode: 'too_large' });
        await hook.rerender({ maxBytes: 3 });
        expect(hook.getCurrent()).toMatchObject({ status: 'loaded', uri });
        await hook.unmount();
    });

    it('never exposes a released URI when the same source is enabled again', async () => {
        const bytes = new Uint8Array([1, 2, 3]);
        const loaded: Array<{ uri: string; exists: boolean }> = [];
        const hook = await renderHook(({ enabled }: { enabled: boolean }) => {
            const state = useFilePreviewSource({ enabled, source: { kind: 'bytes', bytes, name: 'toggle.png' }, mimeType: 'image/png' });
            if (state.status === 'loaded') loaded.push({ uri: state.uri, exists: files.get(state.uri)?.exists === true });
            return state;
        }, { initialProps: { enabled: true } });
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('loaded'));
        const first = hook.getCurrent().uri!;
        await hook.rerender({ enabled: false });
        expect(files.get(first)?.exists).toBe(false);
        loaded.length = 0;
        await hook.rerender({ enabled: true });
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('loaded'));
        expect(loaded.every(value => value.exists)).toBe(true);
        expect(hook.getCurrent().uri).not.toBe(first);
        // A bytes source never reaches the Machine.
        expect(transfer.prepares).toEqual([]);
        await hook.unmount();
    });

    it.each([false, true])('shows a Session Review image after one successful Machine read (retry: %s)', async (retry) => {
        const { ChangedFilesReviewDiffBlock } = await import('@/components/workspaces/scm/review/ChangedFilesReviewDiffBlock');
        const { createChangedFilesReviewDiffStateSource } = await import('@/components/workspaces/scm/review/ChangedFilesReviewDiffStore');
        const { createThemeFixture } = await import('@/dev/testkit/fixtures/themeFixtures');
        const { MediaPicture } = await import('./MediaPicture');
        const path = 'drawing.png';
        const bytes = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jPMsAAAAASUVORK5CYII=', 'base64'));
        transfer.setPayload(bytes, path);
        if (retry) downloadFailure = { success: false, status: 'failed', error: 'Download failed', errorCode: 'machine_carrier_transport_failed' };
        const source = createChangedFilesReviewDiffStateSource();
        source.setDiffState(path, { status: 'loaded', diff: '', error: null });
        const screen = await renderScreen(<ChangedFilesReviewDiffBlock theme={createThemeFixture()} sessionId={fixture.session.id}
            snapshotSignature="changed" filePath={path} diffStateSource={source} reviewCommentsEnabled={false} reviewCommentDrafts={[]} />);
        try {
            if (retry) {
                const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
                await vi.waitFor(() => expect(screen.tree.findByType(SurfaceStateCard).props.kind).toBe('error'));
                downloadFailure = null;
                await act(async () => screen.tree.findByType(SurfaceStateCard).props.action.onPress());
            }
            await vi.waitFor(() => {
                const picture = screen.tree.findByType(MediaPicture);
                expect(picture.props.accessibilityLabel).toBe(path);
                expect(files.get(picture.props.uri)?.chunks.flatMap(chunk => [...chunk])).toEqual([...bytes]);
            });
            expect(transfer.prepares).toHaveLength(1);
        } finally { await screen.unmount(); }
    });

    it('waits for the session workspace target and retries once it becomes available', async () => {
        // Not hydrated yet: neither the Session nor this Home's list row carries the workspace. (An
        // equal-revision `metadata: null` apply is not a newer fact, and the scoped row keeps its own copy.)
        fixture.storage.setState((state) => {
            const { [fixture.session.id]: _hydratedRow, ...rows } = state.sessionListRowsByServerId[fixture.scope.serverId] ?? {};
            return {
                sessions: { ...state.sessions, [fixture.session.id]: { ...state.sessions[fixture.session.id]!, metadata: null } },
                sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [fixture.scope.serverId]: rows },
            };
        });
        const hook = await renderHook(() => useFilePreviewSource({
            source: { kind: 'session', sessionId: fixture.session.id, filePath: '.happier/uploads/messages/m1/file.png' },
            enabled: true, cacheKey: 'sha-1', mimeType: 'image/png', sizeBytes: 3,
        }));
        expect(hook.getCurrent()).toEqual({ status: 'loading', uri: null, error: null });
        expect(transfer.prepares).toEqual([]);

        await act(async () => fixture.storage.getState().applySessions([fixture.session]));
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'loaded', error: null }));
        expect(transfer.prepares).toHaveLength(1);
        expect(transfer.prepares[0]).toMatchObject({
            targetId: fixture.scope.machineId,
            method: getActionSpec('daemon.filesystem.download').bindings?.rpcMethod,
            payload: { rootPath: '/repo',
                path: '/repo/.happier/uploads/messages/m1/file.png', asZip: false },
        });
        expect(hook.getCurrent().uri?.startsWith('data:')).toBe(false);
        const file = files.get(hook.getCurrent().uri!);
        expect(file?.chunks.flatMap((chunk) => [...chunk])).toEqual([97, 98, 99]);
        await hook.unmount();
    });

    it('settles a shared Session file preview when owner details are unavailable to the friend', async () => {
        const session = {
            ...fixture.session,
            metadataLayoutVersion: 1 as const,
            metadata: { v: 1, path: '', host: '' },
            ownerMetadataView: null,
            access: createSessionAccessFixture('view'),
        };
        fixture.storage.setState(state => ({ sessions: { ...state.sessions, [session.id]: session } }));
        const hook = await renderHook(() => useFilePreviewSource({
            source: { kind: 'session', sessionId: session.id, filePath: 'shared.png' },
            enabled: true,
        }));

        expect(hook.getCurrent()).toMatchObject({ status: 'error', uri: null });
        expect(transfer.prepares).toEqual([]);
        await hook.unmount();
    });

    it('waits for the computer list, settles an offline preview, and recovers on presence alone', async () => {
        const { serverId, machineId } = fixture.scope;
        const machineReads = createDeferred<void>();
        pendingMachineReads = machineReads.promise;
        onTestFinished(() => machineReads.resolve());
        machineOnline = false;
        const publishPresence = (active: boolean) => {
            const state = fixture.storage.getState();
            const machine = state.machines[machineId]!;
            const listedMachine = state.machineListByServerId[serverId]?.find(row => row.id === machineId);
            const projections = listedMachine && listedMachine !== machine ? [machine, listedMachine] : [machine];
            publishMachineActivityForTest(projections, { active, activeAt: active ? Date.now() : 0 });
        };
        publishPresence(false);
        fixture.storage.setState(state => ({
            machineListStatusByServerId: { ...state.machineListStatusByServerId, [serverId]: 'loading' },
        }));
        const statuses: string[] = [];
        const hook = await renderHook(() => {
            const preview = useFilePreviewSource({
                source: { kind: 'session', sessionId: fixture.session.id, filePath: 'offline.png' },
                enabled: true, cacheKey: 'offline-file', sizeBytes: 3,
            });
            statuses.push(preview.status);
            return preview;
        });
        expect(new Set(statuses)).toEqual(new Set(['loading']));
        expect(hook.getCurrent().status).toBe('loading');

        await act(async () => fixture.storage.getState().markMachineListSettled(serverId));
        expect(hook.getCurrent()).toMatchObject({ status: 'error', uri: null, errorCode: 'target_unavailable' });
        expect(transfer.prepares).toEqual([]);

        machineOnline = true;
        await act(async () => publishPresence(true));
        expect(hook.getCurrent().status).not.toBe('error');
        pendingMachineReads = null;
        machineReads.resolve();
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('loaded'));
        expect(transfer.prepares).toHaveLength(1);
        await hook.unmount();
    });

    it('loads an opaque staged composer image through the incumbent preview cache without resolving a session workspace path', async () => {
        // Composer inspection uses the direct Machine carrier. This test exercises its native host.
        Platform.OS = 'macos';
        const handle: ComposerContentHandleV1 = {
            v: 1, id: 'stage_42', executionTarget: { serverId: fixture.scope.serverId, machineId: fixture.scope.machineId },
            owner: { pluginId: 'acme.images', localId: 'image' }, mediaKind: 'image',
            mimeType: 'image/png', name: 'incident.png', sizeBytes: 3, sha256: 'a'.repeat(64),
        };
        const { projectComposerAttachmentRowItems } = await import('@/components/sessions/composer/composerAttachmentProjection');
        const { Modal } = await import('@/modal');
        const attachment = {
            v: 1 as const, instanceId: 'image-42', attachment: handle.owner, key: '42', value: {},
            presentation: { label: 'Incident image', typeLabel: 'Image' }, availability: { status: 'ready' as const },
            content: { kind: 'stagedMedia' as const, handle },
        };
        const row = projectComposerAttachmentRowItems({ attachments: [attachment], entriesById: {
            'acme.images/image': { id: 'acme.images/image', pluginId: 'acme.images', identity: handle.owner,
                occurrenceId: 'images-current', definition: { id: 'image', title: 'Image', icon: 'file', cardinality: 'many',
                    valueSchema: { type: 'object' }, display: { kind: 'media', media: 'image' },
                    preview: { kind: 'host', presentation: 'image' } } },
        } })[0]!;
        row.onPress?.();
        const openedStage = vi.mocked(Modal.show).mock.lastCall?.[0];
        const stageProps = openedStage && 'props' in openedStage ? openedStage.props : undefined;
        expect(stageProps).toMatchObject({ items: [{ kind: 'image', alphaCapable: true,
            source: { source: { kind: 'composerStage', handle } } }] });
        fixture.storage.getState().applySessions([{ ...fixture.session, metadata: null }]);
        const hook = await renderHook(({ staged }: { staged: ComposerContentHandleV1 }) => useFilePreviewSource({
            enabled: true, source: { kind: 'composerStage', handle: staged },
        }), { initialProps: { staged: handle } });
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('loaded'));
        expect(transfer.prepares.map((request) => request.payload)).toEqual([{
            t: 'composer_media_stage_inspect_v1', handle, offset: 0, maxBytes: 3,
        }]);
        expect(files.get(hook.getCurrent().uri!)?.chunks.flatMap((chunk) => [...chunk])).toEqual([97, 98, 99]);
        // A replacement opaque stage is cancelled at the real HTTP boundary,
        // not inferred from a settled request's already-disposed signal.
        const gate = transfer.deferNextOpen();
        await hook.rerender({ staged: { ...handle, id: 'stage_43', sha256: 'b'.repeat(64) } });
        await vi.waitFor(() => expect(transfer.prepares).toHaveLength(2));
        await vi.waitFor(() => expect(transfer.httpRequests.filter((request) => request.url.endsWith('/open'))).toHaveLength(2));
        const pendingRequest = transfer.httpRequests.at(-1)!;
        await hook.unmount();
        expect(pendingRequest.signal?.aborted).toBe(true);
        gate.resolve();
        await vi.waitFor(() => expect(transfer.activeNativeTunnelIds).toEqual([]));
    });

    it('cleans up a preview source when its transfer resolves after unmount', async () => {
        const gate = transfer.deferNextOpen();
        const hook = await renderHook(() => useFilePreviewSource({
            source: { kind: 'session', sessionId: fixture.session.id, filePath: '.happier/uploads/messages/m1/file.png' },
            enabled: true, cacheKey: null, mimeType: 'image/png', sizeBytes: 3,
        }));
        await vi.waitFor(() => expect(transfer.preparedPaths.some(path => path.endsWith('/open'))).toBe(true));
        expect([...files.values()].some((file) => file.exists)).toBe(true);
        await hook.unmount();
        gate.resolve();
        await vi.waitFor(() => expect([...files.values()].every((file) => !file.exists)).toBe(true));
        // Outcome, not call counts: every sink was closed once and nothing is left in the cache.
        expect([...files.values()].every((file) => file.closed === 1 && !file.exists)).toBe(true);
        expect(transfer.preparedPaths.some(path => path.includes('/chunks/'))).toBe(false);
        await vi.waitFor(() => expect(transfer.activeNativeTunnelIds).toEqual([]));
    });

    it('keeps one in-flight transfer for equivalent workspace scope objects and publishes its URI once', async () => {
        const gate = transfer.deferNextOpen();
        const hook = await renderHook(({ workspaceScope }: { workspaceScope: typeof fixture.scope }) => useFilePreviewSource({
            source: { kind: 'workspace', scope: workspaceScope, filePath: '.happier/uploads/messages/m1/file.png' },
            enabled: true, cacheKey: null, mimeType: 'image/png', sizeBytes: 3,
            cacheScopeId: 'stable-scope',
        }), { initialProps: { workspaceScope: { ...fixture.scope } } });
        await vi.waitFor(() => expect(transfer.prepares).toHaveLength(1));
        await hook.rerender({ workspaceScope: { ...fixture.scope } });
        expect(transfer.prepares).toHaveLength(1);
        gate.resolve();
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('loaded'));
        const uri = hook.getCurrent().uri!;
        expect(files.get(uri)?.exists).toBe(true);
        await hook.unmount();
        await vi.waitFor(() => expect(files.get(uri)?.exists).toBe(false));
        expect(files.get(uri)?.closed).toBe(1);
    });

    it('shares one URI and in-flight transfer between two mounted consumers of the same cache identity', async () => {
        const gate = transfer.deferNextOpen();
        const input = {
            source: { kind: 'workspace' as const, scope: fixture.scope, filePath: 'shared-image.png' }, enabled: true,
            cacheKey: 'two-consumers', mimeType: 'image/png', sizeBytes: 3,
            cacheScopeId: 'shared-workspace',
        };
        const first = await renderHook(() => useFilePreviewSource(input));
        const second = await renderHook(() => useFilePreviewSource(input));
        await vi.waitFor(() => expect(transfer.prepares.length).toBeGreaterThan(0));
        gate.resolve();
        await vi.waitFor(() => expect(first.getCurrent().status).toBe('loaded'));
        await vi.waitFor(() => expect(second.getCurrent().status).toBe('loaded'));
        expect(second.getCurrent().uri).toBe(first.getCurrent().uri);
        expect(transfer.prepares).toHaveLength(1);
        const uri = first.getCurrent().uri!;
        await first.unmount();
        expect(files.get(uri)?.exists).toBe(true);
        await second.unmount();
    });

    it('releases the prior uncached source when the logical file identity changes', async () => {
        const hook = await renderHook(({ filePath }: { filePath: string }) => useFilePreviewSource({
            source: { kind: 'workspace', scope: fixture.scope, filePath }, enabled: true, cacheKey: null, mimeType: 'image/png',
            cacheScopeId: 'identity-scope',
        }), { initialProps: { filePath: '.happier/uploads/messages/m1/first.png' } });
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('loaded'));
        const firstUri = hook.getCurrent().uri!;
        transfer.setPayload(new Uint8Array([97, 98, 99, 100]), 'second.png');
        await hook.rerender({ filePath: '.happier/uploads/messages/m1/second.png' });
        await vi.waitFor(() => expect(hook.getCurrent().status).toBe('loaded'));
        const secondUri = hook.getCurrent().uri!;
        expect(transfer.prepares).toHaveLength(2);
        expect(secondUri).not.toBe(firstUri);
        expect(files.get(firstUri)?.exists).toBe(false);
        expect(files.get(firstUri)?.closed).toBe(1);
        expect(files.get(secondUri)?.chunks.flatMap((chunk) => [...chunk])).toEqual([97, 98, 99, 100]);
        await hook.unmount();
        await vi.waitFor(() => expect(files.get(secondUri)?.exists).toBe(false));
        expect(files.get(secondUri)?.closed).toBe(1);
    });
});
