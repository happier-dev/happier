import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { computeExternalActionRequestEnvelopeDigestV1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol';

import { createHttpStatusError } from '@/api/client/httpStatusError';
import { encodeBase64, encrypt } from '@/api/encryption';
import type { FileBackedTranscriptSessionStore } from '@/api/session/fileBackedTranscripts/store';
import {
  createSessionTranscriptFollowLeaseRegistry,
  type SessionTranscriptFollowLeaseRegistry,
} from '@/api/session/transcriptQueries';
import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';

import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

import { createCliActionExecutor } from './createCliActionExecutor';
import { executeCliTranscriptAction } from './executeCliTranscriptAction';

type TranscriptItem = Readonly<{
  id: string;
  text?: string;
  content?: unknown;
}>;

type TranscriptExecutorTestParams = Parameters<typeof createCliActionExecutor>[0] & Readonly<{
  transcriptStore: FileBackedTranscriptSessionStore<TranscriptItem>;
  transcriptFollowLeaseRegistry?: SessionTranscriptFollowLeaseRegistry;
  writeTranscriptItems?: (
    sessionId: string,
    items: readonly TranscriptItem[],
  ) => Promise<Readonly<{ imported: number; cursor: string | null }>>;
  sessionLogAccess?: Readonly<{
    workingDirectory: string;
    accessPolicy: FilesystemAccessPolicy;
  }>;
}>;

function createTranscriptStore(
  overrides: Partial<FileBackedTranscriptSessionStore<TranscriptItem>>,
): FileBackedTranscriptSessionStore<TranscriptItem> {
  return {
    warm: async () => undefined,
    dispose: async () => undefined,
    setLifecycleState: async () => undefined,
    pageOlder: async () => ({ items: [], nextCursor: null, hasMore: false, tailCursor: null, truncated: false }),
    readAfter: async () => ({ items: [], nextCursor: null, truncated: false }),
    getTailCursor: () => 'tail',
    subscribe: () => () => undefined,
    getTitle: async () => null,
    getWorkingDirectory: async () => null,
    getActivity: async () => null,
    getPreview: async () => null,
    ...overrides,
  };
}

function createTranscriptExecutor(params: Partial<TranscriptExecutorTestParams>) {
  const encryptionKey = new Uint8Array(32).fill(7);
  return createCliActionExecutor({
    token: 'token-1',
    sessionId: 'session-1',
    getCurrentSessionMetadata: () => ({}),
    ctx: { encryptionKey, encryptionVariant: 'dataKey' },
    transcriptStore: createTranscriptStore({}),
    ...params,
  } as TranscriptExecutorTestParams);
}

describe('createCliActionExecutor transcript actions', () => {
  // Each refusal is one of the Home's published answers: the transcript route's 403 and 503, and the Session detail route's.
  it.each((['session.transcript.get', 'session.messages.recent.get', 'session.events.get', 'session.history.get'] as const).flatMap(actionId => [
    { actionId, refusedRead: 'messages', status: 403, errorCode: 'team_authentication_required' },
    { actionId, refusedRead: 'messages', status: 503, errorCode: 'team_authentication_unavailable' },
    { actionId, refusedRead: 'session', status: 403, errorCode: 'team_authentication_required' },
    { actionId, refusedRead: 'session', status: 503, errorCode: 'team_authentication_unavailable' },
  ] as const))("returns the Home's typed refusal from $actionId when its $refusedRead read answers $status", async ({ actionId, refusedRead, status, errorCode }) => {
    const sessionId = 'c1234567890123456789012345';
    const session = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain' });
    const refusal = { status, data: { error: errorCode } };
    // HTTP is the only substituted boundary.
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === `/v2/sessions/${sessionId}`) return refusedRead === 'session' ? refusal : { status: 200, data: { session } };
      // With the detail read refused, the messages would be readable: only the detail's own refusal may answer.
      if (path === `/v1/sessions/${sessionId}/messages`) return refusedRead === 'messages' ? refusal
        : { status: 200, data: { messages: [], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null } };
      throw new Error(`Unexpected HTTP path: ${path}`);
    });
    onTestFinished(() => get.mockRestore());
    const executor = createCliActionExecutor({ token: 'token', sessionId, getCurrentSessionMetadata: () => ({}), ctx: null,
      credentials: { token: 'token', encryption: null } } as unknown as TranscriptExecutorTestParams);

    const result = await executor.execute(actionId, { sessionId }, { surface: 'cli', defaultSessionId: sessionId });

    const refusedPath = refusedRead === 'session' ? `/v2/sessions/${sessionId}` : `/v1/sessions/${sessionId}/messages`;
    expect(get.mock.calls.some(([url]) => new URL(String(url)).pathname === refusedPath), JSON.stringify(result)).toBe(true);
    expect(result).toMatchObject({ ok: false, errorCode });
  });

  it('keeps the whole typed failure when the Home refuses a signed transcript read', async () => {
    const sessionId = 'c1234567890123456789012345';
    const actionId = 'session.transcript.get';
    const requestId = 'signed-transcript-read';
    const input = { sessionId };
    const target = { kind: 'machine', machineId: 'machine-1' } as const;
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-root', binding: {
      serverIdentityId: 'home-identity', accountId: 'account-1', custodianAccountId: 'account-1',
      authentication: { kind: 'account', tokenEpoch: 1 }, machineId: target.machineId, installationId: 'installation-1',
      actionId, requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input }),
      target, accountEncryptionMode: 'plain',
    } });
    const session = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain' });
    // HTTP is the only substituted boundary; the refusal is the Home's answer to a signed request outside its purpose.
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
      if (path === `/v1/sessions/${sessionId}/messages`) return { status: 403,
        data: { error: 'credential_scope_denied', authorizationRefusal: 'verification_purpose' } };
      throw new Error(`Unexpected HTTP path: ${path}`);
    });
    onTestFinished(() => get.mockRestore());
    const executor = createCliActionExecutor({ token: 'token', sessionId, getCurrentSessionMetadata: () => ({}), ctx: null,
      credentials: { token: 'token', encryption: null }, serverIdentityId: 'home-identity',
      externalActionMachineRequestPrivateKey: tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(7)).secretKey,
      externalActionMachineInstallationId: 'installation-1' } as unknown as TranscriptExecutorTestParams);

    const result = await executor.execute(actionId, input, { surface: 'api', defaultSessionId: sessionId,
      serverIdentityId: 'home-identity', actionRequestId: requestId, externalActionTarget: target,
      externalActionExecutionAuthorization: authorization });

    expect(get.mock.calls.some(([url]) => new URL(String(url)).pathname.endsWith('/messages')), JSON.stringify(result)).toBe(true);
    expect(result).toMatchObject({ ok: false, errorCode: 'action_forbidden', requestId,
      details: { requiredFact: 'verification_purpose', remedy: expect.any(String) },
      failureCause: { phase: 'home.authorization.verification_purpose', httpStatus: 403 } });
  });

  it('releases an explicitly unfollowed transcript exactly once through the Action boundary', async () => {
    const unsubscribe = vi.fn();
    const registry = createSessionTranscriptFollowLeaseRegistry({ idleTtlMs: 1000 });
    onTestFinished(() => registry.dispose());
    const executor = createTranscriptExecutor({
      transcriptStore: createTranscriptStore({
        readAfter: async () => ({ items: [], nextCursor: 'tail', truncated: false }),
        subscribe: () => unsubscribe,
      }),
      transcriptFollowLeaseRegistry: registry,
    });
    const context = { surface: 'rpc' as const, defaultSessionId: 'session-1' };

    await expect(executor.execute('transcript.follow', {
      sessionId: 'session-1',
      cursor: 'tail',
      leaseId: 'lease-1',
    }, context)).resolves.toMatchObject({
      ok: true,
      result: { ok: true, leaseId: 'lease-1' },
    });

    await expect(executor.execute('transcript.unfollow', {
      sessionId: 'session-1',
      leaseId: 'lease-1',
    }, context)).resolves.toEqual({
      ok: true,
      result: { ok: true, released: true },
      automationNotices: [{ code: 'action_automations_not_checked', reason: 'matching_unavailable' }],
    });
    expect(unsubscribe).toHaveBeenCalledOnce();

    await expect(executor.execute('transcript.unfollow', {
      sessionId: 'session-1',
      leaseId: 'lease-1',
    }, context)).resolves.toEqual({
      ok: true,
      result: { ok: true, released: false },
      automationNotices: [{ code: 'action_automations_not_checked', reason: 'matching_unavailable' }],
    });
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('executes transcript page/readAfter/search/follow through bounded transcript stores', async () => {
    const pageOlder = vi.fn(async () => ({
      items: [{ id: 'older', text: 'older row' }],
      nextCursor: 'before-1',
      hasMore: true,
      tailCursor: 'tail-1',
      truncated: false,
    }));
    const readAfter = vi.fn(async () => ({
      items: [{ id: 'newer', text: 'needle row' }],
      nextCursor: 'after-1',
      truncated: false,
    }));
    const store = createTranscriptStore({ pageOlder, readAfter });
    const registry = createSessionTranscriptFollowLeaseRegistry({ idleTtlMs: 1000 });
    onTestFinished(() => registry.dispose());
    const executor = createTranscriptExecutor({
      transcriptStore: store,
      transcriptFollowLeaseRegistry: registry,
    });

    await expect(executor.execute('transcript.page', {
      sessionId: 'session-1',
      cursor: 'before-0',
      maxBytes: 4096,
      maxItems: 25,
    }, { surface: 'rpc', defaultSessionId: 'session-1' })).resolves.toMatchObject({
      ok: true,
      result: { ok: true, items: [{ id: 'older', text: 'older row' }], nextCursor: 'before-1' },
    });
    await expect(executor.execute('transcript.readAfter', {
      sessionId: 'session-1',
      cursor: 'tail',
      maxBytes: 2048,
      maxItems: 10,
    }, { surface: 'rpc', defaultSessionId: 'session-1' })).resolves.toMatchObject({
      ok: true,
      result: { ok: true, items: [{ id: 'newer', text: 'needle row' }], nextCursor: 'after-1' },
    });
    await expect(executor.execute('transcript.search', {
      sessionId: 'session-1',
      query: 'needle',
      cursor: 'tail',
      maxItems: 5,
      maxReads: 1,
    }, { surface: 'rpc', defaultSessionId: 'session-1' })).resolves.toMatchObject({
      ok: true,
      result: { ok: true, items: [{ id: 'newer', text: 'needle row' }], nextCursor: 'after-1' },
    });
    await expect(executor.execute('transcript.follow', {
      sessionId: 'session-1',
      cursor: 'tail',
      leaseId: 'lease-1',
    }, { surface: 'rpc', defaultSessionId: 'session-1' })).resolves.toMatchObject({
      ok: true,
      result: { ok: true, leaseId: 'lease-1' },
    });

    expect(pageOlder).toHaveBeenCalledWith({ cursor: 'before-0', maxBytes: 4096, maxItems: 25 }, undefined);
    expect(readAfter).toHaveBeenCalledWith({ cursor: 'tail', maxBytes: 2048, maxItems: 10 }, undefined);
  });

  it('preserves plain and encrypted transcript envelopes through page and import actions', async () => {
    const encryptionKey = new Uint8Array(32).fill(9);
    const plainContent = { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'plain row' } } };
    const encryptedContent = {
      t: 'encrypted',
      c: encodeBase64(encrypt(encryptionKey, 'dataKey', {
        role: 'agent',
        content: { type: 'text', text: 'encrypted row' },
      })),
    };
    const store = createTranscriptStore({
      pageOlder: async () => ({
        items: [
          { id: 'plain', content: plainContent },
          { id: 'encrypted', content: encryptedContent },
        ],
        nextCursor: null,
        hasMore: false,
        tailCursor: 'tail',
        truncated: false,
      }),
    });
    const writeTranscriptItems = vi.fn(async (
      _sessionId: string,
      _items: readonly TranscriptItem[],
    ) => ({ imported: 2, cursor: 'tail-import' }));
    const executor = createTranscriptExecutor({
      token: 'token-1',
      sessionId: 'session-1',
      mode: 'e2ee',
      ctx: { encryptionKey, encryptionVariant: 'dataKey' },
      transcriptStore: store,
      writeTranscriptItems,
    } as TranscriptExecutorTestParams);

    const page = await executor.execute('transcript.page', {}, { surface: 'rpc', defaultSessionId: 'session-1' });
    expect(page, JSON.stringify(page)).toMatchObject({ ok: true });
    expect((page as { result: { items: readonly TranscriptItem[] } }).result.items.map((item) => item.content)).toEqual([
      plainContent,
      encryptedContent,
    ]);

    await expect(executor.execute('transcript.import', {
      items: [
        { id: 'plain', content: plainContent },
        { id: 'encrypted', content: encryptedContent },
      ],
    }, { surface: 'rpc', defaultSessionId: 'session-1' })).resolves.toMatchObject({
      ok: true,
      result: { ok: true, imported: 2, cursor: 'tail-import' },
    });
    expect(writeTranscriptItems).toHaveBeenCalledTimes(1);
    expect(writeTranscriptItems.mock.calls[0]?.[0]).toBe('session-1');
    expect(writeTranscriptItems.mock.calls[0]?.[1].map((item) => item.content)).toEqual([
      plainContent,
      encryptedContent,
    ]);
  });

  it('returns the existing upgrade_required result when transcript.import reaches a pre-adapter server', async () => {
    const writeTranscriptItems = vi.fn(async () => {
      throw createHttpStatusError(404, 'Server upgrade required before transcript import.', 'upgrade_required');
    });
    const executor = createTranscriptExecutor({ writeTranscriptItems });

    await expect(executor.execute('transcript.import', {
      items: [{
        id: 'history-1',
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'one' } } },
      }],
    }, { surface: 'rpc', defaultSessionId: 'session-1' })).resolves.toEqual({
      ok: true,
      result: {
        ok: false,
        errorCode: 'upgrade_required',
        message: 'Server upgrade required before transcript import.',
      },
      automationNotices: [{ code: 'action_automations_not_checked', reason: 'matching_unavailable' }],
    });

    expect(writeTranscriptItems).toHaveBeenCalledOnce();
  });

  it('admits plugin transcript imports through the canonical caller policy before writing', async () => {
    const writeTranscriptItems = vi.fn(async (
      _sessionId: string,
      _items: readonly TranscriptItem[],
    ) => ({ imported: 1, cursor: 'tail-import' }));
    // Host-reviewed settings isolate caller admission from the separate human-confirmation policy.
    const actionsSettings = setActionApprovalOverride({
      settings: { v: 1, actions: {} }, actionId: 'transcript.import', surface: 'plugin', approvalRequired: false,
    });
    const executor = createTranscriptExecutor({
      writeTranscriptItems,
      actionsSettingsProvider: { getActionsSettings: () => actionsSettings },
    });
    const input = {
      items: [{
        id: 'history-1',
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'one' } } },
      }],
    };

    await expect(executor.execute('transcript.import', input, {
      surface: 'plugin',
    })).resolves.toEqual({
      ok: false,
      errorCode: 'plugin_action_caller_required',
      error: 'plugin_action_caller_required',
    });
    expect(writeTranscriptItems).not.toHaveBeenCalled();

    await expect(executor.execute('transcript.import', input, {
      surface: 'plugin',
      actionCaller: {
        kind: 'plugin',
        pluginId: 'happier.agent.acme',
        contributionLocalId: 'acme-sample',
      },
    })).resolves.toMatchObject({
      ok: true,
      result: { ok: true, imported: 1, cursor: 'tail-import' },
    });
    expect(writeTranscriptItems).toHaveBeenCalledTimes(1);
  });

  it('namespaces generated transcript import ids per import operation', async () => {
    const plainContent = { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'imported row' } } };
    const writeTranscriptItems = vi.fn(async (
      _sessionId: string,
      _items: readonly TranscriptItem[],
    ) => ({ imported: 1, cursor: 'tail-import' }));
    const executor = createTranscriptExecutor({
      token: 'token-1',
      sessionId: 'session-1',
      mode: 'e2ee',
      ctx: { encryptionKey: new Uint8Array(32).fill(3), encryptionVariant: 'dataKey' },
      transcriptStore: createTranscriptStore({}),
      writeTranscriptItems,
    } as TranscriptExecutorTestParams);

    await expect(executor.execute('transcript.import', {
      items: [{ content: plainContent }],
    }, { surface: 'rpc', defaultSessionId: 'session-1' })).resolves.toMatchObject({
      ok: true,
    });
    await expect(executor.execute('transcript.import', {
      items: [{ content: plainContent }],
    }, { surface: 'rpc', defaultSessionId: 'session-1' })).resolves.toMatchObject({
      ok: true,
    });
    await expect(executor.execute('transcript.import', {
      items: [{ id: 'explicit-row', content: plainContent }],
    }, { surface: 'rpc', defaultSessionId: 'session-1' })).resolves.toMatchObject({
      ok: true,
    });

    const firstGeneratedId = writeTranscriptItems.mock.calls[0]?.[1][0]?.id;
    const secondGeneratedId = writeTranscriptItems.mock.calls[1]?.[1][0]?.id;
    expect(firstGeneratedId).toMatch(/^import:[0-9a-f-]{36}:0$/u);
    expect(secondGeneratedId).toMatch(/^import:[0-9a-f-]{36}:0$/u);
    expect(secondGeneratedId).not.toBe(firstGeneratedId);
    expect(writeTranscriptItems.mock.calls[2]?.[1][0]?.id).toBe('explicit-row');
  });

  it('tails session logs with offset and maxBytes bounds', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-session-log-tail-'));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const logPath = join(dir, 'session.log');
    await writeFile(logPath, '0123456789abcdef', 'utf8');
    const executor = createTranscriptExecutor({
      sessionLogAccess: {
        workingDirectory: dir,
        accessPolicy: { kind: 'restrictedRoots', roots: [dir] },
      },
    });

    await expect(executor.execute('session.log.tail', {
      path: logPath,
      offset: 4,
      maxBytes: 6,
    }, { surface: 'rpc' })).resolves.toMatchObject({
      ok: true,
      result: {
        ok: true,
        path: logPath,
        tail: '456789',
        offset: 4,
        nextOffset: 10,
        truncated: true,
      },
    });
  });

  it('defaults transcript follow leases to the accepted 10 minute floor', async () => {
    vi.useFakeTimers();
    const executorUnsubscribe = vi.fn();
    const directUnsubscribe = vi.fn();
    const store = createTranscriptStore({
      readAfter: async () => ({ items: [], nextCursor: 'tail-2', truncated: false }),
      subscribe: () => executorUnsubscribe,
    });
    const executor = createTranscriptExecutor({ transcriptStore: store });
    const directStore = createTranscriptStore({
      readAfter: async () => ({ items: [], nextCursor: 'tail-3', truncated: false }),
      subscribe: () => directUnsubscribe,
    });
    const directRegistry = createSessionTranscriptFollowLeaseRegistry({ idleTtlMs: 600_000 });

    try {
      await expect(executor.execute('transcript.follow', {
        sessionId: 'session-1',
        cursor: 'tail',
        leaseId: 'lease-default-floor',
      }, { surface: 'rpc', defaultSessionId: 'session-1' })).resolves.toMatchObject({
        ok: true,
        result: { ok: true, leaseId: 'lease-default-floor' },
      });

      await expect(executeCliTranscriptAction({
        actionId: 'transcript.follow',
        input: {
          sessionId: 'session-1',
          cursor: 'tail',
          leaseId: 'lease-direct-default-floor',
        },
        context: { surface: 'rpc', defaultSessionId: 'session-1' },
        defaultSessionId: 'session-1',
        options: {
          transcriptStore: directStore,
          transcriptFollowLeaseRegistry: directRegistry,
        },
      })).resolves.toMatchObject({
        ok: true,
        result: { ok: true, leaseId: 'lease-direct-default-floor' },
      });

      await vi.advanceTimersByTimeAsync(60_001);
      expect(executorUnsubscribe).not.toHaveBeenCalled();
      expect(directUnsubscribe).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(540_000);
      expect(executorUnsubscribe).toHaveBeenCalledTimes(1);
      expect(directUnsubscribe).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
