import { areServerProfileIdentifiersEquivalent, listServerProfiles, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import * as React from 'react';
import { View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useShallow } from 'zustand/react/shallow';
import { deriveLinkFromHostedMetadata } from '@happier-dev/agents';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { Icon } from '@/components/ui/icons/Icon';
import { CenteredInfoTile } from '@/components/ui/lists/CenteredInfoTile';
import { reanimatedMotionTokens as motionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { StoryDeckFooterActions } from '@/components/ui/storyDeck/StoryDeckFooterActions';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { Modal } from '@/modal';
import { ModalCardFrame } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { writeLeavingFootDismissal } from '@/sync/domains/session/retention/leavingFootDismissal';
import {
    getLeavingSessionsEntry,
    refreshLeavingSessions,
} from '@/sync/domains/session/retention/leavingSessionsResource';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { readSessionListRowForServerId, readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { storage, useStorage } from '@/sync/domains/state/storage';
import type { StorageState } from '@/sync/store/types';
import { t } from '@/text';
import { getSessionMachineLabel } from '@/utils/sessions/machineDisplayNames';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { KeepStack, type KeepStackItem, type KeepStackLabels, type KeepStackOutcome } from './KeepStack';
import { formatAllSetSummary, formatLeavingCardLine, formatLeavingDate, type LeavingLocalCopy } from './keepOrLetGoCopy';
import { keepLeavingSession } from './keepOrLetGoActions';
import {
    projectLeavingSessionsView,
    selectPinnedLeavingKey,
    type LeavingSessionsView,
} from './leavingSessionsView';

/**
 * Keep or let go, for the sessions leaving Happier Cloud (plan 04 F9).
 *
 * Opening reads the leaving list once and freezes that batch for the walk: Keep pins (one pin
 * write), Let go writes nothing because the server moves the session on its date, and the summary
 * says what happens next. Finishing records the batch on this device so the foot stops asking.
 */

type SheetState =
    | Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'error' }>
    | Readonly<{ kind: 'ready'; view: LeavingSessionsView | null }>;

const stylesheet = StyleSheet.create((theme) => ({
    // The card frame's body has no inset of its own; the sheet keeps the card and its buttons off
    // the frame edge, the same 16 as the other plans sheets.
    body: {
        gap: 16,
        paddingHorizontal: 16,
        paddingTop: 12,
        paddingBottom: 16,
    },
    skeleton: {
        height: 196,
        borderRadius: 16,
        backgroundColor: theme.colors.surface.inset,
    },
    message: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    preview: {
        ...Typography.body(),
        color: theme.colors.text.secondary,
        borderLeftWidth: 2,
        borderLeftColor: theme.colors.border.default,
        paddingLeft: 12,
    },
    check: {
        width: 48,
        height: 48,
        borderRadius: 24,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: 1.5,
        borderColor: theme.colors.border.default,
        marginBottom: 12,
    },
}));

/** The last thing the agent said, so a card is recognisable without opening it. Top two cards only. */
function resolveLeavingHomeKeys(serverId: string): readonly string[] {
    const keys = new Set<string>([serverId]);
    const canonical = resolveServerProfileScopeIdForIdentifier(serverId);
    if (canonical) keys.add(canonical);
    for (const profile of listServerProfiles()) {
        if (areServerProfileIdentifiersEquivalent(profile.id, serverId)) {
            keys.add(profile.id);
            if (profile.serverIdentityId) keys.add(profile.serverIdentityId);
            for (const legacyId of profile.legacyServerIds ?? []) {
                if (legacyId) keys.add(legacyId);
            }
        }
    }
    return [...keys];
}

const EMPTY_LEAVING_SCOPE_KEYS: readonly string[] = Object.freeze([]);

const LeavingSessionPreview = React.memo(function LeavingSessionPreview({ sessionId, serverId }: Readonly<{ sessionId: string; serverId: string }>) {
    const previewScope = React.useMemo(() => ({
        profileScope: true as const,
        sessions: [normalizeSessionId(sessionId)],
        sessionListRowsByServerId: resolveLeavingHomeKeys(serverId),
    }), [serverId, sessionId]);
    const { known, summary } = useStorage(useShallow((state: StorageState) => {
        const session = selectHomeQualifiedSession(state, sessionId, serverId, state.profileScope?.serverId);
        const row = readSessionListRowForServerId(state.sessionListRowsByServerId, serverId, sessionId);
        return { known: Boolean(session ?? row), summary: session?.metadata?.summary?.text ?? row?.metadata?.summaryText ?? null };
    }), previewScope);
    React.useEffect(() => {
        if (known) return;
        // The list is paged, so an old leaving session may not be held yet: hydrate (fetch and
        // decrypt) this one card through the canonical by-id path.
        fireAndForget((async () => {
            const { sync } = await import('@/sync/sync');
            await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, hydrateMessages: false });
        })(), { tag: 'KeepOrLetGoSheet.hydratePreview' });
    }, [known, serverId, sessionId]);
    return <KeepOrLetGoPreviewLine text={summary} testID={`keep-or-let-go-preview-${sessionId}`} />;
});

export function KeepOrLetGoPreviewLine(props: Readonly<{ text: string | null; testID?: string }>) {
    if (!props.text) return <View testID={props.testID} />;
    return (
        <Text testID={props.testID} style={stylesheet.preview} numberOfLines={4}>
            {props.text}
        </Text>
    );
}

export function KeepOrLetGoAllSet(props: Readonly<{ summary: string; onDone: () => void }>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const reducedMotion = useReducedMotionPreference();
    const progress = useSharedValue(reducedMotion ? 1 : 0);
    React.useEffect(() => {
        if (reducedMotion) return;
        progress.value = withTiming(1, { duration: motionTokens.durationMs.slow, easing: motionTokens.easing.standard });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const checkStyle = useAnimatedStyle(() => ({
        opacity: progress.value,
        transform: [{ scale: 0.6 + progress.value * 0.4 }],
    }));
    return (
        <View testID="keep-or-let-go-all-set">
            <CenteredInfoTile
                paddingHorizontal={0}
                icon={(
                    <Animated.View style={[styles.check, checkStyle]}>
                        <Icon name="check" size={24} color={theme.colors.text.primary} />
                    </Animated.View>
                )}
                title={t('keepOrLetGo.allSetTitle')}
                description={props.summary}
                descriptionTestID="keep-or-let-go-summary"
            />
            <StoryDeckFooterActions
                isLastSlide
                primaryLabel={t('common.done')}
                onPrimary={props.onDone}
                testID="keep-or-let-go-done"
            />
        </View>
    );
}

export function KeepOrLetGoFrame(props: Readonly<{
    testID: string;
    onClose: () => void;
    title?: string;
    subtitle?: string;
    children: React.ReactNode;
}>) {
    return (
        <ModalCardFrame testID={props.testID} size="md" onClose={props.onClose} title={props.title} subtitle={props.subtitle}>
            <View style={stylesheet.body}>{props.children}</View>
        </ModalCardFrame>
    );
}

function readLeavingSheetState(): SheetState {
    const entry = getLeavingSessionsEntry();
    if (entry.status === 'error' || entry.status === 'idle' || entry.status === 'loading') return { kind: 'error' };
    const data = entry.status === 'off' ? null : entry.data;
    const pinnedKey = selectPinnedLeavingKey(storage.getState(), entry.serverId, data?.sessions ?? []);
    return { kind: 'ready', view: projectLeavingSessionsView(entry.serverId, data, pinnedKey) };
}

type LeavingFull = ReturnType<typeof selectHomeQualifiedSession>;
type LeavingRow = NonNullable<ReturnType<typeof readSessionListRowsForServerId>>[string];
type LeavingMachine = ReturnType<typeof resolveServerScopedMachine>;

/**
 * Where the Agent's own copy of a leaving session stays. A full session answers from its metadata,
 * through the same link the app uses to read it back from the machine (current plugin links and
 * 0.2 sessions alike); a list row carries only whether it has such a link. A row without one does
 * not prove there is no copy, so it says only what is certain: the session stays in the list.
 */
function resolveLeavingLocalCopy(full: LeavingFull, row: LeavingRow | undefined, machine: LeavingMachine | undefined): LeavingLocalCopy {
    const metadata = full?.metadata ?? row?.metadata;
    if (!metadata) return { kind: 'unknown' };
    if (full?.metadata) {
        if (deriveLinkFromHostedMetadata(full.metadata) === null) return { kind: 'none' };
    } else if (!row?.metadata?.externalSessionV1) {
        return { kind: 'unknown' };
    }
    const machineId = metadata.machineId?.trim();
    if (!machineId) return { kind: 'machine', machine: null };
    return {
        kind: 'machine',
        machine: getSessionMachineLabel({ machineId, machine, session: { machineId, host: metadata.host ?? null } }),
    };
}

function useLeavingItems(view: LeavingSessionsView | null): readonly KeepStackItem[] {
    const sessions = view?.sessions;
    // Three references per card (the full session, its list row, its machine). `useShallow` keeps
    // the array while they are unchanged, so unrelated store changes rebuild nothing, and the
    // metadata reads below run only when one of them changes.
    // Leaving sessions are old, so the list usually holds them as rows, not full sessions.
    const leavingScope = React.useMemo(() => {
        if (!view || view.sessions.length === 0) {
            return {
                profileScope: true as const,
                sessions: EMPTY_LEAVING_SCOPE_KEYS,
                sessionListRowsByServerId: EMPTY_LEAVING_SCOPE_KEYS,
                machineListByServerId: EMPTY_LEAVING_SCOPE_KEYS,
                machineListStatusByServerId: EMPTY_LEAVING_SCOPE_KEYS,
            };
        }
        const homeKeys = resolveLeavingHomeKeys(view.serverId);
        return {
            profileScope: true as const,
            sessions: view.sessions.map(({ id }) => normalizeSessionId(id)),
            sessionListRowsByServerId: homeKeys,
            machineListByServerId: homeKeys,
            machineListStatusByServerId: homeKeys,
        };
    }, [view]);
    const sources = useStorage(useShallow((state: StorageState) => {
        if (!view) return [];
        const rows = readSessionListRowsForServerId(state.sessionListRowsByServerId, view.serverId);
        return view.sessions.flatMap(({ id }) => {
            const full = selectHomeQualifiedSession(state, id, view.serverId, state.profileScope?.serverId);
            const row = rows?.[id];
            const machineId = (full ?? row)?.metadata?.machineId;
            return [full, row, machineId ? resolveServerScopedMachine(state, view.serverId, machineId) : null];
        });
    }), leavingScope);
    return React.useMemo(() => {
        if (!sessions) return [];
        const nowMs = Date.now();
        return sessions.map((leaving, index) => {
            const full = sources[index * 3] as LeavingFull;
            const row = sources[index * 3 + 1] as LeavingRow | undefined;
            const machine = sources[index * 3 + 2] as LeavingMachine;
            const session = full ?? row;
            let subtitle: string | null = null;
            if (session) {
                const lastActiveLine = t('keepOrLetGo.cardLastActive', { date: formatLeavingDate(Math.max(session.updatedAt, session.activeAt), nowMs) });
                const host = session.metadata?.host ?? '';
                subtitle = host ? `${host} · ${lastActiveLine}` : lastActiveLine;
            }
            const line = formatLeavingCardLine(leaving.leavesAt, nowMs, resolveLeavingLocalCopy(full, row, machine));
            return {
                id: leaving.id,
                title: session ? getSessionName(session) || t('status.unknown') : t('status.unknown'),
                subtitle,
                meta: line,
                rowMeta: line,
            };
        });
    }, [sessions, sources]);
}

/**
 * A Developer-Mode preview batch: the sheet walks these cards exactly as it would a real batch, but
 * reads nothing, pins nothing and records no dismissal.
 */
export type KeepOrLetGoPreview = Readonly<{
    retentionDays: number;
    sessions: ReadonlyArray<Readonly<{ id: string; title: string; subtitle: string | null; leavesAt: number; local?: LeavingLocalCopy }>>;
}>;

export type KeepOrLetGoSheetProps = CustomModalInjectedProps & Readonly<{ preview?: KeepOrLetGoPreview }>;

const PREVIEW_SERVER_ID = 'preview';

function previewView(preview: KeepOrLetGoPreview): LeavingSessionsView {
    const sessions = preview.sessions.map((session) => ({ id: session.id, leavesAt: session.leavesAt }));
    return {
        serverId: PREVIEW_SERVER_ID,
        rule: { retentionDays: preview.retentionDays, noticeDays: 7, floorAt: 0 },
        sessions,
        leavesAtById: new Map(sessions.map((session) => [session.id, session.leavesAt])),
        count: sessions.length,
        soonestLeavesAt: sessions[0]?.leavesAt ?? 0,
        newestLeavesAt: sessions[sessions.length - 1]?.leavesAt ?? 0,
    };
}

function previewItems(preview: KeepOrLetGoPreview): readonly KeepStackItem[] {
    const nowMs = Date.now();
    return preview.sessions.map((session) => {
        const line = formatLeavingCardLine(session.leavesAt, nowMs, session.local ?? { kind: 'unknown' });
        return {
            id: session.id,
            title: session.title,
            subtitle: session.subtitle,
            meta: line,
            rowMeta: line,
        };
    });
}

const keepInPreview = () => Promise.resolve({ ok: true as const });

// The cloud walk names its two choices by where the session ends up: in the cloud, or local only.
function buildCloudLabels(): KeepStackLabels {
    return {
        keep: t('keepOrLetGo.keepInCloud'),
        kept: t('keepOrLetGo.keptInCloud'),
        letGo: t('keepOrLetGo.letGo'),
        letRest: (count) => t('keepOrLetGo.letRestGo', { count }),
    };
}

export function KeepOrLetGoSheet(props: KeepOrLetGoSheetProps) {
    const styles = stylesheet;
    const router = useRouter();
    const navigateToSession = useNavigateToSession();
    const plansEnabled = useFeatureEnabled('plans');
    const { preview } = props;
    const [state, setState] = React.useState<SheetState>(() => (
        preview ? { kind: 'ready', view: previewView(preview) } : { kind: 'loading' }
    ));
    const [outcome, setOutcome] = React.useState<KeepStackOutcome | null>(null);
    const cloudLabels = React.useMemo(buildCloudLabels, []);
    const { onClose } = props;

    const load = React.useCallback(() => {
        if (preview) return;
        setState({ kind: 'loading' });
        fireAndForget(refreshLeavingSessions().then(() => setState(readLeavingSheetState())), {
            tag: 'KeepOrLetGoSheet.load',
        });
    }, [preview]);
    React.useEffect(load, [load]);

    const view = state.kind === 'ready' ? state.view : null;
    const previewServerId = preview ? null : view?.serverId ?? null;
    const renderLeavingPreview = React.useCallback((item: KeepStackItem) => (
        previewServerId ? <LeavingSessionPreview serverId={previewServerId} sessionId={item.id} /> : null
    ), [previewServerId]);
    const leavingItems = useLeavingItems(preview ? null : view);
    const items = React.useMemo(() => (preview ? previewItems(preview) : leavingItems), [leavingItems, preview]);

    const plansAction = React.useMemo(() => (plansEnabled ? {
        label: t('keepOrLetGo.getPlus'),
        onPress: () => {
            onClose();
            router.push(SETTINGS_ROUTES.plan);
        },
    } : null), [onClose, plansEnabled, router]);

    const handleKeep = React.useCallback((item: KeepStackItem) => {
        if (!view) return Promise.resolve({ ok: false as const, message: t('errors.unknownError') });
        return keepLeavingSession({ serverId: view.serverId, sessionId: item.id, plansAction });
    }, [plansAction, view]);

    // Looking at a session closes the sheet: decisions already made are written, and the leaving
    // foot asks again about the rest.
    const handleOpen = React.useCallback((item: KeepStackItem) => {
        if (!view) return;
        onClose();
        void navigateToSession(item.id, { serverId: view.serverId });
    }, [navigateToSession, onClose, view]);

    const handleDone = React.useCallback(() => {
        if (view && !preview) writeLeavingFootDismissal(view.serverId, { leavingThrough: view.newestLeavesAt });
        onClose();
    }, [onClose, preview, view]);

    let body: React.ReactNode;
    if (state.kind === 'loading') {
        body = <View style={styles.skeleton} testID="keep-or-let-go-loading" />;
    } else if (state.kind === 'error') {
        body = (
            <View style={{ gap: 12 }}>
                <Text style={styles.message}>{t('keepOrLetGo.loadFailed')}</Text>
                <RoundButton size="small" display="inverted" title={t('common.retry')} onPress={load} testID="keep-or-let-go-retry" />
            </View>
        );
    } else if (outcome || !view) {
        const leavesAtById = view?.leavesAtById;
        body = (
            <KeepOrLetGoAllSet
                summary={formatAllSetSummary({
                    kept: outcome?.kept.length ?? 0,
                    letGoLeavesAt: (outcome?.letGo ?? []).map((item) => leavesAtById?.get(item.id) ?? Date.now()),
                    nowMs: Date.now(),
                })}
                onDone={handleDone}
            />
        );
    } else {
        body = (
            <KeepStack
                items={items}
                onKeep={preview ? keepInPreview : handleKeep}
                onComplete={setOutcome}
                // A preview's sessions are not real, so there is no last message to hydrate.
                renderPreview={preview ? undefined : renderLeavingPreview}
                keepHint={t('keepOrLetGo.keepHint')}
                letGoHint={t('keepOrLetGo.letGoHint')}
                labels={cloudLabels}
                // A preview's sessions do not exist, so Open says what it would do instead.
                onOpen={preview ? undefined : handleOpen}
                openNote={preview ? t('keepOrLetGo.openPreviewNote') : undefined}
                testID="keep-or-let-go-stack"
            />
        );
    }

    // The walk has a header that names the batch; loading, failure and All set speak for themselves.
    const walking = view !== null && outcome === null;
    return (
        <KeepOrLetGoFrame
            testID="keep-or-let-go-sheet"
            onClose={onClose}
            title={walking ? t('keepOrLetGo.sheetTitle') : undefined}
            subtitle={walking ? t('keepOrLetGo.sheetSubtitle') : undefined}
        >
            {body}
        </KeepOrLetGoFrame>
    );
}

export function showKeepOrLetGoSheet(): void {
    Modal.show({ component: KeepOrLetGoSheet });
}

/** Developer Mode: the sheet over a sample batch, with nothing read or written. */
export function showKeepOrLetGoPreview(preview: KeepOrLetGoPreview): void {
    Modal.show({ component: KeepOrLetGoSheet, props: { preview } });
}
