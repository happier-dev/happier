import { afterEach, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { buildApprovalProfileArtifactHeaderV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { buildAskMeApprovalProfileIdV1 } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { createCapabilitiesService } from '@/capabilities/service';
import { configuration } from '@/configuration';
import { registerExecutionRunRpcHandlers } from '@/rpc/handlers/executionRuns/registerExecutionRunRpcHandlers';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createCliActionExecutorFromCredentials } from '../createCliActionExecutorFromCredentials';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from '../widgetApproval.testkit';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); resetInMemoryAccountSettingsContextForTests(); });

const PROFILE_ID = 'asks-before-starts';
const QUIET_PROFILE_ID = 'names-no-action';
const RUN = { runId: 'run-1', callId: 'call-1', sidechainId: 'call-1' };
const request = { intent: 'agent', instructions: 'Explain the captured comparison',
    backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response' } as const;

/** Home HTTP and the Agent behind the Run host are the only stand-ins. */
async function openRunHost(accountSettings: Parameters<typeof accountSettingsParse>[0] = {}) {
    vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
    const base = 'https://run-start-ask.test';
    const accountId = 'run-start-account';
    const machineId = 'run-start-machine';
    const serverId = configuration.activeServerId;
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
        encryption: null, credentialProvenance: 'stored_session' as const };
    const app = Fastify();
    const features = registerAccountHomeHttp(app, { accountId, serverId: 'srv_run_start', settings: accountSettingsParse({}) });
    const artifacts = registerPlainArtifactRoutes(app, accountId);
    const profile = { kind: 'approval-profile.v1' as const, profile: { name: 'Asks before Starts', actions: {
        'execution.run.start': { approvalRequiredSurfaces: ['mcp' as const] },
        'execution.run.send': { approvalRequiredSurfaces: ['mcp' as const] },
        'execution.run.stop': { approvalRequiredSurfaces: ['mcp' as const] } } } };
    artifacts.seed(PROFILE_ID, encodePlainArtifactStoredContent(buildApprovalProfileArtifactHeaderV1(profile)),
        encodePlainArtifactStoredContent({ body: JSON.stringify(profile) }));
    const quiet = { kind: 'approval-profile.v1' as const, profile: { name: 'Names no Action', actions: {} } };
    artifacts.seed(QUIET_PROFILE_ID, encodePlainArtifactStoredContent(buildApprovalProfileArtifactHeaderV1(quiet)),
        encodePlainArtifactStoredContent({ body: JSON.stringify(quiet) }));
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: base });
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(features), { status: 200, headers: { 'content-type': 'application/json' } }));
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain' });
    const starts = vi.fn().mockResolvedValue(RUN);
    const sends = vi.fn().mockResolvedValue({ ok: true });
    const stops = vi.fn().mockResolvedValue({ ok: true });
    let manager: ExecutionRunHostBridge | undefined;
    const registration = registerExecutionRunRpcHandlers(rpc, { sessionId: null, machineId, serverId, serverUrl: base, cwd: '/repo',
        parentProvider: 'daemon.executionRuns', runtimeAccountId: accountId, sendAcp: async () => {},
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings: accountSettingsParse(accountSettings), credentials }),
        onManagerCreated: created => {
            manager = created;
            vi.spyOn(created, 'start').mockImplementation(starts);
            vi.spyOn(created, 'send').mockImplementation(sends);
            vi.spyOn(created, 'stop').mockImplementation(stops);
            vi.spyOn(created, 'getForRequest').mockResolvedValue({ ...request, ...RUN, sessionId: null,
                depth: 0, backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, backendId: 'claude', status: 'running', startedAtMs: 1 });
        } });
    const capabilities = createCapabilitiesService({ capabilities: [executionRunsCapability],
        checklists: { [CHECKLIST_IDS.NEW_SESSION]: [], [CHECKLIST_IDS.MACHINE_DETAILS]: [] },
        buildContext: async () => { throw new Error('No capability probes during start'); } });
    const executor = () => createCliActionExecutorFromCredentials({ credentials, serverId, serverApiUrl: base, machineId,
        machineActionDirectTargetTransport: { machineId, invoke: async (method, input, options) => {
            if (method === RPC_METHODS.CAPABILITIES_DESCRIBE) return capabilities.describe();
            if (method !== SESSION_RPC_METHODS.EXECUTION_RUN_START && method !== SESSION_RPC_METHODS.EXECUTION_RUN_SEND
                && method !== SESSION_RPC_METHODS.EXECUTION_RUN_STOP) throw new Error(`Unexpected Machine method ${method}`);
            return rpc.invokeLocal(method, input, options);
        } } });
    return { rpc, starts, sends, stops, run: <T>(work: (execute: ReturnType<typeof executor>['execute']) => Promise<T>) =>
        runWithServerHttpBaseUrl(base, () => { const { execute } = executor(); return work(execute); }),
    close: async () => { registration.dispose(); await manager?.dispose(); restoreHttp(); await app.close(); } };
}

it.each<readonly [string, Partial<ActionExecutorContext>]>([
    ['the person chose', { approvalProfileId: PROFILE_ID, authority: 'present_user' }],
    ['a Team set', { approvalProfileId: PROFILE_ID, approvalProfileTeamOrGroupDerived: true, authority: 'account_automation' }],
    ['for starts from outside', { approvalProfileId: 'builtin:external_restricted', authority: 'account_automation' }],
])('starts the Run once its Ask is allowed under the profile %s', async (_who, caller) => {
    const home = await openRunHost();
    try {
        const asked = await home.run(execute => execute('execution.run.start', { sessionId: null, ...request }, {
            surface: 'mcp', actionCaller: { kind: 'host' }, actionRequestId: 'run-start', ...caller }));
        expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: expect.any(String) } });
        expect(home.starts).not.toHaveBeenCalled();
        const { artifactId } = (asked as { result: { artifactId: string } }).result;
        const decided = await home.run(execute => execute('approval.request.decide', { artifactId, decision: 'approve' },
            { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: 'run-start-decision' }));
        expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(home.starts).toHaveBeenCalledTimes(1);
        // The Run keeps the profile, which goes on deciding everything the Run itself does.
        expect(home.starts.mock.calls[0]![0]).toMatchObject({ approvalProfileId: caller.approvalProfileId });
    } finally { await home.close(); }
});

const asksBeforeStarts = { surface: 'mcp', authority: 'present_user', approvalProfileId: PROFILE_ID } as const;
// Ask me is about the person's Agents: a client outside Happier brings no Session profile.
const asksOnTop = { surface: 'agent', authority: 'account_automation', approvalProfileTeamOrGroupDerived: true,
    approvalProfileId: buildAskMeApprovalProfileIdV1(QUIET_PROFILE_ID) } as const;
it.each([
    { does: 'delivers a message to', actionId: 'execution.run.send', input: { message: 'Go on' }, call: 'sends', under: 'its profile', caller: asksBeforeStarts },
    { does: 'stops', actionId: 'execution.run.stop', input: {}, call: 'stops', under: 'its profile', caller: asksBeforeStarts },
    { does: 'stops', actionId: 'execution.run.stop', input: {}, call: 'stops',
        under: 'Ask me on top of a Team profile that names nothing', caller: asksOnTop },
] as const)('$does a running Run once its Ask is allowed under $under', async ({ actionId, input, call, caller }) => {
    const home = await openRunHost();
    try {
        const asked = await home.run(execute => execute(actionId, { sessionId: null, runId: RUN.runId, ...input }, {
            ...caller, actionCaller: { kind: 'host' }, actionRequestId: 'run-call' }));
        expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: expect.any(String) } });
        expect(home[call]).not.toHaveBeenCalled();
        const { artifactId } = (asked as { result: { artifactId: string } }).result;
        const decided = await home.run(execute => execute('approval.request.decide', { artifactId, decision: 'approve' },
            { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, actionRequestId: 'run-call-decision' }));
        expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(home[call]).toHaveBeenCalledTimes(1);
        expect(home[call].mock.calls[0]).toEqual(expect.arrayContaining([RUN.runId]));
    } finally { await home.close(); }
});

it('keeps asking when a remote caller writes the decision into its own request', async () => {
    const home = await openRunHost({ actionsSettingsV1: { v: 1, actions: {
        'execution.run.start': { approvalRequiredSurfaces: ['rpc'] } } } });
    try {
        const decision = { bypassApprovals: true };
        const packet = { method: `machine:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`, callerAuthority: 'present_user' as const,
            params: { ...request, ...decision, localActionContext: decision }, ...decision, localActionContext: decision };
        const refused = await home.rpc.handleRequest(packet, undefined, undefined, decision);
        expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
        expect(home.starts).not.toHaveBeenCalled();
    } finally { await home.close(); }
});
