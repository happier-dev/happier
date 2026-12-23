import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { request as playwrightRequest } from '@playwright/test';
import { SessionTurnMutationV1Schema } from '@happier-dev/protocol';
import { SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { AccountEncryptionCurrentnessResponseSchema, ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { sealProviderAccountUsageSnapshot } from '@happier-dev/protocol/connect/accountUsage';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/providerAccountUsagePrimitives';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../../src/testkit/codexAppServerRemoteHarness.ts';
import {
    resolveQualifiedConnectedAccountServiceForLegacyServiceId,
} from '../../../src/testkit/connectedServicesRecovery.ts';
import { parseToolJson } from '../../../src/testkit/externalMcp.ts';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeSessionMcpToolOutcome } from '../../../src/testkit/fakeClaude.ts';
import { withLiveUsageAccount } from '../../../src/testkit/liveQa/usageLiveAccount.mjs';
import { repoRootDir } from '../../../src/testkit/paths.ts';

// Run through hstack-exec on an approved worker with the normal native Session custody available.
// This journey has no mounted UI step. Playwright independently reads the signed state over HTTPS.
const { values } = parseArgs({ options: { 'bed-url': { type: 'string' } } });
const home = new URL(values['bed-url']);
assert.equal(home.protocol, 'https:', 'Use a qualified HTTPS QA Home');
assert.equal(home.href, `${home.origin}/`, 'Use the QA Home origin');
assert(!home.username && !home.password, 'Use an origin without credentials');
const repo = repoRootDir();
const source = path => import(pathToFileURL(join(repo, path)).href);
const emit = (step, facts = {}) => console.log(JSON.stringify({ step, ...facts }));
const model = 'gpt-5.2-codex';
const serviceId = 'openai-codex';
const service = resolveQualifiedConnectedAccountServiceForLegacyServiceId(serviceId);
const serviceKey = buildQualifiedPluginContributionKey(service);
const primary = 'quota-primary';
const secondary = 'quota-secondary';
const groupId = 'active-switch-replay';
const syntheticCredential = 'disposable-local-quota-fixture';
const checkNow = SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.checkNow;

async function prepareDaemon({ scratch, env }) {
    const requestLogPath = join(scratch, 'codex-requests.jsonl');
    const workspace = join(scratch, 'workspace');
    const bin = join(scratch, 'bin');
    await mkdir(workspace, { mode: 0o700 });
    await mkdir(bin, { mode: 0o700 });
    const modelListStatePath = join(scratch, 'codex-models.json');
    await writeFile(modelListStatePath, JSON.stringify({ models: [
        { id: model, displayName: 'GPT-5.2-Codex', isDefault: true },
    ] }), { mode: 0o600 });
    const codex = await writeFakeCodexAppServerScript({ dir: scratch, requestLogPath,
        modelListStatePath, answerFromConfiguredResponses: false });
    await symlink(codex, join(bin, 'codex'));
    const executable = await readFile(codex, 'utf8');
    const versionProbe = 'if (process.argv.includes("--version"))';
    const nativeDispatch = '  await appendFile(requestLogPath, JSON.stringify({ method: msg.method ?? null';
    assert(executable.includes(versionProbe) && executable.includes(nativeDispatch), 'Native fixture extension points changed');
    const quota = (usedPercent) => ({ ordinaryUsageAllowed: usedPercent < 100,
        rateLimits: { primary: { usedPercent, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 } } });
    const quotaEnv = 'HAPPIER_E2E_FAKE_CODEX_APP_SERVER_RATE_LIMITS_JSON';
    const login = [
        '  if (msg.method === "account/login/start") {',
        `    const profile = msg.params?.chatgptAccountId;`,
        `    const allowed = ${JSON.stringify([primary, secondary])}.includes(profile)`,
        `      && msg.params?.accessToken === ${JSON.stringify(syntheticCredential)} && msg.params?.type === "chatgptAuthTokens";`,
        `    const selectedPrimary = allowed && profile === ${JSON.stringify(primary)};`,
        '    await appendFile(requestLogPath, JSON.stringify({ method: msg.method, selectedPrimary }) + "\\n");',
        `    if (allowed && !selectedPrimary) process.env.${quotaEnv} = ${JSON.stringify(JSON.stringify(quota(10)))};`,
        '    const response = allowed ? { result: {type: "chatgptAuthTokens"} } : {error: {code: -32602, message: "Unexpected fixture login"}};',
        '    write(JSON.stringify({ id: msg.id, ...response }) + "\\n");',
        '    return;',
        '  }',
    ].join('\n');
    await writeFile(codex, executable.replace(versionProbe, [
        'if (process.argv.slice(2).join(" ") === "login status") { console.error("Not logged in"); process.exit(1); }',
        `process.env.${quotaEnv} = ${JSON.stringify(JSON.stringify(quota(100)))};`, versionProbe,
    ].join('\n')).replace(nativeDispatch, `${login}\n${nativeDispatch}`));
    const { vendor } = await prepareRequester({ scratch, env });
    Object.assign(env, {
        PATH: [bin, env.PATH].filter(Boolean).join(delimiter), HAPPIER_CODEX_PATH: codex,
        HAPPIER_CODEX_APP_SERVER_BIN: codex, HAPPIER_CODEX_BACKEND_MODE: 'appServer',
        OPENAI_BASE_URL: 'http://127.0.0.1:1',
        HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '1', HAPPIER_CONNECTED_SERVICES_QUOTAS_ENABLED: '0',
    });
    return { requestLogPath, workspace, vendor };
}

async function createGroup(api, auth) {
    const { deriveAccountContentRootV2 } = await source('packages/protocol/src/crypto/keyDerivation.ts');
    const policy = await api.get(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1);
    assert.equal(policy.status(), 200, 'Could not read the signed account write policy');
    const { mode, accountScopedWriteV2At } = AccountEncryptionCurrentnessResponseSchema.parse(await policy.json());
    assert.equal(mode, 'e2ee');
    const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At });
    const material = { type: 'dataKey', machineKey: deriveAccountMachineKeyFromRecoverySecret(auth.accountSigningSeed),
        contentRoot: deriveAccountContentRootV2(auth.accountSigningSeed) };
    const post = async (path, data) => {
        const reply = await api.post(`/v4/connect/qualified/${path}`, { data });
        assert.equal(reply.status(), 200, `Could not set up signed fixture ${path}`);
        return reply.json();
    };
    const now = Date.now();
    const hour = 3_600_000;
    try {
        for (const id of [primary, secondary]) {
            const ref = { service, accountId: id };
            const content = sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: mode,
                material, writePolicy, randomBytes, payload: { v: 1, values: { accessToken: syntheticCredential,
                    refreshToken: syntheticCredential, idToken: syntheticCredential, providerAccountId: id, expiresAtMs: String(now + 24 * hour) } } });
            const { credentialRevision } = await post('credential', { ref, authenticationModeId: 'oauth', content,
                expectedCredentialRevision: null, metadata: { displayName: id, scopes: [], kind: 'oauth',
                    providerIdentity: { accountId: id, organizationId: id, email: `${id}@example.invalid` } } });
            assert(credentialRevision, 'Fixture quota must be linked to a credential revision');
            const recordKey = { providerId: serviceKey, accountSubjectId: id, subjectKind: 'account', quotaScope: 'organization', quotaScopeId: id };
            const recordId = buildProviderAccountUsageRecordId(recordKey);
            const snapshot = ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordId, recordKey, providerId: serviceKey,
                accountSubject: { kind: 'providerSubject', id, mergeKey: id }, state: 'loaded_data', planLabel: id, source: 'providerHttp',
                confidence: 'confirmed', observedAtMs: now, fetchedAtMs: now, staleAfterMs: hour, meters: [{ meterId: 'weekly',
                    label: 'Weekly', used: 10, limit: 100, remaining: 90, remainingPct: 90, usedPct: 10, utilizationPct: 10,
                    unit: 'count', status: 'ok', limitScope: 'account', confidence: 'exact', resetsAt: now + hour, resetAtMs: now + hour,
                    windowDurationMs: 604_800_000, details: { limitCategory: 'usage_limit' } }] });
            const observation = await post('provider-account-usage', { source: { bindingKind: 'account', ref }, recordId, recordKey,
                status: 'ok', fetchedAt: now, staleAfterMs: hour, expectedCredentialRevision: credentialRevision,
                expectedConfigurationRevision: null, payloadMode: 'sealed_account_scoped_v1',
                sealedPayload: sealProviderAccountUsageSnapshot({ material, writePolicy, snapshot, randomBytes }) });
            assert.equal(observation.source?.status, 'linked');
        }
    } finally {
        material.machineKey.fill(0);
        material.contentRoot.fill(0);
    }
    const group = { service, groupId };
    let receipt = await post('groups', { service, group: { groupId, displayName: 'Disposable quota group',
        policy: { strategy: 'priority', preTurnProbeMode: 'never', autoSwitch: true } } });
    const revisions = () => ({ expectedGeneration: receipt.group.generation, expectedIncarnation: receipt.group.incarnation,
        expectedRuntimeStateRevision: receipt.group.runtimeStateRevision });
    for (const [priority, connectedAccountId] of [primary, secondary].entries()) {
        receipt = await post('group/members', { group, connectedAccountId, priority, state: {}, ...revisions() });
    }
    await post('group/active-account', { group, connectedAccountId: primary, ...revisions() });
}

async function spawnSession(cli, ownedSessions, args) {
    const response = await cli('session', 'create', ...args);
    const payload = response?.data?.result ?? response?.data;
    const sessionId = payload?.session?.id ?? payload?.data?.sessionId ?? payload?.sessionId;
    assert(response?.ok && typeof sessionId === 'string', 'Fixture Session was refused');
    ownedSessions.add(sessionId);
    return sessionId;
}

async function armQuotaIssue(api, sessionId) {
    const turnId = randomUUID();
    const observedAt = Date.now();
    const issue = { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit', agentId: 'codex',
        agentTurnId: turnId, occurredAt: observedAt + 1, usageLimit: { v: 1, resetAtMs: observedAt + 3_600_000,
            retryAfterMs: 3_600_000, quotaScope: 'account', recoverability: 'wait' } };
    for (const [action, at] of [['begin', observedAt], ['fail', observedAt + 1]]) {
        const data = SessionTurnMutationV1Schema.parse({ v: 1, sessionId, agentId: 'codex', turnId,
            agentTurnId: turnId, mutationId: randomUUID(), observedAt: at, action, ...(action === 'fail' ? { issue } : {}) });
        const reply = await api.post(`/v1/sessions/${encodeURIComponent(sessionId)}/turns/mutations`, { data });
        assert(reply.ok() && (await reply.json()).applied, 'Signed quota issue was refused');
    }
}

const effectPayload = output => {
    const executed = output?.execution ?? output?.liveExecution ?? output;
    return executed?.result?.data ?? executed?.result ?? executed?.data ?? executed;
};

async function switchFromSession({ cli, act, caller, target, vendor, beforeApproval }) {
    const commandId = randomUUID();
    const input = { sessionId: target, operation: 'switch_account_now', resumePromptMode: 'off' };
    const delivery = await cli('session', 'send', caller, JSON.stringify({ id: commandId, name: 'action_execute',
        arguments: { actionId: checkNow, input } }), '--wait', '--timeout', '120');
    assert(delivery?.ok, 'The Agent Session did not accept the Switch request');
    const event = await readFakeClaudeSessionMcpToolOutcome(vendor.logPath, commandId);
    assert(event?.result && !event.result.isError, 'The Agent Session Switch tool was refused');
    let outcome = effectPayload(parseToolJson(event.result));
    if (outcome?.kind === 'approval_request_created') {
        await beforeApproval();
        const record = await act('approval.request.get', { artifactId: outcome.artifactId });
        assert.equal(record?.request?.actionId, checkNow, 'Approval must belong to the requested effect');
        outcome = effectPayload(await act('approval.request.decide', { artifactId: outcome.artifactId, decision: 'approve' }, true));
    }
    assert.equal(outcome?.ok, true, 'Approved Switch failed');
    return input;
}

async function prepareRequester({ scratch, env }) {
    const vendor = await createIsolatedFakeClaudeControlShim({ testDir: scratch, scenario: 'session-mcp-tool',
        captureEnvironmentKeys: [], logFullStdin: false });
    Object.assign(env, { HAPPIER_CLAUDE_PATH: vendor.executablePath, CLAUDE_CONFIG_DIR: vendor.configDir,
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' });
    return { vendor };
}

async function verifyCrossedSwitch({ accountId, input, verifyUnchanged }) {
    await withLiveUsageAccount({ app: home, home, label: 'live-usage-crossed-switch', emit, prepareDaemon: prepareRequester }, async ({
        accountId: crossedAccountId, machineId, serverId, cli, ownedSessions, prepared, scratch,
    }) => {
        assert.notEqual(crossedAccountId, accountId, 'The crossed requester must belong to another disposable Account');
        const caller = await spawnSession(cli, ownedSessions, ['--machine-id', machineId, '--server-id', serverId,
            '--path', scratch, '--agent', 'claude', '--terminal-json', '{"mode":"plain"}']);
        const commandId = randomUUID();
        const delivery = await cli('session', 'send', caller, JSON.stringify({ id: commandId, name: 'action_execute',
            arguments: { actionId: checkNow, input } }), '--wait', '--timeout', '120');
        assert(delivery?.ok, 'The crossed Agent Session did not accept the control input');
        const event = await readFakeClaudeSessionMcpToolOutcome(prepared.vendor.logPath, commandId);
        assert(event?.result, 'The crossed Agent Session never invoked the tool');
        const receipt = parseToolJson(event.result);
        const failure = effectPayload(receipt);
        const code = failure?.errorCode ?? failure?.error?.code ?? receipt?.errorCode ?? receipt?.error?.code;
        emit('crossed_switch_result', {
            code: typeof code === 'string' && /^[a-z0-9_]+$/u.test(code) ? code : undefined,
            error: event.result.isError === true, approvalCreated: failure?.kind === 'approval_request_created',
        });
        await verifyUnchanged();
        assert.equal(code, 'credential_scope_denied', 'Preserve the typed crossed-target refusal');
        assert(failure?.kind !== 'approval_request_created' && (event.result.isError || failure?.ok === false || receipt?.ok === false),
            'The crossed effect must end in a refusal');
        emit('crossed_switch_refused_before_effect', { cause: code });
    });
}

await withLiveUsageAccount({ app: home, home, label: 'live-usage-active-switch', emit, prepareDaemon }, async ({
    auth, accountId, serverId, machineId, cli, act, ownedSessions, prepared,
}) => {
    const { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } =
        await source('packages/protocol/src/clientCompatibility/accountStoredContentCompatibilityV1.ts');
    const { tryDecryptSessionOwnerMetadataView } = await source('apps/cli/src/session/transport/encryption/sessionEncryptionContext.ts');
    const { SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY, SessionUsageLimitRecoveryV1Schema } =
        await source('packages/protocol/src/sessions/state/valueSchemas/usageLimitRecovery.ts');
    const api = await playwrightRequest.newContext({ baseURL: home.origin, maxRedirects: 0, extraHTTPHeaders: {
        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
        authorization: `Bearer ${auth.token}`,
    } });
    try {
        await createGroup(api, auth);
        const common = ['--machine-id', machineId, '--server-id', serverId, '--path', prepared.workspace];
        const connectedServices = { v: 2, bindingsByServiceId: {
            [serviceKey]: { source: 'connected', selection: 'group', groupId },
        } };
        const target = await spawnSession(cli, ownedSessions, [...common, '--agent', 'codex', '--permission-mode', 'read-only',
            '--model', model, '--connected-services-json', JSON.stringify(connectedServices)]);
        const caller = await spawnSession(cli, ownedSessions, [...common, '--agent', 'claude', '--terminal-json', '{"mode":"plain"}']);
        assert.notEqual(caller, target, 'Use a distinct Agent Session requester');
        const credentials = { token: auth.token, encryption: { type: 'legacy', secret: auth.accountSigningSeed } };
        const readTarget = async () => {
            const response = await api.get(`/v2/sessions/${encodeURIComponent(target)}`);
            assert.equal(response.status(), 200, 'Independent signed Session read was refused');
            const { session } = await response.json();
            assert.equal(session?.active, true, 'The quota target must stay active');
            const metadata = tryDecryptSessionOwnerMetadataView({ rawSession: session, accountEncryptionMode: 'e2ee', credentials });
            const binding = metadata?.connectedServices?.bindingsByServiceId?.[serviceKey];
            assert(binding?.selection === 'group' && binding.groupId === groupId, 'The active target must keep its qualified group');
            return SessionUsageLimitRecoveryV1Schema.safeParse(metadata?.[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]).data?.attemptCount;
        };
        const counters = async () => {
            const tape = await readFakeCodexAppServerRequestLog(prepared.requestLogPath);
            return { quota: tape.filter(row => row.method === 'account/rateLimits/read').length,
                turns: tape.filter(row => row.method === 'turn/start').length };
        };
        await readTarget();
        await armQuotaIssue(api, target);
        const before = await counters();
        const input = await switchFromSession({ cli, act, caller, target, vendor: prepared.vendor,
            beforeApproval: async () => assert.deepEqual(await counters(), before, 'Switch acted before approval') });
        const after = await counters();
        assert(after.quota > before.quota && after.turns === before.turns, 'Switch must probe quota without starting a turn');
        const attempts = await readTarget();
        emit('active_switch_from_distinct_agent_reopened', { nativeQuotaProbes: after.quota - before.quota, nativeTurns: 0 });
        await verifyCrossedSwitch({ accountId, input, verifyUnchanged: async () => {
            assert.equal(await readTarget(), attempts, 'Crossed Switch changed recovery');
            assert.deepEqual(await counters(), after, 'Crossed Switch reached the provider');
        } });
    } finally { await api.dispose(); }
});
