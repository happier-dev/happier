import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { access, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectUiActionClient } from '@happier-tests/ui-action-client';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildActionExecuteResultFromRecordedApprovalExecution } from '@happier-dev/protocol/actions/actionExecutor';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN } from '@happier-dev/protocol/scm';
import { WORKTREE_RELATIVE_PARENT_DIR } from '@happier-dev/protocol/scm/worktreeName';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { DaemonLocalServiceLauncherStartResponseV1Schema, LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { DaemonLocalServicePreviewOpenOrCreateResponseV1Schema, parseLocalServiceDeclarationPreviewLandingUrlV1 } from '@happier-dev/protocol/local/services/preview/v1';
import { ProjectPrepareResultV1Schema } from '@happier-dev/protocol/actions/projectActionFamily';
import { WorktreePortsResultV1Schema } from '@happier-dev/protocol/workspaces/projectSetup/worktreePortsV1';
import { MachineAccessMutationResultV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { ProjectCommandActionOutputV1Schema } from '@happier-dev/protocol/actions/actionCompletion';
import { ActionOperationGetV1ResponseSchema, FiniteCommandFailureDetailsV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { SESSION_TERMINAL_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/sessionTerminalActionFamily';
import { SessionTerminalTargetV1Schema, type SessionTerminalViewTargetV1 } from '@happier-dev/protocol/terminal/workspace';
import { decodeTerminalStreamBytesFrame, TerminalStreamReadResponseSchema } from '@happier-dev/protocol/terminal/stream';
import { createProjectServiceDeclarationTargetIdV1, LocalServiceActionResultV1Schema, LocalServiceCopyUrlResultV1Schema } from '@happier-dev/protocol/local/services/actions/v1';
import type { LocalServiceManagedServiceActionTargetV1 } from '@happier-dev/protocol/local/services/actions/v1';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { createEphemeralPeerRouteProofHandleV2 } from '@happier-dev/protocol/machines/peer/mediation/ephemeralPeerRouteProofSignature';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { LocalServicePreviewNativeDirectAccessV1Schema } from '@happier-dev/protocol/local/services/preview/nativeDirect';
import { loadIrohNodeNative } from '@happier-dev/iroh-native/node';
import { sealOwnResourceDataKey } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { buildSessionMetadataEnvelopeCreateFields } from '../../../../apps/cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { appPaneReduce, createAppPaneState } from '../../../../apps/ui/sources/components/appShell/panes/model/appPaneReducer';
import { buildProjectPaneScopeId } from '../../../../apps/ui/sources/components/projects/detail/projectPaneScope';
import { registerSessionTerminalWorkspaceOwner } from '../../../../apps/ui/sources/components/sessions/terminal/sessionTerminalWorkspaceRuntime';

import { repoRootDir } from '../../src/testkit/paths';
import { PROJECT_TRUST_ROUTE_V1 } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';
import { waitFor } from '../../src/testkit/timing';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import type { CliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { createTestTerminalAuth } from '../../src/testkit/auth';
import { createMachineInstallationIdentityFixture, fetchMachineIdentities, registerMachineIdentity } from '../../src/testkit/machineIdentity';
import { fetchJson } from '../../src/testkit/http';
import { currentSessionContentHeaders } from '../../src/testkit/sessions';
import { encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { runStressTasksWithConcurrencyLimit } from '../../src/testkit/stress/scenarios/runStressTasksWithConcurrencyLimit';
import { spawnLoggedProcess } from '../../src/testkit/process/spawnProcess';
import { sanitizeCliTestEnv } from '../../src/testkit/process/cliTestEnv';
import { ensureProductionIrohNodeAddon, stageProductionIrohNodeAddonForConsumer } from '../../src/testkit/iroh/productionIrohNodeAddon';

let fixture: ProjectDaemonFixture | undefined;
let restartDaemon: () => Promise<void>;
let starter: Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;
let ui: Awaited<ReturnType<typeof connectUiActionClient>> | undefined;
let retireTerminalPresentation: (() => void) | undefined;
let happyHomeDir: string;
let cliLaunchSpec: CliTestLaunchSpec;
let testDir: string;
let serverId: string;
let machineId: string;
let cliServerId: string;
let nativePreview: Extract<ReturnType<typeof loadIrohNodeNative>, { available: true }>['native'];
const startedServices = new Map<string, LocalServiceManagedServiceActionTargetV1>();
const finiteOperations = new Set<string>();
const nativeRoots = new Map<string, string>();
const nativeProjects = new Map<string, { project: string; port: string }>();

beforeAll(async () => {
    // Only the disposable PostgreSQL harness may provide this URL. Never
    // inherit a retained development Stack's DATABASE_URL as a fallback.
    const databaseUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
    if (!databaseUrl) throw new Error('TS.B requires the disposable PostgreSQL harness URL');
    testDir = await mkdtemp(resolve(tmpdir(), 'team-setup-b-'));
    console.info(`[TS.B.fixture] ${testDir}`);
    fixture = await startProjectDaemonFixture({ testDir, requestObservation: {}, advertiseRequestObservationEndpoint: true, serverEnv: {
        DATABASE_URL: databaseUrl, HAPPIER_E2E_PROVIDER_SKIP_SERVER_GENERATE: '1',
        HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__ENABLED: '1',
        // A hundred unrelated computers sign in from this one address.
        HAPPIER_AUTH_KEY_CHALLENGE_REDEEM_RATE_LIMIT_MAX: '0',
        HAPPIER_FEATURE_MACHINES_TUNNEL_SERVER_ROUTED__ENABLED: '1',
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1', HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
    } });
    const account = await fixture.createAccount('member');
    starter = account;
    cliLaunchSpec = { command: process.execPath, args: ['--import',
        resolve(repoRootDir(), 'packages/cli-common/registerSourceRuntime.mjs'),
        resolve(repoRootDir(), 'apps/cli/src/index.ts')], cwd: repoRootDir() };
    const enrolled = await fixture.enrollDaemon(account, { cliLaunchSpec, preserveRuntimeOnRestart: true,
        env: { HAPPIER_E2E_CLI_SNAPSHOT_NODE_MODULES_MODE: 'symlink' },
        async beforeDaemonSpawn() {
            const packageRoot = process.env.HAPPIER_IROH_TEST_PACKAGE_ROOT;
            const { addonPath, build } = await ensureProductionIrohNodeAddon({ testDir, packageRoot });
            stageProductionIrohNodeAddonForConsumer({ sourceAddonPath: addonPath, consumerDir: resolve(repoRootDir(), 'apps/cli') });
            const loaded = loadIrohNodeNative(build.cwd);
            if (!loaded.available) throw new Error(loaded.message);
            nativePreview = loaded.native;
        },
    });
    happyHomeDir = enrolled.homeDir;
    restartDaemon = enrolled.restart;
    serverId = enrolled.target.serverId;
    machineId = enrolled.target.machineId;
    cliServerId = enrolled.cliServerId;
}, 0);

// The canonical UI setup clears device storage before each test. Connect after
// that reset while retaining the external server and daemon for the suite.
beforeEach(async () => {
    if (!fixture) throw new Error('Fixture is unavailable');
    ui = await connectUiActionClient({ ...fixture.personActionConnection, credentials: starter.uiCredentials });
    // Enrollment already waited for the daemon's Machine control registration.
    // The UI Account must be ready after the renderer reset.
    await waitFor(() => ui!.isAccountReady(), { context: 'B UI Account readiness' });
}, 0);

afterEach(async () => {
    retireTerminalPresentation?.();
    retireTerminalPresentation = undefined;
    const failures: unknown[] = [];
    for (const operationId of finiteOperations) {
        try { await action('action.operations.cancel', { operationId });
            await action('action.operations.get', { operationId, waitForTerminal: true });
        } catch (error) { failures.push(error); }
    }
    // Service lifetime intentionally survives daemon reconnect/re-adoption.
    // Stop our exact public service targets before stopping the fixture daemon.
    for (const target of startedServices.values()) {
        try { await action('localServices.actions.stopManaged', {
            requestId: randomUUID(), target, action: 'stop_managed',
        }); } catch (error) { failures.push(error); }
    }
    for (const root of nativeRoots.keys()) {
        try { await retainNativeProject(root); } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) failures.push(error);
        }
    }
    for (const [root, cleanupFile] of nativeRoots) {
        try {
            // Native Stop retains stopped containers. Discover only containers
            // labelled with this exact fixture root, then use their observed
            // Compose project for complete container/network cleanup.
            const ids = execFileSync('docker', ['ps', '--all', '--no-trunc', '--quiet', '--filter',
                `label=com.docker.compose.project.working_dir=${root}`], { encoding: 'utf8' })
                .trim().split(/\r?\n/).filter(Boolean);
            const projects = new Set<string>();
            for (const id of ids) {
                if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Docker returned an inexact fixture container identity');
                projects.add(execFileSync('docker', ['inspect', '--format',
                    '{{ index .Config.Labels "com.docker.compose.project" }}', id], { encoding: 'utf8' }).trim());
            }
            for (const project of projects) {
                if (!project) throw new Error('Fixture container has no Compose project');
                execFileSync('docker', ['compose', '-f', cleanupFile,
                    '-p', project, 'down', '--remove-orphans'], {
                    env: { ...process.env, HAPPIER_WORKTREE_SLUG: project,
                        HAPPIER_WORKTREE_PORT: nativeProjects.get(root)?.port ?? '1' }, stdio: 'pipe',
                });
            }
        } catch (error) { failures.push(error); }
    }
    try { await ui?.close(); } catch (error) { failures.push(error); }
    ui = undefined;
    finiteOperations.clear();
    startedServices.clear();
    nativeRoots.clear();
    nativeProjects.clear();
    if (failures.length) throw new AggregateError(failures, 'TS.B composed cleanup failed');
}, 0);

afterAll(async () => { await fixture?.stop(); }, 0);

async function action(actionId: ActionId, input: unknown, target?: ActionExecutorContext['externalActionTarget']): Promise<unknown> {
    const execution = await invoke(actionId, input, target);
    if (!execution.ok) throw new Error(`${actionId} refused (${execution.errorCode}): ${execution.error}`);
    return execution.result;
}

async function invoke(actionId: ActionId, input: unknown, target?: ActionExecutorContext['externalActionTarget']) {
    if (!ui) throw new Error('Fixture UI is not ready');
    return invokeAs(ui, actionId, input, target);
}

async function invokeAs(client: Awaited<ReturnType<typeof connectUiActionClient>>, actionId: ActionId, input: unknown,
    target?: ActionExecutorContext['externalActionTarget']) {
    return client.executeConfirmed(actionId, input, {
        surface: 'ui', authority: 'present_user', serverId: client.serverId,
        actionCaller: { kind: 'host' }, ...(target ? { externalActionTarget: target } : {}),
    });
}

async function invokeCli(actionId: ActionId, input: unknown, observeApproval?: (artifactId: string) => void): Promise<unknown> {
    if (!fixture) throw new Error('Fixture is unavailable');
    const logPrefix = resolve(testDir, `cli-${randomUUID()}`);
    const launched = spawnLoggedProcess({ ...cliLaunchSpec, cwd: cliLaunchSpec.cwd ?? repoRootDir(),
        args: [...cliLaunchSpec.args, 'actions', 'invoke', actionId, '--input-json', JSON.stringify(input),
            '--server-id', cliServerId, '--json'],
        env: { ...sanitizeCliTestEnv(process.env), HAPPIER_HOME_DIR: happyHomeDir,
            HAPPIER_SERVER_URL: fixture.server.baseUrl, HAPPIER_WEBAPP_URL: fixture.server.baseUrl,
            HAPPIER_VARIANT: 'dev', CI: '1' },
        stdoutPath: `${logPrefix}.stdout.log`, stderrPath: `${logPrefix}.stderr.log`,
    });
    // The attenuated terminal credential requests approval. The independently
    // authenticated Account app decides through the existing public Action.
    const pendingDecisions = new Set<string>();
    let decisions = Promise.resolve();
    let failDecision!: (error: unknown) => void;
    const decisionFailure = new Promise<never>((_resolve, reject) => { failDecision = reject; });
    const approve = (artifactId: string) => {
        if (pendingDecisions.has(artifactId)) return;
        pendingDecisions.add(artifactId);
        observeApproval?.(artifactId);
        decisions = decisions.then(async () => { await action('approval.request.decide', { artifactId, decision: 'approve' }); });
        void decisions.catch(failDecision);
    };
    let stderr = '';
    launched.child.stderr?.on('data', chunk => {
        stderr += String(chunk);
        let newline: number;
        while ((newline = stderr.indexOf('\n')) >= 0) {
            const line = stderr.slice(0, newline);
            stderr = stderr.slice(newline + 1);
            let notification: unknown;
            try { notification = JSON.parse(line); } catch { continue; }
            if (!notification || typeof notification !== 'object' || !('data' in notification)) continue;
            const data = notification.data;
            const receipt = ActionApprovalRequestCreatedResultSchema.safeParse(data);
            if (receipt.success) approve(receipt.data.artifactId);
        }
    });
    const exited = new Promise<void>((resolve, reject) => {
        launched.child.once('error', reject);
        launched.child.once('close', () => resolve());
    });
    try {
        await Promise.race([exited, decisionFailure]);
        await decisions;
        const lines = (await readFile(launched.stdoutPath, 'utf8')).trim().split(/\r?\n/);
        const result: unknown = JSON.parse(lines.at(-1) ?? '');
        expect(result).toMatchObject({ v: 1, ok: expect.any(Boolean) });
        if (!result || typeof result !== 'object' || !('data' in result)) return result;
        const receipt = ActionApprovalRequestCreatedResultSchema.safeParse(result.data);
        if (!receipt.success) return result;
        // A headless terminal can return a durable approval receipt. The
        // person decides it once and reads the original Action's recorded result.
        const { artifactId } = receipt.data;
        approve(artifactId);
        await decisions;
        const draft = ApprovalRequestGetResultV1Schema.parse(await action('approval.request.get', { artifactId }));
        const settled = buildActionExecuteResultFromRecordedApprovalExecution(draft.request);
        if (!settled) throw new Error(`${actionId} approval has no recorded execution`);
        if (!settled.ok) return { v: 1, ok: false,
            error: { code: settled.errorCode, message: settled.error, details: settled.details },
        };
        return { ...result, data: settled.result };
    } finally { await launched.stop(); }
}

async function cliAction(actionId: ActionId, input: unknown): Promise<unknown> {
    const result = await invokeCli(actionId, input);
    expect(result, `${actionId} must succeed at the real CLI receiver`).toMatchObject({ ok: true });
    if (!result || typeof result !== 'object' || !('data' in result)) throw new Error('CLI Action returned no data');
    return result.data;
}

function serviceTerminalPresentation(workspace: WorkspaceAddressV1) {
    const scopeId = buildProjectPaneScopeId(workspace.workspaceId, serverId);
    let pane = appPaneReduce(createAppPaneState({ maxScopesInMemory: 1 }), { type: 'activateScope', scopeId });
    retireTerminalPresentation = registerSessionTerminalWorkspaceOwner({ getState: () => pane,
        dispatch: command => { pane = appPaneReduce(pane, command); } });
    return {
        scopeId,
        present: async (target: SessionTerminalViewTargetV1) => SESSION_TERMINAL_ACTION_OUTPUT_SCHEMAS['session.terminals.open']
            .parse(await action('session.terminals.open', { scopeId, target })),
        presentedWorkspace: async () => SESSION_TERMINAL_ACTION_OUTPUT_SCHEMAS['session.terminals.list']
            .parse(await action('session.terminals.list', { scopeId })).workspace,
    };
}

async function open(root: string): Promise<WorkspaceAddressV1> {
    const result = OpenProjectResultV1Schema.parse(await action('projects.open', {
        serverId, machineId, source: { kind: 'folder', path: root }, materialization: { kind: 'attach' },
    }));
    expect(result).toMatchObject({ kind: 'opened' });
    if (result.kind !== 'opened') throw new Error(`Project open did not complete: ${result.kind}`);
    return result.workspace;
}

function serviceRequest(workspace: WorkspaceAddressV1) {
    const selection = { kind: 'manifest' as const, name: 'web' };
    const targetId = createProjectServiceDeclarationTargetIdV1({ serverId: workspace.serverId,
        machineId: workspace.machineId, id: workspace.workspaceId }, selection);
    return { machineId, targetId, workspace, declaration: { workspaceRefId: workspace.workspaceId, selection } };
}

async function start(workspace: WorkspaceAddressV1, receiver: 'ui' | 'cli' = 'ui') {
    const request = serviceRequest(workspace);
    const raw = await (receiver === 'cli' ? cliAction : action)('localServices.launcher.start', request);
    const result = DaemonLocalServiceLauncherStartResponseV1Schema.parse(raw);
    if (result.currentTarget) startedServices.set(result.currentTarget.managedServiceId, result.currentTarget);
    expect(result, `Project service start status=${result.status} reason=${result.reasonCode ?? 'none'}`)
        .toMatchObject({ status: 'succeeded' });
    const target = result.snapshot.targets.find(target => target.id === request.targetId);
    expect(target?.endpointUrl, 'Serving endpoint comes from the real service supervisor').toEqual(expect.any(String));
    if (!target?.endpointUrl) throw new Error('Started service has no observed endpoint');
    return { result, target, url: target.endpointUrl };
}

async function readLauncher(workspaceRoot: string) {
    return LocalServiceLauncherSnapshotV1Schema.parse(await action('localServices.launcher.snapshot', {
        machineId, workspaceRoot, scope: 'workspace',
    }));
}

async function withOtherMachineManager(label: string, run: (client: Awaited<ReturnType<typeof connectUiActionClient>>) => Promise<void>) {
    if (!fixture) throw new Error('Fixture is unavailable');
    const manager = await fixture.createAccount(`other-manager-${label}`);
    const accountId = readAccountIdFromToken(manager.credentials.token);
    const starterId = readAccountIdFromToken(starter.credentials.token);
    if (!accountId || !starterId) throw new Error('Machine sharing requires both Account identities');
    await Promise.all([
        setUsername(fixture.server.baseUrl, starter.credentials.token, 'worktree_service_starter'),
        setUsername(fixture.server.baseUrl, manager.credentials.token, `worktree_manager_${label}`),
    ]);
    await addFriend(fixture.server.baseUrl, starter.credentials.token, accountId);
    await addFriend(fixture.server.baseUrl, manager.credentials.token, starterId);
    const target = { serverId, machineId };
    expect(MachineAccessMutationResultV1Schema.parse(await action('machines.access.grant.set', {
        ...target, principal: { kind: 'account', accountId }, level: 'admin',
    }))).toMatchObject({ kind: 'saved', grant: { level: 'admin' } });
    expect(await action('machines.access.prepareKeys', target)).toMatchObject({ kind: 'prepared' });
    await ui!.close();
    ui = undefined;
    const otherUi = await connectUiActionClient({ serverUrl: fixture.server.baseUrl, credentials: manager.uiCredentials });
    try {
        await waitFor(() => otherUi.isAccountReady() && otherUi.isMachineActive(machineId), { context: 'other Machine manager access ready' });
        await run(otherUi);
    } finally {
        await otherUi.close();
        ui = await connectUiActionClient({ serverUrl: fixture.server.baseUrl, credentials: starter.uiCredentials });
        await waitFor(() => ui!.isAccountReady() && ui!.isMachineActive(machineId));
    }
}

async function withOccupiedPort(port: number, run: () => Promise<void>) {
    const foreign = createServer((_request, response) => response.end('foreign-marker'));
    try {
        await new Promise<void>((resolve, reject) => {
            foreign.once('error', reject);
            foreign.listen(port, '127.0.0.1', resolve);
        });
        expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe('foreign-marker');
        await run();
    } finally {
        foreign.closeAllConnections();
        if (foreign.listening) await new Promise<void>((resolve, reject) => foreign.close(error => error ? reject(error) : resolve()));
    }
}

function takePreviewRegistrations() {
    if (!fixture) throw new Error('Fixture is unavailable');
    return fixture.takeRequestObservations()
        .filter(row => row.method === 'POST' && row.path === '/v1/local-services/preview').length;
}

async function previewTunnel(previewId: string) {
    if (!fixture) throw new Error('Fixture is unavailable');
    const native = nativePreview;
    const viewer = await native.createEndpoint({ relayPolicy: 'disabled', capProfile: 'machineBulk' });
    const proof = createEphemeralPeerRouteProofHandleV2({ randomBytes });
    let leaseId: string | undefined;
    const close = async () => {
        try { if (leaseId) await native.stopMachineTunnel(leaseId); }
        finally { proof.dispose(); await native.shutdownEndpoint({ endpointHandle: viewer.endpointHandle }); }
    };
    try {
        const response = await fetch(`${fixture.server.baseUrl}/v1/local-services/preview/${encodeURIComponent(previewId)}/access`, {
            method: 'POST', headers: { authorization: `Bearer ${starter.auth.token}`, 'content-type': 'application/json' },
            body: JSON.stringify({ v: 1, initiator: { kind: 'account_client', endpointId: viewer.endpointId },
                ephemeralPublicKeyBase64Url: proof.publicKeyBase64Url }),
        });
        expect(response.status).toBe(200);
        const access = LocalServicePreviewNativeDirectAccessV1Schema.parse(await response.json());
        const signedProof = proof.sign(access.grant);
        const grant = access.grant.payload;
        if (grant.scope.kind !== 'tcp_tunnel' || !grant.iroh) throw new Error('Preview access did not return its native tunnel grant');
        const open = { v: 2, kind: 'open', tunnelId: grant.scope.tunnelId, targetMachineId: machineId,
            routeKind: 'iroh_peer', destination: access.destination, grant: access.grant, proof: signedProof };
        const handshake = { v: 1, flow: 'tcp_tunnel', accountId: grant.accountId,
            initiator: grant.iroh.initiator, target: grant.iroh.target, grant: access.grant, proof: signedProof };
        const lease = await native.startMachineTunnel({ endpointHandle: viewer.endpointHandle,
            endpointId: access.target.endpointId, directAddresses: access.target.directAddresses,
            relayUrls: access.target.relayUrls, handshakeJson: JSON.stringify(handshake),
            nativeHttpLease: { openJson: JSON.stringify(open) }, capProfile: 'machineBulk' });
        leaseId = lease.machineTunnelId;
        return { url: `http://127.0.0.1:${lease.localPort}`, close };
    } catch (error) { await close(); throw error; }
}

async function stop(target: LocalServiceManagedServiceActionTargetV1) {
    await action('localServices.actions.stopManaged', { requestId: randomUUID(), target, action: 'stop_managed' });
    startedServices.delete(target.managedServiceId);
}

async function admittedControl(label: string, receiver: 'ui' | 'cli' = 'ui') {
    const root = resolve(testDir, `admitted-control-${label}`);
    const port = await reserveAvailablePort();
    await initGitRepo({ repoDir: root });
    await mkdir(resolve(root, '.happier'), { recursive: true });
    await writeFile(resolve(root, 'control.cjs'), `require('node:http').createServer((_request,response)=>{
response.setHeader('content-type','application/json');response.end(JSON.stringify({marker:'admitted-${label}',pid:process.pid}));
}).listen(Number(process.argv[2]),'127.0.0.1');`);
    await writeFile(resolve(root, '.happier/project.json'), JSON.stringify({ version: 1, services: { web: {
        source: { kind: 'command', command: `"${process.execPath}" ./control.cjs ${port}` }, port,
    } } }));
    execGit(root, ['add', '.']);
    execGit(root, ['commit', '-m', 'test: admitted existing service control']);
    const control = await start(await open(root), receiver);
    try {
        await waitFor(async () => (await fetch(control.url)).ok);
        expect(await (await fetch(control.url)).json()).toMatchObject({ marker: `admitted-${label}`, pid: expect.any(Number) });
        console.info(`[TS.B.control] ${label} passed through ${receiver} Action receiver`);
    } finally {
        if (control.result.currentTarget) await stop(control.result.currentTarget);
    }
}

async function createWorktrees(label: string, runtime: Readonly<Record<string, unknown>> = {}, native = false) {
    const fixtureDir = await realpath(await mkdtemp(resolve(testDir, `${label}-`)));
    const firstRoot = resolve(fixtureDir, 'first-worktree');
    const secondRoot = resolve(native ? resolve(firstRoot, WORKTREE_RELATIVE_PARENT_DIR) : fixtureDir, 'second-worktree');
    await initGitRepo({ repoDir: firstRoot });
    await mkdir(resolve(firstRoot, '.happier'), { recursive: true });
    await writeFile(resolve(firstRoot, 'server.cjs'), `
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const facts = { marker: path.basename(process.cwd()), pid: process.pid,
  port: process.env.PORT, slot: process.env.HAPPIER_WORKTREE_PORT, worktreeUrl: process.env.HAPPIER_WORKTREE_URL };
fs.appendFileSync('launches.jsonl', JSON.stringify(facts) + '\\n');
console.log(JSON.stringify(facts));
http.createServer((request, response) => { response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(facts)); }).listen(Number(process.env.PORT), '127.0.0.1');
`);
    await writeFile(resolve(firstRoot, 'hold.cjs'), "require('node:fs').writeFileSync('finite-active','ready');setInterval(()=>{},1000);");
    if (native) {
        await writeFile(resolve(firstRoot, 'compose.yaml'), `
name: \${HAPPIER_WORKTREE_SLUG}
services:
  web:
    image: busybox:1.37
    ports: ["127.0.0.1:\${HAPPIER_WORKTREE_PORT}:8080"]
    environment:
      WORKTREE_MARKER: \${HAPPIER_WORKTREE_SLUG}
    command:
      - sh
      - -c
      - |
        mkdir -p /www
        printf '%s' "$$WORKTREE_MARKER" >/www/index.html
        exec httpd -f -p 8080 -h /www
`);
        await writeFile(resolve(firstRoot, 'setup.cjs'), "const fs=require('node:fs');if(fs.existsSync('fail-setup'))process.exit(13);fs.appendFileSync('setup-runs','setup\\n');fs.writeFileSync('setup-facts.json',JSON.stringify({project:process.env.HAPPIER_WORKTREE_SLUG,port:process.env.HAPPIER_WORKTREE_PORT}));");
        await writeFile(resolve(firstRoot, 'teardown.cjs'), "const fs=require('node:fs'); if(fs.existsSync('fail-teardown'))process.exit(17);fs.appendFileSync('teardown-runs','teardown\\n');");
        await writeFile(resolve(firstRoot, '.gitignore'), 'launches.jsonl\nsetup-runs\nsetup-facts.json\nteardown-runs\nfail-teardown\nfail-setup\n'
            + `/${WORKTREE_RELATIVE_PARENT_DIR}/\n`);
        const cleanupFile = resolve(fixtureDir, 'compose-cleanup.yaml');
        await writeFile(cleanupFile, await readFile(resolve(firstRoot, 'compose.yaml')));
        nativeRoots.set(firstRoot, cleanupFile);
        nativeRoots.set(secondRoot, cleanupFile);
    }
    await writeFile(resolve(firstRoot, '.happier/project.json'), JSON.stringify({ version: 1,
        scripts: { hold: { source: { kind: 'command', command: `"${process.execPath}" ./hold.cjs` } } },
        worktreePorts: { enabled: true, slots: 1 }, services: { web: {
            source: native ? { kind: 'native', tool: 'compose', file: 'compose.yaml', target: 'web' }
                : { kind: 'command', command: `"${process.execPath}" ./server.cjs` },
            runtime: { primary: true, portSlot: 0, ...runtime },
        } },
        ...(native ? { workspace: {
            setup: [{ kind: 'command', command: `"${process.execPath}" ./setup.cjs` }],
            teardown: [{ kind: 'command', command: `"${process.execPath}" ./teardown.cjs` }],
        } } : {}),
    }));
    execGit(firstRoot, ['add', '.']);
    execGit(firstRoot, ['commit', '-m', 'test: fixture project service']);
    execGit(firstRoot, ['worktree', 'add', '-b', 'second-fixture', secondRoot]);
    return { roots: [firstRoot, secondRoot], workspaces: [await open(firstRoot), await open(secondRoot)] };
}

it('TS.B.environment: two opted-in worktrees receive distinct retained ports and their own app', async () => {
    await admittedControl('environment');
    const { roots, workspaces } = await createWorktrees('environment');
    const [first, second] = await Promise.all(workspaces.map(workspace => start(workspace)));
    const readMarker = async (url: string) => {
        const response = await fetch(url);
        expect(response.status).toBe(200);
        return response.json() as Promise<{ marker: string; pid: number; port: string; slot: string }>;
    };
    await waitFor(async () => (await fetch(first.url)).ok && (await fetch(second.url)).ok);
    const facts = await Promise.all([readMarker(first.url), readMarker(second.url)]);
    expect(facts.map(fact => fact.marker)).toEqual(['first-worktree', 'second-worktree']);
    expect(facts[0].port).not.toBe(facts[1].port);
    expect(facts.map(fact => fact.slot)).toEqual(facts.map(fact => fact.port));
    expect(new URL(first.url).port).toBe(facts[0].port);
    expect(new URL(second.url).port).toBe(facts[1].port);
    const retainedFile = resolve(happyHomeDir, 'worktree-ports.json');
    const retainedBytes = await readFile(retainedFile, 'utf8');
    const retainedStat = await stat(retainedFile, { bigint: true });
    const physicalRoots = await Promise.all(roots.map(root => realpath(root)));
    const retained = await assignments();
    expect(physicalRoots.map(root => retained.assignments[root]?.ports.length)).toEqual([1, 1]);
    for (const [index, started] of [first, second].entries()) {
        expect(started.target.portSource).toBe('assigned');
        expect((await readLauncher(physicalRoots[index]!)).worktreePorts).toMatchObject({ rootPath: physicalRoots[index], declaredSlots: 1,
            result: { kind: 'ready', assignment: retained.assignments[physicalRoots[index]!] } });
    }
    // These are real unrelated encrypted records delivered by the same Home,
    // not extra daemons. Selected-root assignment work must remain unchanged.
    if (!fixture) throw new Error('Fixture is unavailable');
    const baseUrl = fixture.server.baseUrl;
    const token = starter.credentials.token;
    const encryption = starter.credentials.encryption;
    const wrap = (dataKey: Uint8Array, purpose: 'machine' | 'session') => sealOwnResourceDataKey(encryption, purpose, dataKey);
    // Like the enrolled computer: each has its own sign-in and installation, bound to the Account's content key.
    const enrolledMachine = (await fetchMachineIdentities({ baseUrl, token })).find(machine => machine.id === machineId);
    const contentPublicKeyFingerprint = enrolledMachine?.contentPublicKeyFingerprint;
    if (!contentPublicKeyFingerprint) throw new Error('Enrolled computer omitted its content key fingerprint');
    const unrelatedMachines = await runStressTasksWithConcurrencyLimit(Array.from({ length: 100 }, (_, index) => index),
        16, async index => {
            const dataKey = new Uint8Array(randomBytes(32));
            const signIn = await createTestTerminalAuth(baseUrl, starter.auth, starter.terminalProofSuite);
            const created = await registerMachineIdentity({ baseUrl, token: signIn.token,
                installation: createMachineInstallationIdentityFixture(), contentPublicKeyFingerprint,
                metadata: encryptDataKeyBase64({ host: `unrelated-${index}`, platform: 'linux',
                    homeDir: '/home/test', happyHomeDir: '/home/test/.happier', happyCliVersion: 'test' }, dataKey),
                dataEncryptionKey: wrap(dataKey, 'machine') });
            expect(created.status, `unrelated computer ${index}: ${JSON.stringify((created.data as { reason?: unknown } | null)?.reason ?? null)}`).toBe(200);
            return created.machineId;
        });
    const currentness = AccountEncryptionCurrentnessResponseSchema.parse((await fetchJson(`${baseUrl}${ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1}`,
        { headers: { Authorization: `Bearer ${token}` } })).data);
    const writePolicy = admitAccountWritePolicy({ mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null });
    await runStressTasksWithConcurrencyLimit(Array.from({ length: 1_000 }, (_, index) => index), 16, async index => {
        const dataKey = new Uint8Array(randomBytes(32));
        const preparedFinalSessionId = randomUUID();
        const created = await fetchJson(`${baseUrl}/v1/sessions`, { method: 'POST', timeoutMs: 60_000,
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...currentSessionContentHeaders },
            body: JSON.stringify({ tag: `e2e-${preparedFinalSessionId}`, encryptionMode: 'e2ee', preparedFinalSessionId,
                ...buildSessionMetadataEnvelopeCreateFields({ credentials: starter.credentials, accountEncryptionMode: 'e2ee', writePolicy,
                    preparedFinalSessionId, storedContentMode: 'e2ee', encryptionKey: dataKey, encryptionVariant: 'dataKey',
                    metadata: { path: `/home/test/unrelated-${index}`, homeDir: '/home/test', host: 'unrelated', flavor: 'claude',
                        machineId: unrelatedMachines[index % unrelatedMachines.length] },
                    agentState: { requests: {}, completedRequests: {} } }),
                dataEncryptionKey: wrap(dataKey, 'session') }) });
        expect(created.status, `unrelated Session ${index}: ${JSON.stringify(created.data)}`).toBe(200);
    });
    await Promise.all(workspaces.map(workspace => start(workspace)));
    expect(await readMarker(first.url)).toEqual(facts[0]);
    expect(await readMarker(second.url)).toEqual(facts[1]);
    expect(await readFile(retainedFile, 'utf8')).toBe(retainedBytes);
    const reusedStat = await stat(retainedFile, { bigint: true });
    expect({ inode: reusedStat.ino, modified: reusedStat.mtimeNs }).toEqual({
        inode: retainedStat.ino, modified: retainedStat.mtimeNs,
    });
    for (const root of roots) {
        expect((await readFile(resolve(root, 'launches.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(1);
    }
    expect(await action('projects.worktree.ports.reassign', { workspace: workspaces[0] })).toMatchObject({
        kind: 'unavailable', code: 'project_worktree_ports_active', reason: 'active',
    });
    if (!first.result.currentTarget) throw new Error('Started service lost its control target');
    await stop(first.result.currentTarget);
    await admittedControl('environment-cli', 'cli');
    await withOccupiedPort(Number(facts[0].port), async () => {
        expect(await invokeCli('localServices.launcher.start', serviceRequest(workspaces[0]!)))
            .toMatchObject({ ok: false, error: { code: 'project_service_start_unavailable', details: {
                    establishmentFailure: { cause: 'port_in_use', port: Number(facts[0].port),
                        lastStderrLine: expect.stringContaining('EADDRINUSE') } } } });
        expect((await assignments()).assignments).toEqual(retained.assignments);
    });
    const finite = ProjectCommandActionOutputV1Schema.parse(await action('projects.script.run', {
        workspace: workspaces[0], selection: { kind: 'named', name: 'hold' },
    }));
    finiteOperations.add(finite.operation.operationId);
    try {
        await waitFor(async () => { await access(resolve(roots[0]!, 'finite-active')); return true; });
        expect(await action('projects.worktree.ports.reassign', { workspace: workspaces[0] })).toMatchObject({
            kind: 'unavailable', code: 'project_worktree_ports_active', reason: 'active',
        });
    } finally {
        const target = { serverId: workspaces[0]!.serverId, machineId, operationId: finite.operation.operationId };
        await action('action.operations.cancel', target);
        await action('action.operations.get', { ...target, waitForTerminal: true });
        finiteOperations.delete(finite.operation.operationId);
    }
    const reassigned = WorktreePortsResultV1Schema.parse(
        await action('projects.worktree.ports.reassign', { workspace: workspaces[0] }));
    expect(reassigned).toMatchObject({ kind: 'ready', assignment: { ports: [expect.any(Number)] } });
    if (reassigned.kind !== 'ready') throw new Error(`Stopped-worktree Reassign refused: ${reassigned.reason}`);
    const afterReassign = await assignments();
    expect(reassigned.assignment).toEqual(afterReassign.assignments[physicalRoots[0]!]);
    expect(afterReassign.assignments[physicalRoots[0]!]!.ports).not.toEqual(retained.assignments[physicalRoots[0]!]!.ports);
    expect(afterReassign.assignments[physicalRoots[1]!]).toEqual(retained.assignments[physicalRoots[1]!]);
    const restarted = await start(workspaces[0]!, 'cli');
    expect(new URL(restarted.url).port).toBe(String(afterReassign.assignments[physicalRoots[0]!]!.ports[0]));
    expect(restarted.target.portSource).toBe('assigned');
    expect((await readLauncher(physicalRoots[0]!)).worktreePorts).toMatchObject({ rootPath: physicalRoots[0],
        result: reassigned });
    expect(await readMarker(restarted.url)).toMatchObject({ marker: 'first-worktree',
        port: String(afterReassign.assignments[physicalRoots[0]!]!.ports[0]) });
});

async function prepare(workspace: WorkspaceAddressV1, phase: 'setup' | 'teardown' = 'setup',
    expectedState: 'succeeded' | 'failed' = 'succeeded', consentScope: 'thisTime' | 'untilChanged' = 'thisTime') {
    const started = ProjectPrepareResultV1Schema.parse(await action('projects.prepare', { workspace, phase }));
    if (!('operation' in started)) return started;
    const operation = { serverId: workspace.serverId, machineId: workspace.machineId, operationId: started.operation.operationId };
    const observed = ActionOperationGetV1ResponseSchema.parse(await action('action.operations.get', {
        ...operation, waitForTerminal: true, includeSetupReview: true,
    }));
    if (observed.kind !== 'found') throw new Error('Project preparation operation disappeared');
    const review = observed.operation.setupReview;
    if (consentScope === 'untilChanged' && !review) throw new Error('Teardown did not offer a Project Trust decision');
    if (review) {
        await action('projects.prepare', { workspace, phase, heldOperationId: started.operation.operationId,
            expectedEffectDigest: review.reviewedEffectDigest, consentScope });
    }
    const settled = ActionOperationGetV1ResponseSchema.parse(await action('action.operations.get', {
        ...operation, waitForTerminal: true,
    }));
    expect(settled, settled.kind === 'found' ? JSON.stringify(settled.operation.error) : settled.kind)
        .toMatchObject({ kind: 'found', operation: { state: expectedState } });
    return settled;
}

async function assignments() {
    // This file belongs solely to the fixture daemon. Read the actual retained
    // owner record so teardown/removal cannot pass by merely changing a view.
    return JSON.parse(await readFile(resolve(happyHomeDir, 'worktree-ports.json'), 'utf8')) as {
        v: 1; assignments: Record<string, { ports: number[]; listenerPorts: Record<string, number> }>;
    };
}

async function retainNativeProject(root: string) {
    const facts: unknown = JSON.parse(await readFile(resolve(root, 'setup-facts.json'), 'utf8'));
    if (!facts || typeof facts !== 'object' || !('project' in facts) || typeof facts.project !== 'string'
        || !('port' in facts) || typeof facts.port !== 'string') throw new Error('Native setup did not receive its port/slug environment');
    nativeProjects.set(root, { project: facts.project, port: facts.port });
}

function nativeOccurrence(root: string) {
    return execFileSync('docker', ['ps', '--quiet', '--filter',
        `label=com.docker.compose.project.working_dir=${root}`], { encoding: 'utf8' }).trim();
}

it('TS.B.composeRetire: failed setup leaves no autostarted native occurrence', async () => {
    await admittedControl('compose-failed-setup');
    const failedSetup = await createWorktrees('compose-failed-setup', { autostart: true }, true);
    await writeFile(resolve(failedSetup.roots[0]!, 'fail-setup'), 'fail');
    expect(await prepare(failedSetup.workspaces[0]!, 'setup', 'failed')).toMatchObject({
        kind: 'found', operation: { error: { errorCode: 'project_setup_step_failed',
            details: { kind: 'finiteCommand', phase: 'setup', step: 0, exitCode: 13 } } },
    });
    expect(execFileSync('docker', ['ps', '--all', '--quiet', '--filter',
        `label=com.docker.compose.project.working_dir=${failedSetup.roots[0]}`], { encoding: 'utf8' }).trim()).toBe('');
    await expect(readFile(resolve(failedSetup.roots[0]!, 'setup-facts.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});

describe('TS.B.composeRetire native setup', () => {
    let worktrees: Awaited<ReturnType<typeof createWorktrees>>;

    beforeEach(async () => {
        worktrees = await createWorktrees('compose-retire', { autostart: true }, true);
        const { roots, workspaces } = worktrees;
        const settled = await Promise.all(workspaces.map(workspace => prepare(workspace)));
        for (const [index, workspace] of workspaces.entries()) {
            expect(settled[index]).toMatchObject({ kind: 'found', operation: {
                actionId: 'projects.prepare', scope: { machineId: workspace.machineId }, state: 'succeeded',
            } });
        }
        await Promise.all(roots.map(retainNativeProject));
        await Promise.all(roots.map(async root => {
            const native = nativeProjects.get(root);
            if (!native) throw new Error('Successful setup did not record its native Project identity');
            await waitFor(async () => (await fetch(`http://127.0.0.1:${native.port}`)).ok);
        }));
    });

    it('autostarts once, preserves the native occurrence and refuses a CLI port collision', async () => {
        const { roots, workspaces } = worktrees;
        // The second Start proves the same CLI receiver and Worktree used for
        // collision. Both Starts adopt the already-running native occurrences.
        const [first, second] = await Promise.all([start(workspaces[0]!), start(workspaces[1]!, 'cli')]);
        console.info('[TS.B.composeRetire] both auto-started occurrences were adopted');
        const markers = await Promise.all([first.url, second.url].map(async url => (await fetch(url)).text()));
        expect(markers[0]).not.toBe(markers[1]);
        for (const root of roots) expect(await readFile(resolve(root, 'setup-runs'), 'utf8')).toBe('setup\n');
        const physicalRoots = await Promise.all(roots.map(root => realpath(root)));
        const before = await assignments();
        expect(before.assignments[physicalRoots[0]!]?.ports[0]).not.toBe(before.assignments[physicalRoots[1]!]?.ports[0]);
        if (!second.result.currentTarget) throw new Error('Native Start lost its control target');
        await stop(second.result.currentTarget);
        await withOccupiedPort(Number(new URL(second.url).port), async () => {
            expect(await invokeCli('localServices.launcher.start', serviceRequest(workspaces[1]!)))
                .toMatchObject({ ok: false, error: { code: 'deployment_port_in_use', details: {
                        establishmentFailure: { cause: 'port_in_use', port: Number(new URL(second.url).port) } } } });
            expect((await assignments()).assignments).toEqual(before.assignments);
        });
        console.info('[TS.B.composeRetire] CLI collision retained both assignments');
        expect(await open(roots[1]!)).toMatchObject({ workspaceId: workspaces[1]!.workspaceId });
        expect(await readFile(resolve(roots[1]!, 'setup-runs'), 'utf8')).toBe('setup\n');
        console.info('[TS.B.composeRetire] reopening kept one setup effect');
        const stopped = await invoke('localServices.preview.openOrCreate', { machineId, launchTargetId: second.target.id });
        expect(stopped).toMatchObject({ ok: false, errorCode: 'service_not_listening' });
    });

    it('retains failed teardown, releases only the approved root, then reconnects with scoped access', async () => {
        const { roots, workspaces } = worktrees;
        const [siblingService, selected] = await Promise.all(workspaces.map(workspace => start(workspace)));
        if (!selected.result.currentTarget) throw new Error('Native Start lost its control target');
        await stop(selected.result.currentTarget);
        expect(await action('actions.policy.set', { actionId: 'projects.prepare', audience: 'ui', mode: 'ask_first' }))
            .toMatchObject({ mode: 'ask_first' });
        const teardownTrustRequests = () => fixture.takeRequestObservations()
            .filter(row => row.path.startsWith(`${PROJECT_TRUST_ROUTE_V1}/`))
            .map(({ method, path, statusCode }) => ({ method, path, statusCode }));
        teardownTrustRequests();
        await prepare(workspaces[1]!, 'teardown', 'succeeded', 'untilChanged');
        expect(teardownTrustRequests()).toContainEqual({ method: 'POST', path: `${PROJECT_TRUST_ROUTE_V1}/mutate`, statusCode: 200 });
        console.info('[TS.B.composeRetire] native teardown completed and consent was remembered');
        expect(await readFile(resolve(roots[1]!, 'teardown-runs'), 'utf8')).toBe('teardown\n');
        const sibling = nativeProjects.get(roots[0]!);
        if (!sibling) throw new Error('Successful setup did not record the sibling Project');
        const siblingUrl = `http://127.0.0.1:${sibling.port}`;
        const siblingMarker = await (await fetch(siblingUrl)).text();
        const previewRequest = { machineId, launchTargetId: siblingService.target.id };
        const siblingPreview = DaemonLocalServicePreviewOpenOrCreateResponseV1Schema.parse(
            await action('localServices.preview.openOrCreate', previewRequest));
        const physicalRoots = await Promise.all(roots.map(root => realpath(root)));
        const before = await assignments();
        await writeFile(resolve(roots[1]!, 'fail-teardown'), 'fail');
        const request = { machineId, cwd: roots[0], worktreePath: roots[1], confirmed: true,
            authorizationToken: SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN };
        const removalContext = { externalActionTarget: { kind: 'machine', machineId,
            project: { machineId, directory: roots[0]! } } } as const;
        const oneTrustRead = [{ method: 'POST', path: `${PROJECT_TRUST_ROUTE_V1}/read`, statusCode: 200 }];
        teardownTrustRequests();
        console.info('[TS.B.composeRetire] sibling responded; invoking reviewed Git removal');
        const refused = await starter.executeReviewed('scm.worktree.remove', request, removalContext);
        expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'project_setup_step_failed', details: {
            kind: 'finiteCommand', phase: 'teardown', step: 0, exitCode: 17,
        } });
        const details = FiniteCommandFailureDetailsV1Schema.parse(refused.ok ? undefined : refused.details);
        expect([0, null]).toContain(details.signal);
        expect(teardownTrustRequests()).toEqual(oneTrustRead);
        await access(roots[1]!);
        expect((await assignments()).assignments).toEqual(before.assignments);
        console.info('[TS.B.composeRetire] refused teardown retained the selected root');
        await unlink(resolve(roots[1]!, 'fail-teardown'));
        const removalAlias = resolve(roots[0]!, WORKTREE_RELATIVE_PARENT_DIR, 'removal-alias');
        await symlink(roots[1]!, removalAlias, process.platform === 'win32' ? 'junction' : 'dir');
        expect(await realpath(removalAlias)).toBe(physicalRoots[1]);
        const removed = await starter.executeReviewed('scm.worktree.remove',
            { ...request, worktreePath: removalAlias }, removalContext);
        expect(removed).toMatchObject({ ok: true, result: { success: true } });
        expect(teardownTrustRequests()).toEqual(oneTrustRead);
        await expect(access(roots[1]!)).rejects.toMatchObject({ code: 'ENOENT' });
        // The removal answers first; its ports are released right after.
        await waitFor(async () => !(physicalRoots[1]! in (await assignments()).assignments), { context: 'removed Worktree ports released' });
        const after = await assignments();
        expect(after.assignments[physicalRoots[0]!]).toEqual(before.assignments[physicalRoots[0]!]);
        expect(await (await fetch(siblingUrl)).text()).toBe(siblingMarker);
        const retainedContainer = nativeOccurrence(roots[0]!);
        expect(retainedContainer).not.toBe('');

        await restartDaemon();
        // Re-adopt the surviving native resource through its ordinary Start.
        const reconnectedService = await start(workspaces[0]!);
        expect(nativeOccurrence(roots[0]!)).toBe(retainedContainer);
        expect(reconnectedService.target.id).toBe(siblingService.target.id);
        expect(reconnectedService.url).toBe(siblingUrl);
        takePreviewRegistrations();
        await withOtherMachineManager('retirement', async otherUi => {
            expect(await invokeAs(otherUi, 'localServices.preview.openOrCreate', previewRequest)).toMatchObject({
                ok: false, errorCode: 'unknown_managed_service',
            });
        });
        expect(takePreviewRegistrations()).toBe(0);
        const reconnected = DaemonLocalServicePreviewOpenOrCreateResponseV1Schema.parse(
            await action('localServices.preview.openOrCreate', previewRequest));
        expect(reconnected.preview.resource).toMatchObject({
            browserTarget: siblingPreview.preview.resource.browserTarget,
            serviceTarget: { managedServiceId: reconnectedService.result.currentTarget?.managedServiceId },
        });
        const tunnel = await previewTunnel(reconnected.preview.resource.previewId);
        try { expect(await (await fetch(tunnel.url)).text()).toBe(siblingMarker); }
        finally { await tunnel.close(); }
    });
});

it('TS.B.composeRetire: explicit removal reconciles a vanished Worktree without changing its sibling', async () => {
    await admittedControl('compose-external-removal');
    const external = await createWorktrees('compose-external-removal', { autostart: true }, true);
    await Promise.all(external.workspaces.map(workspace => prepare(workspace)));
    await Promise.all(external.roots.map(retainNativeProject));
    const [sibling, externalService] = await Promise.all(external.workspaces.map(workspace => start(workspace)));
    const siblingMarker = await (await fetch(sibling.url)).text();
    const retainedPhysicalRoot = await realpath(external.roots[0]!);
    if (!externalService.result.currentTarget) throw new Error('Native Start lost its control target');
    await stop(externalService.result.currentTarget);
    const externallyRemovedPhysicalRoot = await realpath(external.roots[1]!);
    const beforeExternalRemoval = await assignments();
    const retainedFile = resolve(happyHomeDir, 'worktree-ports.json');
    const beforeRefresh = await stat(retainedFile, { bigint: true });
    expect(beforeExternalRemoval.assignments).toHaveProperty(externallyRemovedPhysicalRoot);
    await rm(external.roots[1]!, { recursive: true });
    await readLauncher(retainedPhysicalRoot);
    await readLauncher(retainedPhysicalRoot);
    expect((await assignments()).assignments).toEqual(beforeExternalRemoval.assignments);
    const afterRefresh = await stat(retainedFile, { bigint: true });
    expect([afterRefresh.ino, afterRefresh.mtimeNs]).toEqual([beforeRefresh.ino, beforeRefresh.mtimeNs]);
    expect(await action('scm.worktree.remove', { machineId, cwd: external.roots[0], worktreePath: external.roots[1],
        confirmed: true, authorizationToken: SCM_WORKTREE_REMOVE_AUTHORIZATION_TOKEN }, { kind: 'machine', machineId })).toMatchObject({ success: true });
    await waitFor(async () => !(externallyRemovedPhysicalRoot in (await assignments()).assignments), { context: 'vanished Worktree ports released' });
    const afterRemoval = await assignments();
    expect(afterRemoval.assignments[retainedPhysicalRoot]).toEqual(beforeExternalRemoval.assignments[retainedPhysicalRoot]);
    expect(await (await fetch(sibling.url)).text()).toBe(siblingMarker);
});

it('TS.B.terminal: interactive Start returns the existing service terminal without a second process', async () => {
    await admittedControl('terminal');
    const { roots, workspaces } = await createWorktrees('terminal', { terminal: true });
    const initial = await start(workspaces[0]!);
    expect(initial.result).toMatchObject({ terminalView: { kind: 'terminal_view', machineId,
        terminalId: expect.any(String), terminalKey: expect.any(String), interactive: true } });
    const terminal = SessionTerminalTargetV1Schema.parse(initial.result.terminalView);
    if (terminal.kind !== 'terminal_view') throw new Error('Service response did not return a borrowed terminal');
    const read = async (byteOffset: number, holdForOutput = false) => {
        const result = TerminalStreamReadResponseSchema.parse(await action('machines.terminal.read', {
            serverId: workspaces[0]!.serverId, machineId, terminalId: terminal.terminalId, byteOffset, holdForOutput,
        }));
        if (!result.ok) throw new Error(`Service terminal read refused: ${result.code}`);
        return result;
    };
    let output = await read(0, true);
    expect(output.frames.filter(frame => frame.t === 'bytes')
        .map(frame => Buffer.from(decodeTerminalStreamBytesFrame(frame)).toString('utf8')).join('')).toContain('first-worktree');
    const firstBody = await (await fetch(initial.url)).json();
    const { scopeId, present, presentedWorkspace } = serviceTerminalPresentation(workspaces[0]!);
    const shown = await present(terminal);
    expect(await present(terminal)).toEqual(shown);
    expect((await presentedWorkspace()).tabs).toHaveLength(1);
    await action('session.terminals.focus', { scopeId, terminalId: shown.terminalId });
    await action('session.terminals.close', { scopeId, terminalId: shown.terminalId });
    expect((await presentedWorkspace()).tabs).toHaveLength(0);
    expect(await (await fetch(initial.url)).json()).toEqual(firstBody);
    await present(terminal);
    expect((await readFile(resolve(roots[0]!, 'launches.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(1);
    await withOtherMachineManager('terminal', async otherUi => {
        const terminalIdentity = { serverId: workspaces[0]!.serverId, machineId, terminalId: terminal.terminalId };
        const readRefusal = await invokeAs(otherUi, 'machines.terminal.read', { ...terminalIdentity, byteOffset: 0 });
        expect(readRefusal).toMatchObject({ ok: false, errorCode: 'terminal_forbidden' });
        const writeRefusal = await invokeAs(otherUi, 'machines.terminal.write', { ...terminalIdentity,
            event: { t: 'key', key: 'c', modifiers: ['ctrl'] } });
        expect(writeRefusal).toMatchObject({ ok: false, errorCode: 'terminal_forbidden' });
        expect(await invokeAs(otherUi, 'machines.services.logs.read', {
            serverId: workspaces[0]!.serverId, machineId, serviceId: initial.target.id,
        })).toMatchObject({ ok: false, errorCode: 'terminal_forbidden' });
    });
    const again = await start(workspaces[0]!);
    expect(again.result).toMatchObject({ terminalView: expect.objectContaining({ kind: 'terminal_view' }) });
    const retainedMember = await present(terminal);
    expect(await (await fetch(again.url)).json()).toEqual(firstBody);
    expect((await readFile(resolve(roots[0]!, 'launches.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(1);
    await action('machines.terminal.write', { serverId: workspaces[0]!.serverId, machineId,
        terminalId: terminal.terminalId, event: { t: 'key', key: 'c', modifiers: ['ctrl'] } });
    while (!output.done) output = await read(output.nextByteOffset, true);
    expect((await read(output.nextByteOffset)).done).toBe(true);
    expect((await readFile(resolve(roots[0]!, 'launches.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(1);
    if (!initial.result.currentTarget) throw new Error('Interactive Start lost its control target');
    await stop(initial.result.currentTarget);
    const port = Number(new URL(initial.url).port);
    await withOccupiedPort(port, async () => {
        const refused = await invoke('localServices.launcher.start', serviceRequest(workspaces[0]!));
        expect(refused).toMatchObject({ ok: true, result: {
            status: 'failed', reasonCode: 'project_service_start_unavailable',
            establishmentFailure: { cause: 'port_in_use', port },
        } });
    });
    const restarted = await start(workspaces[0]!);
    expect(await (await fetch(restarted.url)).json()).not.toEqual(firstBody);
    const restartedTerminal = SessionTerminalTargetV1Schema.parse(restarted.result.terminalView);
    if (restartedTerminal.kind !== 'terminal_view') throw new Error('Restarted service has no terminal view');
    expect(restartedTerminal.terminalId).not.toBe(terminal.terminalId);
    expect(await present(restartedTerminal)).toEqual(retainedMember);
    expect((await presentedWorkspace()).tabs).toMatchObject([{ terminals: [{ id: retainedMember.terminalId,
        target: { terminalId: restartedTerminal.terminalId, terminalKey: restartedTerminal.terminalKey } }] }]);
});

it('TS.B.actionParity: CLI Copy/Open preserve the destination and approved Restart changes only its occurrence', async () => {
    await admittedControl('action-parity');
    await admittedControl('action-parity-cli', 'cli');
    const { roots, workspaces } = await createWorktrees('action-parity', { terminal: true });
    const [initial, sibling] = await Promise.all(workspaces.map(workspace => start(workspace)));
    const terminal = SessionTerminalTargetV1Schema.parse(initial.result.terminalView);
    if (terminal.kind !== 'terminal_view') throw new Error('Initial service has no terminal view');
    const { present, presentedWorkspace } = serviceTerminalPresentation(workspaces[0]!);
    const retainedMember = await present(terminal);
    if (!initial.result.currentTarget) throw new Error('Initial service lost its control target');
    const beforeCliRestart = await (await fetch(initial.url)).json();
    const siblingBefore = await (await fetch(sibling.url)).json();
    const copyDestination = async (target: LocalServiceManagedServiceActionTargetV1, observeApproval?: (artifactId: string) => void) => {
        const execution = await invokeCli('localServices.actions.copyUrl', { requestId: randomUUID(), target, action: 'copy_url' }, observeApproval);
        const failure = execution && typeof execution === 'object' && 'error' in execution ? execution.error : undefined;
        expect(execution, JSON.stringify(failure)).toMatchObject({ ok: true, data: {
            status: 'succeeded', action: 'copy_url', destinationUrl: expect.any(String),
        } });
        if (!execution || typeof execution !== 'object' || !('data' in execution))
            throw new Error('CLI Copy returned no Action result');
        const copied = LocalServiceCopyUrlResultV1Schema.parse(execution.data);
        if (!copied.destinationUrl) throw new Error('CLI Copy returned no canonical destination');
        return copied.destinationUrl;
    };
    const policy = { actionId: 'localServices.actions.copyUrl', audience: 'cli' };
    expect(await action('actions.policy.set', { ...policy, mode: 'ask_first' })).toMatchObject({ mode: 'ask_first' });
    const copyApprovals = new Set<string>();
    const copiedUrl = await copyDestination(initial.result.currentTarget, artifactId => copyApprovals.add(artifactId));
    expect(copyApprovals.size).toBe(1);
    expect(copiedUrl).toBe(beforeCliRestart.worktreeUrl);
    expect(await action('actions.policy.set', { ...policy, mode: 'allowed' })).toMatchObject({ mode: 'allowed' });
    try {
        const directCopyApprovals = new Set<string>();
        expect(await copyDestination(initial.result.currentTarget, artifactId => directCopyApprovals.add(artifactId))).toBe(copiedUrl);
        expect(directCopyApprovals.size).toBe(0);
    } finally {
        await action('actions.policy.set', { ...policy, mode: 'default' });
    }
    const copiedLocator = parseLocalServiceDeclarationPreviewLandingUrlV1(copiedUrl);
    expect(copiedLocator).toEqual({ serverId, machineId, targetId: initial.target.id });
    if (!copiedLocator) throw new Error('CLI Copy did not return a stable declaration locator');
    const openedPreview = await invokeCli('localServices.actions.openPreview', { requestId: randomUUID(),
        target: initial.result.currentTarget, action: 'open_preview' });
    if (openedPreview && typeof openedPreview === 'object' && 'data' in openedPreview) {
        const receipt = DaemonLocalServicePreviewOpenOrCreateResponseV1Schema.parse(openedPreview.data);
        expect(receipt.preview.resource).toMatchObject({ browserTarget: {
            kind: 'localServicePreview', machineId: copiedLocator.machineId, targetId: copiedLocator.targetId,
        } });
    } else {
        expect(openedPreview).toMatchObject({
            ok: false, error: { code: 'browser_unavailable', details: { destinationUrl: copiedUrl } },
        });
    }
    expect(await (await fetch(initial.url)).json()).toEqual(beforeCliRestart);
    expect((await readFile(resolve(roots[0]!, 'launches.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(1);
    const approvals = new Set<string>();
    const restartResult = await invokeCli('localServices.actions.restartManaged', {
        requestId: randomUUID(), target: initial.result.currentTarget, action: 'restart_managed',
    }, artifactId => approvals.add(artifactId));
    expect(restartResult, 'The real CLI receiver must admit service Restart').toMatchObject({ ok: true });
    if (!restartResult || typeof restartResult !== 'object' || !('data' in restartResult)) throw new Error('CLI Restart returned no data');
    const cliRestart = LocalServiceActionResultV1Schema.parse(restartResult.data);
    expect(cliRestart, JSON.stringify({ reasonCode: cliRestart.reasonCode, approvals: approvals.size }))
        .toMatchObject({ status: 'succeeded', action: 'restart_managed' });
    expect(approvals.size, 'One parent approval admits the service Restart').toBe(1);
    const afterCliRestart = LocalServiceLauncherSnapshotV1Schema.parse(await action('localServices.launcher.snapshot', {
        machineId, workspaceRoot: roots[0],
    })).targets.find(target => target.id === initial.target.id);
    if (!afterCliRestart?.endpointUrl) throw new Error('CLI Restart produced no serving occurrence');
    const cliTerminal = SessionTerminalTargetV1Schema.parse(afterCliRestart.terminalView);
    if (cliTerminal.kind !== 'terminal_view') throw new Error('CLI Restart produced no terminal view');
    expect(cliTerminal.terminalId).not.toBe(terminal.terminalId);
    const afterCliRestartFacts = await (await fetch(afterCliRestart.endpointUrl)).json();
    expect(afterCliRestartFacts.pid).not.toBe(beforeCliRestart.pid);
    expect(afterCliRestartFacts.worktreeUrl).toBe(copiedUrl);
    if (afterCliRestart.sourceClass?.kind !== 'managed_service') throw new Error('Restarted service has no managed identity');
    const restartedTarget = { ...initial.result.currentTarget, managedServiceId: afterCliRestart.sourceClass.managedServiceId };
    startedServices.delete(initial.result.currentTarget.managedServiceId);
    startedServices.set(restartedTarget.managedServiceId, restartedTarget);
    expect(await copyDestination(restartedTarget)).toBe(copiedUrl);
    const copiedPreview = DaemonLocalServicePreviewOpenOrCreateResponseV1Schema.parse(
        await action('localServices.preview.openOrCreate', { machineId: copiedLocator.machineId, launchTargetId: copiedLocator.targetId }));
    expect(copiedPreview.preview.resource.serviceTarget?.managedServiceId).toBe(restartedTarget.managedServiceId);
    const copiedTunnel = await previewTunnel(copiedPreview.preview.resource.previewId);
    try { expect(await (await fetch(copiedTunnel.url)).json()).toMatchObject({
        marker: 'first-worktree', pid: afterCliRestartFacts.pid, worktreeUrl: copiedUrl,
    }); } finally { await copiedTunnel.close(); }
    expect((await readFile(resolve(roots[0]!, 'launches.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(2);
    expect(await (await fetch(sibling.url)).json()).toEqual(siblingBefore);
    expect(await present(cliTerminal)).toEqual(retainedMember);
    expect((await presentedWorkspace()).tabs).toMatchObject([{ terminals: [{ id: retainedMember.terminalId,
        target: { terminalId: cliTerminal.terminalId, terminalKey: cliTerminal.terminalKey } }] }]);
});

it('TS.B.preview: two worktrees reconnect, then the same declaration locator follows an explicit service restart', async () => {
    await admittedControl('preview');
    const { roots, workspaces } = await createWorktrees('preview');
    const [initial, sibling] = await Promise.all(workspaces.map(workspace => start(workspace)));
    const initialFacts = await (await fetch(initial.url)).json();
    const siblingFacts = await (await fetch(sibling.url)).json();
    expect(siblingFacts.marker).toBe('second-worktree');
    expect(initialFacts.worktreeUrl, 'The service receives its stable private destination').toEqual(expect.any(String));
    const suppliedUrl = String(initialFacts.worktreeUrl);
    const locator = parseLocalServiceDeclarationPreviewLandingUrlV1(suppliedUrl);
    expect(locator).toEqual({ serverId, machineId, targetId: initial.target.id });
    if (!locator) throw new Error('The supplied worktree URL is not a canonical declaration locator');
    const request = { machineId: locator.machineId, launchTargetId: locator.targetId };
    takePreviewRegistrations();
    const opened = DaemonLocalServicePreviewOpenOrCreateResponseV1Schema.parse(
        await action('localServices.preview.openOrCreate', request));
    expect(takePreviewRegistrations()).toBe(1);
    expect(opened.preview.resource).toMatchObject({ machineId, serviceTarget: {
        managedServiceId: initial.result.currentTarget?.managedServiceId,
    } });
    const oldTunnel = await previewTunnel(opened.preview.resource.previewId);
    try {
        expect(await (await fetch(oldTunnel.url)).json()).toMatchObject({ marker: 'first-worktree',
            pid: initialFacts.pid, worktreeUrl: suppliedUrl });
    } finally { await oldTunnel.close(); }
    const retainedFile = resolve(happyHomeDir, 'worktree-ports.json');
    const retainedBytes = await readFile(retainedFile, 'utf8');
    const retainedStat = await stat(retainedFile, { bigint: true });
    takePreviewRegistrations();
    await restartDaemon();
    expect(await (await fetch(initial.url)).json()).toEqual(initialFacts);
    expect(await (await fetch(sibling.url)).json()).toEqual(siblingFacts);
    await action('localServices.preview.status', { machineId });
    expect(takePreviewRegistrations()).toBe(0);
    const reconnected = DaemonLocalServicePreviewOpenOrCreateResponseV1Schema.parse(
        await action('localServices.preview.openOrCreate', request));
    expect(takePreviewRegistrations()).toBe(1);
    expect(reconnected.preview.resource).toMatchObject({
        previewId: opened.preview.resource.previewId,
        serviceTarget: opened.preview.resource.serviceTarget,
    });
    const reconnectedTunnel = await previewTunnel(reconnected.preview.resource.previewId);
    try {
        expect(await (await fetch(reconnectedTunnel.url)).json()).toEqual(initialFacts);
        for (const root of roots) {
            expect((await readFile(resolve(root, 'launches.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(1);
        }
        expect(await readFile(retainedFile, 'utf8')).toBe(retainedBytes);
        const reconnectedStat = await stat(retainedFile, { bigint: true });
        expect([reconnectedStat.ino, reconnectedStat.mtimeNs]).toEqual([retainedStat.ino, retainedStat.mtimeNs]);
        if (!initial.result.currentTarget) throw new Error('Preview service lost its control target');
        await stop(initial.result.currentTarget);
        await withOccupiedPort(Number(new URL(initial.url).port), async () => {
            const oldGrant = await fetch(reconnectedTunnel.url).then(async response => ({ status: response.status, body: await response.text() }),
                error => ({ refused: error as unknown }));
            if ('refused' in oldGrant) expect(oldGrant.refused).toBeInstanceOf(TypeError);
            else {
                expect(oldGrant.status).toBeGreaterThanOrEqual(400);
                expect(oldGrant.body).not.toContain('foreign-marker');
            }
            const stopped = await invoke('localServices.preview.openOrCreate', request);
            expect(stopped).toMatchObject({ ok: false, errorCode: 'service_not_listening' });
            const oldOccurrence = await invoke('localServices.preview.openOrCreate', {
                machineId, serviceTarget: opened.preview.resource.serviceTarget,
            });
            expect(oldOccurrence).toMatchObject({ ok: false, errorCode: 'preview_target_unresolved' });
        });
        const restarted = await start(workspaces[0]!);
        const restartedFacts = await (await fetch(restarted.url)).json();
        expect(restartedFacts.worktreeUrl).toBe(suppliedUrl);
        expect(restartedFacts.pid).not.toBe(initialFacts.pid);
        const reopened = DaemonLocalServicePreviewOpenOrCreateResponseV1Schema.parse(
            await action('localServices.preview.openOrCreate', request));
        expect(reopened.preview.resource).toMatchObject({ serviceTarget: {
            managedServiceId: restarted.result.currentTarget?.managedServiceId,
        } });
        const newTunnel = await previewTunnel(reopened.preview.resource.previewId);
        try {
            expect(await (await fetch(newTunnel.url)).json()).toMatchObject({ marker: 'first-worktree',
                pid: restartedFacts.pid, worktreeUrl: suppliedUrl });
            expect((await readFile(resolve(roots[0]!, 'launches.jsonl'), 'utf8')).trim().split('\n')).toHaveLength(2);
        }
        finally { await newTunnel.close(); }
    } finally { await reconnectedTunnel.close(); }
});
