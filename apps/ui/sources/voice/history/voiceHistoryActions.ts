import type { VoiceHistoryActionId } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
import type { PublicActionInputById } from '@happier-dev/protocol/actions/actionSpecs';
import { isVoiceHistoryLoadFailedError, isVoiceHistoryOperationSupersededError, VoiceHistoryOperationSupersededError, VOICE_HISTORY_LOADING_CODE, VOICE_HISTORY_LOAD_FAILED_CODE, type VoiceHistoryConsumer, type VoiceHistoryExportArtifact } from './voiceHistoryConsumer';
import { VoiceConversationActionInputSchemas } from '@happier-dev/protocol/actions/voiceConversationActionFamily';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readVoiceSessionOwnerMetadataFromState } from '@/voice/shared/readVoiceSessionOwnerMetadata';
import { isVoiceConversationHistorySessionMetadata } from '@/voice/persistence/voiceConversationSystemSessionLookup';
import { readVoiceConversationHistory } from './voiceConversationHistory';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { fetchSessionListQueryPageForHome } from '@/sync/domains/session/listing/sessionListQueryRuntime';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { selectVoiceConversationHistorySession } from './voiceConversationHistorySelection';

export async function executeVoiceConversationHistoryListAction(input: unknown, isCurrent: () => boolean,
  invocation?: Readonly<{ scope: ServerAccountScope; lifetime?: ServerAccountScopeLifetime; signal?: AbortSignal; pageOnly?: boolean }>) {
  const value = VoiceConversationActionInputSchemas['ui.voice_global.conversations.list'].parse(input);
  const unavailable = (code: string) => ({ ok: false as const, errorCode: code, error: code });
  if (!isCurrent()) return unavailable('voice_action_account_changed');
  const serverId = invocation?.scope.serverId ?? getActiveServerSnapshot().serverId;
  const address = value.conversationSessionAddress;
  if (address) {
    if (!areServerProfileIdentifiersEquivalent(address.serverId, serverId)
      || !areServerProfileIdentifiersEquivalent(serverId, getActiveServerSnapshot().serverId)) return unavailable('voice_conversation_home_not_mounted');
    await sync.ensureSessionVisibleForMessageRoute(address.sessionId, { serverId: address.serverId, hydrateMessages: false });
    if (!isCurrent()) return unavailable('voice_action_account_changed');
    if (!isVoiceConversationHistorySessionMetadata(readVoiceSessionOwnerMetadataFromState(storage.getState(), address))
      || !readVoiceConversationHistory(storage.getState(), { serverId }).conversations.some(row => row.address.sessionId === address.sessionId)) {
      return unavailable('session_unavailable');
    }
    await sync.fetchPendingMessages(address.sessionId, storage.getState().profileScope ?? undefined);
    if (!isCurrent()) return unavailable('voice_action_account_changed');
    const result = readVoiceConversationHistory(storage.getState(), { serverId });
    return { ...result, conversations: result.conversations.filter(row => row.address.sessionId === address.sessionId) };
  }
  // This Action borrows the Session-list page reader, without another retained cursor or body loader.
  const abort = new AbortController();
  const retired = invocation?.lifetime?.onRetire(() => abort.abort());
  const merged = mergeAbortSignals([abort.signal, invocation?.signal]);
  const signal = merged.signal;
  try {
    const page = async (path: string, cursor: string | null | undefined) => cursor === null ? null
      : fetchSessionListQueryPageForHome(serverId, { source: { kind: 'ordinary', path,
        allowV1Fallback: path === '/v2/sessions' }, membership: 'rowOnly', cursor, signal,
        selectSession: selectVoiceConversationHistorySession });
    const [active, archived] = await Promise.all([
      page('/v2/sessions', value.cursor?.active), page('/v2/sessions/archived', value.cursor?.archived),
    ]);
    if (!isCurrent() || signal.aborted || active?.current === false || archived?.current === false) return unavailable('voice_action_account_changed');
    const nextCursor = active?.hasNext || archived?.hasNext ? {
      active: active?.hasNext ? active.nextCursor : null,
      archived: archived?.hasNext ? archived.nextCursor : null,
    } : null;
    const pageIds = invocation?.pageOnly ? new Set([
      ...(active?.sessionIds ?? []).filter(id => active?.isSessionCurrent?.(id) !== false),
      ...(archived?.sessionIds ?? []).filter(id => archived?.isSessionCurrent?.(id) !== false),
    ]) : undefined;
    return { ...readVoiceConversationHistory(storage.getState(), { serverId, sessionIds: pageIds,
      // Rows the Home withholds for a metadata upgrade belong to other people; Voice history holds only the person's own.
      coverageComplete: (invocation?.pageOnly || nextCursor === null) && !active?.selectionUnavailable && !archived?.selectionUnavailable
        && !active?.membershipUnavailableReason && !archived?.membershipUnavailableReason }), nextCursor };
  } finally {
    abort.abort();
    merged.dispose();
    retired?.dispose();
  }
}

/** Private delivery ports shared by the mounted page and the answering client's Action host. */
export type VoiceHistoryActionPorts = Readonly<{
  consumer: VoiceHistoryConsumer;
  saveExportArtifact: (artifact: VoiceHistoryExportArtifact) => Promise<void>;
}>;

type VoiceHistoryActionRequest = { [Id in VoiceHistoryActionId]: Readonly<{ actionId: Id; input: PublicActionInputById[Id] }> }[VoiceHistoryActionId];

function readHistoryActionFailure(error: unknown) {
  const errorCode = isVoiceHistoryOperationSupersededError(error) ? 'voice_history_operation_superseded'
    : isVoiceHistoryLoadFailedError(error) ? VOICE_HISTORY_LOAD_FAILED_CODE : null;
  if (!errorCode) throw error;
  return { ok: false as const, errorCode, error: errorCode };
}

export async function executeVoiceHistorySearchAction(
  consumer: VoiceHistoryConsumer, isCurrent: () => boolean,
  input?: PublicActionInputById['ui.voice_global.history.search'],
) {
  try {
    if (!isCurrent()) throw new VoiceHistoryOperationSupersededError();
    const result = await consumer.search(input?.query, input?.refresh);
    const readState = consumer.getReadState();
    if (!isCurrent() || readState === 'superseded') throw new VoiceHistoryOperationSupersededError();
    if (readState === 'loading' || readState === 'error') {
      const errorCode = readState === 'loading' ? VOICE_HISTORY_LOADING_CODE : VOICE_HISTORY_LOAD_FAILED_CODE;
      return { ok: false as const, errorCode, error: errorCode };
    }
    return result;
  } catch (error) {
    return readHistoryActionFailure(error);
  }
}

/** Input has already passed the Protocol executor's exact Action schema. */
export async function executeVoiceHistoryAction(request: VoiceHistoryActionRequest,
  ports: VoiceHistoryActionPorts, isCurrent: () => boolean,
  deleteSession: (sessionId: string) => Promise<void>) {
  const assertCurrent = () => { if (!isCurrent()) throw new VoiceHistoryOperationSupersededError(); };
  if (request.actionId === 'ui.voice_global.history.search') {
    return executeVoiceHistorySearchAction(ports.consumer, isCurrent, request.input);
  }
  try {
    assertCurrent();
    switch (request.actionId) {
      case 'ui.voice_global.history.load_older': {
        const value = request.input;
        await ports.consumer.search();
        assertCurrent();
        const result = await ports.consumer.loadOlder(value.query);
        assertCurrent();
        return result;
      }
      case 'ui.voice_global.history.export': {
        const value = request.input;
        // All-history admission belongs to the consumer, including cold use.
        if (value.range === 'loaded') await ports.consumer.search();
        assertCurrent();
        const artifact = await ports.consumer.exportHistory(value);
        assertCurrent();
        await ports.saveExportArtifact(artifact);
        assertCurrent();
        return { fileName: artifact.fileName, mimeType: artifact.mimeType, rowCount: artifact.rowCount, range: artifact.range };
      }
      case 'ui.voice_global.history.clear': {
        const result = await ports.consumer.clear(deleteSession);
        assertCurrent();
        return result;
      }
    }
  } catch (error) {
    return readHistoryActionFailure(error);
  }
}
