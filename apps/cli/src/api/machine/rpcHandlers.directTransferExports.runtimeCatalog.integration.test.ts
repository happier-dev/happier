import { describe, expect, it, vi } from 'vitest';

import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { registerMachineRpcHandlers } from './rpcHandlers';
import { RpcHandlerManager } from '../rpc/RpcHandlerManager';
import type { RpcHandlerContext } from '../rpc/types';
import { createDirectPeerTransferRegistry } from '@/machines/transfer/directPeerTransport';
import { createOwnerFilesystemEffectAdmission, createOwnerRpcHandlerContext } from '@/rpc/handlers/encryptedRpc.testkit';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';

type Handler = (data: unknown, context?: RpcHandlerContext) => Promise<unknown>;

function createRpcHandlerManager(): { handlers: Map<string, Handler>; registerHandler: (method: string, handler: Handler) => void } {
    const handlers = new Map<string, Handler>();
    return {
        handlers,
        registerHandler(method, handler) {
            handlers.set(method, handler);
        },
    };
}

describe('rpcHandlers (direct transfer exports)', () => {
    it('registers the direct transfer export prepare handler when available', () => {
        const mgr = createRpcHandlerManager();

        registerMachineRpcHandlers({
            rpcHandlerManager: mgr as any,
            handlers: {
                spawnSession: async () => ({ type: 'error', errorCode: 'unknown', errorMessage: 'not implemented' }) as any,
                stopSession: async () => true,
                requestShutdown: () => {},
                directTransferExport: {
                    prepareExportSession: async () => ({
                        transferId: 'transfer-1',
                        endpointCandidates: [],
                        expiresAt: 5_000,
                    }),
                    releaseExportSession: () => undefined,
                },
            },
        });

        expect(mgr.handlers.has(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE)).toBe(true);
        expect(mgr.handlers.has(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE)).toBe(true);
    });

    it('releases recording bytes for the admitted requester and preserves them for a different requester', async () => {
        const mgr = createRpcHandlerManager();
        const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {} });
        vi.spyOn(rpcHandlerManager, 'registerHandler').mockImplementation((method, handler) => {
            mgr.handlers.set(method, async (data, context) => await handler(data, context));
        });
        const registry = createDirectPeerTransferRegistry({ advertisedPort: 46001 });
        const transferId = 'recording-transfer';
        const requester = 'recording-requester';
        registry.publishTransfer({ transferId, requesterAccountId: requester, payload: Buffer.from('recording bytes') });
        const registration = registerMachineRpcHandlers({
            rpcHandlerManager,
            handlers: {
                spawnSession: async () => { throw new Error('Unexpected spawn'); },
                stopSession: async () => true,
                requestShutdown: () => {},
                directTransferExport: {
                    prepareExportSession: async () => { throw new Error('Already published'); },
                    releaseExportSession: (id, scope, context) => {
                        registry.clearPublishedTransfer(id, scope, context?.machineAdmission?.actorAccountId);
                    },
                },
            },
            deps: { filesystemEffectAdmission: createFilesystemEffectAdmission({
                readAgentIsolation: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
                resolveHomeServerIdentityId: async () => 'home',
                resolveHostIdentity: async () => ({ custodianAccountId: 'installed-owner', machineId: 'machine', installationId: 'installation' }),
            }) },
        });
        const context = (actorAccountId: string): RpcHandlerContext => ({
            signal: new AbortController().signal,
            callerAuthority: 'account_automation',
            verifyMachineAdmissionCurrent: async () => true,
            machineAdmission: { actorAccountId, custodianAccountId: 'installed-owner', machineId: 'machine',
                installationId: 'installation', role: 'use', encryptionMode: 'plain' },
        });
        const release = mgr.handlers.get(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE)!;
        try {
            await expect(release({ transferId }, context('another-requester'))).resolves.toEqual({ success: true });
            expect(registry.hasPublishedTransfers()).toBe(true);
            await expect(release({ transferId }, context(requester))).resolves.toEqual({ success: true });
            expect(registry.hasPublishedTransfers()).toBe(false);
            await expect(release({ transferId }, context(requester))).resolves.toEqual({ success: true });
        } finally {
            await registration.dispose();
            await registry.dispose();
        }
    });

    it('delegates Found skill export prepare through the registered direct transfer export handler', async () => {
        const prepareExportSession = vi.fn(async () => ({
            transferId: 'transfer-1',
            endpointCandidates: [
                {
                    kind: 'http' as const,
                    url: 'http://127.0.0.1:46001/machine-transfers/direct/transfer-1',
                    expiresAt: 5_000,
                },
            ],
            expiresAt: 5_000,
        }));
        const mgr = createRpcHandlerManager();

        registerMachineRpcHandlers({
            rpcHandlerManager: mgr as any,
            handlers: {
                spawnSession: async () => ({ type: 'error', errorCode: 'unknown', errorMessage: 'not implemented' }) as any,
                stopSession: async () => true,
                requestShutdown: () => {},
                directTransferExport: {
                    prepareExportSession,
                },
            },
        });

        const handler = mgr.handlers.get(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE);
        if (!handler) {
            throw new Error('expected direct transfer export prepare handler');
        }

        await expect(handler({
            t: 'prompt_asset_download_v1',
            path: '/skills/writer',
        })).resolves.toEqual({
            success: true,
            transferId: 'transfer-1',
            endpointCandidates: [
                {
                    kind: 'http',
                    url: 'http://127.0.0.1:46001/machine-transfers/direct/transfer-1',
                    expiresAt: 5_000,
                },
            ],
            expiresAt: 5_000,
        });
        expect(prepareExportSession).toHaveBeenCalledWith({
            t: 'prompt_asset_download_v1',
            path: '/skills/writer',
        }, undefined, undefined);
    });

    it('delegates prompt registry export prepare through the registered direct transfer export handler', async () => {
        const prepareExportSession = vi.fn(async () => ({
            transferId: 'transfer-2',
            endpointCandidates: [
                {
                    kind: 'http' as const,
                    url: 'http://127.0.0.1:46001/machine-transfers/direct/transfer-2',
                    expiresAt: 7_500,
                },
            ],
            expiresAt: 7_500,
        }));
        const mgr = createRpcHandlerManager();

        registerMachineRpcHandlers({
            rpcHandlerManager: mgr as any,
            handlers: {
                spawnSession: async () => ({ type: 'error', errorCode: 'unknown', errorMessage: 'not implemented' }) as any,
                stopSession: async () => true,
                requestShutdown: () => {},
                directTransferExport: {
                    prepareExportSession,
                },
            },
        });

        const handler = mgr.handlers.get(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE);
        if (!handler) {
            throw new Error('expected direct transfer export prepare handler');
        }

        await expect(handler({
            t: 'prompt_registry_download_v1',
            sourceId: 'skills_sh:featured',
            itemId: 'skills_sh:featured:item-1',
            version: '1'.repeat(40),
            kind: 'skill',
        })).resolves.toEqual({
            success: true,
            transferId: 'transfer-2',
            endpointCandidates: [
                {
                    kind: 'http',
                    url: 'http://127.0.0.1:46001/machine-transfers/direct/transfer-2',
                    expiresAt: 7_500,
                },
            ],
            expiresAt: 7_500,
        });
        expect(prepareExportSession).toHaveBeenCalledWith({
            t: 'prompt_registry_download_v1',
            sourceId: 'skills_sh:featured',
            itemId: 'skills_sh:featured:item-1',
            version: '1'.repeat(40),
            kind: 'skill',
        }, undefined, undefined);
    });

    it('delegates workspace file export prepare through the registered direct transfer export handler', async () => {
        const prepareExportSession = vi.fn(async () => ({
            transferId: 'transfer-3',
            endpointCandidates: [
                {
                    kind: 'http' as const,
                    url: 'http://127.0.0.1:46001/machine-transfers/direct/transfer-3',
                    expiresAt: 9_000,
                },
            ],
            expiresAt: 9_000,
            name: 'hello.txt',
            sizeBytes: 5,
        }));
        const mgr = createRpcHandlerManager();
        const context = createOwnerRpcHandlerContext('machine');
        const scope = { requesterAccountId: 'owner', rootPath: '/repo' };
        const createFilesystemTransferScope = vi.fn(() => scope);

        registerMachineRpcHandlers({
            rpcHandlerManager: mgr as any,
            handlers: {
                spawnSession: async () => ({ type: 'error', errorCode: 'unknown', errorMessage: 'not implemented' }) as any,
                stopSession: async () => true,
                requestShutdown: () => {},
                directTransferExport: {
                    prepareExportSession,
                },
            },
            deps: { filesystemEffectAdmission: createOwnerFilesystemEffectAdmission(), createFilesystemTransferScope },
        });

        const handler = mgr.handlers.get(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE);
        if (!handler) {
            throw new Error('expected direct transfer export prepare handler');
        }

        await expect(handler({
            t: 'workspace_file_download_v1',
            workingDirectory: '/repo',
            path: '/repo/hello.txt',
            asZip: false,
        }, context)).resolves.toEqual({
            success: true,
            transferId: 'transfer-3',
            endpointCandidates: [
                {
                    kind: 'http',
                    url: 'http://127.0.0.1:46001/machine-transfers/direct/transfer-3',
                    expiresAt: 9_000,
                },
            ],
            expiresAt: 9_000,
            name: 'hello.txt',
            sizeBytes: 5,
        });
        expect(prepareExportSession).toHaveBeenCalledWith({
            t: 'workspace_file_download_v1',
            workingDirectory: '/repo',
            path: '/repo/hello.txt',
            asZip: false,
        }, scope, context);
        expect(createFilesystemTransferScope).toHaveBeenCalledWith('/repo', context);
    });

    it('delegates a bounded Composer media inspection to the same direct export prepare owner', async () => {
        const prepareExportSession = vi.fn(async () => ({
            transferId: 'composer-inspection-1',
            endpointCandidates: [],
            expiresAt: 9_000,
            name: 'camera.png',
            sizeBytes: 2,
        }));
        const mgr = createRpcHandlerManager();
        registerMachineRpcHandlers({
            rpcHandlerManager: mgr as any,
            handlers: {
                spawnSession: async () => ({ type: 'error', errorCode: 'unknown', errorMessage: 'not implemented' }) as any,
                stopSession: async () => true,
                requestShutdown: () => {},
                directTransferExport: { prepareExportSession },
            },
        });
        const handler = mgr.handlers.get(RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE);
        if (!handler) throw new Error('expected direct transfer export prepare handler');
        const request = {
            t: 'composer_media_stage_inspect_v1',
            handle: {
                v: 1,
                id: 'opaque-content-1',
                executionTarget: { serverId: 'server-b', machineId: 'machine-b' },
                owner: { pluginId: 'com.example.media', localId: 'composer' },
                mediaKind: 'image',
                mimeType: 'image/png',
                name: 'camera.png',
                sizeBytes: 5,
                sha256: 'a'.repeat(64),
            },
            offset: 2,
            maxBytes: 2,
        } as const;

        await expect(handler(request)).resolves.toMatchObject({
            success: true,
            transferId: 'composer-inspection-1',
            name: 'camera.png',
            sizeBytes: 2,
        });
        expect(prepareExportSession).toHaveBeenCalledWith(request, undefined, undefined);
    });
});
