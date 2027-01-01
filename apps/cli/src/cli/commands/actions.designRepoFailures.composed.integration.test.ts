import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { createOtherComputerSignInToken, registerOtherComputerSignInRoute } from '@/testkit/http/otherComputerSignIn';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import { PluginAccountStorageReadResponseV1Schema } from '@happier-dev/protocol/plugins/data/accountKvV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastify, { type FastifyInstance } from 'fastify';
import { Server } from 'socket.io';
import { beforeEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { ACTION_INVOKE_ACTION_ID_V1, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { encodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentReadActionOutputV1Schema,
    PluginAvailabilityIntentsListActionInputV1Schema, PluginAvailabilityIntentsListActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { definePlugin, type JsonValue } from '@happier-dev/plugin-sdk';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { encodePlainArtifactStoredContent, decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import * as persistence from '@/persistence';
import type { StoredCredentials } from '@/persistence';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createDaemonExternalActionContributedApprovalReplay } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { publishAccountActionSettings } from '@/testkit/accountActionSettings';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import { executeAppliedDaemonPluginActionWithController } from '@/plugins/daemon/controlRoutes';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design';
import type { RpcHandler } from '@/api/rpc/types';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { rebindRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { acquireAuthoritativePluginRuntimeRegistryLease, tryAcquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { createCommittedContributedActionDefinitionLister, createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { resolveSessionMetadataCryptoFromCredentials } from '@/session/transport/encryption/sessionEncryptionContext';
import { readCurrentMountedAccountPluginExecutionSelection } from '@/plugins/runtime/accountPluginActivationSource';
import { registerDaemonContributionRegistryProjectionHandler } from '@/rpc/handlers/daemonContributionRegistryProjection';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { registerAccountHomeHttp, registerMachineApprovalDecisionHomeHttp, registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { DesignWorkV1Schema } from '../../../../../packages/plugins/design/src/artifacts/designWorkV1';
import { copyDesignWorkToRepo, openDesignRepoWork } from '../../../../../packages/plugins/design/src/actions/designRepoWork';
import { designArtifactRef } from '../../../../../packages/plugins/design/src/actions/designActions';
import { DESIGN_REPO_MANIFEST, DesignRepoSaveBasisSchema } from '../../../../../packages/plugins/design/src/actions/designRepoContracts';
import { compileActionCliFieldsFromJsonSchema } from '@/cli/actions/fieldCompiler';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { SESSION_MCP_CONTEXT_FILE_ENV } from '@/mcp/runtime/sessionMcpLocalContext';
import { captureStderr, captureStdout, captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { handlePluginCommandCliCommand } from '../pluginCommandContributions';
import { handleActionsCommand, resolveActionDefinitionForCliCompletion } from './actions';
import { prepareSourceCliPluginUiArtifacts } from '../../../scripts/prepareSourcePluginUiArtifacts.mjs';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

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

function registerBundledDesignCommandHome(app: FastifyInstance, accountId: string, serverId: string) {
    const features = registerAccountHomeHttp(app, { accountId, serverId });
    app.get('/v1/features', async () => features);
    app.get('/v1/features/authenticated', async () => features);
    app.get(`/v1/account/plugin-storage/${encodeURIComponent(DESIGN_PLUGIN_ID)}`, async () => ({ status: 'absent' }));
    const bundled = PluginAvailabilityIntentReadActionOutputV1Schema.parse({ availabilityCursor: 1,
        hostingCapability: { enabled: false }, intent: null, release: null, uiArtifacts: [], packageAssets: [] });
    app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'], async () => bundled);
    app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'], async request => {
        const input = PluginAvailabilityIntentsListActionInputV1Schema.parse(request.body);
        const ids = input.pluginIds ?? input.knownPluginIds ?? [DESIGN_PLUGIN_ID];
        return PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 1,
            pluginIds: [], intentReads: ids.map(pluginId => ({ pluginId, response: bundled })), failedPluginIds: [] });
    });
}

it('sends a named Design proposal decision to the signed-in person’s Home', async () => {
    const app = fastify();
    const origin = 'https://design-proposal.test';
    const serverId = 'srv_design_proposal_home';
    const accountId = 'reviewer';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
        session: 'design-terminal', provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
    const proposalRef = { kind: 'discussion', discussion: { serverId, discussionId: 'design-thread' }, messageId: 'proposal' };
    const disposition = { state: 'declined', decidedBy: { accountId, atMs: 42 } };
    registerBundledDesignCommandHome(app, accountId, serverId);
    const decisions: unknown[] = [];
    app.post(CANVAS_EDIT_PROPOSAL_HTTP_PATHS_V1.decline, async (request, reply) => {
        if (request.headers.authorization !== `Bearer ${token}`) return reply.code(401).send({ error: 'invalid_token' });
        decisions.push(request.body);
        return { proposalRef, docEditProposalDispositionV1: disposition };
    });
    const restoreHttp = installAxiosFastifyAdapter({ app, origin });
    const priorExitCode = process.exitCode;
    onTestFinished(async () => { vi.restoreAllMocks(); restoreHttp(); process.exitCode = priorExitCode; await app.close(); });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        const request = new Request(url, init);
        const target = new URL(request.url);
        if (target.origin !== origin) throw new Error(`Unexpected Home ${target.origin}`);
        const response = await app.inject({ url: target.pathname + target.search,
            headers: Object.fromEntries(request.headers), method: request.method as 'GET' });
        return new Response(response.body, { status: response.statusCode });
    });
    await withConfiguredDaemonTestHome({ prefix: 'design-proposal-cli-', env: {
        HAPPIER_SERVER_URL: origin, HAPPIER_WEBAPP_URL: origin, HAPPIER_DAEMON_STARTUP_SOURCE: 'self-restart',
        [SESSION_MCP_CONTEXT_FILE_ENV]: '',
    } }, async () => {
        await persistence.writeCredentialsTokenOnly({ token });
        const args = ['design', 'proposals', 'decide', '--decision', 'decline',
            '--proposal-ref-json', JSON.stringify(proposalRef), '--json'];
        const output = captureStdoutJsonOutput();
        try {
            await handlePluginCommandCliCommand('design', { args, rawArgv: args, terminalRuntime: null });
            const envelope = output.json();
            expect(envelope, JSON.stringify(envelope)).toMatchObject({ ok: true, data: { result: { proposalRef, docEditProposalDispositionV1: disposition } } });
            expect(decisions).toEqual([{ proposalRef }]);
        } finally {
            output.restore();
        }
    });
});

it.each(['yes', 'no', 'headless', 'json'] as const)('presents the Design work create approval (%s)', async mode => {
    const app = fastify();
    const accountId = 'design-writer';
    const serverId = 'srv_design_write_home';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
        session: 'design-terminal', provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
    registerBundledDesignCommandHome(app, accountId, serverId);
    const artifacts = registerPlainArtifactRoutes(app, accountId);
    app.get('/v2/changes', async () => ({ changes: [], nextCursor: 0 }));
    const sockets = new Server(app.server, { path: '/v1/updates' });
    sockets.on('connection', socket => {
        socket.on(SOCKET_RPC_EVENTS.REGISTER, packet => socket.emit(SOCKET_RPC_EVENTS.REGISTERED, packet));
    });
    onTestFinished(async () => { await sockets.close(); await app.close(); });
    const { promise: approvalCreated, resolve: recordApproval } = Promise.withResolvers<string>();
    const writes: unknown[] = [];
    app.addHook('onResponse', async (request, reply) => {
        if (request.method !== 'POST' || request.url !== '/v1/artifacts' || reply.statusCode >= 300) return;
        if (!request.body || typeof request.body !== 'object' || !('id' in request.body)) return;
        const artifactId = String(request.body.id);
        const row = artifacts.read(artifactId);
        const header = row && decodePlainArtifactStoredContent(row.header);
        if (!header || typeof header !== 'object' || !('kind' in header)) return;
        if (header.kind === APPROVAL_ARTIFACT_KINDS_V1.targetAction) recordApproval(artifactId);
        if (header.kind === DESIGN_WORK_ARTIFACT_KIND_V1) writes.push(header);
    });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    await withConfiguredDaemonTestHome({ prefix: 'design-write-cli-', env: {
        HAPPIER_SERVER_URL: origin, HAPPIER_WEBAPP_URL: origin, HAPPIER_DAEMON_STARTUP_SOURCE: 'self-restart',
        [SESSION_MCP_CONTEXT_FILE_ENV]: '',
    } }, async () => {
        await persistence.writeCredentialsTokenOnly({ token });
        const terminal = mode === 'yes' || mode === 'no';
        const input = Object.assign(new PassThrough(), { isTTY: terminal });
        const stdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin);
        const stderrTty = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY');
        Object.defineProperty(process.stderr, 'isTTY', { configurable: true, value: terminal });
        const stderr = captureStderr();
        const stdout = captureStdout();
        const errorOutput = vi.spyOn(console, 'error').mockImplementation(message => {
            process.stderr.write(String(message) + '\n');
        });
        const priorExitCode = process.exitCode;
        const stop = new AbortController();
        const title = 'Terminal approval design';
        const args = ['design', 'work', 'create', '--title', title, ...(mode === 'json' ? ['--json'] : [])];
        const command = handlePluginCommandCliCommand('design', { args, rawArgv: args, terminalRuntime: null, signal: stop.signal });
        try {
            const artifactId = await Promise.race([approvalCreated, command.then(() => {
                throw new Error(`The command exited before asking for approval: ${stdout.text()} ${stderr.text()}`);
            })]);
            // Wait for the user-facing output before supplying any answer. Cancel the
            // invocation in finally so a silent waiter fails without hanging the suite.
            if (mode === 'json') {
                await expect.poll(() => stderr.text(), { timeout: 5000 }).toContain('approval_request_created');
                const notice = stderr.text().split('\n').find(line => line.includes('approval_request_created'));
                expect(JSON.parse(notice!)).toMatchObject({ ok: true, kind: 'plugin_command', data: {
                    kind: 'approval_request_created', artifactId, actionId: ACTION_INVOKE_ACTION_ID_V1,
                } });
            } else if (terminal) {
                await expect.poll(() => stderr.text(), { timeout: 5000 }).toMatch(/Approve this Action\?/i);
            } else {
                await expect.poll(() => stderr.text(), { timeout: 5000 }).toMatch(/approve in the app/i);
                expect(stderr.text()).toContain(artifactId);
            }
            expect(writes).toEqual([]);
            if (terminal) {
                input.write(`${mode}\n`);
                await command;
                if (mode === 'yes') {
                    expect(writes).toEqual([expect.objectContaining({ title })]);
                } else {
                    expect(process.exitCode).toBe(1);
                    expect(writes).toEqual([]);
                }
            }
        } finally {
            stop.abort();
            await command;
            errorOutput.mockRestore();
            stdout.restore();
            stderr.restore();
            stdin.mockRestore();
            input.destroy();
            if (stderrTty) Object.defineProperty(process.stderr, 'isTTY', stderrTty);
            else Reflect.deleteProperty(process.stderr, 'isTTY');
            process.exitCode = priorExitCode;
        }
        if (!terminal) expect(writes).toEqual([]);
    });
});

it('preserves repo failures and admits retained Explore and Keep best through public Design Actions and CLI JSON', async () => {
    onTestFinished(() => {
        vi.unstubAllEnvs();
    });
    const root = await mkdtemp(join(tmpdir(), 'happier-design-cli-'));
    const app = fastify();
    const serverId = 'srv_design_cli';
    const origin = 'https://design-cli.test';
    const machineId = 'design-machine';
    const requesterId = 'design-requester';
    const installedId = 'machine-custodian';
    const credentials = (accountId: string) => ({ token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null });
    const decidingCredentials = {
        token: `e30.${Buffer.from(JSON.stringify({ sub: requesterId, session: 'approval-terminal', tokenEpoch: 1,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`,
        encryption: null,
        credentialProvenance: 'stored_session' as const,
    };
    onTestFinished(async () => { vi.restoreAllMocks(); process.exitCode = undefined; await app.close(); await rm(root, { force: true, recursive: true }); });
    const selected = join(root, 'selected');
    await mkdir(selected);
    await promisify(execFile)('git', ['init', '--quiet', selected]);
    const ref = { kind: 'repo', machineId, workspaceId: 'selected-checkout', path: '.happier/designs/launch/work.json' } as const;
    const port = await openLocalWorktreeCheckout({ rootPath: selected, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
    if (!port) throw new Error('Temporary checkout unavailable');
    const draft = DesignWorkV1Schema.parse({
        v: 1, kind: 'design_work.v1', roots: ['frame'], nodes: { frame: { kind: 'frame', title: 'Launch', children: [] } },
        frames: { frame: { frameId: 'frame', frameRevision: 1, styles: {}, stylesheet: '',
            layerTree: { roots: ['title'], nodes: { title: { kind: 'text', text: 'Before' } } } } },
        viewports: [], themeModes: [], assets: [],
    });
    await copyDesignWorkToRepo(port, { ref, title: 'Requester edition', work: draft });
    // The requester waives CLI confirmation for these Actions to exercise their handlers.
    const settings = accountSettingsParse({ actionsSettingsV1: { v: 1, actions: {
        [formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.copyToAccount })]: { approvalRequiredSurfaces: ['plugin'] },
        [formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.copyToRepo })]: { approvalRequiredSurfaces: ['plugin'] },
    }, approvalWaivedSurfaces: {
        [formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.update })]: ['cli'],
        [formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.panelStart })]: ['cli'],
        [formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.panelSaveVariant })]: ['cli'],
    } } });
    const features = registerAccountHomeHttp(app, { accountId: requesterId, serverId, settings });
    app.get('/v1/features', async () => features);
    app.get('/v1/features/authenticated', async () => features);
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
    const artifacts = registerPlainArtifactRoutes(app, requesterId);
    const artifactWrites: string[] = [];
    const artifactAccounts: string[] = [];
    let nextApprovalCreated: ((artifactId: string) => void) | undefined;
    app.addHook('preHandler', async request => {
        if (!request.url.startsWith('/v1/artifacts')) return;
        const token = request.headers.authorization;
        if (token) artifactAccounts.push(token);
    });
    app.addHook('onResponse', async (request, reply) => {
        if (request.method !== 'POST' || reply.statusCode >= 300) return;
        if (request.url === '/v1/artifacts' && request.body && typeof request.body === 'object' && 'id' in request.body) {
            const id = String(request.body.id);
            artifactWrites.push(id);
            const row = artifacts.read(id);
            const header = row && decodePlainArtifactStoredContent(row.header);
            if (header && typeof header === 'object' && 'kind' in header && header.kind === APPROVAL_ARTIFACT_KINDS_V1.targetAction) {
                nextApprovalCreated?.(id);
            }
        }
    });
    app.get('/v2/changes', async () => ({ changes: [], nextCursor: 0 }));
    const installation = await readOrCreateInstallationIdentity(join(root, 'installation.json'));
    const installedCredentials = credentials(installedId);
    const machine = {
        id: machineId, kind: 'persistent', active: true, installationId: installation.installationId,
        installationPublicKey: Buffer.from(installation.publicKey, 'base64url').toString('base64'), installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(installation),
        revokedAt: null, replacedByMachineId: null,
        access: { custodian: { accountId: installedId, displayName: 'Machine custodian' },
            role: 'manage', resourceMode: 'plain', accessState: 'ready' },
    };
    const readGrantedMachine = (authorization: string | undefined) =>
        authorization === `Bearer ${decidingCredentials.token}` || authorization === `Bearer ${installedCredentials.token}`;
    app.get('/v1/machines', async request => readGrantedMachine(request.headers.authorization) ? [machine] : []);
    app.get(`/v1/machines/${machineId}`, async (request, reply) => {
        // Replay reads the same Machine publication through the admitted approval carrier.
        const signedApprovalRead = request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]
            && request.headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER] === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1
            && request.headers[EXTERNAL_ACTION_RESOLVED_TARGET_HEADER] === encodeExternalActionResolvedTargetV1({ kind: 'machine', machineId });
        if (readGrantedMachine(request.headers.authorization) || signedApprovalRead) return { machine };
        return reply.code(404).send({ error: 'not_found' });
    });
    const createDecisionReceiver = (credentialsToUse: StoredCredentials) => {
        const approvalStore = createCliApprovalsArtifactStore({ credentials: credentialsToUse,
            serverId, serverIdentityId: serverId, serverHttpBaseUrl: origin, retainTargetDecisionBasis: true });
        return createCliActionExecutorHarness({
            credentials: credentialsToUse, token: credentialsToUse.token, sessionId: 'cli-global', mode: 'plain', ctx: null,
            serverId, serverIdentityId: serverId, serverHttpBaseUrl: origin,
            actionsSettingsProvider: createActionSettingsProvider({ accountSettings: settings }),
            decisionApprovalStore: approvalStore,
        }, { targetActionApprovalReplay: createDaemonExternalActionContributedApprovalReplay({
            credentials: credentialsToUse, targetActionApprovals: approvalStore,
        }) }).executor;
    };
    registerOtherComputerSignInRoute(app);
    await registerMachineApprovalDecisionHomeHttp(app, {
        credentials: decidingCredentials, accountId: requesterId, machineId, serverId, serverIdentityId: serverId,
        serverHttpBaseUrl: origin, installation, executor: createDecisionReceiver(installedCredentials),
        readInstalledAccount: () => ({ accountId: installedId, credentials: installedCredentials }),
        createRequesterExecutor: requester => createDecisionReceiver(requester.credentials),
    });
    await app.ready();
    const restoreHttp = installAxiosFastifyAdapter({ app, origin });
    onTestFinished(restoreHttp);
    await runWithServerHttpBaseUrl(origin, async () => {
        const native = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [DESIGN_PLUGIN_ID],
            resolveCurrentMachineId: () => machineId,
            externalActionHomeBinding: { serverId, serverIdentityId: serverId,
                externalActionMachineInstallationId: installation.installationId,
                externalActionMachineRequestPrivateKey: Buffer.from(installation.privateKey, 'base64url'),
            },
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
            const isCurrent = async () => true;
            const projected = await projectRequesterAccountActionAuthorization({ serverIdentityId: serverId,
                authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-ingress-fixture', binding: {
                    accountId: requesterId, custodianAccountId: installedId, authentication: { kind: 'account', tokenEpoch: 0 },
                    accountEncryptionMode: 'plain', serverIdentityId: serverId, machineId, installationId: installation.installationId,
                    actionId: 'action.invoke', requestId, admittedMachineRole: 'use', target,
                    requestEnvelopeDigest: 'a'.repeat(43),
                } }), bootstrap: { credentials: credentials(requesterId), serverHttpBaseUrl: origin,
                    attribution: { serverId, accountId: requesterId, machineId, installationId: installation.installationId }, isCurrent },
            });
            if (!projected) throw new Error('Requester custody did not project');
            // Their own settings decide which tools their work may use here.
            const snapshot = { source: 'network' as const, settings, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
                scopeKey: resolveAccountSettingsScopeKey({ token: credentials(requesterId).token }) };
            const authorization = rebindRequesterAccountActionContext(projected, projected, {
                authorization: projected, credentials: credentials(requesterId), serverHttpBaseUrl: origin, isCurrent,
                savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials: credentials(requesterId), snapshot,
                    serverHttpBaseUrl: origin, isCurrent }),
                accountSettingsContext: { ...snapshot, whenRefreshed: null },
                accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }),
                resolveEncryption: async () => null, refreshAccountSettings: isCurrent,
                subscribeEnvironmentAccess: () => () => undefined, retain: () => async () => undefined, dispose: async () => undefined,
            });
            // This injected receiver bypasses the normal Account settings publication.
            publishAccountActionSettings(credentials(requesterId).token, settings.actionsSettingsV1);
            return handler(request.request, { signal: new AbortController().signal, verifyMachineAdmissionCurrent: async () => true,
                callerInputAuthorization: authorization,
                machineAdmission: { actorAccountId: requesterId, custodianAccountId: installedId, machineId,
                    installationId: installation.installationId, role: 'use', encryptionMode: 'plain' },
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
        const cliDeps = {
            readCredentialsFn: async () => credentials(requesterId),
            createExecutorFn: () => ({ execute: executor.execute,
                resolveSessionTarget: async () => { throw new Error('No Session target in this CLI call'); } }),
        };
        const invoke = async (localId: string, input: unknown, targetFlags: readonly string[] = []) => {
            output = ''; process.exitCode = undefined;
            const actionId = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId });
            await handleActionsCommand(['invoke', actionId, ...targetFlags, '--input-json', JSON.stringify(input), '--json'], cliDeps);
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
        const frameSource = await readFile(framePath, 'utf8');
        await writeFile(framePath, `${frameSource}\n<script>unsafe()</script>\n`);
        const diagnostic = await invoke(DESIGN_ACTION_IDS.read, { ref, includeAssets: false });
        expect(diagnostic, JSON.stringify(diagnostic)).toMatchObject({ ok: true, data: {
            diagnostics: [expect.objectContaining({ code: 'unsupported_markup', file: frame, line: expect.any(Number) })],
        } });
        expect(process.exitCode).toBe(0);
        await writeFile(framePath, frameSource);
        // The real Machine plugin service opens its Account host from the stored
        // sign-in, as accountPlacement.composed.test does. Only OS sign-in and
        // Home/network adapters are substituted; caller and Account relay stay real.
        vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials(requesterId));
        vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
            const parsed = new URL(String(url));
            if (parsed.pathname === '/v1/account/encryption/currentness') {
                return Response.json(createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
            }
            const response = await app.inject({ method: 'GET', url: parsed.pathname + parsed.search });
            return new Response(response.body, { status: response.statusCode, headers: response.headers as Record<string, string> });
        });
        await ensureCliActionPolicySettings(credentials(requesterId), origin);
        const callerId = 'example.design-copy-caller';
        const caller = definePlugin({ id: callerId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' }, actions: {
            read: { title: 'Read Design', surfaces: ['cli'], dangerLevel: 'safe', readOnly: true, run: async () => null },
            home: { title: 'Copy Design to Home', surfaces: ['cli'], dangerLevel: 'safe', run: async () => null },
            repo: { title: 'Copy Design to repository', surfaces: ['cli'], dangerLevel: 'safe', run: async () => null },
        } });
        const callerWork = new AbortController();
        const callerCredentials = credentials(requesterId);
        // Keep the requester's operation current while the other Account decides in this process.
        const callerOperation = createInvocationSavedSecretOperationContextV1({
            credentials: callerCredentials, serverHttpBaseUrl: origin,
            snapshot: {
                source: 'network', settings, settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
                scopeKey: resolveAccountSettingsScopeKey(callerCredentials),
            },
            isCurrent: async () => !callerWork.signal.aborted,
        });
        const callerRuntime = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: caller.manifest,
            files: { 'daemon.mjs': `export function activate(api) {
                api.actions.register('read', (input, context) => context.services.actions.execute({ pluginId: '${DESIGN_PLUGIN_ID}', localId: '${DESIGN_ACTION_IDS.read}' }, input));
                api.actions.register('home', (input, context) => context.services.actions.execute({ pluginId: '${DESIGN_PLUGIN_ID}', localId: '${DESIGN_ACTION_IDS.copyToAccount}' }, input));
                api.actions.register('repo', (input, context) => context.services.actions.execute({ pluginId: '${DESIGN_PLUGIN_ID}', localId: '${DESIGN_ACTION_IDS.copyToRepo}' }, input));
            }` } }], runtimeOptions: {
            pluginIds: [DESIGN_PLUGIN_ID, callerId],
            resolveCurrentMachineId: () => machineId,
            externalActionHomeBinding: { serverId, serverIdentityId: serverId },
            scopedActionRuntime: { credentials: callerCredentials,
                actionsSettingsProvider: createActionSettingsProvider({ accountSettings: settings }),
                savedSecretOperationContext: callerOperation },
        } });
        onTestFinished(() => callerRuntime.dispose());
        onTestFinished(() => callerWork.abort());
        const pluginInvoke = (localId: string, input: JsonValue) => executeAppliedDaemonPluginActionWithController({
            actionId: buildQualifiedPluginContributionKey({ pluginId: callerId, localId }), input,
            surface: 'cli',
        }, callerRuntime.controller, undefined, callerWork.signal);
        const callerRead = await pluginInvoke('read', { ref, includeAssets: false });
        expect(callerRead, 'CF6_CALLER_READ_CONTROL:' + JSON.stringify(callerRead)).toMatchObject({ matched: true, result: { ok: true, result: { title: 'Saved' } } });
        const approvals = createCliApprovalsArtifactStore({ credentials: credentials(requesterId) });
        const decider = createCliActionExecutorFromCredentials({
            credentials: decidingCredentials, serverId, serverIdentityId: serverId, serverApiUrl: origin,
            externalActionClient: true,
        });
        const decideCopy = async (localId: string, input: JsonValue, decision: 'approve' | 'reject', beforeDecision: () => Promise<void>) => {
            const created = new Promise<string>(resolve => { nextApprovalCreated = resolve; });
            const attempt = pluginInvoke(localId, input);
            const first = await Promise.race([created.then(artifactId => ({ artifactId })), attempt.then(settled => ({ settled }))]);
            nextApprovalCreated = undefined;
            if (!('artifactId' in first)) {
                expect(first, 'CF6_COPY_SURFACE_AFTER_READ_CONTROL:' + JSON.stringify(first)).toHaveProperty('artifactId');
                throw new Error('Design copy settled before its approval');
            }
            const { artifactId } = first;
            const ask = await approvals.targetActionApprovalsGet({ artifactId });
            expect(ask).toMatchObject({ status: 'open', requestedSurface: 'plugin' });
            await beforeDecision();
            const decided = await decider.execute('approval.request.decide', { artifactId, decision }, {
                surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId, serverIdentityId: serverId, runtimeAccountId: requesterId,
            });
            expect(decided, JSON.stringify({ decided, custody: ask?.approvalInputCustody, placement: ask?.replayPlacement,
                originMachine: ask?.executionOriginV1?.machineId, requesterConfirmation: Boolean(ask?.requesterConfirmation) }))
                .toMatchObject({ ok: true });
            const result = await attempt;
            expect(result, JSON.stringify(result)).toMatchObject(decision === 'approve'
                ? { matched: true, result: { ok: true } }
                : { matched: true, result: { ok: false, errorCode: 'plugin_action_current_intent_rejected' } });
            return result;
        };
        const homeSource = 'home-original-design';
        const repoSource = await openDesignRepoWork(port, ref);
        const homeWork = structuredClone(repoSource.work);
        homeWork.frames.frame!.layerTree.nodes.title = { kind: 'text', text: 'Home-only content' };
        artifacts.seed(homeSource, encodePlainArtifactStoredContent({ kind: 'design_work.v1', title: 'Home original' }),
            encodePlainArtifactStoredContent({ body: JSON.stringify(homeWork) }));
        const beforeHomeCopy = new Set(artifactWrites);
        const copiedHome = await decideCopy('home', { ref, title: 'Copied from checkout' }, 'approve', async () => {
            for (const id of artifactWrites.filter(id => !beforeHomeCopy.has(id))) {
                const row = artifacts.read(id);
                expect(row).toBeDefined();
                expect(decodePlainArtifactStoredContent(row!.header)).not.toMatchObject({ kind: 'design_work.v1' });
            }
        });
        expect(copiedHome, JSON.stringify(copiedHome)).toMatchObject({ result: { result: { ref: { serverId, artifactId: expect.any(String) } } } });
        // Read copied Home content through the public Action rather than inspecting
        // the HTTP-boundary storage envelope.
        if (!copiedHome.matched || !copiedHome.result.ok) throw new Error(JSON.stringify(copiedHome));
        const homeValue = copiedHome.result.result;
        if (!homeValue || typeof homeValue !== 'object' || Array.isArray(homeValue) || !('ref' in homeValue)) throw new Error(JSON.stringify(copiedHome));
        const copiedHomeRef = designArtifactRef.parse(homeValue.ref);
        const reopenedHome = await invoke(DESIGN_ACTION_IDS.read, { ref: copiedHomeRef, includeAssets: false });
        expect(reopenedHome, JSON.stringify(reopenedHome)).toMatchObject({ ok: true, data: { header: { title: 'Copied from checkout' },
            work: { frames: { frame: { layerTree: { nodes: { title: { text: 'Before' } } } } } } } });
        const copiedRef = { ...ref, path: '.happier/designs/from-home/work.json' };
        const repoCopy = { ref: { serverId, artifactId: homeSource }, target: copiedRef };
        const expectNoRepoCopy = async () => {
            await expect(readFile(join(selected, copiedRef.path))).rejects.toMatchObject({ code: 'ENOENT' });
        };
        await decideCopy('repo', repoCopy, 'reject', expectNoRepoCopy);
        await expectNoRepoCopy();
        await decideCopy('repo', repoCopy, 'approve', expectNoRepoCopy);
        const reopenedRepo = await invoke(DESIGN_ACTION_IDS.read, { ref: copiedRef, includeAssets: false });
        expect(reopenedRepo, JSON.stringify(reopenedRepo)).toMatchObject({ ok: true, data: { ref: copiedRef, title: 'Home original',
            work: { frames: { frame: { layerTree: { nodes: { title: { text: 'Home-only content' } } } } } } } });
        expect(new Set(artifactAccounts)).toEqual(new Set([
            `Bearer ${credentials(requesterId).token}`, `Bearer ${decidingCredentials.token}`,
            // What the requester's work brings to this computer: a sign-in of its own, still theirs.
            `Bearer ${createOtherComputerSignInToken(requesterId, machineId)}`,
        ]));
        expect(accountReads.length).toBeGreaterThan(0);
        expect(new Set(accountReads)).toEqual(new Set([requesterId]));

        const bestRef = { serverId, artifactId: 'current-best' };
        const bestRevision = { headerVersion: 1, bodyVersion: 2 };
        const keepBest = await invoke(DESIGN_ACTION_IDS.panelSaveVariant, {
            source: { ref: bestRef, revision: bestRevision, frameId: 'frame', rounds: 1 },
            bestRef,
            bestRevision,
            draft,
            title: 'Keep current best',
            decision: {
                value: { decision: 'done', better: false, reason: 'The current result is better.', notes: [] },
                consumedImageCount: 0,
            },
        }, ['--machine-id', machineId]);
        expect(keepBest, JSON.stringify(keepBest)).toMatchObject({
            ok: true, data: { decision: 'done', better: false, basis: 'structure', best: { ref: bestRef, revision: bestRevision } },
        });
        expect(process.exitCode).toBe(0);

        const explore = await invoke(DESIGN_ACTION_IDS.panelStart, {
            runId: randomUUID(),
            mode: 'styles',
            keep: [],
            previous: { runId: randomUUID(), round: 1 },
        }, ['--machine-id', machineId]);
        expect(explore, JSON.stringify(explore)).toMatchObject({
            ok: false, error: { code: 'session_target_unavailable' },
        });
        expect(process.exitCode).toBe(1);

        const panelId = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.panelStart });
        const panelSpec = await resolveActionDefinitionForCliCompletion(panelId, [], cliDeps);
        expect(panelSpec?.id).toBe(panelId);
        const panelFields = panelSpec ? compileActionCliFieldsFromJsonSchema({ jsonSchema: panelSpec.inputSchema }) : [];
        expect(panelFields.map(field => field.path)).toEqual(expect.arrayContaining(['previous', 'mode', 'keep', 'improve']));
    });
});
