import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { expect, it, vi } from 'vitest';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { createPluginAccountBundledSelectionV1, resolvePluginAccountExecutionSelectionV1 } from '@happier-dev/protocol/plugins/availability';
import { computeSha256HexDigest, type PluginApi } from '@happier-dev/plugin-sdk';
import { readStructuredMessageActionRoutingV1 } from '@happier-dev/protocol/plugins/actions/daemonInvocationV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonPluginStructuredMessageActionExecuteResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { TransferSessionStore } from '@happier-dev/transfers/node';
import { authorizeMachineRpcRequest, type MachineRpcAdmissionBoundary } from '@/api/machine/machineRpcAuthorization';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { configuration } from '@/configuration';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createWorktreeReadTransferHost } from '@/transfers/worktreeReadTransfer';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { DESIGN_ACTION_IDS } from '@happier-dev/plugins-design/action-ids';
import { manifest } from '@happier-dev/plugins-design/manifest';
import { designRepoActions } from '../../../../../packages/plugins/design/src/actions/designRepoActions';
import { DesignRepoAssetChunkResultSchema, DesignRepoReadResultSchema } from '../../../../../packages/plugins/design/src/actions/designRepoContracts';
import { copyDesignWorkToRepo } from '../../../../../packages/plugins/design/src/actions/designRepoWork';
import { createDesignPackageAssetV1 } from '../../../../../packages/plugins/design/src/artifacts/designPackageV1';
import { DesignWorkV1Schema } from '../../../../../packages/plugins/design/src/artifacts/designWorkV1';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from './fileSystem/accessPolicy/filesystemAccessPolicy';
import { openLocalWorktreeCheckout } from './fileSystem/worktreeCheckout';
import { registerDaemonContributionRegistryProjectionHandler } from './daemonContributionRegistryProjection';

it('reopens and saves a two-picture repository Design through Home Machine admission', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-design-machine-checkout-'));
    const serverIdentityId = 'srv_design-home';
    const machineId = 'design-machine';
    const installationId = 'design-installation';
    const accountId = 'design-owner';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`;
    const ref = { kind: 'repo', machineId, workspaceId: 'design-project', path: '.happier/designs/launch/work.json' } as const;
    const projectRows = [createPlainProjectAccountRefRow({
        id: ref.workspaceId, serverId: serverIdentityId, machineId, rootPath, createdAtMs: 1,
    })];
    // Home supplies the requester-scoped workspace rows. The receiver checks the Home Machine receipt separately.
    const httpGet = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', updatedAt: 0 } });
    const httpPost = vi.spyOn(axios, 'post').mockImplementation(async (url, body) =>
        projectAccountRowsReadHttpResponse(projectRows, String(url), body));
    const store = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs });
    const transfers = createWorktreeReadTransferHost(store);
    let fixture: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
    try {
        execFileSync('git', ['init', '-q', rootPath]);
        const checkout = await openLocalWorktreeCheckout({ rootPath, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
        if (!checkout) throw new Error('Expected Git checkout');
        const pictures = [
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOQkZkGAAEmAM+LNmlQAAAAAElFTkSuQmCC',
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPYkpwMAANJAXuvxcEvAAAAAElFTkSuQmCC',
        ].map(value => createDesignPackageAssetV1('image/png', Buffer.from(value, 'base64')));
        const work = DesignWorkV1Schema.parse({
            v: 1, kind: 'design_work.v1', roots: ['Frame'], breakpoints: [1200],
            nodes: { Frame: { kind: 'frame', title: 'Frame', children: [] } },
            frames: { Frame: { frameId: 'Frame', frameRevision: 1, styles: {}, stylesheet: '',
                layerTree: { roots: ['title', 'first', 'second'], nodes: {
                    title: { kind: 'text', text: 'Before' },
                    ...Object.fromEntries(['first', 'second'].map((id, index) => [id, {
                        kind: 'element', namespace: 'html', tag: 'img', attributes: {}, styles: {}, children: [],
                        assetId: pictures[index]!.assetId,
                    }])),
                } },
            } },
            viewports: [], themeModes: [], assets: pictures.map(picture => picture.assetId),
        });
        await copyDesignWorkToRepo(checkout, { ref, title: 'Launch', work, media: { assets: pictures } });
        const textRef = { ...ref, path: '.happier/designs/text/work.json' };
        const frame = work.frames.Frame!;
        await copyDesignWorkToRepo(checkout, { ref: textRef, title: 'Text only', work: { ...work, assets: [],
            frames: { Frame: { ...frame, layerTree: { roots: ['title'], nodes: { title: frame.layerTree!.nodes.title! } } } },
        } });

        const repoActions = [DESIGN_ACTION_IDS.repoRead, DESIGN_ACTION_IDS.repoSave] as const;
        fixture = await createAuthoredAdmittedPluginRuntimeFixture({
            plugins: [{
                manifest: createPluginManifestV2Fixture({ id: manifest.id, version: manifest.version, hostAccess: manifest.hostAccess,
                    contributes: { actions: manifest.contributes.actions.filter(action => repoActions.some(id => id === action.id)) },
                }),
                files: { 'daemon.mjs': 'export function activate() {}' },
                instantiateCommittedModule: () => ({ activate(api: PluginApi) {
                    for (const id of repoActions) api.actions.register(id, designRepoActions[id].run);
                } }),
            }],
            runtimeOptions: {
                scopedActionRuntime: { credentials: { token, encryption: null }, actionsSettingsProvider: createActionSettingsProvider() },
                externalActionHomeBinding: { serverIdentityId, externalActionMachineInstallationId: installationId },
                resolveCurrentMachineId: () => machineId,
                resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId, machineId }),
                worktreeReadTransfers: transfers,
                async openWorktreeCheckout({ rootPath, context, signal, retainCleanup }) {
                    if (!retainCleanup) throw new Error('Expected invocation lifetime');
                    return transfers.open({ context, signal, retainCleanup,
                        open: transferSignal => openLocalWorktreeCheckout({ rootPath, signal: transferSignal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY }),
                    });
                },
            },
        });
        const registry = fixture.registry;
        const selection = resolvePluginAccountExecutionSelectionV1({
            pluginId: manifest.id, intentRead: null, bundled: createPluginAccountBundledSelectionV1({ packageName: '@happier-dev/plugins-design', manifest }),
        });
        if (selection.kind !== 'available') throw new Error('Expected bundled Design Account Action');
        const occurrenceId = registry.readPluginOccurrenceId?.(manifest.id);
        if (!occurrenceId) throw new Error('Expected admitted Design occurrence');
        const boundary: MachineRpcAdmissionBoundary = {
            machineId,
            resolveInstallationId: () => installationId,
            resolveCustodianAccountId: async () => accountId,
            resolveHomeServerIdentityId: async () => serverIdentityId,
            verifyMachineAdmission: async () => true,
        };
        const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger: () => {},
            authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, boundary, source),
        });
        registerDaemonContributionRegistryProjectionHandler(rpc, {
            resolveRuntimeRegistry: async () => registry,
            resolveInstalledPackages: async () => [],
            resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId, machineId }),
            resolveAccountPluginExecutionSelection: async () => selection,
        });
        const method = RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE;
        const call = (localId: typeof repoActions[number], input: unknown, actorAccountId = accountId) => {
            const params = { machineId, qualifiedActionId: buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId }),
                expectedContributorOccurrenceId: occurrenceId, executionSurface: 'ui',
                invocation: { kind: 'clientPluginAction', clientActionBinding: { pluginId: manifest.id, pluginVersion: manifest.version,
                    contributionLocalId: localId === DESIGN_ACTION_IDS.repoRead ? DESIGN_ACTION_IDS.read : DESIGN_ACTION_IDS.update,
                    occurrenceId: 'design-account-occurrence', sourceCustody: selection.sourceCustody } },
                input };
            return rpc.handleRequest({ method: `${machineId}:${method}`, callerAuthority: 'present_user',
                machineAdmission: { actorAccountId, custodianAccountId: accountId, machineId, installationId, role: 'manage', encryptionMode: 'plain',
                    structuredMessageRouting: readStructuredMessageActionRoutingV1(method, params) ?? undefined },
                params }, undefined, 'authenticated_home_socket');
        };
        const run = async (id: typeof repoActions[number], input: unknown) => {
            const response: unknown = await call(id, input);
            expect(response, JSON.stringify(response)).toMatchObject({ ok: true });
            const parsed = DaemonPluginStructuredMessageActionExecuteResponseSchema.parse(response);
            if (!parsed.ok) throw new Error(parsed.code);
            return parsed.result;
        };
        const open = async () => {
            const opened = DesignRepoReadResultSchema.parse(await run(DESIGN_ACTION_IDS.repoRead, { ref, includeAssets: 'scene' }));
            const transfer = opened.media?.transfer;
            if (!transfer) throw new Error('Expected repository media custody');
            for (const picture of pictures) {
                const chunk = DesignRepoAssetChunkResultSchema.parse(await run(DESIGN_ACTION_IDS.repoRead, {
                    ref, assetChunk: { transferId: transfer.id, path: transfer.paths[picture.assetId], assetId: picture.assetId,
                        mime: picture.mime, offset: 0, length: picture.bytes.byteLength, expectedHash: computeSha256HexDigest(picture.bytes) },
                }));
                expect(Buffer.from(chunk.base64, 'base64')).toEqual(Buffer.from(picture.bytes));
            }
            await run(DESIGN_ACTION_IDS.repoRead, { ref, assetTransferClose: transfer.id });
            return opened;
        };

        expect(await call(DESIGN_ACTION_IDS.repoRead, { ref, includeAssets: 'scene' }, 'outside-account'))
            .toMatchObject({ ok: false, code: 'source_unavailable' });
        const text = DesignRepoReadResultSchema.parse(await run(DESIGN_ACTION_IDS.repoRead, { ref: textRef, includeAssets: 'scene' }));
        expect(text.title).toBe('Text only');
        expect(text.media).toBeUndefined();
        const opened = await open();
        const original = opened.work.frames.Frame!;
        const edited = { ...opened.work, frames: { Frame: { ...original, frameRevision: original.frameRevision + 1,
            layerTree: { ...original.layerTree!, nodes: { ...original.layerTree!.nodes, title: { kind: 'text', text: 'After' } } },
        } } };
        await run(DESIGN_ACTION_IDS.repoSave, { ref, before: opened.work, work: edited, repoSaveBasis: opened.repoSaveBasis });
        expect((await open()).work.frames.Frame!.layerTree?.nodes.title).toMatchObject({ text: 'After' });
    } finally {
        httpGet.mockRestore();
        httpPost.mockRestore();
        await fixture?.dispose();
        await store.dispose();
        await rm(rootPath, { recursive: true, force: true });
    }
});
