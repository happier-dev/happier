import { areServerProfileIdentifiersEquivalent, listServerProfiles, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import * as React from 'react';
import { View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useShallow } from 'zustand/react/shallow';
import { deriveLinkFromHostedMetadata } from '@happier-dev/agents';
import { readStoredSessionMessagesFromStateLike } from '@happier-dev/session-core/messages';

import { buildActivityPreviewText } from '@/activity/attention/buildActivityPreviewText';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { Icon } from '@/components/ui/icons/Icon';
import { CenteredInfoTile } from '@/components/ui/lists/CenteredInfoTile';
import { reanimatedMotionTokens as motionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { StoryDeckFooterActions } from '@/components/ui/storyDeck/StoryDeckFooterActions';
import { formatPinLimit, formatRetentionPeriod } from '@/components/plans/planSurfaceCopy';
import { WizardStepDots } from '@/components/onboarding/ui/WizardStepDots';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { Modal } from '@/modal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalChromeCardConfig, CustomModalInjectedProps } from '@/modal/types';
import { readLeavingSessionsForReview } from '@/sync/domains/session/retention/leavingSessionsResource';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { isMachineReplaced } from '@/sync/domains/machines/identity/machineIdentityTypes';
import { isMachineRevoked } from '@/sync/domains/machines/identity/resolveReplacementAwareMachineRpcTarget';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { refreshAccountPlan, useAccountPlan, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { storage, useStorage } from '@/sync/domains/state/storage';
import type { StorageState } from '@/sync/store/types';
import { t } from '@/text';
import { getSessionMachineLabel } from '@/utils/sessions/machineDisplayNames';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { showExportSheet } from '../export/ExportSheet';
import { KeepStack, type KeepStackItem, type KeepStackOutcome } from './KeepStack';
import { formatAllSetSummary, formatLeavingBatchTitle, formatLeavingCardLine, formatLeavingDate, type LeavingLocalCopy } from './keepOrLetGoCopy';
import { dismissLeavingNotice, keepLeavingSession } from './keepOrLetGoActions';
import {
    projectLeavingSessionsView,
    selectPinnedLeavingKey,
    type LeavingSessionsView,
} from './leavingSessionsView';

/**
 * Keep or let go, for the sessions leaving Happier Cloud (plan 04 F9).
 *
 * Opening reads the complete leaving batch and freezes it for the walk. Keep pins and brings an
 * archived Session back to the list. Let go leaves the scheduled departure in place. The summary
 * says what happens next. Finishing records the batch on this device so the foot stops asking.
 */

type SheetState =
    | Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'error' }>
    | Readonly<{ kind: 'ready'; view: LeavingSessionsView | null; accountId: string | null }>;

const stylesheet = StyleSheet.create((theme) => ({
    // The card and its buttons stand on the flow sheet's own edge (`useFlowSheetGutterPx`).
    body: {
        gap: 16,
        paddingTop: 12,
        paddingBottom: 20,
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
    // The agent's last words, quoted: the reading role, set off by the quote rule.
    preview: {
        ...Typography.variant('reading'),
        color: theme.colors.text.secondary,
        borderLeftWidth: 2,
        borderLeftColor: theme.colors.border.default,
        paddingLeft: 12,
    },
    // One line where the sheet has the room; on a phone the export drops under the pins.
    foot: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        columnGap: theme.space.s16,
        rowGap: theme.space.s8,
    },
    footExport: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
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

/** The last thing the agent said, so a card is recognisable without opening it. Top two cards only. */
const LeavingSessionPreview = React.memo(function LeavingSessionPreview({ sessionId, serverId }: Readonly<{ sessionId: string; serverId: string }>) {
    const previewScope = React.useMemo(() => ({
        profileScope: true as const,
        sessions: [normalizeSessionId(sessionId)],
        sessionMessages: [normalizeSessionId(sessionId)],
    }), [sessionId]);
    const { loaded, quote } = useStorage(useShallow((state: StorageState) => {
        // The transcript store is keyed by bare id; this Home's own Session is what proves whose it is.
        const session = selectHomeQualifiedSession(state, sessionId, serverId, state.profileScope?.serverId);
        const transcript = session ? state.sessionMessages[session.id] : undefined;
        if (transcript?.isLoaded !== true) return { loaded: false, quote: null };
        return { loaded: true, quote: buildActivityPreviewText({ messages: readStoredSessionMessagesFromStateLike(transcript) }) };
    }), previewScope);
    React.useEffect(() => {
        if (loaded) return;
        // An old leaving session is rarely held: read this one card's session and its newest transcript page.
        fireAndForget((async () => {
            const { sync } = await import('@/sync/sync');
            const result = await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, hydrateMessages: false });
            if (result.kind === 'available') sync.onSessionOpenRequested(sessionId);
        })(), { tag: 'KeepOrLetGoSheet.hydratePreview' });
    }, [loaded, serverId, sessionId]);
    return <KeepOrLetGoPreviewLine text={quote} testID={`keep-or-let-go-preview-${sessionId}`} />;
});

export function KeepOrLetGoPreviewLine(props: Readonly<{ text: string | null; testID?: string }>) {
    if (!props.text) return <View testID={props.testID} />;
    return (
        <Text testID={props.testID} style={stylesheet.preview} numberOfLines={3}>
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

/** How both walks (the cloud's and local history's) open: a flow sheet, from the bottom edge on a phone. */
export const KEEP_OR_LET_GO_CHROME: CustomModalChromeCardConfig = Object.freeze({
    kind: 'card',
    phonePresentation: 'sheet',
    scrollHost: 'bounded',
    dimensions: { size: 'md' },
});

/**
 * The walk's head is a flow sheet's: the batch named as the question, the progress dashes above it.
 * `progress` is how many cards are decided of how many; a sheet with no walk (All set, local
 * history's own title) passes none.
 */
export function KeepOrLetGoFrame(props: Readonly<{
    testID: string;
    setChrome: CustomModalInjectedProps['setChrome'];
    title?: string;
    subtitle?: string;
    progress?: Readonly<{ decided: number; total: number }>;
    children: React.ReactNode;
}>) {
    const gutter = useFlowSheetGutterPx();
    const { testID, title, subtitle } = props;
    const walking = title !== undefined;
    const total = walking ? props.progress?.total ?? 0 : 0;
    const decided = props.progress?.decided ?? 0;
    useModalCardChrome(props.setChrome, React.useMemo(() => ({
        kind: 'card' as const,
        testID,
        // A published field left out keeps its last value, so the walk's head is cleared by name.
        header: walking ? 'question' as const : 'band' as const,
        headerTop: total > 0 ? <WizardStepDots kind="flow" currentStepIndex={decided} stepCount={total} /> : null,
        title: title ?? null,
        subtitle: subtitle ?? null,
        // All set fits its own few lines instead of keeping the deck's height.
        screenKey: walking ? 'walk' : 'rest',
    }), [decided, subtitle, testID, title, total, walking]));
    return <View style={[stylesheet.body, { paddingHorizontal: gutter }]}>{props.children}</View>;
}

const selectPinsUsed = (entry: AccountPlanEntry) => entry.data?.usage.pinnedSessions ?? null;
const selectPinLimit = (entry: AccountPlanEntry) => entry.data?.limits.pinnedSessions ?? null;

/** The first plan this Home offers that keeps sessions longer than the Account's own, in words; null when none does. */
function selectLongerHistory({ data }: AccountPlanEntry): string | null {
    const current = data?.limits.sessionRetentionDays ?? null;
    if (current === null) return null;
    // Offers run low to high; no limit keeps the longest.
    const longer = data?.offers?.plans.find(({ limits }) => limits.sessionRetentionDays === null || limits.sessionRetentionDays > current);
    if (!longer) return null;
    const days = longer.limits.sessionRetentionDays;
    return days === null
        ? t('keepOrLetGo.planKeepsAll', { plan: longer.name })
        : t('keepOrLetGo.planKeepsFor', { plan: longer.name, period: formatRetentionPeriod(days) });
}

const selectKeepFootPlan = (entry: AccountPlanEntry) => ({
    used: selectPinsUsed(entry),
    limit: selectPinLimit(entry),
    longerHistory: selectLongerHistory(entry),
});

function KeepFootWithPlan({ view }: Readonly<{ view: LeavingSessionsView }>) {
    const plan = useAccountPlan(useShallow(selectKeepFootPlan));
    return <KeepFoot view={view} plan={plan} />;
}

/** Under the walk (lab sp2 "Keep or let go"): the pins a Keep spends, and the ways to have these sessions without one. */
function KeepFoot({ view, plan }: Readonly<{
    view: LeavingSessionsView;
    plan?: ReturnType<typeof selectKeepFootPlan>;
}>) {
    const { sessions, serverId } = view;
    const exportThese = React.useCallback(() => {
        showExportSheet({ initialScope: 'sessions', serverId, sessionIds: sessions.map(({ id }) => id) });
    }, [serverId, sessions]);
    return (
        <View style={stylesheet.foot}>
            {plan && plan.used !== null && plan.limit !== null ? (
                <Text testID="keep-or-let-go-pins" style={stylesheet.message}>
                    {t('keepOrLetGo.pinsUsed', { used: formatPinLimit(plan.used), limit: formatPinLimit(plan.limit) })}
                </Text>
            ) : null}
            <View style={stylesheet.footExport}>
                <TextLinkButton
                    presentation="inline"
                    size="meta"
                    label={t('keepOrLetGo.exportThese', { count: sessions.length })}
                    onPress={exportThese}
                    testID="keep-or-let-go-export"
                />
                {plan?.longerHistory ? (
                    <Text testID="keep-or-let-go-longer-history" style={stylesheet.message}>{` · ${plan.longerHistory}`}</Text>
                ) : null}
            </View>
        </View>
    );
}

type LeavingFull = ReturnType<typeof selectHomeQualifiedSession>;
type LeavingRow = NonNullable<ReturnType<typeof readSessionListRowsForServerId>>[string];
type LeavingMachine = ReturnType<typeof resolveServerScopedMachine>;

/**
 * Where the Agent's own copy of a leaving session stays. A full session answers from its owner metadata
 * (the shared part never names a machine or a native transcript),
 * through the same link the app uses to read it back from the machine (current plugin links and
 * 0.2 sessions alike). A compact row may omit that link. Home can still confirm the source Machine
 * was withdrawn. Otherwise a compact row without a link only says the session stays in the list.
 */
function resolveLeavingLocalCopy(full: LeavingFull, row: LeavingRow | undefined, machine: LeavingMachine | undefined): LeavingLocalCopy {
    const owner = full ? readSessionOwnerMetadataView(full) : null;
    const metadata = owner ?? row?.metadata;
    if (!metadata) return { kind: 'unknown' };
    const link = owner ? deriveLinkFromHostedMetadata(owner) : row?.metadata?.externalSessionV1;
    const machineId = metadata.machineId?.trim();
    if (machine && machine.id === (link?.machineId ?? machineId) && isMachineRevoked(machine) && !isMachineReplaced(machine)) {
        return { kind: 'none' };
    }
    if (!link) return { kind: owner ? 'none' : 'unknown' };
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
            const machineId = ((full && readSessionOwnerMetadataView(full)) ?? row?.metadata)?.machineId;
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
                const host = ((full && readSessionOwnerMetadataView(full)) ?? row?.metadata)?.host ?? '';
                subtitle = host ? `${host} · ${lastActiveLine}` : lastActiveLine;
            }
            const departure = formatLeavingCardLine(leaving.leavesAt, nowMs, resolveLeavingLocalCopy(full, row, machine));
            const archivedAt = leaving.archivedAt === undefined ? session?.archivedAt : leaving.archivedAt;
            const line = archivedAt == null ? departure : `${departure} · ${t('keepOrLetGo.archivedKeepHint')}`;
            return {
                id: leaving.id,
                title: session ? getSessionName(session) || t('status.unknown') : t('status.unknown'),
                subtitle,
                meta: line,
                rowMeta: line,
                agentId: session ? readSessionRowPresentationAgentId(session) : null,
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
    sessions: ReadonlyArray<Readonly<{ id: string; title: string; subtitle: string | null; leavesAt: number; local?: LeavingLocalCopy; agentId?: string; quote?: string }>>;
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
            agentId: session.agentId ?? null,
        };
    });
}

const keepInPreview = () => Promise.resolve({ ok: true as const });

export function KeepOrLetGoSheet(props: KeepOrLetGoSheetProps) {
    const styles = stylesheet;
    const router = useRouter();
    const navigateToSession = useNavigateToSession();
    const plansEnabled = useFeatureEnabled('plans');
    const { preview } = props;
    const [state, setState] = React.useState<SheetState>(() => (
        preview ? { kind: 'ready', view: previewView(preview), accountId: null } : { kind: 'loading' }
    ));
    const [outcome, setOutcome] = React.useState<KeepStackOutcome | null>(null);
    const [decided, setDecided] = React.useState(0);
    const activeLoad = React.useRef<AbortController | null>(null);
    const { onClose } = props;

    const load = React.useCallback(() => {
        if (preview) return;
        activeLoad.current?.abort();
        const controller = new AbortController();
        activeLoad.current = controller;
        setState({ kind: 'loading' });
        fireAndForget((async () => {
            try {
                const { serverId, accountId, data } = await readLeavingSessionsForReview(controller);
                if (controller.signal.aborted) return;
                const pinnedKey = selectPinnedLeavingKey(storage.getState(), serverId, data?.sessions ?? []);
                setState({ kind: 'ready', view: projectLeavingSessionsView(serverId, data, pinnedKey), accountId });
            } catch {
                if (!controller.signal.aborted) setState({ kind: 'error' });
            }
        })(), { tag: 'KeepOrLetGoSheet.load' });
    }, [preview]);
    React.useEffect(() => {
        load();
        return () => activeLoad.current?.abort();
    }, [load]);

    const view = state.kind === 'ready' ? state.view : null;
    const accountId = state.kind === 'ready' ? state.accountId : null;
    const previewServerId = preview ? null : view?.serverId ?? null;
    const renderLeavingPreview = React.useCallback((item: KeepStackItem) => {
        if (preview) return <KeepOrLetGoPreviewLine text={preview.sessions.find((session) => session.id === item.id)?.quote ?? null} />;
        return previewServerId ? <LeavingSessionPreview serverId={previewServerId} sessionId={item.id} /> : null;
    }, [preview, previewServerId]);
    const leavingItems = useLeavingItems(preview ? null : view);
    const items = React.useMemo(() => (preview ? previewItems(preview) : leavingItems), [leavingItems, preview]);

    const plansAction = React.useMemo(() => (plansEnabled ? {
        label: t('keepOrLetGo.getPlus'),
        onPress: () => {
            onClose();
            router.push(SETTINGS_ROUTES.plan);
        },
    } : null), [onClose, plansEnabled, router]);

    const handleKeep = React.useCallback(async (item: KeepStackItem) => {
        if (!view || !accountId) return { ok: false as const, message: t('errors.unknownError') };
        const result = await keepLeavingSession({ serverId: view.serverId, expectedAccountId: accountId, sessionId: item.id, plansAction });
        // A pin spends one of the plan's; the foot reads the count back rather than guessing it.
        if (result.ok && plansEnabled) fireAndForget(refreshAccountPlan(), { tag: 'KeepOrLetGoSheet.refreshPins' });
        return result;
    }, [accountId, plansAction, plansEnabled, view]);

    // Looking at a session closes the sheet: decisions already made are written, and the leaving
    // foot asks again about the rest.
    const handleOpen = React.useCallback((item: KeepStackItem) => {
        if (!view) return;
        onClose();
        void navigateToSession(item.id, { serverId: view.serverId });
    }, [navigateToSession, onClose, view]);

    const handleDone = React.useCallback(() => {
        if (view && !preview) dismissLeavingNotice(view.serverId, { through: view.newestLeavesAt });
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
                renderPreview={renderLeavingPreview}
                keepHint={t('keepOrLetGo.keepHint')}
                letGoHint={t('keepOrLetGo.letGoHint')}
                // A preview's sessions do not exist, so it draws no Open.
                onOpen={preview ? undefined : handleOpen}
                onProgress={setDecided}
                testID="keep-or-let-go-stack"
            />
        );
    }

    // The walk has a header that names the batch; loading, failure and All set speak for themselves.
    const walking = view !== null && outcome === null;
    return (
        <KeepOrLetGoFrame
            testID="keep-or-let-go-sheet"
            setChrome={props.setChrome}
            title={walking && view ? formatLeavingBatchTitle(items.length, view.leavesAtById.values(), Date.now()) : undefined}
            subtitle={walking ? t('keepOrLetGo.sheetSubtitle') : undefined}
            progress={walking ? { decided, total: items.length } : undefined}
        >
            {body}
            {walking && view && !preview ? (
                plansEnabled ? <KeepFootWithPlan view={view} /> : <KeepFoot view={view} />
            ) : null}
        </KeepOrLetGoFrame>
    );
}

export function showKeepOrLetGoSheet(): void {
    Modal.show({ component: KeepOrLetGoSheet, chrome: KEEP_OR_LET_GO_CHROME });
}

/** Developer Mode: the sheet over a sample batch, with nothing read or written. */
export function showKeepOrLetGoPreview(preview: KeepOrLetGoPreview): void {
    Modal.show({ component: KeepOrLetGoSheet, props: { preview }, chrome: KEEP_OR_LET_GO_CHROME });
}
