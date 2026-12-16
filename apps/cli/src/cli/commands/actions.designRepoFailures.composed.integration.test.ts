import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PluginAccountStorageReadResponseV1Schema } from '@happier-dev/protocol/plugins/data/accountKvV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastify from 'fastify';
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentReadActionOutputV1Schema,
    PluginAvailabilityIntentsListActionInputV1Schema, PluginAvailabilityIntentsListActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design';
import type { RpcHandler } from '@/api/rpc/types';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { acquireAuthoritativePluginRuntimeRegistryLease, tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { createCommittedContributedActionDefinitionLister, createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { resolveSessionMetadataCryptoFromCredentials } from '@/session/transport/encryption/sessionEncryptionContext';
import { readCurrentMountedAccountPluginExecutionSelection } from '@/plugins/runtime/accountPluginActivationSource';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { DesignWorkV1Schema } from '../../../../../packages/plugins/design/src/artifacts/designWorkV1';
import { copyDesignWorkToRepo } from '../../../../../packages/plugins/design/src/actions/designRepoWork';
import { DESIGN_REPO_MANIFEST, DesignRepoSaveBasisSchema } from '../../../../../packages/plugins/design/src/actions/designRepoContracts';
import { handleActionsCommand } from './actions';
import { prepareSourceCliPluginUiArtifacts } from '../../../scripts/prepareSourcePluginUiArtifacts.mjs';

const { machineRpc } = vi.hoisted(() => ({ machineRpc: vi.fn() }));
vi.mock('@/session/transport/rpc/machineRpc', async importOriginal => ({
    ...await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>(),
    // Replace only the network carrier; RPC producers and receiving handlers run.
    callExactMachineRpc: machineRpc,
}));

beforeAll(async () => {
    // Source tests do not publish bundled Account artifacts automatically. Run
    // the real source compiler before discovery reads the bundled graph.
    const prepared = await prepareSourceCliPluginUiArtifacts({
        repoRoot: fileURLToPath(new URL('../../../../../', import.meta.url)),
        workspaceNames: ['plugins-design'],
    });
    expect(prepared).toMatchObject({ pluginFailures: [] });
});

it('preserves actual repo causes through public Account Design Actions, daemon RPC, and CLI JSON', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-design-cli-'));
    const app = fastify();
    const serverId = 'srv_design_cli';
    const origin = 'https://design-cli.test';
    const machineId = 'design-machine';
    const requesterId = 'design-requester';
    const installedId = 'machine-custodian';
    const credentials = (accountId: string) => ({ token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null });
    onTestFinished(async () => { vi.restoreAllMocks(); process.exitCode = undefined; await app.close(); await rm(root, { force: true, recursive: true }); });
    const selected = join(root, 'selected');
    await mkdir(selected);
    await promisify(execFile)('git', ['init', '--quiet', selected]);
    const ref = { kind: 'repo', machineId, workspaceId: 'selected-checkout', path: '.happier/designs/launch/work.json' } as const;
    const port = await openLocalWorktreeCheckout({ rootPath: selected, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
    if (!port) throw new Error('Temporary checkout unavailable');
    await copyDesignWorkToRepo(port, { ref, title: 'Requester edition', work: DesignWorkV1Schema.parse({
        v: 1, kind: 'design_work.v1', roots: ['frame'], nodes: { frame: { kind: 'frame', title: 'Launch', children: [] } },
        frames: { frame: { frameId: 'frame', frameRevision: 1, styles: {}, stylesheet: '',
            layerTree: { roots: ['title'], nodes: { title: { kind: 'text', text: 'Before' } } } } },
        viewports: [], themeModes: [], assets: [],
    }) });
    // A deliberate requester preference permits this CLI edit without an approval UI.
    const settings = accountSettingsParse({ actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: {
        [formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.update })]: ['cli'],
    } } });
    registerAccountHomeHttp(app, { accountId: requesterId, serverId, settings });
    app.get(`/v1/account/plugin-storage/${encodeURIComponent(DESIGN_PLUGIN_ID)}`, async () =>
        PluginAccountStorageReadResponseV1Schema.parse({ status: 'absent' }));
    const intent = PluginAvailabilityIntentReadActionOutputV1Schema.parse({ availabilityCursor: 1,
        hostingCapability: { enabled: false }, intent: null, release: null, uiArtifacts: [], packageAssets: [] });
    app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'], async () => intent);
    app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'], async request => {
        const input = PluginAvailabilityIntentsListActionInputV1Schema.parse(request.body);
        const ids = input.pluginIds ?? input.knownPluginIds ?? [DESIGN_PLUGIN_ID];
        return PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 1,
            pluginIds: [], intentReads: ids.map(pluginId => ({ pluginId, response: intent })), failedPluginIds: [] });
    });
    const rows = [createPlainProjectAccountRefRow({ id: ref.workspaceId, serverId, machineId, rootPath: selected, createdAtMs: 1 })];
    const accountReads: string[] = [];
    app.post(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/:operation`, async request => {
        const bearer = String(request.headers.authorization).replace('Bearer ', '');
        const accountId: string = JSON.parse(Buffer.from(bearer.split('.')[1]!, 'base64url').toString('utf8')).sub;
        accountReads.push(accountId);
        return projectAccountRowsReadHttpResponse(accountId === requesterId ? rows : [], request.url, request.body).data;
    });
    await app.ready();
    const restoreHttp = installAxiosFastifyAdapter({ app, origin });
    onTestFinished(restoreHttp);
    await runWithServerHttpBaseUrl(origin, async () => {
        const native = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [DESIGN_PLUGIN_ID],
            resolveCurrentMachineId: () => machineId,
            openWorktreeCheckout: ({ rootPath, signal }) => openLocalWorktreeCheckout({ rootPath, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY }),
            scopedActionRuntime: { credentials: credentials(installedId), actionsSettingsProvider: createActionSettingsProvider() },
        } });
        onTestFinished(() => native.dispose());
        const account = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [DESIGN_PLUGIN_ID],
            accountExecution: { credentials: credentials(requesterId), serverUrl: origin, serverId, serverIdentityId: serverId,
                machineId, explicitMachineId: machineId, isCurrent: () => true },
            scopedActionRuntime: { credentials: credentials(requesterId), actionsSettingsProvider: createActionSettingsProvider({ accountSettings: settings }) },
        } });
        onTestFinished(() => account.dispose());
        const handlers = new Map<string, RpcHandler>();
        registerDaemonContributionRegistryProjectionHandler({ registerHandler(method, handler) { handlers.set(method, handler); } }, {
            resolveRuntimeRegistry: async () => native.registry, resolveInstalledPackages: async () => [],
            resolvePluginProjectionExecutionOriginContext: () => ({ serverIdentityId: serverId, machineId }),
            resolveAccountPluginExecutionSelection: pluginId => readCurrentMountedAccountPluginExecutionSelection({
                pluginId, runtime: { credentials: credentials(requesterId), serverHttpBaseUrl: origin, isCurrent: async () => true },
            }),
        });
        machineRpc.mockImplementation(async (request: Parameters<typeof import('@/session/transport/rpc/machineRpc').callExactMachineRpc>[0]) => {
            const handler = handlers.get(request.method);
            if (!handler) throw new Error(`Unexpected Machine RPC ${request.method}`);
            expect(request.credentials.token).toBe(credentials(requesterId).token);
            const target = { kind: 'machine', machineId } as const;
            const wire = request.request;
            const requestId = wire && typeof wire === 'object' && 'requestId' in wire && typeof wire.requestId === 'string'
                ? wire.requestId : 'design-cli-request';
            // Authenticated Machine ingress is the trusted boundary. Its real
            // projection produces the private custody consumed by checkout admission.
            const authorization = await projectRequesterAccountActionAuthorization({ serverIdentityId: serverId,
                authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-ingress-fixture', binding: {
                    accountId: requesterId, custodianAccountId: installedId, authentication: { kind: 'account', tokenEpoch: 0 },
                    accountEncryptionMode: 'plain', serverIdentityId: serverId, machineId, installationId: 'installation',
                    actionId: 'action.invoke', requestId, admittedMachineRole: 'use', target,
                    requestEnvelopeDigest: 'a'.repeat(43),
                } }), bootstrap: { credentials: credentials(requesterId), serverHttpBaseUrl: origin,
                    attribution: { serverId, accountId: requesterId, machineId, installationId: 'installation' }, isCurrent: async () => true },
            });
            if (!authorization) throw new Error('Requester custody did not project');
            return handler(request.request, { signal: new AbortController().signal, verifyMachineAdmissionCurrent: async () => true,
                callerInputAuthorization: authorization,
                machineAdmission: { actorAccountId: requesterId, custodianAccountId: installedId, machineId,
                    installationId: 'installation', role: 'use', encryptionMode: 'plain' },
                localActionContext: { surface: 'cli', authority: 'account_automation', runtimeAccountId: requesterId, serverId, actionRequestId: requestId,
                    externalActionTarget: target, externalActionExecutionAuthorization: authorization },
            });
        });
        const registryScope = { controller: account.controller, happyHomeDir: account.happyHomeDir };
        const listContributedActionDefinitions = createCommittedContributedActionDefinitionLister({
            tryAcquireRuntimeRegistryLease: () => tryAcquireAuthoritativePluginRuntimeRegistryLease(registryScope),
        });
        const executor = createCliActionExecutor({
            // Same unbound CLI host identity and crypto projection used by
            // createCliActionExecutorFromCredentials before it builds this host.
            sessionId: 'cli-global',
            ...resolveSessionMetadataCryptoFromCredentials(credentials(requesterId)),
            token: credentials(requesterId).token, credentials: credentials(requesterId),
            serverId, serverIdentityId: serverId, serverHttpBaseUrl: origin,
            actionsSettingsProvider: createActionSettingsProvider({ accountSettings: settings }),
            pluginActionExecutionOwner: 'current_process',
            listContributedActionDefinitions,
            invokeContributedAction: createCommittedContributedActionInvoker({
                acquireRuntimeRegistryLease: () => acquireAuthoritativePluginRuntimeRegistryLease(registryScope),
            }),
        });
        let output = '';
        vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...args) => {
            output += String(chunk);
            const callback = args.find(argument => typeof argument === 'function');
            if (typeof callback === 'function') callback();
            return true;
        });
        const invoke = async (localId: string, input: unknown) => {
            output = ''; process.exitCode = undefined;
            await handleActionsCommand(['invoke', `${DESIGN_PLUGIN_ID}/actions/${localId}`, '--input-json', JSON.stringify(input), '--json'], {
                readCredentialsFn: async () => credentials(requesterId),
                createExecutorFn: () => ({ execute: executor.execute,
                    resolveSessionTarget: async () => { throw new Error('No Session target in this CLI call'); } }),
            });
            return JSON.parse(output);
        };
        const read = await invoke(DESIGN_ACTION_IDS.read, { ref, includeAssets: false });
        expect(read, JSON.stringify(read)).toMatchObject({ ok: true, data: { title: 'Requester edition' } });
        const basis = DesignRepoSaveBasisSchema.parse(read.data.repoSaveBasis);
        const saved = await invoke(DESIGN_ACTION_IDS.update, { ref, repoSaveBasis: basis, title: 'Saved' });
        expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
        const conflict = await invoke(DESIGN_ACTION_IDS.update, { ref, repoSaveBasis: basis, title: 'Stale' });
        expect(conflict, JSON.stringify(conflict)).toMatchObject({ ok: false, error: { code: 'version_mismatch',
            details: { details: { file: DESIGN_REPO_MANIFEST } } } });
        expect(process.exitCode).toBe(1);
        const unavailable = await invoke(DESIGN_ACTION_IDS.read, { ref: { ...ref, workspaceId: 'unavailable-checkout' } });
        expect(unavailable, JSON.stringify(unavailable))
            .toMatchObject({ ok: false, error: { code: 'source_unavailable' } });
        expect(process.exitCode).toBe(1);
        const frame = Object.keys(basis.files).find(path => path.endsWith('.html'));
        if (!frame) throw new Error('Expected stored frame');
        const framePath = join(selected, '.happier/designs/launch', frame);
        await writeFile(framePath, `${await readFile(framePath, 'utf8')}\n<script>unsafe()</script>\n`);
        const diagnostic = await invoke(DESIGN_ACTION_IDS.read, { ref, includeAssets: false });
        expect(diagnostic, JSON.stringify(diagnostic)).toMatchObject({ ok: true, data: {
            diagnostics: [expect.objectContaining({ code: 'unsupported_markup', file: frame, line: expect.any(Number) })],
        } });
        expect(process.exitCode).toBe(0);
        expect(accountReads.length).toBeGreaterThan(0);
        expect(new Set(accountReads)).toEqual(new Set([requesterId]));
    });
});
