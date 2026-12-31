import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildUsageLimitIssueFingerprint, type SessionRuntimeIssueV1 } from '@happier-dev/protocol';
import { createSessionTurnLifecycle } from '@/agent/runtime/session/turn/lifecycle';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { createTestAcpRuntime } from '@/testkit/backends/acpRuntime';
import { createFakeAcpRuntimeBackend } from '@/testkit/backends/acpRuntimeBackend';
import { createApprovedPermissionHandler } from '@/testkit/backends/permissionHandler';
import { createBasicSessionClientWithOverrides } from '@/testkit/backends/sessionFixtures';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { resetConnectedServiceRuntimeAuthFailureReportDedupeForTests } from '@/daemon/connectedServices/runtimeAuth/reportConnectedServiceRuntimeAuthFailureToDaemon';
import { agent } from '../index';
import { createAgyConnectedServiceRuntimeAuthAdapter } from './createAgyConnectedServiceRuntimeAuthAdapter';
import { classifyAgyAssistantTurnFailure, reportAgyTurnFailure } from './classifyAgyRuntimeFailure';
import { openSqliteDatabaseSync } from '@/utils/sqlite/sqliteSync';

const daemonBoundary = vi.hoisted(() => ({ notify: vi.fn(), outboxRoot: '' }));
vi.mock('@/daemon/controlClient', () => ({ notifyDaemonConnectedServiceRuntimeAuthFailure: daemonBoundary.notify }));
// Keep daemon transport and its filesystem outbox scoped to disposable test boundaries.
vi.mock('@/configuration', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  return { ...actual, configuration: Object.create(actual.configuration, { activeServerDir: { get: () => daemonBoundary.outboxRoot } }) };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetConnectedServiceRuntimeAuthFailureReportDedupeForTests(); daemonBoundary.notify.mockReset(); });

// Observed `agy acp` 1.5.18 rendering of a failed turn: one assistant chunk, then stopReason end_turn.
const OBSERVED_API_KEY_FAILURE = '\n⚠ agent executor error: generating and executing: Error 400, Message: API key not valid. Please pass a valid API key., Status: INVALID_ARGUMENT, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:googleapis.com metadata:map[service:generativelanguage.googleapis.com] reason:API_KEY_INVALID]]\n';
const QUOTA_FAILURE = '\n⚠ agent executor error: You have exhausted your quota on this model.\n';
const selection = { serviceId: 'antigravity', profileId: 'selected-profile', groupId: 'selected-pool', generation: 7 };

function classify(error: unknown) {
  return createAgyConnectedServiceRuntimeAuthAdapter().classifyRuntimeAuthFailure({ target: { agentId: 'agy' }, error, selection });
}

describe('Antigravity native turn-failure classification', () => {
  it.each([
    ['You have exhausted your quota on this model.', { kind: 'usage_limit', limitCategory: 'usage_limit' }],
    ['Error 429, Message: Resource has been exhausted (e.g. check quota)., Status: RESOURCE_EXHAUSTED', { kind: 'usage_limit', limitCategory: 'usage_limit' }],
    ["Your organization's prepaid balance is insufficient. Contact your administrator to add funds.", { kind: 'plan', limitCategory: 'plan_invalid' }],
    ['Verification required. Please complete verification in your browser to continue. https://accounts.google.com/verify?x=1', { kind: 'validation', action: { kind: 'open_url', url: 'https://accounts.google.com/verify?x=1' } }],
    ['Your account is blocked due to a Terms of Service violation. Submit an appeal: https://support.google.com/appeal.', { kind: 'account_disabled', action: { kind: 'open_url', url: 'https://support.google.com/appeal' } }],
    [OBSERVED_API_KEY_FAILURE, { kind: 'auth_expired', limitCategory: 'auth_invalid' }],
  ])('classifies %j with the selected account tuple', (message, expected) => {
    expect(classify(new Error(message))).toMatchObject({
      ...expected, serviceId: 'antigravity', profileId: 'selected-profile', groupId: 'selected-pool', groupGeneration: 7,
    });
  });

  it('classifies the observed individual-quota message as a usage limit with its reset time', () => {
    // Observed live (agy acp, 2026-11-27): the final assistant line of a turn that ended with end_turn.
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const classification = classify(new Error('Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 142h7m6s.'));
    expect(classification).toMatchObject({
      kind: 'usage_limit', limitCategory: 'usage_limit', serviceId: 'antigravity', profileId: 'selected-profile', groupId: 'selected-pool',
      resetsAtMs: 1_000_000 + ((142 * 60 + 7) * 60 + 6) * 1000,
    });
  });

  it('fails the turn on the bare verification line agy acp prints without a link', () => {
    // Observed live (agy acp 1.5.x, 2026-11-27, new account): the whole turn reply was "\n⚠ Verification required\n".
    const failure = classifyAgyAssistantTurnFailure({ text: '\n⚠ Verification required\n', processEnv: {} });
    expect((failure as { runtimeAuthClassification?: unknown } | null)?.runtimeAuthClassification).toMatchObject({
      kind: 'validation', limitCategory: 'validation_failed', serviceId: 'antigravity',
    });
  });

  it('keeps unrelated provider errors unclassified', () => {
    expect(classify(new Error('failed to construct executor: plan model not specified; you must specify a valid model'))).toBeNull();
  });

  it('surfaces a printed verification link as a labelled action on a specific failure notice', () => {
    const url = 'https://accounts.google.com/signin/continue?sarp=1';
    const classification = classify(`Verification required. Please complete verification in your browser to continue. ${url}`);
    const issue = classifyPrimarySessionRuntimeIssue({ provider: 'agy', cause: 'session_error', error: { runtimeAuthClassification: classification }, occurredAt: 1 });
    expect(issue).toMatchObject({ sanitizedPreview: 'Account verification required',
      usageLimit: { action: { kind: 'open_url', labelKey: 'verify_account', url } } });
  });

  it('surfaces the appeal link of a Terms of Service block as the issue action', () => {
    const classification = classify('Your account is blocked due to a Terms of Service violation. https://support.google.com/appeal');
    const issue = classifyPrimarySessionRuntimeIssue({ provider: 'agy', cause: 'session_error', error: { runtimeAuthClassification: classification }, occurredAt: 1 });
    expect(issue).toMatchObject({ source: 'provider_status_error', usageLimit: { action: { kind: 'open_url', url: 'https://support.google.com/appeal' } } });
  });

  it('fails the turn on a native failure chunk and reports the selected account to daemon recovery', async () => {
    await withConversationStore([[14, 'user input'], [15, 'partial answer'], [ERROR_STEP, RECORDED_QUOTA_ERROR]], async (geminiHome) => {
      const outboxRoot = await mkdtemp(join(tmpdir(), 'agy-runtime-recovery-'));
      daemonBoundary.outboxRoot = outboxRoot;
      const reports: unknown[] = [];
      const sent: unknown[] = [];
      const failedIssues: SessionRuntimeIssueV1[] = [];
      const lifecycle = createSessionTurnLifecycle({ sessionId: 'agy-selected-recovery', enqueueSessionTurn: async (mutation) => {
        if (mutation.action === 'fail' && mutation.issue) failedIssues.push(mutation.issue);
      } });
      daemonBoundary.notify.mockImplementation(async (body: unknown) => {
        reports.push(body);
        return { ok: true, result: { status: 'recovery_superseded', reason: 'source_tuple_mismatch', serviceId: 'antigravity' } };
      });
      const backend = createFakeAcpRuntimeBackend();
      const runtime = createTestAcpRuntime({ provider: 'agy', directory: '/tmp', happierSessionId: 'agy-selected-recovery',
        processEnv: { GEMINI_HOME: geminiHome, HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{ kind: 'group', serviceId: 'antigravity', groupId: 'selected-pool', activeProfileId: 'selected-profile', fallbackProfileId: 'fallback', generation: 7, credentialRevision: 'csr_abcdefghijklmnopqrstuv' }]) },
        session: createBasicSessionClientWithOverrides({ sessionTurnLifecycle: lifecycle, sendAgentMessage: (provider, body) => { sent.push(body); void lifecycle.observeAcpLifecycleMarker({ provider, body }).pendingWrite; } }),
        messageBuffer: new MessageBuffer(), mcpServers: {}, permissionHandler: createApprovedPermissionHandler(), onThinkingChange: () => {}, ensureBackend: async () => backend,
        hooks: await agent.getAcpRuntimeTurnHooks?.() });
      try {
        await runtime.startOrLoad({ resumeId: null });
        runtime.beginTurn();
        backend.emit({ type: 'model-output', textDelta: 'I will inspect the repository.' });
        backend.emit({ type: 'model-output', textDelta: QUOTA_FAILURE });
        const error = await runtime.sendPrompt('continue').then(() => null, (failure: unknown) => failure);
        expect(error).toBeInstanceOf(Error);
        await runtime.failTurn(error);
        await runtime.flushTurn();
        await expect.poll(() => reports.length).toBe(1);
        expect(reports[0]).toMatchObject({ sessionId: 'agy-selected-recovery', classification: {
          kind: 'usage_limit', serviceId: 'antigravity', profileId: 'selected-profile', groupId: 'selected-pool', groupGeneration: 7,
          credentialRevision: 'csr_abcdefghijklmnopqrstuv',
          runtimeIssueFingerprint: buildUsageLimitIssueFingerprint(failedIssues[0]!),
        } });
        expect(sent).toContainEqual(expect.objectContaining({ type: 'turn_failed', issue: expect.objectContaining({ source: 'usage_limit' }) }));
      } finally {
        await runtime.reset();
        await rm(outboxRoot, { recursive: true, force: true });
      }
    });
  });

  it.each([
    ['a quoted quota message', 'The CLI says: You have exhausted your quota on this model.'],
    ['a quoted terminal quota line', 'The warning I was asked to explain is:\n⚠ You have exhausted your quota on this model.\n'],
    ['a warning sign followed by more answer text', '⚠ You have exhausted your quota on this model.\nHere is how to fix the code.'],
    // CLI notice line (changelog), not a failure: the turn itself finished.
    ['the plugin sign-in notice', 'Done.\n⚠ The Linear plugin needs you to sign in. Open /plugin to sign in.\n'],
  ])('completes an ordinary turn for %s', async (_label, text) => {
    const backend = createFakeAcpRuntimeBackend();
    const runtime = createTestAcpRuntime({ provider: 'agy', directory: '/tmp', session: createBasicSessionClientWithOverrides(),
      messageBuffer: new MessageBuffer(), mcpServers: {}, permissionHandler: createApprovedPermissionHandler(), onThinkingChange: () => {}, ensureBackend: async () => backend,
      hooks: await agent.getAcpRuntimeTurnHooks?.() });
    await runtime.startOrLoad({ resumeId: null });
    runtime.beginTurn();
    backend.emit({ type: 'model-output', textDelta: text });
    await expect(runtime.sendPrompt('explain')).resolves.toBeUndefined();
    await runtime.flushTurn();
  });
});

// The step agy appends to its conversation store when a turn fails (CORTEX_STEP_TYPE_ERROR_MESSAGE).
const ERROR_STEP = 17;
// Shapes observed in local agy 1.5.x conversation stores (values replaced).
const RECORDED_QUOTA_ERROR = `Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h33m38s.\u0001RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 1h33m38s.\u0001HTTP 429 Too Many Requests
{
  "error": {
    "code": 429,
    "details": [
      {
        "@type": "type.googleapis.com/google.rpc.ErrorInfo",
        "domain": "cloudcode-pa.googleapis.com",
        "metadata": { "model": "gemini-model", "quotaResetDelay": "4m42.5s", "quotaResetTimeStamp": "2026-11-29T21:45:20Z" },
        "reason": "QUOTA_EXHAUSTED"
      },
      { "@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "282.5s" }
    ],
    "message": "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4m42s.",
    "status": "RESOURCE_EXHAUSTED"
  }
}`;
const RECORDED_VERIFY_URL = 'https://accounts.google.com/signin/continue?sarp=1&continue=private-value';
const RECORDED_VERIFICATION_ERROR = `Verification Required\u0001PERMISSION_DENIED (code 403): Verify your account to continue.\u0001HTTP 403 Forbidden
{
  "error": {
    "code": 403,
    "details": [
      {
        "@type": "type.googleapis.com/google.rpc.ErrorInfo",
        "domain": "cloudcode-pa.googleapis.com",
        "metadata": {
          "validation_error_message": "Verify your account to continue.",
          "validation_learn_more_url": "https://support.google.com/learn-more",
          "validation_url": "https://accounts.google.com/signin/continue?sarp=1\\u0026continue=private-value"
        },
        "reason": "VALIDATION_REQUIRED"
      }
    ],
    "status": "PERMISSION_DENIED"
  }
}`;

async function withConversationStore<T>(steps: ReadonlyArray<readonly [number, string]>, run: (geminiHome: string) => Promise<T>): Promise<T> {
  const geminiHome = await mkdtemp(join(tmpdir(), 'agy-conversations-'));
  try {
    await mkdir(join(geminiHome, 'antigravity-cli', 'conversations'), { recursive: true });
    const db = openSqliteDatabaseSync(join(geminiHome, 'antigravity-cli', 'conversations', 'sess_main.db'));
    db.exec('CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, step_payload blob)');
    steps.forEach(([type, payload], idx) => {
      db.prepare('INSERT INTO steps (idx, step_type, step_payload) VALUES (?, ?, ?)').run(idx, type, new TextEncoder().encode(`\u0008\u0012${payload}`));
    });
    db.close();
    return await run(geminiHome);
  } finally {
    await rm(geminiHome, { recursive: true, force: true });
  }
}

async function runAgyTurn(params: Readonly<{
  text?: string; stopReason?: 'end_turn' | 'refusal'; processEnv?: NodeJS.ProcessEnv; committedMessages?: string[];
}>) {
  const backend = createFakeAcpRuntimeBackend({
    waitForResponseComplete: async () => params.stopReason === 'refusal' ? { kind: 'refused', stopReason: 'refusal' } : { kind: 'completed', stopReason: 'end_turn' },
  });
  const runtime = createTestAcpRuntime({ provider: 'agy', directory: '/tmp', session: createBasicSessionClientWithOverrides({
    sendAgentMessageCommitted: async (_provider, body) => {
      if (body.type === 'message') params.committedMessages?.push(body.message);
    },
  }),
    processEnv: params.processEnv ?? {},
    messageBuffer: new MessageBuffer(), mcpServers: {}, permissionHandler: createApprovedPermissionHandler(), onThinkingChange: () => {}, ensureBackend: async () => backend,
    hooks: await agent.getAcpRuntimeTurnHooks?.() });
  await runtime.startOrLoad({ resumeId: null });
  runtime.beginTurn();
  if (params.text) backend.emit({ type: 'model-output', textDelta: params.text });
  const error = await runtime.sendPrompt('continue').then(() => null, (failure: unknown) => failure);
  await runtime.reset();
  return error as (Error & { runtimeAuthClassification?: Record<string, unknown> }) | null;
}

describe('Antigravity turn failures beyond the recognised messages', () => {
  it('fails the turn as a generic provider error for an unrecognised terminal failure record', async () => {
    const error = await runAgyTurn({ text: '\n⚠ Agent execution terminated due to error.\n' });
    expect(error).toBeInstanceOf(Error);
    expect(error?.runtimeAuthClassification).toBeUndefined();
    expect(classifyPrimarySessionRuntimeIssue({ provider: 'agy', cause: 'status_error', error, occurredAt: 1 }))
      .toMatchObject({ source: 'provider_status_error', code: 'provider_status_error' });
  });

  it('reports a terminal failure without scheduling quota recovery when the conversation store cannot be read', async () => {
    const warning = 'Individual quota reached. Resets in 2h.';
    const committedMessages: string[] = [];
    const error = await withConversationStore([], async (geminiHome) => {
      await writeFile(join(geminiHome, 'antigravity-cli', 'conversations', 'sess_main.db'), 'invalid sqlite database');
      return await runAgyTurn({
        text: `Partial response.\n⚠ ${warning}\n`,
        processEnv: { GEMINI_HOME: geminiHome },
        committedMessages,
      });
    });
    expect(error).toBeInstanceOf(Error);
    expect(error?.runtimeAuthClassification).toBeUndefined();
    const issue = classifyPrimarySessionRuntimeIssue({ provider: 'agy', cause: 'session_error', error, occurredAt: 1 });
    expect(issue).toMatchObject({ source: 'provider_session_error', code: 'provider_session_error' });
    expect(issue).not.toHaveProperty('usageLimit');
    expect(committedMessages.join('\n')).toContain(warning);
  });

  it('fails a refused turn as a usage limit of the selected account', async () => {
    const error = await runAgyTurn({ stopReason: 'refusal', processEnv: { HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([
      { kind: 'group', serviceId: 'antigravity', groupId: 'selected-pool', activeProfileId: 'selected-profile', fallbackProfileId: 'fallback', generation: 7 }]) } });
    expect(error?.runtimeAuthClassification).toMatchObject({ kind: 'usage_limit', limitCategory: 'usage_limit', serviceId: 'antigravity', profileId: 'selected-profile', groupId: 'selected-pool' });
    expect(classifyPrimarySessionRuntimeIssue({ provider: 'agy', cause: 'status_error', error, occurredAt: 1 })).toMatchObject({ source: 'usage_limit' });
  });

  it('reads the quota reset from the Go-map details of the failure record', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const error = await runAgyTurn({ text: '\n⚠ agent executor error: Error 429, Message: Individual quota reached., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo metadata:map[quotaResetDelay:4m42.5s] reason:QUOTA_EXHAUSTED]]\n' });
    expect(error?.runtimeAuthClassification).toMatchObject({ kind: 'usage_limit', resetsAtMs: 1_000_000 + 282_500, retryAfterMs: 282_500 });
  });

  it('classifies the error agy recorded for the failed turn in its conversation store', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const error = await withConversationStore([[14, 'user input'], [15, 'partial answer'], [ERROR_STEP, RECORDED_QUOTA_ERROR]], (geminiHome) =>
      runAgyTurn({ text: '\n⚠ Agent execution terminated due to error.\n', processEnv: { GEMINI_HOME: geminiHome } }));
    expect(error?.runtimeAuthClassification).toMatchObject({ kind: 'usage_limit', resetsAtMs: 1_000_000 + 282_500 });
  });

  it('offers the verification link agy recorded with the failed turn', async () => {
    const error = await withConversationStore([[14, 'user input'], [ERROR_STEP, RECORDED_VERIFICATION_ERROR]], (geminiHome) =>
      runAgyTurn({ text: '\n⚠ Verification required\n', processEnv: { GEMINI_HOME: geminiHome } }));
    expect(error?.runtimeAuthClassification).toMatchObject({ kind: 'validation',
      action: { kind: 'open_url', labelKey: 'verify_account', url: RECORDED_VERIFY_URL } });
  });

  it('ignores an error recorded for an earlier turn', async () => {
    const error = await withConversationStore([[ERROR_STEP, RECORDED_VERIFICATION_ERROR], [14, 'user input'], [15, 'answer']], (geminiHome) =>
      runAgyTurn({ text: '\n⚠ Agent execution terminated due to error.\n', processEnv: { GEMINI_HOME: geminiHome } }));
    expect(error).toBeInstanceOf(Error);
    expect(error?.runtimeAuthClassification).toBeUndefined();
  });
});

describe('Antigravity verification-required turn', () => {
  const profileSelection = JSON.stringify([{ kind: 'profile', serviceId: 'antigravity', profileId: 'unverified-profile', credentialRevision: 'csr_abcdefghijklmnopqrstuv' }]);
  const poolSelection = JSON.stringify([{ kind: 'group', serviceId: 'antigravity', groupId: 'pool', activeProfileId: 'unverified-profile', fallbackProfileId: 'unverified-profile', generation: 3, credentialRevision: 'csr_abcdefghijklmnopqrstuv' }]);

  async function runVerificationFailure(params: Readonly<{ daemonResult?: unknown; reports?: number; selection?: string; failure?: string }>) {
    const root = await mkdtemp(join(tmpdir(), 'agy-verification-'));
    daemonBoundary.outboxRoot = root;
    daemonBoundary.notify.mockResolvedValue({ ok: true, result: params.daemonResult ?? { status: 'recovery_action_required',
      action: { kind: 'profile_action_required', serviceId: 'antigravity', profileId: 'unverified-profile', groupId: null, reason: 'validation' } } });
    const requests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { requests.push(url); return new Response('{}'); }));
    const messages: string[] = [];
    const session = { sendSessionEvent: (event: { type: string; message?: string }) => {
      if (event.type === 'message' && event.message) messages.push(event.message);
    } };
    try {
      for (let index = 0; index < (params.reports ?? 1); index += 1) {
        await reportAgyTurnFailure({ error: new Error(params.failure ?? 'Verification required'), sessionId: 'agy-unverified', session: session as never,
          processEnv: { HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: params.selection ?? poolSelection, GEMINI_HOME: join(root, 'gemini-home') } });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    return { messages, requests };
  }

  it.each([['a pool member', poolSelection], ['a single account', profileSelection]])('asks %s to verify with Google once, without any request to Google', async (_label, selection) => {
    const { messages, requests } = await runVerificationFailure({ selection, reports: 2 });
    expect(requests).toEqual([]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/verify this Antigravity account/u);
    expect(messages[0]).not.toMatch(/https?:/u);
  });

  it('adds no second notice when the failure itself carried the link the failure row already offers', async () => {
    const { messages, requests } = await runVerificationFailure({ failure: `Verify your account to continue. ${RECORDED_VERIFY_URL}` });
    expect(messages).toEqual([]);
    expect(requests).toEqual([]);
  });

  it('keeps the account-switch message when the pool moved the session to another account', async () => {
    const { messages } = await runVerificationFailure({ daemonResult: { status: 'switch_attempted', result: { status: 'switched', activeProfileId: 'other', mode: 'restart_resume' } } });
    expect(messages).toEqual(['Connected-service account switched to other; restarting session.']);
  });
});

// Recorded on agy 1.5.x (one local sample): the error step text of a turn that ended on an upstream 404.
const RECORDED_NOT_FOUND_ERROR = 'Agent execution terminated due to error.\u0012NOT_FOUND (code 404): Requested entity was not found.';
const TERMINATED_CHUNK = '\n⚠ Agent execution terminated due to error.\n';

describe('Antigravity transient 404 after the model answered', () => {
  async function runFailedTurn(params: Readonly<{ steps: ReadonlyArray<readonly [number, string]>; output: readonly string[] }>) {
    return await withConversationStore(params.steps, async (geminiHome) => {
      let decide: ((input: Readonly<{ outcome: { kind: 'completed'; stopReason: 'end_turn' } }>) => Promise<string | null>) | null = null;
      let answer!: () => void;
      const answered = new Promise<void>((resolve) => { answer = resolve; });
      const fake = createFakeAcpRuntimeBackend({
        waitForResponseComplete: async () => { await answered; return { kind: 'completed', stopReason: 'end_turn' }; },
      });
      const backend = { ...fake, setFailedTurnContinuation: (decider: NonNullable<typeof decide>) => { decide = decider; } };
      const notices: string[] = [];
      const runtime = createTestAcpRuntime({ provider: 'agy', directory: '/tmp', processEnv: { GEMINI_HOME: geminiHome },
        session: createBasicSessionClientWithOverrides({ sendSessionEvent: (event) => { if (event.type === 'message') notices.push(event.message); } }),
        messageBuffer: new MessageBuffer(), mcpServers: {}, permissionHandler: createApprovedPermissionHandler(), onThinkingChange: () => {},
        ensureBackend: async () => backend, hooks: await agent.getAcpRuntimeTurnHooks?.() });
      await runtime.startOrLoad({ resumeId: null });
      runtime.beginTurn();
      const prompt = runtime.sendPrompt('hello').then(() => null, (failure: unknown) => failure);
      for (const text of params.output) fake.emit({ type: 'model-output', textDelta: text });
      const outcome = { kind: 'completed', stopReason: 'end_turn' } as const;
      const continuation = await decide!({ outcome });
      const second = continuation ? await decide!({ outcome }) : null;
      if (continuation) fake.emit({ type: 'model-output', textDelta: 'Finished the answer.' });
      answer();
      const error = await prompt;
      await runtime.reset();
      return { continuation, second, notices, error };
    });
  }

  it('continues once after a mid-turn steer and the turn completes on the continued answer', async () => {
    const result = await runFailedTurn({
      steps: [[14, 'user input'], [15, 'partial answer'], [14, 'steer'], [ERROR_STEP, RECORDED_NOT_FOUND_ERROR], [101, 'trailing step']],
      output: ['Here is the first part of the answer.', TERMINATED_CHUNK],
    });
    expect(result.continuation).toBe('Continue where you left off');
    expect(result.second).toBeNull();
    expect(result.notices).toEqual(['Continued after a temporary Antigravity error.']);
    expect(result.error).toBeNull();
  });

  it('never continues a 404 that came before the model answered (unknown or unentitled model)', async () => {
    const result = await runFailedTurn({ steps: [[14, 'user input'], [ERROR_STEP, RECORDED_NOT_FOUND_ERROR]], output: [TERMINATED_CHUNK] });
    expect(result.continuation).toBeNull();
    expect(result.notices).toEqual([]);
    expect(result.error).toBeInstanceOf(Error);
  });

  it('never continues another failure after the model answered', async () => {
    const result = await runFailedTurn({
      steps: [[14, 'user input'], [15, 'partial answer'], [ERROR_STEP, RECORDED_QUOTA_ERROR]],
      output: ['Here is the first part of the answer.', TERMINATED_CHUNK],
    });
    expect(result.continuation).toBeNull();
    expect(result.error).toBeInstanceOf(Error);
  });
});
