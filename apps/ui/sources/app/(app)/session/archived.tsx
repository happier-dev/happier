import React from 'react';
import { View, SectionList, Platform } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/components/ui/text/Text';
import { layout } from '@/components/ui/layout/layout';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import {
    useAllSessions,
    useProfile,
    useSessionListViewDataByServerId,
    useSessionOrganizationPinnedSessionKeys,
    useSessionOrganizationProjection,
    useSetting,
} from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { normalizeSessionListBackgroundWorkAttentionMode } from '@/sync/domains/session/listing/sessionListBackgroundWorkAttention';
import { buildSessionOrganizationListViewState } from '@/sync/domains/session/organization/viewState';
import { sync } from '@/sync/sync';
import { useIsFocused } from '@react-navigation/native';
import { useResolvedActiveServerSelection } from '@/hooks/server/useEffectiveServerSelection';
import { useSessionAttentionStandingInputs } from '@/hooks/session/useSessionAttentionStandingInputs';
import { useSessionListPaneSourceScopeKey } from '@/components/sessions/shell/surface/sessionListPaneRetention';
import { useSessionListIdentityDisplay } from '@/components/sessions/shell/SessionListIdentity';
import { getAllKnownTags } from '@/components/sessions/shell/sessionTagUtils';
import { SessionListRowModelBoundary } from '@/components/sessions/shell/row/SessionListRowModelBoundary';
import { resolveSessionListRowModelAdjacency } from '@/components/sessions/shell/row/buildSessionListRowModels';
import type { SessionListRowSessionItem } from '@/components/sessions/shell/row/sessionListRowModelTypes';
import {
    buildSessionListRowPresentationSettings,
    resolveSessionListDensityFlags,
    resolveSessionListServerBadgeFlags,
} from '@/components/sessions/shell/row/sessionListRowPresentationSettings';
import { STATIC_SESSION_LIST_ROW_BINDINGS } from '@/components/sessions/shell/row/staticSessionListRowBindings';
import { useSessionNavigationCursorPublisher } from '@/sync/domains/session/navigation/useSessionNavigationCursorPublisher';
import type { SessionListLikeItem } from '@/sync/domains/session/navigation/sessionNavigationOrder';

type ArchivedScreenSession = Session | (SessionListRenderableSession & { serverId?: string });
type ArchivedSectionKey = 'archived' | 'hidden_inactive';
type ArchivedSection = Readonly<{
    key: ArchivedSectionKey;
    title: string;
    data: SessionListRowSessionItem[];
}>;

const EMPTY_ROW_KEYS: ReadonlySet<string> = new Set();
const EMPTY_REACHABLE_SESSION_DISPLAY = Object.freeze({});

const styles = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
        flexDirection: 'row',
        justifyContent: 'center',
        alignItems: 'stretch',
        backgroundColor: theme.colors.background.canvas,
    },
    contentContainer: {
        flex: 1,
        maxWidth: layout.maxWidth,
    },
    list: {
        flex: 1,
    },
    headerSection: {
        backgroundColor: theme.colors.background.canvas,
        paddingHorizontal: 24,
        paddingTop: 20,
        paddingBottom: 8,
    },
    headerText: {
        fontSize: 16,
        fontWeight: '600',
        color: theme.colors.text.secondary,
        letterSpacing: 0.1,
        ...Typography.default('semiBold'),
    },
    sectionDescription: {
        marginTop: 6,
        fontSize: 13,
        color: theme.colors.text.secondary,
        ...Typography.default(),
    },
    emptyContainer: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        paddingHorizontal: 32,
    },
    emptyText: {
        fontSize: 16,
        color: theme.colors.text.secondary,
        textAlign: 'center',
        ...Typography.default(),
    },
}));

function normalizeServerId(serverIdRaw: unknown): string | null {
    const serverId = typeof serverIdRaw === 'string' ? serverIdRaw.trim() : '';
    return serverId || null;
}

function normalizeServerScopedSessionKey(serverIdRaw: unknown, sessionIdRaw: unknown): string | null {
    const serverId = normalizeServerId(serverIdRaw) ?? '';
    const sessionId = typeof sessionIdRaw === 'string' ? sessionIdRaw.trim() : '';
    if (!serverId || !sessionId) return null;
    return `${serverId}:${sessionId}`;
}

function getArchivedSessionKey(session: ArchivedScreenSession): string {
    return normalizeServerScopedSessionKey(session.serverId, session.id) ?? session.id;
}

function toArchivedRowItem(session: ArchivedScreenSession, sectionKey: ArchivedSectionKey): SessionListRowSessionItem {
    const serverId = normalizeServerId(session.serverId);
    return {
        type: 'session',
        session,
        groupKey: sectionKey,
        variant: 'default',
        ...(serverId ? { serverId } : {}),
    };
}

function getArchivedRowItemKey(item: SessionListRowSessionItem): string {
    return normalizeServerScopedSessionKey(item.serverId, item.session.id) ?? item.session.id;
}

/**
 * Row presentation for this screen, built by the same owner as the main Sessions list so an
 * archived row is drawn exactly like an active one. The list-structure facts this screen does not
 * compute (folders, multi-machine reachability labels) fall back to their plain presentation.
 */
function useArchivedSessionRowPresentationSettings(params: Readonly<{
    currentUserId: string | null;
    hideInactiveSessions: boolean;
}>) {
    const { theme } = useUnistyles();
    const selection = useResolvedActiveServerSelection();
    const organizationProjection = useSessionOrganizationProjection(selection.activeServerId ?? null);
    const organizationListViewState = React.useMemo(() => buildSessionOrganizationListViewState({
        serverId: selection.activeServerId ?? '',
        projection: organizationProjection,
    }), [organizationProjection, selection.activeServerId]);
    const attentionStanding = useSessionAttentionStandingInputs(
        organizationListViewState.attentionStandingOverridesBySessionKey,
    );
    const sessionTagsByKey = organizationListViewState.sessionTagsV1 as Record<string, string[]>;
    const allKnownTags = React.useMemo(() => getAllKnownTags(sessionTagsByKey), [sessionTagsByKey]);
    const density = resolveSessionListDensityFlags(useSetting('sessionListDensity'));
    const { showServerBadge, showPinnedServerBadge } = resolveSessionListServerBadgeFlags(selection);
    const identityDisplay = useSessionListIdentityDisplay();
    const activeColorMode = useSetting('sessionListActiveColorModeV1');
    const workingIndicatorStyle = useSetting('sessionListNarrowWorkingIndicatorStyle');
    const backgroundWorkAttentionMode = normalizeSessionListBackgroundWorkAttentionMode(useSetting('sessionListBackgroundWorkAttentionModeV1'));
    const agentActivityCountEnabled = useSetting('sessionListAgentActivityCountEnabled');
    const tagsEnabled = useSetting('sessionTagsEnabled');

    return React.useMemo(() => buildSessionListRowPresentationSettings({
        currentUserId: params.currentUserId,
        compactSessionView: density.compact,
        compactSessionViewMinimal: density.compactMinimal,
        identityDisplay,
        activeColorMode,
        workingIndicatorStyle,
        backgroundWorkAttentionMode,
        statusColors: theme.colors.status,
        hideInactiveSessions: params.hideInactiveSessions,
        showServerBadge,
        showPinnedServerBadge,
        agentActivityCountEnabled,
        tagsEnabled,
        sessionTagsByKey,
        allKnownTags,
        pinnedSessionKeys: organizationListViewState.pinnedSessionKeysV1,
        attentionStandingEnabled: attentionStanding.actionEnabled,
        attentionStandingPolicy: attentionStanding.policy,
        hasMultipleMachines: false,
        reachableSessionDisplayByKey: EMPTY_REACHABLE_SESSION_DISPLAY,
        folderViewEnabled: false,
    }), [
        activeColorMode,
        agentActivityCountEnabled,
        allKnownTags,
        attentionStanding.actionEnabled,
        attentionStanding.policy,
        backgroundWorkAttentionMode,
        density.compact,
        density.compactMinimal,
        identityDisplay,
        organizationListViewState.pinnedSessionKeysV1,
        params.currentUserId,
        params.hideInactiveSessions,
        sessionTagsByKey,
        showPinnedServerBadge,
        showServerBadge,
        tagsEnabled,
        theme.colors.status,
        workingIndicatorStyle,
    ]);
}

export default function ArchivedSessionsScreen() {
    const safeArea = useSafeAreaInsets();
    const isFocused = useIsFocused();
    const sourceScopeKey = useSessionListPaneSourceScopeKey();
    const allSessions = useAllSessions();
    const sessionListViewDataByServerId = useSessionListViewDataByServerId();
    const hideInactiveSessions = useSetting('hideInactiveSessions') === true;
    const pinnedSessionKeys = useSessionOrganizationPinnedSessionKeys();
    const profile = useProfile();
    const currentUserId = typeof profile?.id === 'string' ? profile.id : null;
    const rowPresentationSettings = useArchivedSessionRowPresentationSettings({ currentUserId, hideInactiveSessions });
    const activeServerId = useResolvedActiveServerSelection().activeServerId ?? null;
    const [nativeContextMenuSessionKey, setNativeContextMenuSessionKey] = React.useState<string | null>(null);
    const nativeContextMenuOpenChangeHandlersRef = React.useRef(new Map<string, (next: boolean) => void>());
    const getRowNativeContextMenuOpenChangeHandler = React.useCallback((sessionKey: string) => {
        const cached = nativeContextMenuOpenChangeHandlersRef.current.get(sessionKey);
        if (cached) return cached;
        const handler = (next: boolean) => {
            setNativeContextMenuSessionKey((prev) => (next ? sessionKey : prev === sessionKey ? null : prev));
        };
        nativeContextMenuOpenChangeHandlersRef.current.set(sessionKey, handler);
        return handler;
    }, []);

    React.useEffect(() => {
        void sync.fetchArchivedSessions().catch(() => undefined);
    }, []);

    const handleLoadMoreSessions = React.useCallback(() => {
        const requests = [sync.fetchMoreArchivedSessions()];
        if (hideInactiveSessions) {
            requests.push(sync.fetchMoreSessions());
        }
        void Promise.all(requests).catch(() => undefined);
    }, [hideInactiveSessions]);

    const pinnedSessionKeySet = React.useMemo(() => {
        return new Set(pinnedSessionKeys);
    }, [pinnedSessionKeys]);

    const cachedArchivedSessions = React.useMemo(() => {
        const byKey = new Map<string, ArchivedScreenSession>();
        for (const [serverId, items] of Object.entries(sessionListViewDataByServerId)) {
            if (!Array.isArray(items)) continue;
            for (const item of items) {
                if (item.type !== 'session') continue;
                if (item.session.archivedAt == null) continue;
                const normalizedServerId = normalizeServerId(item.serverId) ?? normalizeServerId(serverId);
                const archivedSession: ArchivedScreenSession = normalizedServerId
                    ? { ...item.session, serverId: normalizedServerId }
                    : item.session;
                byKey.set(getArchivedSessionKey(archivedSession), archivedSession);
            }
        }
        return Array.from(byKey.values());
    }, [sessionListViewDataByServerId]);

    const archivedSessions = React.useMemo(() => {
        const byKey = new Map<string, ArchivedScreenSession>();
        for (const session of cachedArchivedSessions) {
            byKey.set(getArchivedSessionKey(session), session);
        }
        for (const session of allSessions) {
            if (session.archivedAt != null) {
                byKey.set(getArchivedSessionKey(session), session);
            }
        }

        return Array.from(byKey.values())
            .sort((a, b) => {
                const aAt = typeof a.archivedAt === 'number' ? a.archivedAt : 0;
                const bAt = typeof b.archivedAt === 'number' ? b.archivedAt : 0;
                if (bAt !== aAt) return bAt - aAt;
                return b.updatedAt - a.updatedAt;
            });
    }, [allSessions, cachedArchivedSessions]);

    const hiddenInactiveSessions = React.useMemo(() => {
        if (!hideInactiveSessions) return [];

        return allSessions
            .filter((session) => {
                if (session.archivedAt != null) return false;
                if (session.active === true) return false;
                const sessionKey = normalizeServerScopedSessionKey(session.serverId, session.id);
                if (sessionKey && pinnedSessionKeySet.has(sessionKey)) return false;
                return true;
            })
            .slice()
            .sort((a, b) => b.updatedAt - a.updatedAt);
    }, [allSessions, hideInactiveSessions, pinnedSessionKeySet]);

    const sections = React.useMemo(() => {
        const nextSections: ArchivedSection[] = [];

        if (hiddenInactiveSessions.length > 0) {
            nextSections.push({
                key: 'hidden_inactive',
                title: t('settingsFeatures.hiddenInactiveSessionsSectionTitle'),
                data: hiddenInactiveSessions.map((session) => toArchivedRowItem(session, 'hidden_inactive')),
            });
        }

        if (archivedSessions.length > 0) {
            nextSections.push({
                key: 'archived',
                title: t('sessionInfo.archivedSessions'),
                data: archivedSessions.map((session) => toArchivedRowItem(session, 'archived')),
            });
        }

        return nextSections;
    }, [archivedSessions, hiddenInactiveSessions]);

    // The rows this screen opens, in render order, scoped by server so each key matches the
    // session route it has to anchor on.
    const sessionNavigationItems = React.useMemo<SessionListLikeItem[]>(
        () => sections.flatMap((section) => section.data.map((item) => ({
            type: 'session',
            serverId: item.serverId,
            session: { id: item.session.id },
        }))),
        [sections],
    );
    useSessionNavigationCursorPublisher({
        active: isFocused,
        origin: 'archived',
        sourceScopeKey,
        storageKind: 'all',
        items: sessionNavigationItems,
    });

    // The same row the main Sessions list renders: identical density, identity, activity time and
    // row menu (which offers Unarchive and Delete for archived sessions). Reordering, folders,
    // pinning and tag editing belong to the main list, so this surface binds them inert.
    const renderItem = React.useCallback(
        ({ item, index, section }: { item: SessionListRowSessionItem; index: number; section: ArchivedSection }) => (
            <SessionListRowModelBoundary
                {...STATIC_SESSION_LIST_ROW_BINDINGS}
                activeServerId={activeServerId}
                adjacency={resolveSessionListRowModelAdjacency(section.data, index)}
                dataActive={isFocused}
                dataIndex={index}
                getRowNativeContextMenuOpenChangeHandler={getRowNativeContextMenuOpenChangeHandler}
                groupKey={section.key}
                item={item}
                nativeContextMenuSessionKey={nativeContextMenuSessionKey}
                prioritySessionRowKeys={EMPTY_ROW_KEYS}
                rowStoreSubscriptionEnabled={isFocused}
                rowStoreSubscriptionMode="all-rendered"
                settings={rowPresentationSettings}
                viewableSessionRowKeys={null}
            />
        ),
        [activeServerId, getRowNativeContextMenuOpenChangeHandler, isFocused, nativeContextMenuSessionKey, rowPresentationSettings],
    );

    const renderSectionHeader = React.useCallback(
        ({ section }: { section: { title: string } }) => (
            <View style={styles.headerSection}>
                <Text style={styles.headerText}>{section.title}</Text>
            </View>
        ),
        [],
    );

    const stopScrollEventPropagationOnWeb = React.useCallback((event: any) => {
        if (Platform.OS !== 'web') return;
        if (typeof event?.stopPropagation === 'function') event.stopPropagation();
    }, []);

    return (
        <View style={styles.container}>
            <View style={styles.contentContainer}>
                {sections.length === 0 ? (
                    <View style={styles.emptyContainer}>
                        <Text style={styles.emptyText}>{t('sessionHistory.empty')}</Text>
                    </View>
                ) : (
                    <SectionList
                        style={styles.list}
                        sections={sections}
                        renderItem={renderItem}
                        renderSectionHeader={renderSectionHeader}
                        keyExtractor={getArchivedRowItemKey}
                        onEndReached={handleLoadMoreSessions}
                        onEndReachedThreshold={0.4}
                        {...(Platform.OS === 'web'
                            ? ({ onWheel: stopScrollEventPropagationOnWeb, onTouchMove: stopScrollEventPropagationOnWeb } as any)
                            : null)}
                        contentContainerStyle={{ paddingBottom: safeArea.bottom + 64, maxWidth: layout.maxWidth }}
                    />
                )}
            </View>
        </View>
    );
}
