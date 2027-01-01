import * as React from 'react';
import { shallow } from 'zustand/shallow';

import { useSessionListSelectionState } from '@/hooks/session/useSessionListSelectionState';
import type { SessionListBotRowsByServerId } from '@/sync/store/domains/sessionListBotSelection';
import { resolveSessionListOrganizationServerIds } from '@/sync/domains/session/organization/sessionListOrganizationServerIds';
import { storage, useStorage } from '@/sync/domains/state/storage';
import { readSessionStatusNextRefreshAtMs } from '@/utils/sessions/sessionUtils';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { ALL_SESSIONS_RECORDING_VISIBLE, type SessionRecordingVisibility } from '@/sync/domains/session/listing/recordingPrivacy';

import { isWritableSessionSelectionCandidate } from '@/components/sessions/selection/sessionSelectionCandidates';

import { orderBots, readBotActivity, type BotOrderRow, type OrderedBot } from './botActivity';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { t } from '@/text';

/** How many faces the closed Bots entries show before the roster opens (lab `b-rail Ap`). */
const SUMMARY_FACE_COUNT = 3;

/** What a closed Bots entry says: the loaded Bots that need you, and a few faces, needs-you first. */
export type BotsSummary = Readonly<{
  needsYou: number;
  faces: readonly Pick<OrderedBot, 'key' | 'face' | 'activity'>[];
}>;

const EMPTY_SUMMARY: BotsSummary = { needsYou: 0, faces: [] };

const EMPTY_ORDER: readonly OrderedBot[] = [];

/** The Homes whose Bots the closed entries read: the same Homes the Sessions list presents. */
export function useBotsHomeServerIds(): readonly string[] {
  const selection = useSessionListSelectionState();
  return React.useMemo(
    () =>
      resolveSessionListOrganizationServerIds({
        allowedServerIds: selection.allowedServerIds,
        activeServerId: selection.activeServerId,
      }),
    [selection.activeServerId, selection.allowedServerIds],
  );
}

/**
 * The one summary of loaded Bots for always-mounted entries (the rail's Bots badge, the phone's Bots row
 * in My work). The Session-list publisher retains these Bot-only maps across ordinary arrivals.
 * Activity comes from the roster's own classifier.
 */
export function createBotsPresentationReader(
  serverIds: readonly string[],
  isSessionVisible: SessionRecordingVisibility = ALL_SESSIONS_RECORDING_VISIBLE,
  writableOnly = false,
): (rowsByServerId: SessionListBotRowsByServerId, nowMs: number) => readonly OrderedBot[] {
  let readRows: ReadonlyArray<SessionListBotRowsByServerId[string]> | null = null;
  let source: readonly BotOrderRow[] = [];
  let homeSources: ReadonlyArray<readonly BotOrderRow[]> = [];
  let ordered = EMPTY_ORDER;
  let observedAt: number | null = null;
  return (rowsByServerId, nowMs) => {
    const rows = serverIds.map((serverId) => rowsByServerId[serverId]);
    const sameRows = readRows !== null && rows.every((homeRows, index) => homeRows === readRows![index]);
    if (sameRows && observedAt === nowMs) return ordered;
    const previous = observedAt === null ? undefined : { rows: source, ordered, nowMs: observedAt };
    if (!sameRows) {
      homeSources = rows.map((homeRows, index) => {
        if (readRows && homeRows === readRows[index]) return homeSources[index]!;
        const prior = new Map(homeSources[index]?.map(row => [row.sessionId, row]));
        return homeRows ? Object.values(homeRows).filter(session => isSessionVisible({ serverId: serverIds[index]!, sessionId: session.id })
          && (!writableOnly || isWritableSessionSelectionCandidate(session))).map(session => {
          const previousRow = prior.get(session.id);
          if (previousRow?.session === session) return previousRow;
          const serverId = serverIds[index]!;
          return { serverId, sessionId: session.id, session };
        }) : [];
      });
      source = homeSources.flat();
    }
    readRows = rows;
    ordered = orderBots(source, nowMs, undefined, previous);
    observedAt = nowMs;
    return ordered;
  };
}

/** Closed entries are a presentation slice of the complete loaded-Bot projection. */
export function createBotsSummaryReader(serverIds: readonly string[], isSessionVisible: SessionRecordingVisibility = ALL_SESSIONS_RECORDING_VISIBLE) {
  const read = createBotsPresentationReader(serverIds, isSessionVisible);
  let previous = EMPTY_ORDER;
  let summary = EMPTY_SUMMARY;
  return (rowsByServerId: SessionListBotRowsByServerId, nowMs: number): BotsSummary => {
    const bots = read(rowsByServerId, nowMs);
    if (bots === previous) return summary;
    previous = bots;
    const needsYou = bots.filter(bot => bot.activity === 'needsYou').length;
    const faces = bots.slice(0, SUMMARY_FACE_COUNT).map(({ key, face, activity }, index) => {
      const prior = summary.faces[index];
      return prior?.key === key && prior.face === face && prior.activity === activity ? prior : { key, face, activity };
    });
    if (needsYou === summary.needsYou && faces.length === summary.faces.length
      && faces.every((face, index) => face === summary.faces[index])) return summary;
    summary = { needsYou, faces };
    return summary;
  };
}

const EMPTY_BOT_ROWS: SessionListBotRowsByServerId = Object.freeze({});
const EMPTY_BOT_ROWS_SCOPE = Object.freeze({ sessionListBotRowsByServerId: Object.freeze([]) });

/** Raw pushes reconcile the existing clock's deadline without publishing semantic changes. */
function useBotsSelection<T>(
  serverIds: readonly string[],
  read: (rows: SessionListBotRowsByServerId, nowMs: number) => T,
  enabled = true,
  selectionDeadline?: (nowMs: number) => number | null,
  isSessionVisible: SessionRecordingVisibility = ALL_SESSIONS_RECORDING_VISIBLE,
): T {
  const sourceNowMs = React.useRef<number | null>(null);
  const serverIdsKey = serverIds.join('\u0000');
  const botRowsScope = React.useMemo(
    () => (enabled && serverIds.length > 0 ? { sessionListBotRowsByServerId: serverIds } : EMPTY_BOT_ROWS_SCOPE),
    [enabled, serverIdsKey],
  );
  const nextRefresh = React.useCallback((nowMs: number) => {
    // The clock supplies this instant on source reconciliation too, even when a heartbeat
    // only moves a deadline and does not notify the renderer. New rows use that fresh instant.
    sourceNowMs.current = nowMs;
    if (!enabled) return null;
    if (selectionDeadline) return selectionDeadline(nowMs);
    const rows = storage.getState().sessionListBotRowsByServerId;
    let next: number | null = null;
    for (const serverId of serverIds) for (const session of Object.values(rows[serverId] ?? {})) {
      if (!isSessionVisible({ serverId, sessionId: session.id })) continue;
      const at = readSessionStatusNextRefreshAtMs(session, nowMs);
      if (at !== null && (next === null || at < next)) next = at;
    }
    return next;
  }, [enabled, selectionDeadline, serverIds, isSessionVisible]);
  const subscribeDeadlineChanges = React.useCallback((listener: () => void) => {
    if (!enabled || serverIds.length === 0) return () => {};
    return storage.subscribe((state, previous) => {
      if (serverIds.some(id => state.sessionListBotRowsByServerId[id] !== previous.sessionListBotRowsByServerId[id])) listener();
    }, botRowsScope);
  }, [botRowsScope, enabled, serverIds]);
  const nowMs = useSessionListRuntimeDeadlineNowMs(nextRefresh, enabled, undefined, subscribeDeadlineChanges);
  return useStorage(
    state => enabled ? read(state.sessionListBotRowsByServerId, Math.max(nowMs, sourceNowMs.current ?? nowMs)) : read(EMPTY_BOT_ROWS, nowMs),
    botRowsScope,
  );
}

/** N3/N4 consume the full projection; closed entries alone take three faces. */
export function useOrderedBots(enabled = true, writableOnly = false): readonly OrderedBot[] {
  const serverIds = useBotsHomeServerIds();
  const isSessionVisible = useSessionRecordingVisibility(enabled);
  const read = React.useMemo(() => enabled ? createBotsPresentationReader(serverIds, isSessionVisible, writableOnly) : () => EMPTY_ORDER,
    [enabled, serverIds, isSessionVisible, writableOnly]);
  return useBotsSelection(serverIds, read, enabled, undefined, isSessionVisible);
}

/** A pin reads only its marker. Its position remains with the person's rail order. */
export function useBotActivity(address: SessionAddress) {
  const serverIds = React.useMemo(() => [address.serverId], [address.serverId]);
  const read = React.useCallback((rows: SessionListBotRowsByServerId, nowMs: number) => {
    const session = rows[address.serverId]?.[address.sessionId];
    return session ? readBotActivity(session, nowMs) : 'quiet';
  }, [address.serverId, address.sessionId]);
  const nextRefresh = React.useCallback((nowMs: number) => {
    const session = storage.getState().sessionListBotRowsByServerId[address.serverId]?.[address.sessionId];
    return session ? readSessionStatusNextRefreshAtMs(session, nowMs) : null;
  }, [address.serverId, address.sessionId]);
  return useBotsSelection(serverIds, read, true, nextRefresh);
}

/** The loaded-Bots summary, subscribed narrowly: unrelated store changes keep the same object. */
export function useBotsSummary(enabled = true): BotsSummary {
  const serverIds = useBotsHomeServerIds();
  const isSessionVisible = useSessionRecordingVisibility(enabled);
  const read = React.useMemo(() => enabled ? createBotsSummaryReader(serverIds, isSessionVisible) : () => EMPTY_SUMMARY,
    [enabled, serverIds, isSessionVisible]);
  return useBotsSelection(serverIds, read, enabled, undefined, isSessionVisible);
}

/**
 * The Bots' names in roster order, subscribed to the Homes represented in the row.
 */
export function useOrderedBotNames(bots: readonly OrderedBot[]): readonly string[] {
  const serverIdsKey = [...new Set(bots.map(bot => bot.serverId))].join('\u0000');
  const scope = React.useMemo(
    () => (serverIdsKey ? { sessionListBotRowsByServerId: serverIdsKey.split('\u0000') } : EMPTY_BOT_ROWS_SCOPE),
    [serverIdsKey],
  );
  return useStorage((state) => bots.map((bot) => {
    const session = state.sessionListBotRowsByServerId[bot.serverId]?.[bot.sessionId];
    return session ? getSessionName(session, bot.serverId, { snapshotOnly: true }) : '';
  }), scope, shallow);
}

/** What a Bot's face says to a screen reader: its name, and that it needs you or is working. */
/**
 * A Home moon's visible name (lab r6-shell-O): a working or waiting Bot says its state in words beside its name, so
 * needs-you is never told by colour alone; a quiet Bot stays unnamed on the orbit.
 */
export function orderedBotMoonLabel(bot: Pick<OrderedBot, 'activity'>, name: string): string | null {
  return bot.activity === 'needsYou'
    ? t('bots.roster.moonNeedsYou', { name })
    : bot.activity === 'working'
      ? t('bots.roster.moonWorking', { name })
      : null;
}

export function orderedBotAccessibilityLabel(bot: OrderedBot, name: string): string {
  return bot.activity === 'needsYou'
    ? t('bots.roster.rowNeedsYou', { name })
    : bot.activity === 'working'
      ? t('bots.roster.rowWorking', { name })
      : name;
}
