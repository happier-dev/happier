import axios from 'axios';
import { encodeBase64, encryptLegacy } from '@/api/encryption';
import { afterEach, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { buildSystemSessionMetadataV1 } from '@happier-dev/protocol/sessions/metadata/systemSessionV1';
import {
  VOICE_CONVERSATION_SYSTEM_SESSION_KEY,
  VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_KEY,
} from '@happier-dev/protocol/voice/sessionBinding';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import {
  createCompactSessionListRowFixture,
  createSessionNotificationContextFixture,
  createSessionReadBatchResponseFixture,
  createSessionRecordFixture,
} from '@/testkit/backends/sessionFixtures';
import { createCliActionDeps } from './createCliActionDeps';

afterEach(() => vi.restoreAllMocks());

it.each(['plain', 'e2ee'] as const)('lists owned current and archived Voice conversations on a %s Home without an App', async mode => {
  const serverId = `voice-${mode}-home`;
  const baseUrl = `https://${serverId}.example.test`;
  const secret = new Uint8Array(32).fill(5);
  const credentials = { token: `voice-history-${mode}`, encryption: mode === 'e2ee' ? { type: 'legacy', secret } as const : null };
  const session = (id: string, key: string, archivedAt: number | null, updatedAt: number) => {
    const metadata = { path: '/workspace', host: 'fixture', name: id, ...buildSystemSessionMetadataV1({ key, hidden: true }) };
    return createSessionRecordFixture({ id, archivedAt, updatedAt, meaningfulActivityAt: updatedAt, encryptionMode: mode,
      metadata: mode === 'plain' ? JSON.stringify(metadata) : encodeBase64(encryptLegacy(metadata, secret)) });
  };
  const conversation = session('voice-conversation', VOICE_CONVERSATION_SYSTEM_SESSION_KEY, null, 2);
  const transcript = session('voice-transcript', VOICE_TRANSCRIPT_HISTORY_SYSTEM_SESSION_KEY, 3, 3);
  const other = session('unrelated-system-session', 'other', null, 5);
  vi.spyOn(axios, 'post').mockImplementation(async (raw, request, config) => {
    expect(String(raw)).toBe(`${baseUrl}/v2/sessions/read-batch`);
    expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    return { status: 200, data: createSessionReadBatchResponseFixture({ request, sessions: [other, conversation, transcript] }) };
  });
  const listRequests: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async (raw, config) => {
    const url = new URL(String(raw));
    expect(url.origin).toBe(baseUrl);
    const headers = config?.headers;
    expect(headers?.Authorization ?? headers?.authorization).toBe('Bearer ' + credentials.token);
    if (url.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    } };
    listRequests.push(url.pathname);
    if (url.pathname === '/v2/sessions') {
      const cursor = url.searchParams.get('cursor');
      if (cursor === 'another-current-page') return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
      expect(cursor).toBeNull();
      return { status: 200, data: { sessions: [other, conversation].map(createCompactSessionListRowFixture),
        nextCursor: 'another-current-page', hasNext: true } };
    }
    if (url.pathname === '/v2/sessions/archived') return { status: 200, data: {
      sessions: [createCompactSessionListRowFixture(transcript)], nextCursor: null, hasNext: false,
    } };
    throw new Error(`Unexpected Home read: ${url.pathname}`);
  });
  const actions = createActionExecutor(createCliActionDeps({
    credentials, token: credentials.token, sessionId: '',
    serverHttpBaseUrl: baseUrl, serverId,
  }));
  const result = await runWithServerHttpBaseUrl('https://unselected-home.example.test', () => actions.execute('ui.voice_global.conversations.list', {}, {
    surface: 'cli', authority: 'account_automation', serverId,
  }));
  expect(result).toMatchObject({ ok: true, result: {
    coverage: 'loaded', coverageComplete: false, nextCursor: { active: 'another-current-page', archived: null },
    conversations: [
      expect.objectContaining({ address: { serverId, sessionId: transcript.id }, canContinue: false }),
      expect.objectContaining({ address: { serverId, sessionId: conversation.id }, canContinue: true }),
    ],
  } });
  listRequests.length = 0;
  await expect(actions.execute('ui.voice_global.conversations.list', {
    cursor: { active: 'another-current-page', archived: null },
  }, { surface: 'cli', authority: 'account_automation', serverId })).resolves.toMatchObject({
    ok: true, result: { coverage: 'loaded', coverageComplete: true, nextCursor: null, conversations: [] },
  });
  expect(listRequests).toEqual(['/v2/sessions']);

  if (mode === 'e2ee') {
    const wrongKeyActions = createActionExecutor(createCliActionDeps({
      credentials: { token: credentials.token, encryption: { type: 'legacy', secret: new Uint8Array(32).fill(6) } },
      token: credentials.token, sessionId: '', serverHttpBaseUrl: baseUrl, serverId,
    }));
    await expect(wrongKeyActions.execute('ui.voice_global.conversations.list', {}, {
      surface: 'cli', authority: 'account_automation', serverId,
    })).resolves.toMatchObject({ ok: false, errorCode: 'session_metadata_unavailable' });
  }
});

it('reads the addressed Voice Conversation and its canonical blocked inputs without opening the App', async () => {
  const baseUrl = 'https://voice-history-home.example.test';
  const serverId = 'voice-history-home';
  const credentials = { token: 'voice-history-fixture', encryption: null } as const;
  const sessionId = 'archived-voice';
  const session = {
    ...createSessionNotificationContextFixture(sessionId),
    archivedAt: 5,
    encryptionMode: 'plain' as const,
    metadata: JSON.stringify({
      path: '/workspace', host: 'fixture', name: 'Archived Voice',
      ...buildSystemSessionMetadataV1({ key: VOICE_CONVERSATION_SYSTEM_SESSION_KEY, hidden: true }),
    }),
  };
  vi.spyOn(axios, 'post').mockImplementation(async (raw, request, config) => {
    expect(String(raw)).toBe(`${baseUrl}/v2/sessions/read-batch`);
    expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    return { status: 200, data: createSessionReadBatchResponseFixture({ request, sessions: [session] }) };
  });
  vi.spyOn(axios, 'get').mockImplementation(async (raw, config) => {
    const url = new URL(String(raw));
    expect(url.origin).toBe(baseUrl);
    expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    if (url.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    } };
    expect(url.pathname).toBe(`/v2/sessions/${sessionId}/pending`);
    return { status: 200, data: { pending: [
      { localId: 'blocked-voice-input', deliveryStatus: { status: 'blocked', reason: 'delivery_outcome_uncertain' } },
      { localId: 'queued-voice-input', deliveryStatus: { status: 'queued' } },
    ] } };
  });
  const actions = createActionExecutor(createCliActionDeps({
    credentials, token: credentials.token, sessionId: '', serverId, serverHttpBaseUrl: baseUrl,
  }));
  const address = { serverId, sessionId };
  const result = await runWithServerHttpBaseUrl(baseUrl, () => actions.execute('ui.voice_global.conversations.list',
    { conversationSessionAddress: address }, { surface: 'cli', authority: 'account_automation', serverId }));
  expect(result).toMatchObject({ ok: true, result: { coverage: 'loaded', conversations: [{
    address, title: 'Archived Voice', hasBlockedInputs: true,
    pendingInputs: [{ localId: 'blocked-voice-input', reason: 'delivery_outcome_uncertain' }],
  }] } });
  vi.mocked(axios.get).mockClear();
  vi.mocked(axios.post).mockClear();
  await expect(actions.execute('ui.voice_global.conversations.list',
    { conversationSessionAddress: { ...address, serverId: 'another-home' } },
    { surface: 'cli', authority: 'account_automation', serverId })).resolves.toMatchObject({
    ok: false, errorCode: 'server_scope_mismatch',
  });
  expect(axios.get).not.toHaveBeenCalled();
  expect(axios.post).not.toHaveBeenCalled();
  await expect(actions.execute('ui.voice_global.conversations.list', {}, {
    surface: 'cli', authority: 'account_automation', serverId, sessionListAccess: 'current_session',
  })).resolves.toMatchObject({ ok: false, errorCode: 'session_unavailable' });
  await expect(actions.execute('ui.voice_global.conversations.list', { conversationSessionAddress: address }, {
    surface: 'cli', authority: 'account_automation', serverId, sessionListAccess: 'current_session', defaultSessionId: 'narrow-session',
  })).resolves.toMatchObject({ ok: false, errorCode: 'session_unavailable' });
  expect(axios.get).not.toHaveBeenCalled();
  expect(axios.post).not.toHaveBeenCalled();
});
