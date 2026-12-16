import { areServerProfileIdentifiersEquivalent, listServerProfiles } from '@/sync/domains/server/serverProfiles';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
const EMPTY_SCOPED_KEYS: readonly string[] = Object.freeze([]);
import { projectSessionRowDetailFields, useSessionRowDisplay } from '@/components/ui/lists/collection/useCollectionDisplayOptions';
import { usePublishPageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useShallow } from 'zustand/react/shallow';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import { readSessionLiveManagedSessionCountV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';

import {
  RailPopoverRoster,
  RailPopoverRosterList,
} from '@/components/navigation/shell/sidebarFooter/RailPopoverRoster';
import {
  buildSessionListFilterQueryHomes,
  resolveSessionListFilterOrdinaryPageAdapter,
  resolveSessionListViewContextDefaults,
} from '@/components/sessions/shell/search/sessionListViewFilters';
import { SessionItem } from '@/components/sessions/shell/SessionItem';
import { PagedSessionSelectionList } from '@/components/sessions/selection/PagedSessionSelectionList';
import { createOpenSessionPageReader } from '@/components/sessions/selection/readSessionSelectionPage';
import { filterCollapsedSessionListItems } from '@/components/sessions/shell/filterCollapsedSessionListItems';
import { readSessionRelationRecord, selectSessionReportIds } from '@/components/sessions/work/reportSubtree';
import { resolveSessionListHomeKey } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { EMPTY_SESSION_RELATION_FACTS } from '@/sync/store/domains/sessionRelations';
import { nestSessionListReports } from '@/sync/domains/session/listing/nestSessionListReports';
import {
  buildSessionListRowViewModel,
  selectSessionListRowContextInput,
  type SessionListRowContextInput,
  type SessionListRowViewModel,
} from '@/components/sessions/shell/sessionListRowViewModels';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { Icon } from '@/components/ui/icons/Icon';
import { MENU_ROW_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import type { PetAccountReferenceV1 } from '@happier-dev/protocol/pets/selection';
import { Typography } from '@/constants/Typography';
import {
  useSessionListRelativeNowMs,
  useSessionListRuntimeNowMs,
} from '@/hooks/session/sessionListRuntimeClock';
import { useSessionListSelectionState } from '@/hooks/session/useSessionListSelectionState';
import { useSessionAttentionStandingInputs, type SessionAttentionStandingInputs } from '@/hooks/session/useSessionAttentionStandingInputs';
import { useVisibleSessionListPaneState } from '@/hooks/session/useVisibleSessionListPaneState';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getServerProfileById, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { useSessionListQueryHomeSupportByServerId, useSessionListQuerySourceState } from '@/sync/domains/session/listing/useSessionListQuerySourceState';
import { buildSessionListIndexNodeId, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { buildSessionOrganizationListViewStateForServers, projectAvailableSessionTagLabels } from '@/sync/domains/session/organization/viewState';
import { useStorage, useSessionListRowRenderablesForItems, useSessionOrganizationProjections } from '@/sync/domains/state/storage';
import { collapsedGroupsState, useCollapsedGroupKeys } from '@/sync/domains/state/disclosureUiState';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { readSessionPresentationRecord, readSessionPresentationServerId, readSessionPresentationInputDisplay,
  readSessionPresentationInputRelations, type SessionRelationRecord } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useOpenStoreBots } from '@/components/store/catalog/useOpenStoreBots';

import { AskHappierMark, AskHappierOfferCard } from './AskHappierOfferCard';
import {
  useAskHappierOfferChoices,
  useAskHappierOfferVisible,
  useAskHappierOpener,
} from './useAskHappierOffer';
import { readBotActivity, type BotActivity } from './botActivity';
import { useOrderedBots } from './botsSummary';
import { BOTS_GLYPH } from './botsGlyph';
import { BotRosterReadiness } from './BotRosterReadiness';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ActionListSection } from '@/components/ui/lists/ActionListSection';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { openNewBotDraft } from './newBotDraft';
import { openNewBotChooser } from './newBot/openNewBotChooser';
import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { requestBotFaceWear } from './botFaceWearIntent';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useSetting } from '@/sync/store/settingsReadHooks';

type SessionIndexItem = Extract<SessionListIndexItem, { type: 'session' }>;
type BotRosterRow = SessionListRowViewModel & Readonly<{ botActivity: BotActivity }>;

const NO_REACHABLE_DISPLAY = new Map();
const NO_PINNED_KEYS: ReadonlySet<string> = new Set();
const NO_TAGS: Record<string, string[]> = {};
/** The plus beside the invite's New bot, on the small button's text. */
const EMPTY_ACTION_GLYPH_SIZE_PX = 14;

/**
 * The exact Homes the ordinary Sessions list shows, each asked for its Bots with the ordinary query
 * owner (the view state adds the Bot facet, inactive rows and row-only membership). Homes that cannot
 * answer a structural query leave the roster on the ordinary loaded rows.
 */
function useBotsRosterQueryHomes() {
  const selection = useSessionListSelectionState();
  const mountedHomeServerIds = React.useMemo(() => {
    const values = selection.allowedServerIds?.length
      ? selection.allowedServerIds
      : selection.activeServerId
        ? [selection.activeServerId]
        : [];
    return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
  }, [selection.activeServerId, selection.allowedServerIds]);
  return React.useMemo(() => buildBotsRosterQueryHomes(mountedHomeServerIds), [mountedHomeServerIds]);
}

function buildBotsRosterQueryHomes(mountedHomeServerIds: readonly string[]) {
  const { defaults } = resolveSessionListViewContextDefaults(
    { kind: 'global' },
    mountedHomeServerIds,
    'all',
  );
  const filters = { ...defaults, bot: 'bot' as const };
  return buildSessionListFilterQueryHomes(filters, {
    storage: 'active',
    includeInactive: true,
    mountedHomeServerIds,
  }).map(home => ({
    ...home,
    // Cold encrypted Bot identity is required before this roster can select the row.
    hydration: 'required' as const,
    ordinaryAdapter: resolveSessionListFilterOrdinaryPageAdapter(filters, home.query),
  }));
}

function readRosterCounts(
  rows: readonly BotRosterRow[],
): Readonly<{ needsYou: number; working: number }> {
  let needsYou = 0;
  let working = 0;
  for (const row of rows) {
    const activity = row.botActivity;
    if (activity === 'needsYou') needsYou += 1;
    else if (activity === 'working') working += 1;
  }
  return { needsYou, working };
}

const NO_PROJECTS = new Map<never, never>();

function useRosterRows(
  items: readonly SessionIndexItem[],
  rowContext: SessionListRowContextInput,
  attention: SessionAttentionStandingInputs,
  sessionTags: Record<string, string[]>,
) {
  const renderables = useSessionListRowRenderablesForItems(items);
  const relativeNowMs = useSessionListRelativeNowMs(true);
  const runtimeNowMs = useSessionListRuntimeNowMs(true);
  const rows = React.useMemo(() => items.map((item) => buildSessionListRowViewModel({
    item,
    unscopedSelectionIsUnique: false, reachableSessionDisplayById: NO_REACHABLE_DISPLAY,
    rowRenderableByKey: renderables, relativeNowMs, runtimeNowMs,
    identityDisplay: rowContext.identityDisplay,
    rowContext: selectSessionListRowContextInput(item, rowContext),
    attentionStandingPolicy: attention.policy,
    attentionStandingEnabled: attention.actionEnabled,
    pinnedSessionKeys: NO_PINNED_KEYS, sessionTags, selectedSessionId: null,
    showServerBadge: false, showPinnedServerBadge: false,
  })), [attention, items, relativeNowMs, renderables, rowContext, runtimeNowMs, sessionTags]);
  return { rows, runtimeNowMs };
}

/** Only an expanded lead mounts its exact-Home subtree query. Shared rows and manager own membership. */
function BotRosterReports(props: Readonly<{
  lead: SessionListRenderableSession;
  item: SessionIndexItem;
}>) {
  const serverId = props.item.serverId ?? '';
  const homeIds = React.useMemo(() => [serverId], [serverId]);
  const support = useSessionListQueryHomeSupportByServerId(homeIds, true);
  const homes = React.useMemo(() => [{ serverId, queryMembership: 'rowOnly' as const, query: {
    v: 1 as const, storage: 'active' as const, includeInactive: true,
    scope: 'all_accessible' as const, attention: 'any' as const, audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
    underSessionId: props.lead.id,
  } }], [props.lead.id, serverId]);
  const query = useSessionListQuerySourceState({ enabled: support[serverId] === true, homes });
  const state = query.statesByServerId[serverId];
  const cursor = state?.phase === 'ready' && (state.hasNext || state.attentionHasNext)
    ? `${state.nextCursor}:${state.attentionNextCursor}` : '';
  React.useEffect(() => {
    if (cursor) fireAndForget(query.loadNext(), { tag: 'BotsRoster.managedSessions.loadNext' });
  }, [cursor, query]);
  return <>
    {support[serverId] === true && !query.coverageComplete ? <SurfaceFreshnessLine
      testID={`bots-roster.managedSessions:${props.lead.id}.partial`}
      reason={t('bots.partial')}
      action={{ label: t('common.retry'), onPress: () => fireAndForget(query.retry(), { tag: 'BotsRoster.managedSessions.retry' }) }}
    /> : null}
  </>;
}

export { BOTS_ROSTER_WIDTH_PX } from './botsPopoverGeometry';

type BotSessionChoice = Readonly<{ serverId: string; onSelect: (address: SessionAddress) => void }>;
type BotsPopoverContentProps = Readonly<{
  close: () => void;
  maxHeight: number;
  presentation?: 'popover' | 'sheet';
}> & (
  | Readonly<{ chooseSession: BotSessionChoice; wearPet?: never }>
  | Readonly<{
    chooseSession?: never;
    /** A chosen Bot opens its own face chooser wearing this pet. */
    wearPet?: Readonly<{ pet: PetAccountReferenceV1; name: string }>;
  }>
);

function BotSessionPicker({ close, maxHeight, chooseSession }: Pick<BotsPopoverContentProps, 'close' | 'maxHeight'> &
  Readonly<{ chooseSession: BotSessionChoice }>) {
  const { serverId, onSelect } = chooseSession;
  const serverIds = React.useMemo(() => [serverId], [serverId]);
  const queries = React.useMemo(() => new Map(buildBotsRosterQueryHomes(serverIds).map(home => [home.serverId, home.query])),
    [serverIds]);
  const supported = useSessionListQueryHomeSupportByServerId(serverIds, true, queries)[serverId] === true;
  const query = supported ? queries.get(serverId) ?? null : null;
  const readPage = React.useMemo(() => createOpenSessionPageReader(serverId, { query }), [serverId, query]);
  return <PagedSessionSelectionList readPage={readPage} title={t('sideChat.openBot')}
    testID="side-chat-bot-picker" searchPlaceholder={t('sideChat.searchBots')} emptyStateLabel={t('sideChat.noBots')}
    rowPresentation="inline" liveRowDetails layout="popover" maxHeight={maxHeight} onSelectSession={onSelect} onRequestClose={close} />;
}

export function BotsPopoverContent(props: BotsPopoverContentProps) {
  return props.chooseSession
    ? <BotSessionPicker close={props.close} maxHeight={props.maxHeight} chooseSession={props.chooseSession} />
    : <BotsRosterContent {...props} />;
}

/**
 * The Bots roster (lab `b-rail A/M/S/G`): every Bot of the Homes the app shows, as the ordinary
 * Session rows (seeded avatar, the awareness line, Talk and the shared More on hover), then New bot
 * and Ask Happier. Mounted only while the popover or sheet is open; it never wakes a machine and
 * never subscribes to transcripts.
 */
function BotsRosterContent(props: Extract<BotsPopoverContentProps, { chooseSession?: never }>) {
  const { theme } = useUnistyles();
  const { lanes, mark, words } = useSessionRowDisplay();
  const styles = stylesheet;
  const setCollapsed = React.useCallback((nodeId: string, value: boolean) => {
    collapsedGroupsState.set(nodeId, value);
  }, []);
  const queryHomes = useBotsRosterQueryHomes();
  const serverIds = React.useMemo(() => queryHomes.map(({ serverId }) => serverId), [queryHomes]);
  const projections = useSessionOrganizationProjections(serverIds);
  const organization = React.useMemo(() => buildSessionOrganizationListViewStateForServers({
    serverIds, projectionsByServerId: projections,
  }), [projections, serverIds]);
  const attention = useSessionAttentionStandingInputs(organization.attentionStandingOverridesBySessionKey);
  const tagsEnabled = useSetting('sessionTagsEnabled');
  const showTagSlot = tagsEnabled && !lanes.hidden.includes('tags');
  const sessionTags = React.useMemo(() => showTagSlot ? projectAvailableSessionTagLabels(organization.sessionTagsV1) : NO_TAGS,
    [organization.sessionTagsV1, showTagSlot]);
  const rowContext = React.useMemo<SessionListRowContextInput>(() => ({
    enabled: true, identityDisplay: mark, statusWords: words, details: projectSessionRowDetailFields(lanes),
    projectDisplayByKey: NO_PROJECTS, groupProjectByGroupKey: NO_PROJECTS,
  }), [lanes, mark, words]);
  const pane = useVisibleSessionListPaneState('all', {
    botsRoster: true,
    queryHomes,
    sessionListSurfaceDataActive: true,
  });
  // Queries discover/open rows and report freshness. The same loaded-Bot owner
  // used by Home decides membership; personal list filters cannot remove a Bot here.
  const orderedBots = useOrderedBots();
  const botItems = React.useMemo(() => orderedBots.map((bot): SessionIndexItem => ({
    type: 'session', serverId: bot.serverId, sessionId: bot.sessionId,
  })), [orderedBots]);
  const { rows: loadedBotRows } = useRosterRows(botItems, rowContext, attention, sessionTags);
  const botRows = React.useMemo(() => loadedBotRows.map((row, index): BotRosterRow => ({
    ...row, botActivity: orderedBots[index]!.activity,
  })), [loadedBotRows, orderedBots]);
  const botDisclosureKeys = React.useMemo(() => botItems.map(buildSessionListIndexNodeId), [botItems]);
  const rootCollapsed = useCollapsedGroupKeys(botDisclosureKeys);
  // Activity and titles may reorder/repaint Bots without changing expanded topology demand.
  // Select only primitive addresses, in identity order, before reading relationship facts.
  const expandedAddresses = useShallow((items: readonly SessionIndexItem[]) => items
    .filter(item => rootCollapsed[buildSessionListIndexNodeId(item)] === false)
    .map(item => ({ item, key: buildSessionListIndexNodeId(item) }))
    .sort((a, b) => a.key.localeCompare(b.key))
    .flatMap(({ item }) => [item.serverId ?? '', item.sessionId]))(botItems);
  const expandedBots = React.useMemo(() => {
    const items: SessionIndexItem[] = [];
    for (let index = 0; index < expandedAddresses.length; index += 2) {
      items.push({ type: 'session', serverId: expandedAddresses[index] || undefined, sessionId: expandedAddresses[index + 1]! });
    }
    return items;
  }, [expandedAddresses]);
  const relationScope = React.useMemo(() => {
    if (expandedBots.length === 0) return { sessionRelationsByServerId: EMPTY_SCOPED_KEYS };
    const keys = new Set<string>();
    const profiles = listServerProfiles();
    for (const item of expandedBots) {
      const raw = item.serverId;
      if (!raw) continue;
      keys.add(raw);
      const canonical = resolveServerProfileScopeIdForIdentifier(raw);
      if (canonical) keys.add(canonical);
      for (const profile of profiles) {
        if (areServerProfileIdentifiersEquivalent(profile.id, raw)) {
          keys.add(profile.id);
          if (profile.serverIdentityId) keys.add(profile.serverIdentityId);
          for (const legacyId of profile.legacyServerIds ?? []) {
            if (legacyId) keys.add(legacyId);
          }
        }
      }
    }
    return { sessionRelationsByServerId: [...keys] };
  }, [expandedBots]);
  const relationInputs = useStorage(useShallow(state => expandedBots.map(item => {
    const key = resolveSessionListHomeKey(state.sessionRelationsByServerId, item.serverId);
    return key ? state.sessionRelationsByServerId[key] ?? EMPTY_SESSION_RELATION_FACTS : EMPTY_SESSION_RELATION_FACTS;
  })), relationScope);
  const descendantItems = React.useMemo(() => expandedBots.flatMap((item, index) =>
    selectSessionReportIds(relationInputs[index]!, item.sessionId).map(sessionId => ({
      type: 'session' as const, serverId: item.serverId, sessionId,
    }))), [expandedBots, relationInputs]);
  // Exact current rows and hydrated bases remain separate from the topology memo.
  const descendantScope = React.useMemo(() => {
    if (descendantItems.length === 0) return { sessions: EMPTY_SCOPED_KEYS, sessionListRowsByServerId: EMPTY_SCOPED_KEYS };
    const sessionIds = new Set<string>();
    const homeKeys = new Set<string>();
    const profiles = listServerProfiles();
    for (const item of descendantItems) {
      sessionIds.add(normalizeSessionId(item.sessionId));
      const raw = item.serverId;
      if (!raw) continue;
      homeKeys.add(raw);
      const canonical = resolveServerProfileScopeIdForIdentifier(raw);
      if (canonical) homeKeys.add(canonical);
      for (const profile of profiles) {
        if (areServerProfileIdentifiersEquivalent(profile.id, raw)) {
          homeKeys.add(profile.id);
          if (profile.serverIdentityId) homeKeys.add(profile.serverIdentityId);
          for (const legacyId of profile.legacyServerIds ?? []) {
            if (legacyId) homeKeys.add(legacyId);
          }
        }
      }
    }
    return { sessions: [...sessionIds], sessionListRowsByServerId: [...homeKeys] };
  }, [descendantItems]);
  const descendantInputs = useStorage(useShallow(state => descendantItems.flatMap(item => {
    const input = readSessionRelationRecord(state.sessions, item.sessionId, item.serverId ?? null, state.sessionListRowsByServerId);
    return input ? [readSessionPresentationRecord(input), 'record' in input ? input.baseSession : undefined] : [undefined, undefined];
  })), descendantScope);
  const descendants = React.useMemo(() => {
    const records: Record<string, SessionRelationRecord> = {};
    descendantItems.forEach((item, index) => {
      const record = descendantInputs[index * 2];
      if (!record) return;
      const base = descendantInputs[index * 2 + 1];
      records[buildSessionListIndexNodeId(item)] = { record,
        serverId: item.serverId ? resolveServerProfileScopeIdForIdentifier(item.serverId) : undefined,
        baseSession: base && 'agentState' in base ? base : undefined };
    });
    return records;
  }, [descendantInputs, descendantItems]);
  const descendantDisclosureKeys = React.useMemo(() => Object.keys(descendants), [descendants]);
  const descendantCollapsed = useCollapsedGroupKeys(descendantDisclosureKeys);
  const collapsed = React.useMemo(() => ({ ...rootCollapsed, ...descendantCollapsed }), [rootCollapsed, descendantCollapsed]);
  const items = React.useMemo(() => {
    const byHome = new Map<string, Map<string, SessionIndexItem>>();
    const records = new Map<string, NonNullable<ReturnType<Parameters<typeof nestSessionListReports>[1]>>>();
    const add = (item: SessionIndexItem, session: ReturnType<Parameters<typeof nestSessionListReports>[1]>) => {
      const home = item.serverId ?? '';
      const group = byHome.get(home) ?? new Map<string, SessionIndexItem>();
      const key = buildSessionListIndexNodeId(item);
      group.set(key, { ...item, groupKey: JSON.stringify(['bots-roster', home]) });
      byHome.set(home, group);
      if (session) records.set(key, session);
    };
    botItems.forEach((item, index) => add(item, botRows[index]!.session));
    for (const [key, session] of Object.entries(descendants)) {
      if (records.has(key)) continue;
      const record = readSessionPresentationRecord(session);
      const display = readSessionPresentationInputDisplay(session);
      add({ type: 'session', sessionId: record.id, serverId: readSessionPresentationServerId(session) },
        { ...readSessionPresentationInputRelations(session), metadata: display.metadata });
    }
    const source = [...byHome.values()].flatMap(group => [...group.values()]);
    return filterCollapsedSessionListItems(nestSessionListReports(source, (serverId, sessionId) => records.get(
      buildSessionListIndexNodeId({ type: 'session', serverId: serverId ?? undefined, sessionId }),
    ) ?? null), collapsed).filter((item): item is SessionIndexItem => item.type === 'session');
  }, [botItems, botRows, collapsed, descendants]);
  const presentedRows = useRosterRows(items, rowContext, attention, sessionTags);
  const rows = React.useMemo(() => presentedRows.rows.map((row): BotRosterRow => ({ ...row,
    botActivity: row.session ? readBotActivity(row.session, presentedRows.runtimeNowMs, row.sessionStatus ?? undefined) : 'quiet',
  })), [presentedRows.rows, presentedRows.runtimeNowMs]);
  const counts = React.useMemo(() => readRosterCounts(botRows), [botRows]);
  // A quiet top-level Bot can have its readiness checked (lab K3-R). Nothing is read until the person
  // asks once for the whole roster, so opening it never wakes a machine.
  const [readinessDemanded, setReadinessDemanded] = React.useState(false);
  const checkableServerIds = React.useMemo(() => [...new Set(items.flatMap((item, index) =>
    !item.reportsDepth && rows[index]?.botActivity === 'quiet' && item.serverId ? [item.serverId] : []))], [items, rows]);
  const readinessBindings = useServerCredentialAccountScopeBindings(checkableServerIds);

  // Page to the end of every Home's Bot candidates and attention frontier, one page at a time.
  const query = pane.query;
  const pagingSignature = query?.active
    ? Object.entries(query.statesByServerId)
        .map(([serverId, state]) =>
          state &&
          state.phase === 'ready' &&
          (state.hasNext || state.attentionHasNext)
            ? `${serverId}:${state.nextCursor}:${state.attentionNextCursor}`
            : '',
        )
        .join('|')
    : '';
  React.useEffect(() => {
    if (!query?.active || !pagingSignature.replace(/\|/g, '')) return;
    fireAndForget(query.loadNext(), { tag: 'BotsRoster.loadNext' });
  }, [pagingSignature, query]);

  const presentation = pane.queryPresentation;
  const offlineHome =
    presentation?.kind === 'partial'
      ? (presentation.unavailableHomes.find((home) => home.reason === 'offline')
          ?.serverId ?? null)
      : null;
  useServerProfilesGeneration();
  const offlineHomeLabel = useHomeDisplayLabel(offlineHome ? getServerProfileById(offlineHome) : null);
  // Still paging (a Home loading or a cursor left): the roster is not settled yet.
  const paging = query?.active === true && Object.values(query.statesByServerId).some((state) => state !== undefined
    && (state.phase === 'idle' || state.phase === 'loading'
      || (state.phase === 'ready' && (state.hasNext || state.attentionHasNext))));
  // Settled but not whole (locked or withheld candidates): say so, never call it a complete empty roster.
  const incomplete = !paging && presentation?.kind === 'ready' && !presentation.complete;
  const failed =
    presentation?.kind === 'error' ||
    (presentation?.kind === 'partial' && !offlineHome);
  // A roster still arriving says so beneath the Bots it already has: on a cold load they come in over
  // several pages, and without the line the partial roster reads as the whole one.
  const loading = pane.showLoading || presentation?.kind === 'initial_loading' || paging;
  const empty = rows.length === 0 && !loading && !offlineHome && presentation?.kind !== 'error';

  const offerVisible = useAskHappierOfferVisible();
  const offer = useAskHappierOfferChoices();
  const openAskHappier = useAskHappierOpener();
  const { execute: executeAuthoring } = useMountedActionExecution(useAccountSettingsScope());
  const { close } = props;
  const openStoreBots = useOpenStoreBots(close);
  const fromTemplate = React.useCallback(() => {
    fireAndForget(openStoreBots(), { tag: 'BotsRoster.fromTemplate' });
  }, [openStoreBots]);
  const wearPet = props.wearPet?.pet;
  const Bridge = useCurrentUiContextCommandBridge();
  const newBot = React.useCallback(() => {
    // New bot is one card for every way in (lab session-orchestration N1). A pet chosen to wear already decided
    // what the Bot is, so it goes straight to the Bot draft that wears it.
    if (!wearPet) {
      close();
      openNewBotChooser(Bridge);
      return;
    }
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (lifetime)
      fireAndForget(openNewBotDraft(lifetime, executeAuthoring, { pet: wearPet })
        .then(result => { if (result.kind === 'opened') close(); }), { tag: 'BotsRoster.newBot' });
  }, [Bridge, close, executeAuthoring, wearPet]);
  usePublishPageCreateAction({ label: t('bots.new'), testID: 'bots-roster.new-bot', onPress: newBot });
  const askHappier = React.useCallback(() => {
    fireAndForget(openAskHappier().then(result => { if (result.kind === 'opened' || result.kind === 'authenticationRequired') close(); }), { tag: 'BotsRoster.askHappier' });
  }, [close, openAskHappier]);
  const startOffer = React.useCallback(() => {
    fireAndForget(openAskHappier().then(result => { if (result.kind === 'opened' || result.kind === 'authenticationRequired') close(); }), { tag: 'BotsRoster.startOffer' });
  }, [close, openAskHappier]);
  const retry = React.useCallback(() => {
    if (query) fireAndForget(query.retry(), { tag: 'BotsRoster.retry' });
  }, [query]);

  const freshnessLine = failed || incomplete ? (
    <View style={styles.line}>
      <SurfaceFreshnessLine
        testID={failed ? 'bots-roster.partial' : 'bots-roster.unreadable'}
        tone={failed ? 'warning' : 'neutral'}
        reason={t(failed ? 'bots.partial' : 'bots.unreadable')}
        action={failed ? { label: t('common.retry'), onPress: retry } : undefined}
      />
    </View>
  ) : null;

  // Readiness is offered once for the whole roster, so only once the roster is whole. It is a line about
  // the roster, so it sits in the header under the title: the list keeps its own bottom edge and fade,
  // and nothing is laid over its last row.
  const readinessLine = !loading && !readinessDemanded && readinessBindings.size > 0 ? (
    <View style={styles.readinessLine} testID="bots-roster.readiness">
      <Text variant="meta" style={styles.readinessText}>{t('session.collaboration.readiness.rosterNotChecked')}</Text>
      <TextLinkButton
        testID="bots-roster.readiness-check"
        size="meta"
        label={t('session.collaboration.readiness.check')}
        // The line's own padding is its free space: above it the title, below it the roster.
        verticalReach={theme.space.s4}
        onPress={() => setReadinessDemanded(true)}
      />
    </View>
  ) : null;

  const iconColor = theme.colors.text.secondary;
  const footerActions = [
    {
      id: 'new-bot',
      testID: 'bots-roster.new-bot',
      label: t('bots.new'),
      icon: (
        <Icon
          name="plus"
          size={MENU_ROW_METRICS.iconGlyphSizePx}
          color={iconColor}
        />
      ),
      right: (
        <Text style={styles.hint} numberOfLines={1}>
          {t('bots.roster.newHint')}
        </Text>
      ),
      onPress: newBot,
    },
    {
      id: 'from-template',
      testID: 'bots-roster.from-template',
      label: t('botTemplates.fromTemplate'),
      icon: <Icon name={BOTS_GLYPH} size={MENU_ROW_METRICS.iconGlyphSizePx} color={iconColor} />,
      onPress: fromTemplate,
    },
    {
      id: 'ask-happier',
      testID: 'bots-roster.ask-happier',
      label: t('bots.guide.offer'),
      subtitle: t('bots.guide.menuSubtitle'),
      icon: <AskHappierMark size={MENU_ROW_METRICS.iconGlyphSizePx + 2} />,
      onPress: askHappier,
    },
  ];

  if (empty && props.wearPet) {
    // The roster's own empty row, then New bot wearing the pet (R12 `r12-face-E`).
    return (
      <View testID="bots-roster" style={styles.emptyRoot}>
        <RailPopoverRoster
          testID="bots-roster.wear"
          maxHeight={props.maxHeight}
          title={t('bots.face.wearTitle', { name: props.wearPet.name })}
          actions={[{
            id: 'new-bot',
            testID: 'bots-roster.wear.new-bot',
            label: t('bots.new'),
            subtitle: t('bots.face.wearNewBot', { name: props.wearPet.name }),
            icon: <Icon name="plus" size={MENU_ROW_METRICS.iconGlyphSizePx} color={iconColor} />,
            onPress: newBot,
          }]}
        >
          <View style={styles.wearEmpty} testID="bots-roster.empty">
            <Text variant="label" emphasis="semiBold">{t('bots.empty.title')}</Text>
            <Text variant="meta" style={styles.wearNote}>{t('bots.empty.body')}</Text>
          </View>
        </RailPopoverRoster>
        {freshnessLine}
      </View>
    );
  }

  if (empty) {
    return (
      <View testID="bots-roster" style={styles.emptyRoot}>
        <EmptyState
          layout="centered"
          size="details"
          iconName={BOTS_GLYPH}
          title={t('bots.empty.title')}
          subtitle={t('bots.empty.body')}
          testID="bots-roster.empty"
          // One primary per view: with the offer showing, its Start is the primary.
          action={
            <RoundButton
              testID="bots-roster.empty.new-bot" shortcutCommandId="session.new"
              size="small"
              display={offerVisible ? 'secondary' : 'default'}
              title={t('bots.new')}
              leading={
                <Icon
                  name="plus"
                  size={EMPTY_ACTION_GLYPH_SIZE_PX}
                  color={
                    offerVisible
                      ? theme.colors.text.secondary
                      : theme.colors.button.primary.tint
                  }
                />
              }
              onPress={newBot}
            />
          }
        />
        {/* The same From a template… row as the filled roster's footer: one menu row, one way to the Store. */}
        <View style={[styles.divider, styles.emptyDivider]} />
        <ActionListSection style={styles.emptyActions} actions={footerActions.filter(action => action.id === 'from-template')} />
        {freshnessLine}
        {offerVisible ? (
          <>
            <View style={styles.divider} />
            <AskHappierOfferCard
              compact={props.presentation === 'sheet'}
              testID="bots-roster.offer"
              onStart={startOffer}
              onNotNow={offer.notNow}
              onDontShowAgain={offer.dontShowAgain}
            />
          </>
        ) : null}
      </View>
    );
  }

  const summary = [
    counts.needsYou > 0
      ? t('bots.roster.needsYou', { count: counts.needsYou })
      : null,
    counts.working > 0
      ? t('bots.roster.working', { count: counts.working })
      : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const wearing = props.wearPet;
  return (
    <RailPopoverRoster
      testID="bots-roster"
      maxHeight={props.maxHeight}
      title={wearing ? t('bots.face.wearTitle', { name: wearing.name }) : t('bots.title')}
      actions={wearing ? NO_ACTIONS : footerActions}
      subheader={wearing ? <Text variant="meta" style={styles.wearNote}>{t('bots.face.wearBody')}</Text> : readinessLine}
      summary={wearing ? undefined :
        <View style={styles.summary}>
          {counts.needsYou > 0 ? (
            <StatusDot color={theme.colors.state.warning.foreground} />
          ) : null}
          {summary ? (
            <Text style={styles.summaryText} numberOfLines={1}>
              {summary}
            </Text>
          ) : null}
        </View>
      }
    >
      {offlineHome ? (
        <View style={styles.line}>
          <SurfaceFreshnessLine
            testID="bots-roster.offline"
            // With nothing retained there is no "last known" roster to promise.
            reason={
              rows.length > 0
                ? t('bots.offline', { home: offlineHomeLabel })
                : t('bots.offlineEmpty', { home: offlineHomeLabel })
            }
            action={
              rows.length > 0
                ? undefined
                : { label: t('common.retry'), onPress: retry }
            }
          />
        </View>
      ) : null}
      <RailPopoverRosterList testID="bots-roster.list">
        {rows.map((row, index) => {
          const readinessBinding = !items[index]!.reportsDepth
            && row.botActivity === 'quiet'
            ? readinessBindings.get(items[index]!.serverId ?? '') ?? null : null;
          const readinessLifetime = readinessDemanded ? readinessBinding : null;
          if (wearing) {
            // Choosing a Bot: its row opens it, where its own face chooser takes the pet. Reports are not Bots.
            const session = row.session;
            return session && !items[index]!.reportsDepth ? (
              <SessionItem
                key={row.sessionKey ?? items[index]!.sessionId}
                rowViewModel={row}
                session={session}
                serverId={items[index]!.serverId ?? undefined}
                rowLayout={lanes} sidebarRow={false} statusWords={words}
                tagsEnabled={tagsEnabled}
                embedded
                actionMenuSurface="botsRoster"
                botActivity={row.botActivity}
                onOpened={() => { requestBotFaceWear(session.id, wearing.pet); close(); }}
              />
            ) : null;
          }
          return row.session ? (
            <React.Fragment key={row.sessionKey ?? items[index]!.sessionId}>
            <SessionItem
              rowViewModel={row}
              session={row.session}
              serverId={items[index]!.serverId ?? undefined}
              rowLayout={lanes} sidebarRow={false} statusWords={words}
              tagsEnabled={tagsEnabled}
              embedded
              showTalkAction
              actionMenuSurface="botsRoster"
              botActivity={row.botActivity}
              reportsDepth={items[index]!.reportsDepth}
              reportsDisclosure={readSessionLiveManagedSessionCountV1(row.session.managedSessions) > 0
                ? (collapsed[buildSessionListIndexNodeId(items[index]!)] ?? (row.session.metadata?.bot?.kind === 'bot')) ? 'collapsed' : 'expanded'
                : undefined}
              onSetReportsCollapsed={setCollapsed}
              onOpened={close}
            />
            {readinessLifetime ? (
              <BotRosterReadiness accountLifetime={readinessLifetime} sessionId={row.session.id} />
            ) : null}
            {readSessionLiveManagedSessionCountV1(row.session.managedSessions) > 0 && collapsed[buildSessionListIndexNodeId(items[index]!)] === false
              ? <BotRosterReports lead={row.session} item={items[index]!} />
              : null}
            </React.Fragment>
          ) : null;
        })}
        {loading ? (
          <EmptyState
            layout="line"
            testID="bots-roster.loading"
            title={t('bots.loading')}
          />
        ) : null}
      </RailPopoverRosterList>
      {freshnessLine}
    </RailPopoverRoster>
  );
}

const NO_ACTIONS: readonly never[] = [];

const stylesheet = StyleSheet.create((theme) => ({
  wearEmpty: {
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s8,
    gap: theme.space.s2,
  },
  wearNote: {
    color: theme.colors.text.secondary,
  },
  summary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    flexShrink: 1,
  },
  summaryText: {
    ...Typography.default(),
    ...happierPageTextMetrics('meta'),
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  hint: {
    ...Typography.default(),
    ...happierPageTextMetrics('rowDescription'),
    color: theme.colors.text.tertiary,
  },
  line: {
    paddingHorizontal: theme.space.s12,
    paddingVertical: theme.space.s4,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: theme.space.s12,
    backgroundColor: theme.colors.border.default,
  },
  readinessLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    gap: theme.space.s8,
    paddingVertical: theme.space.s4,
  },
  readinessText: {
    flexShrink: 1,
    color: theme.colors.text.secondary,
  },
  emptyRoot: {
    // The glyph leads the popover: it keeps the roster header's top inset instead of touching the edge.
    paddingTop: theme.space.s12,
    paddingBottom: theme.space.s12,
  },
  // The New bot button keeps its breath above the footer row it now shares the popover with.
  emptyDivider: {
    marginTop: theme.space.s12,
  },
  emptyActions: {
    paddingVertical: theme.space.s4,
  },
}));
