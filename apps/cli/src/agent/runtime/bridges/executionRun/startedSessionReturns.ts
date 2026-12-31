import { SessionFollowSourceTurnV1Schema, type SessionFollowSourceTurnV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceOccurrenceV1';
import { classifyWorkerUpdateEventV1, composeSessionWorkerUpdateHeadlineV1, resolveWorkerUpdateWakeV1, WorkerUpdateV1Schema } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { projectSessionRuntimeIssueForRecipientV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { isSessionDataKeyNamedByOwner } from '@/api/client/openSessionDataEncryptionKey';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { projectRuntimeIssueForServer } from '@/api/session/client/transport/mutations/projectRuntimeIssueForServer';
import { findCommittedSessionInputTurnV2 } from '@/api/session/transcriptMessageLookup';
import type { StoredCredentials } from '@/persistence';
import { fetchEncryptedTranscriptMessagesPage } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { readOutsideTranscriptPage, selectOutsideCommittedReply } from '@/session/services/readOutsideReplyText';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { decodeTranscriptBody } from '@/session/services/transcript/transcriptBodyDecoder';
import { openSessionStoredContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { fetchSessionTurnsProjection } from '@/session/transport/http/sessionsHttp';
import { logger } from '@/ui/logger';
import type { RetainedStartedSession } from './retainedState';

type Source = Readonly<{
  accountId: string;
  serverBaseUrl: string;
  credentials: StoredCredentials;
}>;

async function readChildReport(scope: Source, child: RetainedStartedSession, signal: AbortSignal) {
  const { credentials, serverBaseUrl: serverUrl } = scope;
  const { token } = credentials;
  const sessionId = child.sessionId;
  return runWithServerHttpBaseUrl(serverUrl, async () => {
    const target = await resolveSessionTransportContext({
      reason: 'session-content', usage: 'read', exact: true, credentials, idOrPrefix: sessionId, signal,
    });
    if (!target.ok) return target.code === 'session_not_found' ? { kind: 'withdrawn' as const } : null;
    if (target.mode === 'e2ee' && !await isSessionDataKeyNamedByOwner({
      credential: credentials, session: target.rawSession, sessionId: target.sessionId, dataKey: target.ctx.encryptionKey,
    })) {
      logger.warn('[EXECUTION RUN] Started Session return unavailable', { sessionId });
      return null;
    }

    // If the start had input, its original identifies the Turn even after later Turns.
    const turnId = child.sourceTurn?.id;
    const initialInputLocalId = turnId ? undefined : child.initialInputLocalId;
    const archived = target.rawSession.archivedAt != null;
    const projection = !initialInputLocalId || archived ? await fetchSessionTurnsProjection({
      token, sessionId, ...(turnId ? { turnIds: [turnId] } : {}), signal,
    }) : undefined;
    if (archived && !turnId && projection?.turns.length === 0) return { kind: 'withdrawn' as const };
    const turn = initialInputLocalId ? await findCommittedSessionInputTurnV2({
      token, serverUrl, sessionId, localId: initialInputLocalId, signal,
    }) : turnId ? projection?.turns.find(turn => turn.turnId === turnId)
      : projection?.turns.reduce<(typeof projection.turns)[number] | undefined>(
        (first, candidate) => !first || candidate.startedAt < first.startedAt ? candidate : first, undefined,
      );
    if (!turn || turn.terminalAt === undefined) return null;
    const sourceTurn = SessionFollowSourceTurnV1Schema.safeParse({ id: turn.turnId, status: turn.status });
    if (!sourceTurn.success) return null;
    if (child.sourceTurn && child.sourceTurn.status !== sourceTurn.data.status) return null;

    const seq = turn.transcriptAnchors?.finalAssistantMessageSeq ?? undefined;
    let result: string | undefined;
    if (target.rawSession.currentStorageState === 'machine_only' && sourceTurn.data.status === 'completed') {
      result = (await selectOutsideCommittedReply({ startedAt: turn.startedAt, terminalAt: turn.terminalAt }, async cursor => {
        const page = await readOutsideTranscriptPage({ token, credentials, target, cursor, signal });
        if (!page.ok) throw new Error(page.errorCode);
        return page;
      })) ?? undefined;
    } else if (seq !== undefined) {
      const page = await fetchEncryptedTranscriptMessagesPage({ token, sessionId, afterSeq: seq - 1, limit: 1, signal });
      const row = page.messages.find(row => row.seq === seq);
      if (!row) return null;
      const opened = openSessionStoredContent(target.mode === 'plain'
        ? { mode: 'plain', ctx: null, content: row.content }
        : { mode: 'e2ee', ctx: target.ctx, content: row.content });
      if (!opened || typeof opened !== 'object' || !('role' in opened) || !('content' in opened)) return null;
      const decoded = decodeTranscriptBody({ role: opened.role, content: opened.content, meta: 'meta' in opened ? opened.meta : undefined });
      if (decoded?.semanticRole !== 'assistant' || decoded.sidechainId) return null;
      result = decoded.text;
    }
    const ownerState = sourceTurn.data.status === 'completed' ? 'settled' : sourceTurn.data.status;
    const wake = resolveWorkerUpdateWakeV1(classifyWorkerUpdateEventV1({ workerKind: 'session', ownerState })!);
    return {
      kind: 'report' as const,
      sourceTurn: sourceTurn.data,
      finishedAtMs: turn.terminalAt,
      update: WorkerUpdateV1Schema.parse({
        v: 1, workerKind: 'session', workerId: sessionId, ownerState, wake,
        headline: composeSessionWorkerUpdateHeadlineV1({ ownerState, wake }),
        ...(result ? { result } : {}),
        ...(turn.lastRuntimeIssue && sourceTurn.data.status === 'failed' ? {
          runtimeIssueV1: projectSessionRuntimeIssueForRecipientV1(projectRuntimeIssueForServer(turn.lastRuntimeIssue), false),
        } : {}),
        ...(turn.agentId ? { engine: { agentId: turn.agentId } } : {}),
        transcriptPointer: { kind: 'session', sessionId, ...(seq === undefined ? {} : { seq }) },
        canInspect: true,
      }),
    };
  });
}

type ChildReport = Extract<Awaited<ReturnType<typeof readChildReport>>, { kind: 'report' }>;

export function createStartedSessionReturnObserver(input: Readonly<{
  signal: AbortSignal;
  readScope: () => Promise<Source | null>;
  recoverReturns: () => void;
  publish: (runId: string, child: RetainedStartedSession, report: ChildReport) =>
    Promise<'accepted' | 'closed' | 'unavailable'>;
  setProgress: (runId: string, sessionId: string, progress: { sourceTurn?: SessionFollowSourceTurnV1; delivered?: true }) => Promise<void>;
}>) {
  type Item = { runId: string; child: RetainedStartedSession; changed: boolean; reading?: Promise<void> };
  const pending = new Map<string, Item>();
  let stopFeed: (() => void) | undefined;
  let currentScope: Source | undefined;
  let opening = false;
  const release = () => {
    stopFeed?.();
    stopFeed = undefined;
    currentScope = undefined;
  };
  input.signal.addEventListener('abort', () => { pending.clear(); release(); }, { once: true });

  const reconcile = (scope: Source, item: Item): Promise<void> => {
    item.changed = true;
    if (item.reading) return item.reading;
    item.reading = (async () => {
      while (item.changed && !input.signal.aborted && pending.get(item.child.sessionId) === item) {
        item.changed = false;
        try {
          const report = await readChildReport(scope, item.child, input.signal);
          if (!report || input.signal.aborted) continue;
          if (report.kind === 'report') {
            if (!item.child.sourceTurn) {
              await input.setProgress(item.runId, item.child.sessionId, { sourceTurn: report.sourceTurn });
              item.child = { ...item.child, sourceTurn: report.sourceTurn };
            }
            if (input.signal.aborted || await input.publish(item.runId, item.child, report) === 'unavailable') continue;
          }
          await input.setProgress(item.runId, item.child.sessionId, { delivered: true });
          pending.delete(item.child.sessionId);
          if (pending.size === 0) release();
        } catch {
          if (!input.signal.aborted) logger.warn('[EXECUTION RUN] Started Session return unavailable', { runId: item.runId });
        }
      }
    })().finally(() => { item.reading = undefined; });
    return item.reading;
  };

  const open = async () => {
    if (opening || stopFeed || input.signal.aborted || pending.size === 0) return;
    opening = true;
    try {
      const scope = await input.readScope();
      if (!scope || input.signal.aborted || pending.size === 0) return;
      const observation = acquireRequesterAccountEncryptionCurrentness({
        accountId: scope.accountId, token: scope.credentials.token, serverBaseUrl: scope.serverBaseUrl, signal: input.signal,
      });
      currentScope = scope;
      const stop = observation.subscribeSessionFollowSources((sessionId, receiver, _availability, sourceChanged) => {
        if (receiver || sourceChanged === false) return;
        if (sessionId === null) {
          input.recoverReturns();
        } else {
          const item = pending.get(sessionId);
          if (item) void reconcile(scope, item);
        }
      });
      stopFeed = () => { stop(); void observation.dispose(); };
    } catch {
      if (!input.signal.aborted) logger.warn('[EXECUTION RUN] Could not observe started Session returns');
    } finally { opening = false; }
  };

  return {
    async recover(runId?: string) {
      if (!currentScope) await open();
      const scope = currentScope;
      if (!scope) return;
      const items = [...pending.values()].filter(item => !runId || item.runId === runId);
      await Promise.all(items.map(item => reconcile(scope, item)));
    },
    add(runId: string, child: RetainedStartedSession) {
      if (child.delivered || input.signal.aborted) return;
      if (pending.has(child.sessionId)) { void open(); return; }
      const item = { runId, child, changed: false };
      pending.set(child.sessionId, item);
      // Reusing the active callback avoids taking a second Account subscription.
      if (stopFeed && currentScope) void reconcile(currentScope, item);
      else void open();
    },
  };
}
