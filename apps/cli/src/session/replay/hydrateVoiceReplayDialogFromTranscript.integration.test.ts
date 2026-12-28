import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import nacl from 'tweetnacl';
import { deriveAccountMachineKeyFromRecoverySecret, FeaturesResponseSchema, projectSessionAccessCapabilitiesV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { applyAccountSettingMutationV1 } from '@happier-dev/protocol/account/settings/accountSettingMutationV1';
import { createVoiceSettingsOwner } from '@happier-dev/protocol/voice/settings/voiceSettings';
import { createVoiceSettingsPersistenceOwner, readLegacyVoiceTranscriptEpoch } from '@happier-dev/protocol/voice/settings/voiceSettingsPersistence';
import { encodeBase64, encrypt } from '@/api/encryption';

import type { VoiceAgentManager } from '@/agent/voice/agent/VoiceAgentManager';
import type { ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { installVitestRnShim } from '../../../../ui/sources/dev/vitestRnShim';
import { createCurrentSessionProjectionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';

// The App writes the person's rows here. It runs without its native platform in this process.
vi.mock('expo-updates', async () => (await import('../../../../ui/sources/dev/testkit/mocks/expoUpdates')).createExpoUpdatesMock());
vi.mock('react-native-unistyles', async () => (await import('../../../../ui/sources/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-file-system', async () => (await import('../../../../ui/sources/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock().module);
vi.mock('react-native-typography', async () => (await import('../../../../ui/sources/dev/testkit/mocks/reactNativeTypography')).createReactNativeTypographyMock());
vi.mock('@shopify/react-native-skia', async () => (await import('../../../../ui/sources/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());

type PlainTranscriptRow = Readonly<{
  seq: number;
  createdAt: number;
  content: {
    t: 'plain';
    v: unknown;
  };
}>;

function createPlainSessionRow(sessionId: string, seq: number, metadata: { flavor: string; path: string }) {
  return {
    id: sessionId,
    seq,
    createdAt: 1,
    updatedAt: 2,
    active: false,
    activeAt: 0,
    archivedAt: null,
    encryptionMode: 'plain',
    metadata: JSON.stringify(metadata),
    metadataVersion: 0,
    agentState: null,
    agentStateVersion: 0,
    pendingCount: 0,
    pendingVersion: 0,
    dataEncryptionKey: null,
    share: null,
  };
}

function createVoiceTurnRow(params: Readonly<{
  seq: number;
  createdAt: number;
  role: 'user' | 'agent';
  transcriptText: unknown;
  turnRole: 'user' | 'assistant';
  epoch?: number;
}>): PlainTranscriptRow {
  return {
    seq: params.seq,
    createdAt: params.createdAt,
    content: {
      t: 'plain',
      v: {
        role: params.role,
        content: params.transcriptText,
        meta: {
          happier: {
            kind: 'voice_agent_turn.v1',
            payload: {
              v: 1,
              epoch: params.epoch ?? 7,
              role: params.turnRole,
              voiceAgentId: 'voice-agent-1',
              ts: params.createdAt,
            },
          },
        },
      },
    },
  };
}

function createLegacySynopsisRow(params: Readonly<{
  seq: number;
  synopsis: string;
  updatedAtMs: number;
}>): PlainTranscriptRow {
  return {
    seq: params.seq,
    createdAt: params.updatedAtMs,
    content: {
      t: 'plain',
      v: {
        role: 'agent',
        content: { type: 'text', text: '[memory]' },
        meta: {
          happier: {
            kind: 'session_synopsis.v1',
            payload: {
              v: 1,
              seqTo: params.seq,
              updatedAtMs: params.updatedAtMs,
              synopsis: params.synopsis,
            },
          },
        },
      },
    },
  };
}

describe('hydrateVoiceReplayDialogFromTranscript (integration)', () => {
  let server: Server | null = null;
  let happyHomeDir = '';
  const envKeys = ['HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_HOME_DIR', 'HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED'];
  let envScope = createEnvKeyScope(envKeys);

  beforeEach(async () => {
    envScope = createEnvKeyScope(envKeys);
    happyHomeDir = await createTempDir('happier-cli-voice-replay-hydrate-');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => (error ? reject(error) : resolve()));
      });
    }
    server = null;

    if (happyHomeDir) {
      await removeTempDir(happyHomeDir);
    }
    envScope.restore();

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
  });

  async function serveVoiceReplaySource(params: Readonly<{
    sessionId: string;
    rows: readonly PlainTranscriptRow[];
    systemRecordStatus?: number;
    systemRecordSynopsis?: string | null;
    onSystemRecordRequest?: () => void;
    encryptionMode?: 'plain' | 'e2ee';
    teamReader?: boolean;
    sourceAgent?: string;
  }>) {
    const secret = new Uint8Array(32).fill(1);
    const sessionKey = new Uint8Array(32).fill(23);
    const encrypted = params.encryptionMode === 'e2ee';
    const metadata = { flavor: params.sourceAgent ?? 'voice', path: '/tmp' };
    const sessionRow = {
      ...createPlainSessionRow(params.sessionId, params.rows.length, metadata),
      ...(encrypted ? {
        encryptionMode: 'e2ee',
        metadata: encodeBase64(encrypt(sessionKey, 'dataKey', metadata)),
        dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
          purpose: 'session',
          suite: 'legacy',
          dataKey: sessionKey,
          recipientPublicKey: nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(secret)).publicKey,
          randomBytes: (length) => new Uint8Array(length).fill(5),
        })),
      } : {}),
    };
    const rows = encrypted
      ? params.rows.map((row) => ({ ...row, content: { t: 'encrypted', c: encodeBase64(encrypt(sessionKey, 'dataKey', row.content.v)) } }))
      : params.rows;

    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

      if (params.teamReader && req.method === 'GET' && url.pathname === '/v1/features') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(FeaturesResponseSchema.parse({ features: { sharing: { session: { enabled: true } } } })));
        return;
      }

      if (req.method === 'GET' && url.pathname === `/v2/sessions/${params.sessionId}`) {
        res.setHeader('content-type', 'application/json');
        if (params.teamReader && url.searchParams.get('accessProjectionVersion') !== '1') {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: 'Session not found' }));
          return;
        }
        const session = params.teamReader ? createCurrentSessionProjectionRecordFixture({
          ...sessionRow,
          encryptionMode: encrypted ? 'e2ee' : 'plain',
          effectiveAccess: {
            v: 1,
            level: 'view',
            sources: [{ kind: 'team', teamId: 'team-1', requiredByTeamPolicy: false }],
            capabilities: projectSessionAccessCapabilitiesV1({
              owner: false, grants: [{ accessLevel: 'view', canApprovePermissions: false }],
            }),
          },
        }) : sessionRow;
        res.end(JSON.stringify({ session }));
        return;
      }

      if (req.method === 'GET' && url.pathname === `/v2/sessions/${params.sessionId}/system-records/latest`) {
        params.onSystemRecordRequest?.();
        res.statusCode = params.systemRecordStatus ?? 200;
        res.setHeader('content-type', 'application/json');
        if (res.statusCode !== 200) {
          res.end(JSON.stringify({ error: 'optional synopsis unavailable' }));
          return;
        }
        res.end(JSON.stringify({
          record: params.systemRecordSynopsis
            ? {
                id: 'rec_voice_synopsis',
                sessionId: params.sessionId,
                namespace: 'memory',
                kind: 'synopsis.v1',
                localId: 'memory:synopsis:v1:voice',
                content: {
                  t: 'plain',
                  v: {
                    v: 1,
                    seqTo: 999,
                    updatedAtMs: 9999,
                    synopsis: params.systemRecordSynopsis,
                  },
                },
                createdAt: '2026-05-19T00:00:00.000Z',
                updatedAt: '2026-05-19T00:00:00.000Z',
              }
            : null,
        }));
        return;
      }

      if (req.method === 'GET' && url.pathname === `/v1/sessions/${params.sessionId}/messages`) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(SessionMessagesPageV1Schema.parse({
          messages: rows.map(row => ({ id: `voice-message-${row.seq}`, ...row })),
          hasMore: false,
          nextBeforeSeq: null,
          nextAfterSeq: null,
        })));
        return;
      }

      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Failed to resolve voice replay hydrate server address');

    envScope.patch({
      HAPPIER_SERVER_URL: `http://127.0.0.1:${address.port}`,
      HAPPIER_WEBAPP_URL: 'http://127.0.0.1:3000',
      HAPPIER_HOME_DIR: happyHomeDir,
    });
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();

    return { token: 't', encryption: { type: 'legacy' as const, secret } };
  }

  async function serveAndHydrate(params: Parameters<typeof serveVoiceReplaySource>[0] & { transcriptEpoch?: number }) {
    const credentials = await serveVoiceReplaySource(params);
    const { hydrateVoiceReplayDialogFromTranscript } = await import('./hydrateVoiceReplayDialogFromTranscript');
    return hydrateVoiceReplayDialogFromTranscript({
      credentials,
      previousSessionId: params.sessionId,
      transcriptEpoch: params.transcriptEpoch ?? 7,
      limit: 50,
      wantSynopsisText: true,
    });
  }

  it.each([false, true])('excludes turns from before a predecessor Forget after editing speech (canonical-only: %s)', async canonicalOnly => {
    const voiceOwner = createVoiceSettingsOwner({ bundledContributions: [] });
    const persistence = createVoiceSettingsPersistenceOwner({ voiceOwner });
    const raw = { voice: { providerId: 'local_conversation', adapters: { local_conversation: {
      agent: { transcript: { persistenceMode: 'persistent', epoch: 1 } },
    } } } };
    const runtime = persistence.projectVoiceSettingsIntoRuntimeSettings({ parsed: accountSettingsParse(raw), raw });
    const config = voiceOwner.readLocalConversationVoiceSettings(runtime.voice);
    const voice = voiceOwner.writeLocalConversationVoiceSettings(runtime.voice, {
      ...config, tts: { ...config.tts, provider: 'test.speech/tts' },
    });
    const local = persistence.normalizeVoiceSettingsLocalDelta({ voice }, runtime);
    const { voice: _runtimeVoice, ...canonicalDelta } = local;
    const projection = persistence.projectVoiceSettingsServerDelta(canonicalOnly ? canonicalDelta : local, raw);
    const saved = applyAccountSettingMutationV1(raw, { operations: [
      ...Object.entries(projection.delta).map(([key, value]) => ({ op: 'set' as const, key, value })),
      ...projection.removedPersistedKeys.map(key => ({ op: 'reset' as const, key })),
    ] });
    if (saved.status === 'invalid') throw new Error(saved.reason);

    const sessionId = 'forgotten-voice-session';
    const credentials = await serveVoiceReplaySource({ sessionId, rows: [
      createVoiceTurnRow({
        seq: 1, createdAt: 1000, role: 'user', turnRole: 'user', epoch: 0,
        transcriptText: { type: 'text', text: 'Turn before Forget' },
      }),
      createVoiceTurnRow({
        seq: 2, createdAt: 2000, role: 'user', turnRole: 'user', epoch: 1,
        transcriptText: { type: 'text', text: 'Turn after Forget' },
      }),
    ] });
    const { hydrateVoiceReplayDialogFromTranscript } = await import('./hydrateVoiceReplayDialogFromTranscript');
    const result = await hydrateVoiceReplayDialogFromTranscript({
      credentials, previousSessionId: sessionId, transcriptEpoch: readLegacyVoiceTranscriptEpoch(saved.raw), limit: 50, wantSynopsisText: false,
    });
    expect(result?.dialog.map(turn => turn.text)).toEqual(['Turn after Forget']);
  });

  /** Rows as the App stores the person's words of a Local Voice call, and the computer its own answers. */
  async function createLocalVoiceCallWriters() {
    installVitestRnShim();
    await import('../../../../ui/sources/sync/syncEngine');
    const [{ sync }, { voiceTextTurnPendingPort }, { buildOutgoingUserTextRecord }, { startVoiceAgentTurnStream }] = await Promise.all([
      import('../../../../ui/sources/sync/sync'),
      import('../../../../ui/sources/voice/binding/sendVoiceSessionComposerText'),
      import('../../../../ui/sources/sync/domains/messages/outgoingUserMessage'),
      import('@/agent/runtime/bridges/executionRun/voiceAgentTurnStreams'),
    ]);
    const rows: PlainTranscriptRow[] = [];
    const append = (v: unknown) => { rows.push({ seq: rows.length + 1, createdAt: (rows.length + 1) * 1000, content: { t: 'plain', v } }); };
    // The Home is the boundary: it stores the record the App sends as it is.
    vi.spyOn(sync, 'enqueuePendingMessage').mockImplementation(async (_sessionId, text, _displayText, metaOverrides, options) => {
      append(buildOutgoingUserTextRecord({ text, agentId: 'claude', permissionMode: 'default', settings: {}, session: null, metaOverrides,
        hostAdmissionOrigin: options?.hostAdmissionOrigin }));
      return { localId: options!.localId!, accepted: true, externalHandoffClaimed: true };
    });
    return {
      rows,
      personSays: async (text: string, source?: Readonly<{ pluginId: string; contributionId: string }>) => {
        await voiceTextTurnPendingPort.enqueuePendingMessage({
          conversationSessionId: 'voice-call', text, localId: `said-${rows.length}`, ...(source ? { source } : {}),
        });
      },
      computerAnswers: async (text: string, epoch: number) => {
        const started = await startVoiceAgentTurnStream({
          runId: 'run-1',
          params: { message: 'prompt', userTranscript: { mode: 'suppress' } },
          runs: new Map([['run-1', { status: 'running', intent: 'voice_agent', ioMode: 'streaming' } as ExecutionRunState]]),
          controllers: new Map([['run-1', { kind: 'voice_agent', voiceAgentId: 'voice-agent-1',
            transcript: { persistenceMode: 'persistent', epoch }, pendingTranscriptTurnByExternalStreamId: new Map(),
            externalStreamIdByInternal: new Map(), internalStreamIdByExternal: new Map() } as unknown as ExecutionRunController]]),
          // The model is the boundary: it answers with these words.
          voiceAgentManager: { startTurnStream: async (turn: { onTurnFinal?: (text: string) => Promise<void> }) => {
            await turn.onTurnFinal?.(text);
            return { streamId: `answer-${rows.length}` };
          } } as unknown as VoiceAgentManager,
          transcriptWriter: {
            commitVoiceAgentTranscriptTurn: async () => { throw new Error('The App stores the person\'s words'); },
            appendAssistantTextCommitted: async (message, { meta }) => {
              append({ role: 'agent', content: { type: 'acp', agentId: 'claude', data: { type: 'message', message } }, meta });
              return { persisted: true, delivered: true };
            },
          },
        });
        expect(started).toMatchObject({ ok: true });
      },
    };
  }

  async function readEarlierWords(rows: readonly PlainTranscriptRow[], transcriptEpoch: number) {
    const credentials = await serveVoiceReplaySource({ sessionId: 'voice-call', rows });
    const { hydrateVoiceReplayDialogFromTranscript } = await import('./hydrateVoiceReplayDialogFromTranscript');
    const result = await hydrateVoiceReplayDialogFromTranscript({
      credentials, previousSessionId: 'voice-call', transcriptEpoch, limit: 50, wantSynopsisText: false,
    });
    return result?.dialog.map(turn => `${turn.role}: ${turn.text}`);
  }

  it('gives back both sides of a Local Voice call in order', async () => {
    const call = await createLocalVoiceCallWriters();
    await call.personSays('My bike is green.');
    await call.computerAnswers('Noted, a green bike.', 0);
    await call.personSays('What colour is it?');
    await call.computerAnswers('Green.', 0);

    expect(await readEarlierWords(call.rows, 0)).toEqual([
      'User: My bike is green.', 'Assistant: Noted, a green bike.', 'User: What colour is it?', 'Assistant: Green.',
    ]);
  });

  it('gives back nothing the person said before Forget', async () => {
    const call = await createLocalVoiceCallWriters();
    await call.personSays('My bike is green.');
    await call.computerAnswers('Noted, a green bike.', 3);
    await call.personSays('This one was never answered.');

    expect(await readEarlierWords(call.rows, 4)).toEqual([]);
  });

  it('keeps what the person said after Forget', async () => {
    const call = await createLocalVoiceCallWriters();
    await call.personSays('This one was never answered.');
    await call.computerAnswers('Hello.', 4);
    await call.personSays('My boat is red.');
    // A realtime provider's answers aren't part of this memory, so neither is what was said to it.
    await call.personSays('Said to another Voice service.', { pluginId: 'happier.voice', contributionId: 'realtime' });
    await call.computerAnswers('A red boat.', 4);

    // Nothing in the first row tells whether it was said before or after Forget, so it stays out.
    expect(await readEarlierWords(call.rows, 4)).toEqual(['Assistant: Hello.', 'User: My boat is red.', 'Assistant: A red boat.']);
  });

  it('replays a previous Voice Session visible to the reader through a Team', async () => {
    const result = await serveAndHydrate({
      sessionId: 'team-voice-session',
      teamReader: true,
      rows: [
        createVoiceTurnRow({
          seq: 1,
          createdAt: 1000,
          role: 'user',
          transcriptText: { type: 'text', text: 'Team Voice history' },
          turnRole: 'user',
        }),
      ],
    });

    expect(result?.dialog).toEqual([{ role: 'User', createdAt: 1000, text: 'Team Voice history' }]);
  });

  it('prefers the latest memory synopsis system record over legacy transcript synopsis artifacts', async () => {
    const result = await serveAndHydrate({
      sessionId: 'sess_voice_synopsis_system_record',
      transcriptEpoch: 0,
      systemRecordSynopsis: 'SYSTEM_RECORD_SYNOPSIS',
      rows: [
        createVoiceTurnRow({
          seq: 1,
          createdAt: 1000,
          epoch: 0,
          role: 'user',
          transcriptText: { type: 'text', text: 'old user turn' },
          turnRole: 'user',
        }),
        createLegacySynopsisRow({
          seq: 2,
          synopsis: 'LEGACY_TRANSCRIPT_SYNOPSIS',
          updatedAtMs: 5000,
        }),
      ],
    });

    expect(result).not.toBeNull();
    expect(result?.synopsisText).toBe('SYSTEM_RECORD_SYNOPSIS');
  });

  it.each(['plain', 'e2ee'] as const)('uses the %s Voice Session Agent on an Auto summary cost tie', async (encryptionMode) => {
    const sessionId = 'voice-summary-source';
    const sourceAgent = 'test.replay/z-source';
    const sourceModel = { agentTargetKey: `agent:${sourceAgent}`, providerConnectionId: null, modelId: 'balanced' };
    envScope.patch({ HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED: '1' });
    const credentials = await serveVoiceReplaySource({
      sessionId,
      encryptionMode,
      sourceAgent,
      rows: [
        createVoiceTurnRow({ seq: 1, createdAt: 1000, epoch: 0, role: 'user', turnRole: 'user',
          transcriptText: { type: 'text', text: 'Private old plan' } }),
        createLegacySynopsisRow({ seq: 2, updatedAtMs: 2000, synopsis: 'Private old summary' }),
        createVoiceTurnRow({ seq: 3, createdAt: 3000, role: 'user', turnRole: 'user',
          transcriptText: { type: 'text', text: 'Continue the plan' } }),
      ],
    });
    const { resolveReplaySeedDraft } = await import('./resolveReplaySeedDraft');
    const started: unknown[] = [];
    const result = await resolveReplaySeedDraft({
      credentials,
      cwd: '/tmp',
      source: { kind: 'voice_session.v1', previousSessionId: sessionId, transcriptEpoch: 7 },
      strategy: 'summary_plus_recent',
      recentMessagesCount: 2,
      maxSeedChars: 4_000,
      candidateLimit: 50,
      summaryRunner: { v: 1, mode: 'auto', permissionMode: 'no_tools' },
      summaryExecution: { deps: {
        readCandidates: async () => ({ unavailableAgents: [], candidates: [
          { modelSelection: { ...sourceModel, agentTargetKey: 'agent:test.replay/a-default' }, title: 'Default', costTier: 'low', noTools: true },
          { modelSelection: sourceModel, title: 'Source', costTier: 'low', noTools: true },
        ] }),
        executeStart: async (request) => {
          started.push(request);
          return { ok: true, result: { runId: 'replay-summary', wait: { ok: true, status: 'succeeded', result: { latestToolResult: 'Continue the plan' } } } };
        },
      } },
    });

    expect(result).toMatchObject({ status: 'seeded', summaryText: 'Continue the plan' });
    expect(started).toEqual([expect.objectContaining({ modelSelection: sourceModel })]);
    expect(JSON.stringify(started)).toContain('Continue the plan');
    expect(JSON.stringify(started)).not.toContain('Private old');
  });

  it.each([
    { strategy: 'recent_messages', epoch: 7, reads: 0, expected: { status: 'seeded', summaryText: null } },
    { strategy: 'summary_plus_recent', epoch: 8, reads: 0, expected: { status: 'no_source_dialog' } },
    { strategy: 'summary_plus_recent', epoch: 0, reads: 1, expected: { status: 'seeded', summaryText: 'Stored summary' } },
  ] as const)('reads the stored summary $reads times for $strategy of conversation $epoch', async ({ strategy, epoch, reads, expected }) => {
    let requests = 0;
    const credentials = await serveVoiceReplaySource({
      sessionId: 'voice-stored-summary', systemRecordSynopsis: 'Stored summary', onSystemRecordRequest: () => { requests += 1; },
      rows: [createVoiceTurnRow({ seq: 1, createdAt: 1000, epoch: epoch === 0 ? 0 : 7, role: 'user', turnRole: 'user',
        transcriptText: { type: 'text', text: 'Continue the plan' } })],
    });
    const { resolveReplaySeedDraft } = await import('./resolveReplaySeedDraft');
    expect(await resolveReplaySeedDraft({
      credentials, cwd: '/tmp', strategy, recentMessagesCount: 2, maxSeedChars: 4_000, candidateLimit: 50,
      source: { kind: 'voice_session.v1', previousSessionId: 'voice-stored-summary', transcriptEpoch: epoch },
    })).toMatchObject(expected);
    expect(requests).toBe(reads);
  });

  it.each(['system record', 'legacy transcript'] as const)('leaves forgotten words out of a Voice replay with a stored %s summary', async source => {
    const sessionId = 'voice-forgotten-summary';
    let systemRecordReads = 0;
    const credentials = await serveVoiceReplaySource({
      sessionId,
      ...(source === 'system record' ? { systemRecordSynopsis: 'Private old summary' } : {}),
      onSystemRecordRequest: () => { systemRecordReads += 1; },
      rows: [
        createVoiceTurnRow({ seq: 1, createdAt: 1000, epoch: 0, role: 'user', turnRole: 'user',
          transcriptText: { type: 'text', text: 'Private old turn' } }),
        ...(source === 'legacy transcript' ? [createLegacySynopsisRow({ seq: 2, updatedAtMs: 2000, synopsis: 'Private old summary' })] : []),
        createVoiceTurnRow({ seq: 3, createdAt: 3000, epoch: 7, role: 'user', turnRole: 'user',
          transcriptText: { type: 'text', text: 'Current conversation' } }),
      ],
    });
    const { resolveReplaySeedDraft } = await import('./resolveReplaySeedDraft');
    const draft = await resolveReplaySeedDraft({
      credentials, cwd: '/tmp', strategy: 'summary_plus_recent', recentMessagesCount: 2, maxSeedChars: 4_000, candidateLimit: 50,
      source: { kind: 'voice_session.v1', previousSessionId: sessionId, transcriptEpoch: 7 },
    });
    expect(draft).toMatchObject({ status: 'seeded', summaryText: null,
      dialog: [{ role: 'User', text: 'Current conversation' }], seedDraft: expect.stringContaining('Current conversation') });
    if (draft.status === 'seeded') expect(draft.seedDraft).not.toContain('Private old');
    expect(systemRecordReads).toBe(0);
  });

  it('falls back to transcript synopsis when optional memory synopsis lookup is unauthorized', async () => {
    let systemRecordRequests = 0;

    const result = await serveAndHydrate({
      sessionId: 'sess_voice_synopsis_unauthorized',
      transcriptEpoch: 0,
      systemRecordStatus: 401,
      onSystemRecordRequest: () => {
        systemRecordRequests += 1;
      },
      rows: [
        createVoiceTurnRow({
          seq: 1,
          createdAt: 1000,
          epoch: 0,
          role: 'user',
          transcriptText: { type: 'text', text: 'old user turn' },
          turnRole: 'user',
        }),
        createLegacySynopsisRow({
          seq: 2,
          synopsis: 'TRANSCRIPT_SYNOPSIS_FALLBACK',
          updatedAtMs: 5000,
        }),
      ],
    });

    expect(systemRecordRequests).toBe(1);
    expect(result).not.toBeNull();
    expect(result?.synopsisText).toBe('TRANSCRIPT_SYNOPSIS_FALLBACK');
  });

  it.each(['plain', 'e2ee'] as const)('hydrates %s ACP assistant voice turns through the semantic transcript extractor', async (encryptionMode) => {
    const result = await serveAndHydrate({
      sessionId: 'sess_voice_acp_assistant',
      encryptionMode,
      systemRecordSynopsis: null,
      rows: [
        createVoiceTurnRow({
          seq: 1,
          createdAt: 1000,
          role: 'agent',
          transcriptText: {
            type: 'acp',
            agentId: 'codex',
            data: {
              type: 'agent_message',
              message: 'ACP assistant voice turn',
            },
          },
          turnRole: 'assistant',
        }),
      ],
    });

    expect(result).not.toBeNull();
    expect(result?.dialog).toEqual([
      {
        role: 'Assistant',
        createdAt: 1000,
        text: 'ACP assistant voice turn',
      },
    ]);
  });
});
