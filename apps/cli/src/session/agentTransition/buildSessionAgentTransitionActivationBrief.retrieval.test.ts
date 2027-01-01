import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { SESSION_TRANSCRIPT_GET_MAX_LIMIT } from '@happier-dev/protocol/actions/specs/session/transcript';
import { supportsSessionMcpLocalTransport } from '@/mcp/runtime/sessionMcpLocalContext';
import { actionSessionId, openSessionMcpBoundary } from '@/cli/commands/sessionMcpBoundary.testkit';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { getSessionTranscript } from '@/session/services/getSessionTranscript';
import { buildSessionTranscriptRetrievalInvocation } from '@/agent/tools/happierTools/runtime/buildSessionTranscriptRetrievalInvocation';
import { buildHappierToolsShellBridgeCommand } from '@/agent/tools/happierTools/runtime/buildHappierToolsShellBridgeCommand';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { buildCodexAgentRuntimeDescriptorV1 } from '../../../../../packages/plugins/codex/src/protocol/runtimeDescriptorV1';
import { AgentNativeResumeIdentityV1Schema } from '@happier-dev/protocol/agents/nativeResumeIdentityV1';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createPlainAgentTextRow, createPlainUserRow } from '@/testkit/transcript/replayTranscriptCorpora';
import { respondTranscriptMessagesQueryRejection } from '@/testkit/transcript/transcriptMessagesRouteContract';
import { createReplayMessagesPage } from '@/session/replay/replayMessagesFixture.testkit';
import {
  createReplaySeedV1ConsumeUpdater,
  createReplaySeedV1DispatchAssociationUpdater,
} from '@/agent/runtime/replaySeed/replaySeedV1';
import { buildBoundedActivationBrief, buildNativeStateMissingActivationBrief } from './buildSessionAgentTransitionActivationBrief';
import { buildSessionAgentTransitionDividerPayload } from './sessionAgentTransitionCutoverPayload';

const SESSION_ID = actionSessionId;
const CREDENTIALS = { token: 'retrieval-account-token', encryption: null } as const;
const BEFORE_DEPARTURE_TEXT = 'The earlier instruction already held by the returning Agent.';
const DELTA_TEXT = 'The new instruction issued while the target Agent was away.';
const AFTER_HEAD_TEXT = 'A later turn outside the captured transcript head.';
const TRANSCRIPT_ROWS = [
  { ...createPlainUserRow({ seq: 10, text: BEFORE_DEPARTURE_TEXT }), messageRole: 'user' },
  { ...createPlainAgentTextRow({ seq: 20, text: 'Earlier completed work.' }), messageRole: 'agent' },
  { ...createPlainUserRow({ seq: 30, text: DELTA_TEXT }), messageRole: 'user' },
  { ...createPlainAgentTextRow({ seq: 42, text: 'Latest completed work.' }), messageRole: 'agent' },
  { ...createPlainUserRow({ seq: 43, text: AFTER_HEAD_TEXT }), messageRole: 'user' },
];
let transcriptRows = TRANSCRIPT_ROWS;
let recoveryDivider: ReturnType<typeof buildSessionAgentTransitionDividerPayload> | undefined;
const session = createSessionRecordFixture({ id: SESSION_ID, seq: 43, encryptionMode: 'plain',
  metadata: JSON.stringify({ path: '/home/u/project' }), share: null });
let server: Server;
let serverUrl: string;
let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
const messageRequests: URL[] = [];

const LOG_ROOT = mkdtempSync(join(tmpdir(), 'happier-brief-log-'));
const NATIVE_LOG_PATH = join(LOG_ROOT, 'session.jsonl');
writeFileSync(NATIVE_LOG_PATH, '{}\n');

/**
 * A Codex source keeps a log too, but persists no path for it: the file is named
 * after the vendor resume id under the Agent's own date-partitioned sessions
 * root. Building a real one lets the pointer be proven end to end through the
 * catalog rather than against a stubbed resolver.
 */
const CODEX_VENDOR_RESUME_ID = '019e7cfd-2e3d-74f0-be76-b7459424f0a8';
const CODEX_ROOT = mkdtempSync(join(tmpdir(), 'happier-brief-codex-'));
const CODEX_HOME = join(CODEX_ROOT, 'codex-home');
const CODEX_ROLLOUT_PATH = join(
  CODEX_HOME,
  'sessions',
  '2026',
  '08',
  '17',
  `rollout-2026-08-17T10-00-00-${CODEX_VENDOR_RESUME_ID}.jsonl`,
);
mkdirSync(join(CODEX_HOME, 'sessions', '2026', '08', '17'), { recursive: true });
writeFileSync(CODEX_ROLLOUT_PATH, '{}\n');

beforeAll(async () => {
  // The actual HTTP readers, stored-content opener, replay walk and framer stay
  // live. Only Home's responses and native files belong to this fixture.
  server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host}`);
    response.setHeader('content-type', 'application/json');
    if (request.headers.authorization !== `Bearer ${CREDENTIALS.token}`) {
      response.writeHead(401).end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    if (url.pathname === '/v1/account/encryption/currentness') {
      response.end(JSON.stringify(createAccountEncryptionCurrentnessFixture()));
      return;
    }
    if (url.pathname === `/v2/sessions/${SESSION_ID}`) {
      response.end(JSON.stringify({ session: { ...session, seq: transcriptRows.at(-1)?.seq } }));
      return;
    }
    if (url.pathname === `/v1/sessions/${SESSION_ID}/messages`) {
      messageRequests.push(url);
      if (respondTranscriptMessagesQueryRejection(url.searchParams, response)) return;
      const beforeSeq = Number(url.searchParams.get('beforeSeq') ?? Infinity);
      const limit = Number(url.searchParams.get('limit'));
      const roles = url.searchParams.get('roles')?.split(',');
      const eligible = transcriptRows.filter(row => row.seq < beforeSeq
        && (!roles || roles.includes(row.messageRole))).sort((left, right) => right.seq - left.seq);
      const messages = eligible.slice(0, limit);
      response.end(JSON.stringify(createReplayMessagesPage({ messages, hasMore: eligible.length > messages.length })));
      return;
    }
    if (url.pathname.startsWith(`/v2/sessions/${SESSION_ID}/messages/by-local-id/`)) {
      if (recoveryDivider && url.pathname === `/v2/sessions/${SESSION_ID}/messages/by-local-id/${encodeURIComponent(recoveryDivider.localId)}`) {
        response.end(JSON.stringify({ message: {
          ...recoveryDivider, id: 'recovery-divider', seq: 42, createdAt: 42, updatedAt: 42,
        } }));
      } else {
        response.writeHead(404).end(JSON.stringify({ error: 'Message not found' }));
      }
      return;
    }
    response.writeHead(404).end(JSON.stringify({ error: 'unsupported' }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Retrieval Home fixture did not listen');
  serverUrl = `http://127.0.0.1:${address.port}`;
  runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.codex', 'happier.agent.claude'] } });
});

beforeEach(() => { messageRequests.length = 0; });
afterAll(async () => {
  const cleanup = await Promise.allSettled([
    runtime?.dispose(),
    server && new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  ]);
  rmSync(LOG_ROOT, { recursive: true, force: true });
  rmSync(CODEX_ROOT, { recursive: true, force: true });
  const errors = cleanup.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  if (errors.length > 0) throw new AggregateError(errors, 'Retrieval fixture cleanup failed');
});

function codexMetadata(vendorResumeId: string) {
  return {
    nativeResumeIdentityV1: AgentNativeResumeIdentityV1Schema.parse({ v: 1, vendorResumeId }),
    runtimeDescriptorV1: buildCodexAgentRuntimeDescriptorV1({
      backendMode: 'appServer', providerSessionId: vendorResumeId, homePath: CODEX_HOME,
    }),
  };
}

async function buildWith(input: Readonly<{
  targetAgentId?: string;
  sourceAgentId?: string;
  metadata?: Record<string, unknown>;
  returningAgentLastSeenSeq?: number | null;
  targetAgentCatalogEntry?: Parameters<typeof buildBoundedActivationBrief>[0]['targetAgentCatalogEntry'];
  transcriptHead?: number;
  seedLimit?: number;
}> = {}): Promise<string> {
  const sourceMetadata = { path: '/home/u/project', ...(input.metadata ?? {}) };
  const result = await runWithServerHttpBaseUrl(serverUrl, () => buildBoundedActivationBrief({
    credentials: CREDENTIALS,
    accountSettings: input.seedLimit === undefined ? null : { sessionReplayMaxSeedChars: input.seedLimit },
    sessionId: SESSION_ID,
    transcriptHeadSeqInclusive: input.transcriptHead ?? 42,
    sourceMetadata,
    // The transition's basis: the Session is stopped on the source Agent, so its
    // current view still IS the departing Agent's. The read-only rebuild passes
    // `null` here instead, which is covered where that basis is decided.
    departingAgentCurrentView: sourceMetadata,
    ...(input.targetAgentId === undefined ? {} : { targetAgentId: input.targetAgentId }),
    ...(input.targetAgentCatalogEntry === undefined ? {} : { targetAgentCatalogEntry: input.targetAgentCatalogEntry }),
    ...(input.sourceAgentId === undefined ? {} : { sourceAgentId: input.sourceAgentId }),
    ...(input.returningAgentLastSeenSeq === undefined ? {} : { returningAgentLastSeenSeq: input.returningAgentLastSeenSeq }),
  }));
  expect(result).toMatchObject({ status: 'available', seed: { sourceSessionId: SESSION_ID, sourceCutoffSeqInclusive: input.transcriptHead ?? 42 } });
  if (result.status !== 'available' || !result.seed) throw new Error('Real replay did not produce the activation brief');
  expect(result.seed.seedText).toContain(DELTA_TEXT);
  expect(result.seed.seedText).not.toContain(AFTER_HEAD_TEXT);
  return result.seed.seedText;
}

it('rebuilds the missing native state brief through the current transcript head after provider acceptance', async () => {
  const submittedLocalId = 'retired-claude-conversation';
  const input = {
    session: {
      sessionId: SESSION_ID,
      getServerBinding: () => ({ serverId: 'retrieval-home', serverUrl }),
      getServerFeaturesSnapshot: () => undefined,
      getStoredContentEncryptionContext: () => ({ mode: 'plain' as const, ctx: null }),
    },
    credentials: CREDENTIALS,
    accountSettings: null,
    agentId: 'claude',
    retiredProviderSessionId: submittedLocalId,
    signal: new AbortController().signal,
  };
  const sourceMetadata = { path: '/home/u/project' };
  try {
    transcriptRows = TRANSCRIPT_ROWS.slice(0, -1);
    const first = await buildNativeStateMissingActivationBrief({ ...input, sourceMetadata });
    expect(first?.seed.seedText).toContain(DELTA_TEXT);
    if (!first) throw new Error('Expected the original recovery brief');
    recoveryDivider = buildSessionAgentTransitionDividerPayload({
      sessionId: SESSION_ID, submittedLocalId, fromAgentId: input.agentId, toAgentId: input.agentId,
      reason: 'native_state_missing', sourceCutoffSeqInclusive: first.seed.sourceCutoffSeqInclusive,
      returningAgentLastSeenSeqInclusive: null, mode: 'plain', ctx: null,
    });
    const acceptedMetadata = createReplaySeedV1ConsumeUpdater({ localId: 'accepted-input', nowMs: 43 })({
      ...sourceMetadata, replaySeedV1: first.seed,
    });
    transcriptRows = TRANSCRIPT_ROWS;

    const reopened = await buildNativeStateMissingActivationBrief({ ...input, sourceMetadata: acceptedMetadata });

    expect(reopened).toMatchObject({
      dividerAlreadyPublished: true,
      seed: { sourceCutoffSeqInclusive: 43, seedText: expect.stringContaining(AFTER_HEAD_TEXT) },
    });
    const pendingMetadata = createReplaySeedV1DispatchAssociationUpdater({ localId: 'retry-input' })({
      ...sourceMetadata, replaySeedV1: reopened?.seed,
    });
    const retry = await buildNativeStateMissingActivationBrief({ ...input, sourceMetadata: pendingMetadata });
    expect(retry).toMatchObject({ dividerAlreadyPublished: true, seed: { dispatchedToLocalId: 'retry-input' } });
  } finally {
    transcriptRows = TRANSCRIPT_ROWS;
    recoveryDivider = undefined;
  }
});

/**
 * Section 9's retrieval pointer, at the one owner that composes it. Both halves
 * are complementary — a source that kept no log leaves only the Happier
 * transcript, and a target reaching further back than the Session's window may
 * only get there through the log — so neither may be suppressed because the
 * other resolved.
 */
describe('buildBoundedActivationBrief — retrieval pointer', () => {
  it.runIf(supportsSessionMcpLocalTransport())('runs the printed shell command to recover omitted history over several backward pages', async () => {
    const olderCount = SESSION_TRANSCRIPT_GET_MAX_LIMIT * 2 + 30;
    const olderText = (seq: number) => `Earlier instruction ${seq}: ${'review this part of the task. '.repeat(24)}`;
    const olderRows = Array.from({ length: olderCount }, (_, index) => ({
      ...createPlainUserRow({ seq: index + 1, text: olderText(index + 1) }), messageRole: 'user',
    }));
    transcriptRows = [...olderRows, ...TRANSCRIPT_ROWS.map(row => ({ ...row, seq: row.seq + olderCount }))];
    const home = mkdtempSync(join(tmpdir(), 'happier-shell-retrieval-'));
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      sessionTranscriptGet: ({ sessionId, cursor, direction, limit }) => runWithServerHttpBaseUrl(serverUrl, () =>
        getSessionTranscript({ credentials: CREDENTIALS, idOrPrefix: sessionId, cursor, direction, limit })),
    });
    const boundary = await openSessionMcpBoundary(false, executor, { includeDirectTools: true });
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    vi.stubEnv('HAPPIER_CLI_SUBPROCESS_RUNTIME', 'node');
    vi.stubEnv('HAPPIER_CLI_SUBPROCESS_ENTRYPOINT', undefined);
    vi.stubEnv('HAPPIER_CLI_SUBPROCESS_RUNTIME_BACKED', undefined);
    vi.stubEnv('HAPPIER_CLI_SUBPROCESS_ALLOW_TSX_FALLBACK', '1');
    vi.stubEnv('HAPPIER_CLI_SUBPROCESS_PREFER_TSX', '1');
    const run = promisify(exec);
    try {
      const entry = { ...readAgentCatalogSnapshot({ agentId: 'codex' }).catalogEntriesById.codex!, toolDelivery: 'shell_bridge' as const };
      const brief = await buildWith({ targetAgentId: 'codex', targetAgentCatalogEntry: entry, transcriptHead: olderCount + 42, seedLimit: 8192 });
      expect(brief).not.toContain(olderText(1));
      const command = brief.split('\n').map(line => line.trim()).find(line => line.includes("'tools' 'call'"));
      expect(command).toBeDefined();

      const renderNext = buildSessionTranscriptRetrievalInvocation({ agentId: 'codex',
        agentCatalogEntry: entry,
        sessionId: SESSION_ID, directory: '/home/u/project' })!;
      const recovered: Array<{ seq: number; text?: string }> = [];
      let pageCommand = command!;
      let previousCursor: string | null = null;
      for (let pageIndex = 0; pageIndex < 3; pageIndex++) {
        const requestStart = messageRequests.length;
        const { stdout, stderr } = await run(pageCommand).catch((error: unknown) => {
          if (error && typeof error === 'object' && 'stdout' in error && typeof error.stdout === 'string'
            && 'stderr' in error && typeof error.stderr === 'string') {
            return { stdout: error.stdout, stderr: error.stderr };
          }
          throw error;
        });
        expect(stdout, stderr).not.toBe('');
        const receipt = JSON.parse(stdout);
        expect(receipt, stdout).toMatchObject({ ok: true, data: { output: { sessionId: SESSION_ID } } });
        const page = receipt.data.output;
        recovered.push(...page.items);
        expect(page.hasMore).toBe(pageIndex < 2);
        if (previousCursor !== null) expect(messageRequests[requestStart]?.searchParams.get('beforeSeq')).toBe(previousCursor);
        if (page.hasMore) {
          expect(Number(page.nextCursor)).toBeGreaterThan(0);
          expect(Number(page.nextCursor)).toBeLessThan(previousCursor === null ? Infinity : Number(previousCursor));
          previousCursor = page.nextCursor;
          pageCommand = renderNext(Number(page.nextCursor));
        }
      }
      expect(recovered).toContainEqual(expect.objectContaining({ seq: 1, text: expect.stringMatching(/^Earlier instruction 1: /) }));
      expect(recovered.map(item => item.seq).sort((a, b) => a - b)).toEqual(transcriptRows.map(row => row.seq));

      const direct = buildHappierToolsShellBridgeCommand([
        'call', '--session-id', SESSION_ID, '--source', 'happier', '--tool', 'change_title',
        '--args-json', JSON.stringify({ title: 'Recovered history' }), '--json',
      ]);
      const { stdout } = await run(direct);
      expect(JSON.parse(stdout)).toMatchObject({ ok: true });
    } finally {
      transcriptRows = TRANSCRIPT_ROWS;
      vi.unstubAllEnvs();
      await boundary.close();
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);

  it('renders an invocation for a target that is given Happier tools', async () => {
    const brief = await buildWith({ targetAgentId: 'codex' });
    const invocation = brief.split('\n').find(line => line.trimStart().startsWith('action_execute '))?.trim();
    expect(invocation).toBeDefined();
    const input = JSON.parse(invocation!.slice('action_execute '.length));
    expect(input).toMatchObject({ actionId: 'session.transcript.get', input: { sessionId: SESSION_ID, direction: 'before', cursor: null } });
  });

  it('hands down no pointer at all for a target the host gives no Happier tools', async () => {
    // Both runtime channels are gated on the same catalog declaration, so naming
    // one for an `unsupported` Agent would be a false instruction — and with no
    // native log either, there is nothing honest left to say.
    expect(await buildWith({ targetAgentId: 'unregistered-agent' })).not.toContain('More history:');
  });

  it('still hands down the native log for a target that cannot run Happier tools', async () => {
    const brief = await buildWith({
      targetAgentId: 'unregistered-agent',
      sourceAgentId: 'claude',
      metadata: { claudeSessionId: 'claude-1', claudeTranscriptPath: NATIVE_LOG_PATH },
    });
    expect(brief).not.toContain('action_execute ');
    expect(brief).toContain(NATIVE_LOG_PATH);
  });

  it('reads the native log through the catalog-declared proof slot, not a vendor key name', async () => {
    // `codex` declares no continuity proof field, so the same metadata key must
    // not become a log path just because it is present.
    const brief = await buildWith({
      targetAgentId: 'claude',
      sourceAgentId: 'codex',
      metadata: { ...codexMetadata('019e7cfd-0000-0000-0000-000000000000'),
        claudeSessionId: 'claude-1', claudeTranscriptPath: NATIVE_LOG_PATH },
    });
    expect(brief).toContain('action_execute ');
    expect(brief).not.toContain(NATIVE_LOG_PATH);
  });

  it('hands down the native log of a source Agent that derives the path instead of persisting it', async () => {
    // Codex declares no continuity-proof field, so the proof slot is empty and the
    // Session was handed over with no log at all. The path is still knowable from
    // the vendor resume id, and the Agent that knows how declares the derivation.
    const brief = await buildWith({
      targetAgentId: 'claude',
      sourceAgentId: 'codex',
      metadata: codexMetadata(CODEX_VENDOR_RESUME_ID),
    });
    expect(brief).toContain(CODEX_ROLLOUT_PATH);
    expect(brief).toContain('action_execute ');
  });

  it('names no derived native log when this machine holds no such file', async () => {
    const brief = await buildWith({
      targetAgentId: 'claude',
      sourceAgentId: 'codex',
      metadata: codexMetadata('019e7cfd-0000-0000-0000-000000000000'),
    });
    expect(brief).toContain('action_execute ');
    expect(brief).not.toContain(CODEX_HOME);
  });

  it('names no native log when the source Agent published no resume identity', async () => {
    const brief = await buildWith({
      targetAgentId: 'codex',
      sourceAgentId: 'claude',
      metadata: { claudeTranscriptPath: NATIVE_LOG_PATH },
    });
    expect(brief).toContain('action_execute ');
    expect(brief).not.toContain(NATIVE_LOG_PATH);
  });

  it('passes the canonical source Agent display title to the replay owner', async () => {
    expect(await buildWith({ targetAgentId: 'codex', sourceAgentId: 'claude' }))
      .toContain('- Original agent: Claude');
  });
});

/**
 * The delta boundary, at the seam where it leaves this owner (`AM-26`).
 *
 * A dropped boundary would hand the resumed Agent its old conversation again.
 * Observe the actual delivered text and the Home query, rather than capturing
 * an internal source descriptor that the replay owner might ignore.
 */
describe('buildBoundedActivationBrief — native-return delta boundary', () => {
  it('delivers only the native-return delta through the real replay owner', async () => {
    const brief = await buildWith({ targetAgentId: 'claude', sourceAgentId: 'codex', returningAgentLastSeenSeq: 20 });
    expect(brief).not.toContain(BEFORE_DEPARTURE_TEXT);
    expect(brief).not.toContain('Earlier completed work.');
    expect(brief).toContain('- Transcript seq when you last ran this session: 20');
    expect(messageRequests.length).toBeGreaterThan(0);
    for (const request of messageRequests) {
      expect(request.searchParams.get('beforeSeq')).toBe('43');
      // The Home route rejects an afterSeq/beforeSeq pair. The real replay
      // owner applies the departure bound after reading its backward page.
      expect(request.searchParams.has('afterSeq')).toBe(false);
    }
  });

  it.each([
    ['omitted', undefined],
    ['explicitly null', null],
  ])('delivers full context when the native-return boundary is %s', async (_label, returningAgentLastSeenSeq) => {
    const brief = await buildWith({ targetAgentId: 'claude', sourceAgentId: 'codex',
      ...(returningAgentLastSeenSeq === undefined ? {} : { returningAgentLastSeenSeq }),
    });
    expect(brief).toContain(BEFORE_DEPARTURE_TEXT);
    expect(brief).toContain('Earlier completed work.');
    expect(brief).not.toContain('- Transcript seq when you last ran this session:');
  });
});
