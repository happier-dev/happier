import * as React from 'react';
import { Platform, ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { useWindowWidthAndFontScale } from '@/utils/platform/useWindowHeight';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierArtifactRevisionList, useHappierTextPresentation, type HappierArtifactRevisionListProps } from '@happier-dev/plugin-ui/presentation';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ProseDiffViewer } from '@/components/ui/code/diff/prose/ProseDiffViewer';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ITEM_GROUP_HEADER_NO_TITLE_PADDING_TOP_PX } from '@/components/ui/lists/itemGroupSpacing';
import { ITEM_ROW_WITH_SUBTITLE_PADDING_VERTICAL_PX } from '@/components/ui/lists/itemDensityMetrics';
import { useItemDensityInputs } from '@/components/ui/lists/useResolvedItemDensity';
import { useCompactRelativeTime, useCompactRelativeTimesNowMs } from '@/components/sessions/agents/presentation/agentActivityClock';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import type { BaseModalConfig, CustomModalInjectedProps } from '@/modal/types';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { getStorage, useStorage, useLocalSetting } from '@/sync/domains/state/storage';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { resolveActionExecutionErrorMessage, resolveActionExecutionFailureTitle } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';

import { createArtifactActionsClient, type ArtifactActionFailure, type ArtifactActionsClient } from './artifactActionsClient';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { readArtifactHistoryAuthorV1, type ArtifactHistoryWriterV1 } from '@happier-dev/protocol/artifacts/artifactSavedByV1';
import type { ArtifactBodyV1, ArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { MemoryChangeV1 } from '@happier-dev/protocol/prompts/library/memoryActionsV1';
import { MemoryDocBodyV1StoredSchema } from '@happier-dev/protocol/prompts/library/memoryDocV1';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { ArtifactVersionBody } from './ArtifactVersionBody';
import { artifactViewRoute } from './artifactViewRoute';
import { opensInArtifactView } from './artifactBrowserModel';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { isArtifactHtmlHeaderV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { presentArtifactActionFailure } from './artifactActionFailure';
import { artifactRevisionFacts } from './artifactRevisionFacts';
import { showActionFailureDetails } from '@/utils/errors/alertActionFailure';

type Revision = Readonly<{ bodyVersion: number; body: ArtifactBodyV1 | null; createdAt: number; sizeBytes: number; provenance?: ArtifactRevisionProvenanceV1 }>;
type MemoryReceipt = Readonly<{ bodyVersion: number; previousBodyVersion?: number; changes: readonly MemoryChangeV1[] }>;

function retainedMemoryFacts(body: ArtifactBodyV1 | null | undefined): ReadonlyMap<string, string> {
    if (typeof body !== 'string') return new Map();
    try {
        const parsed = MemoryDocBodyV1StoredSchema.safeParse(JSON.parse(body));
        if (parsed.success) return new Map([...parsed.data.index, ...parsed.data.topics.flatMap(topic => topic.facts)]
            .map(fact => [fact.id, fact.text]));
    } catch { /* An unavailable retained body cannot supply fact text. */ }
    return new Map();
}

const RetainedMemoryChanges = React.memo(function RetainedMemoryChanges({ receipt, revisions }: Readonly<{ receipt: MemoryReceipt; revisions: readonly Revision[] }>) {
    const afterBody = revisions.find(revision => revision.bodyVersion === receipt.bodyVersion)?.body;
    const beforeBody = revisions.find(revision => revision.bodyVersion === receipt.previousBodyVersion)?.body;
    const after = React.useMemo(() => retainedMemoryFacts(afterBody), [afterBody]);
    const before = React.useMemo(() => retainedMemoryFacts(beforeBody), [beforeBody]);
    return <ScrollView style={stylesheet.memoryChanges} contentContainerStyle={stylesheet.memoryChangesContent}>
        {receipt.changes.map(change => {
            const oldId = change.kind === 'changed' ? change.previousFactId : change.factId;
            const beforeText = change.kind !== 'added' ? before.get(oldId) ?? after.get(oldId) : undefined;
            const afterText = change.kind !== 'removed' ? after.get(change.factId) : undefined;
            const missing = (change.kind !== 'added' && beforeText === undefined) || (change.kind !== 'removed' && afterText === undefined);
            return <View key={`${change.kind}:${change.factId}`}>
                {beforeText !== undefined ? <Text variant="body">{`${t('artifacts.browser.proposal.before')} · ${beforeText}`}</Text> : null}
                {afterText !== undefined ? <Text variant="body">{`${t('artifacts.browser.proposal.after')} · ${afterText}`}</Text> : null}
                {missing ? <Text variant="meta">{t('artifacts.browser.history.compareUnavailable')}</Text> : null}
            </View>;
        })}
    </ScrollView>;
});

type HistoryData = Readonly<{
    revisions: readonly Revision[];
    retentionCount: number;
    historyWriters?: readonly ArtifactHistoryWriterV1[];
    currentRevision?: Readonly<{ bodyVersion: number; body: string }>;
}>;
type HistoryState = Readonly<{
    client: ArtifactActionsClient;
    artifactId: string;
    data: HistoryData | null;
    loading: boolean;
    failure: ArtifactActionFailure | null;
}>;
type HistorySelection = Readonly<{ client: ArtifactActionsClient; artifactId: string; bodyVersion: number }>;
type HistoryArtifact = Pick<DecryptedArtifact, 'id' | 'title' | 'headerVersion' | 'bodyVersion' | 'body' | 'updatedAt' | 'provenance' | 'seq' | 'access' | 'header' | 'rawHeader'>;
type CurrentDoc = Extract<Awaited<ReturnType<ArtifactActionsClient['readDoc']>>, { ok: true }>['value']['artifact'];
type HistorySubject = Readonly<{
    artifactId: string;
    client: ArtifactActionsClient;
    currentArtifact: HistoryArtifact | undefined;
    canRestore: boolean;
    compareFromBodyVersion?: number;
    memoryReceipt?: MemoryReceipt;
    /** Versions made by accepting a suggestion (the Doc's stored dispositions). */
    acceptedVersions?: ReadonlySet<number>;
}>;

/** Two columns (versions beside the preview) from this width; narrower, the preview replaces the list. */
const SIDE_BY_SIDE_MIN_WIDTH_PX = 640;
// The caption starts level with the first version's title beside it: the untitled group's own top inset,
// then that row's padding at the user's density.
const CAPTION_TOP_PX = Platform.select(ITEM_GROUP_HEADER_NO_TITLE_PADDING_TOP_PX);

function ArtifactHistoryItemGroup(props: React.ComponentProps<HappierArtifactRevisionListProps['host']['ItemGroup']>) {
    // The sheet is already titled "History": a second "Versions" heading over its only list is the same word twice.
    return <ItemGroup children={props.children} />;
}

/** Beside the preview the versions are the dialog's list pane: flat rows on the plane, no card in the card. */
function ArtifactHistoryPaneItemGroup(props: React.ComponentProps<HappierArtifactRevisionListProps['host']['ItemGroup']>) {
    return <ItemGroup surface="none" children={props.children} />;
}

function ArtifactHistoryItem(props: React.ComponentProps<HappierArtifactRevisionListProps['host']['Item']>) {
    const { leading, ...item } = props;
    return <Item {...item} leftElement={leading} />;
}

/** The current version's "Now" is the app's neutral status pill (lab A6 `.ar-tag`). */
function ArtifactHistoryNowBadge(props: Readonly<{ label: string }>) {
    return <StatusPill variant="neutral" label={props.label} hideDot />;
}

const HISTORY_LIST_HOST: HappierArtifactRevisionListProps['host'] = { Item: ArtifactHistoryItem, ItemGroup: ArtifactHistoryItemGroup, Text, Badge: ArtifactHistoryNowBadge };
const HISTORY_PANE_HOST: HappierArtifactRevisionListProps['host'] = { ...HISTORY_LIST_HOST, ItemGroup: ArtifactHistoryPaneItemGroup };

/** Which version the preview shows, and its age. */
function VersionSavedLine(props: Readonly<{ n: number; at: number }>) {
    return <>{`${t('artifacts.browser.history.version', { n: props.n })} · ${useCompactRelativeTime(props.at)}`}</>;
}

/** The versions with their facts. Only this list follows the clock; the preview beside it isn't drawn again. */
function HistoryVersionList({ earlier, writersByVersion, acceptedVersions, currentSavedAt, currentAuthor, currentRestoredFrom, currentAccepted, ...list }:
    Omit<HappierArtifactRevisionListProps, 'revisions' | 'currentSubtitle'> & Readonly<{
        earlier: readonly Revision[];
        writersByVersion: ReadonlyMap<number, ArtifactHistoryWriterV1>;
        acceptedVersions: ReadonlySet<number> | undefined;
        currentSavedAt: number | undefined;
        currentAuthor: ReturnType<typeof readArtifactHistoryAuthorV1>;
        currentRestoredFrom: number | undefined;
        currentAccepted: boolean;
    }>) {
    const savedAt = React.useMemo(() => [...(currentSavedAt === undefined ? [] : [currentSavedAt]), ...earlier.map(revision => revision.createdAt)],
        [currentSavedAt, earlier]);
    const nowMs = useCompactRelativeTimesNowMs(savedAt);
    const revisions = React.useMemo(() => earlier.map(revision => ({
        bodyVersion: revision.bodyVersion,
        title: t('artifacts.browser.history.version', { n: revision.bodyVersion }),
        subtitle: artifactRevisionFacts(revision.createdAt, readArtifactHistoryAuthorV1(writersByVersion.get(revision.bodyVersion), revision),
            revision.provenance?.restoredFromBodyVersion, acceptedVersions?.has(revision.bodyVersion) === true, nowMs),
        // A file's row holds only a reference to it; the reference states the file's own size.
        detail: formatAppDataBytes(revision.body && typeof revision.body === 'object' ? revision.body.sizeBytes : revision.sizeBytes, { kind: 'storage' }),
    })), [acceptedVersions, earlier, nowMs, writersByVersion]);
    return <HappierArtifactRevisionList {...list} revisions={revisions}
        currentSubtitle={currentSavedAt === undefined ? undefined
            : artifactRevisionFacts(currentSavedAt, currentAuthor, currentRestoredFrom, currentAccepted, nowMs)} />;
}

/**
 * An artifact's History (lab A6): earlier versions newest first → preview → Restore. Restore is the one
 * primary action and adds the chosen body as a new version; history is never rewritten (ART-A1).
 * Opened to compare (a suggestion or comment written against an earlier version, C5 Compare), it starts
 * on that version and each preview shows what changed from it to the current text.
 */
function ArtifactHistoryContent(props: HistorySubject & Readonly<{ onClose: () => void }>) {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const { client } = props;
    const scope = client.scope;
    const router = useRouter();
    // The sync store is active-Home-only. Its same-id row is useful only while it belongs to this
    // captured Account; direct Discussion entry may never have put this Doc in that store at all.
    const activeArtifactScope = React.useMemo(
        () => ({ profileScope: true as const, artifacts: [props.artifactId] }),
        [props.artifactId],
    );
    const selectActiveArtifact = React.useCallback(
        (state: ReturnType<ReturnType<typeof getStorage>['getState']>) => areServerAccountScopesEqual(state.profileScope, scope)
            ? state.artifacts[props.artifactId] ?? null : undefined,
        [props.artifactId, scope],
    );
    const activeArtifact = useStorage(selectActiveArtifact, activeArtifactScope);
    // Absence is a deletion only after this captured Account's row has been observed. A direct
    // Discussion read need not populate the active-Home store, and another Home says nothing here.
    const documentPresent = React.useRef<boolean | null>(null);
    if (activeArtifact) documentPresent.current = true;
    else if (activeArtifact === null && documentPresent.current !== null) documentPresent.current = false;
    const canRestore = props.canRestore && documentPresent.current !== false;
    const retainedArtifact = React.useRef(props.currentArtifact);
    const artifact = activeArtifact && (!retainedArtifact.current || activeArtifact.seq >= retainedArtifact.current.seq)
        ? activeArtifact : retainedArtifact.current;
    React.useEffect(() => { retainedArtifact.current = artifact; }, [artifact]);
    const readBinary = React.useCallback<typeof sync.fetchArtifactBinary>(async (artifactId, reference, signal) => {
        const { readArtifactBinaryForAccount } = await import('@/sync/ops/actions/actionAccountContext');
        return readArtifactBinaryForAccount(scope, artifactId, reference, signal);
    }, [scope]);
    const rowDensity = useItemDensityInputs().resolved;
    const listColors = React.useMemo(() => ({ secondary: theme.colors.text.secondary, tertiary: theme.colors.text.tertiary, divider: theme.colors.border.subtle }),
        [theme.colors.border.subtle, theme.colors.text.secondary, theme.colors.text.tertiary]);
    const captionInset = React.useMemo(() => ({ paddingTop: (CAPTION_TOP_PX ?? 0) + ITEM_ROW_WITH_SUBTITLE_PADDING_VERTICAL_PX[rowDensity] }), [rowDensity]);
    const { width, fontScale } = useWindowWidthAndFontScale();
    const [bodyWidth, setBodyWidth] = React.useState<number | null>(null);
    const measureBody = React.useCallback((event: LayoutChangeEvent) => {
        setBodyWidth(event.nativeEvent.layout.width);
    }, []);
    const uiFontScale = useLocalSetting('uiFontScale');
    const textPresentation = useHappierTextPresentation({ textScale: uiFontScale });
    const effectiveTextScale = textPresentation.metricScale * (Platform.OS === 'web' ? 1 : fontScale);
    const sideBySide = (bodyWidth ?? width) / effectiveTextScale >= SIDE_BY_SIDE_MIN_WIDTH_PX;
    const sideBySideRef = React.useRef(sideBySide);
    sideBySideRef.current = sideBySide;
    const [state, setState] = React.useState<HistoryState | null>(null);
    const [selection, setSelection] = React.useState<HistorySelection | null>(null);
    const [restoring, setRestoring] = React.useState(false);
    /** Comparing pages and files: which of the two is on screen, in the same place. */
    const [comparedSide, setComparedSide] = React.useState<'version' | 'now'>('version');
    const [restoreFailure, setRestoreFailure] = React.useState<ArtifactActionFailure | null>(null);
    // A version whose bytes can no longer be read (the document is gone) has nothing to restore.
    const [unreadableBodyVersion, setUnreadableBodyVersion] = React.useState<number | null>(null);
    const [refreshIntent, requestRefresh] = React.useReducer((intent: number) => intent + 1, 0);
    const artifactId = props.artifactId;
    const cachedBodyVersion = artifact?.bodyVersion;
    const compareFrom = props.compareFromBodyVersion;
    const history = state?.client === client && state.artifactId === artifactId ? state : null;
    const current = history?.data?.currentRevision?.bodyVersion ?? cachedBodyVersion;
    const historyFailure = history?.failure ?? null;
    const selected = selection?.client === client && selection.artifactId === artifactId ? selection.bodyVersion : null;
    const historyRevisions = history?.data?.revisions;
    const derivedHistory = React.useMemo(() => {
        if (!historyRevisions) {
            return {
                earlier: [] as Revision[],
                currentRevision: undefined as Revision | undefined,
                hasCompareFrom: false,
            };
        }
        const earlier: Revision[] = [];
        let currentRevision: Revision | undefined;
        let hasCompareFrom = false;
        for (const revision of historyRevisions) {
            if (revision.bodyVersion === compareFrom) hasCompareFrom = true;
            if (revision.bodyVersion === current) currentRevision = revision;
            else earlier.push(revision);
        }
        return { earlier, currentRevision, hasCompareFrom };
    }, [compareFrom, current, historyRevisions]);
    const localCommandEntries = React.useMemo(() => derivedHistory.earlier.map(revision => ({
        key: `version:${revision.bodyVersion}`,
        title: t('artifacts.browser.history.version', { n: revision.bodyVersion }),
        invoke: () => setSelection({ client, artifactId, bodyVersion: revision.bodyVersion }),
    })), [artifactId, client, derivedHistory.earlier]);
    const revisionCommands = useCurrentUiContextLocalCommands(localCommandEntries, { foregroundOverlay: true, contextKey: artifactId, unbound: 'local' });
    const historyWriters = history?.data?.historyWriters;
    const writersByVersion = React.useMemo(() =>
        new Map(historyWriters?.map(writer => [writer.bodyVersion, writer])), [historyWriters]);
    const handleSelectVersion = React.useCallback((bodyVersion: number) => {
        void revisionCommands.invoke(`version:${bodyVersion}`);
    }, [revisionCommands]);

    React.useEffect(() => {
        let active = true;
        setState(previous => ({ client, artifactId,
            data: previous?.client === client && previous.artifactId === artifactId ? previous.data : null,
            loading: true, failure: null }));
        void client.listRevisions(artifactId).then(outcome => {
            if (!active) return;
            if (!outcome.ok) {
                setState(previous => previous ? { ...previous, loading: false, failure: outcome.failure } : previous);
                return;
            }
            const revisions: Revision[] = outcome.value.revisions
                .map((row): Revision => ('body' in row ? row : { ...row, body: null }))
                .sort((a, b) => b.bodyVersion - a.bodyVersion);
            const { currentRevision, retentionCount, historyWriters } = outcome.value;
            setState({ client, artifactId, data: { revisions, retentionCount, currentRevision, historyWriters }, loading: false, failure: null });
            const earlier = revisions.filter(revision => revision.bodyVersion !== (currentRevision?.bodyVersion ?? cachedBodyVersion));
            setSelection(previous => {
                if (previous?.client === client && previous.artifactId === artifactId
                    && earlier.some(revision => revision.bodyVersion === previous.bodyVersion)) return previous;
                // Opened to compare: the version the reader reviewed leads, on a phone too.
                if (compareFrom !== undefined && earlier.some(revision => revision.bodyVersion === compareFrom))
                    return { client, artifactId, bodyVersion: compareFrom };
                return sideBySideRef.current && earlier[0] ? { client, artifactId, bodyVersion: earlier[0].bodyVersion } : null;
            });
        });
        return () => { active = false; };
    }, [client, artifactId, compareFrom, cachedBodyVersion, refreshIntent]);

    const restore = React.useCallback(async (bodyVersion: number) => {
        if (!artifact || artifact.bodyVersion === undefined) return;
        setRestoring(true);
        setRestoreFailure(null);
        const restoreInput = {
            artifactId: props.artifactId,
            bodyVersion,
            expectedRevision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion },
        };
        const kind = (artifact.rawHeader ?? artifact.header)?.kind;
        const outcome = kind === DESIGN_WORK_ARTIFACT_KIND_V1
            ? await client.restoreDesignRevision(restoreInput)
            : await client.restoreRevision(restoreInput);
        if ('approvalId' in outcome) {
            props.onClose();
            if (scope) router.push(`/inbox/approvals/${encodeURIComponent(outcome.approvalId)}?serverId=${encodeURIComponent(scope.serverId)}` as never);
            return;
        }
        if (outcome.ok) {
            // The captured Account Action has already published its acknowledged head.
            props.onClose();
            return;
        }
        setRestoring(false);
        // The person's own No is their answer, not a failed restore.
        if (outcome.failure.code !== 'approval_canceled') setRestoreFailure(outcome.failure);
    }, [artifact, client, props, router, scope]);

    if (!history?.data && history?.failure) {
        return (
            <View style={styles.root} testID="artifact-history" onLayout={measureBody}>
                <SurfaceStateCard
                    testID="artifact-history:failed"
                    kind="error"
                    title={resolveActionExecutionFailureTitle(history.failure, t('artifacts.browser.history.loadFailed'))}
                    reason={resolveActionExecutionErrorMessage(history.failure, '', { safeToRetry: true }) || undefined}
                    diagnosticCode={history.failure.code}
                    action={{ label: t('common.retry'), onPress: requestRefresh }}
                    accessibilitySemantics="alert"
                />
            </View>
        );
    }
    if (!history?.data) {
        // Keep the measured View mounted from loading through content. React Native Web
        // observes layout on mount; attaching onLayout only after the read misses that subscription.
        return <View style={styles.root} testID="artifact-history" onLayout={measureBody}>
            <View style={styles.placeholder}>
                <SurfaceStateCard testID="artifact-history:loading" kind="loading" title={t('common.loading')} accessibilitySemantics="status" />
            </View>
        </View>;
    }

    const cachedCurrent = artifact?.bodyVersion === current ? artifact : undefined;
    const currentProvenance = derivedHistory.currentRevision?.provenance ?? cachedCurrent?.provenance;
    const currentAuthor = readArtifactHistoryAuthorV1(current === undefined ? undefined : writersByVersion.get(current), {
        provenance: currentProvenance,
    });
    const earlier = derivedHistory.earlier;
    const chosen = earlier.find((revision) => revision.bodyVersion === selected) ?? (sideBySide ? earlier[0] ?? null : null);
    const versionNumber = (revision: Revision) => revision.bodyVersion;
    const currentBody = history.data.currentRevision?.body ?? derivedHistory.currentRevision?.body ?? artifact?.body ?? null;
    const compareUnavailableReason = compareFrom === undefined ? null
        : currentBody === null ? 'artifacts.browser.history.compareCurrentUnavailable'
            : !derivedHistory.hasCompareFrom
                ? 'artifacts.browser.history.compareReviewedUnavailable' : null;

    // Words are compared as words; a page, a picture or a file is looked at in turn, in the same place.
    const compares = compareFrom !== undefined && !compareUnavailableReason && chosen !== null && chosen.body !== null && currentBody !== null;
    const comparesText = compares && typeof chosen.body === 'string' && typeof currentBody === 'string'
        && !isArtifactHtmlHeaderV1(artifact?.rawHeader ?? artifact?.header);
    // Only a document has a page for one version; a memory or a prompt is read where it lives.
    const opensElsewhere = !artifact || !opensInArtifactView(artifact);
    const comparesBySide = compares && !comparesText && current !== undefined;
    const showsNow = comparesBySide && comparedSide === 'now';
    const shownBody = showsNow ? currentBody : chosen?.body ?? null;
    const list = (
        <HistoryVersionList
            sideBySide={sideBySide}
            title={t('artifacts.browser.history.versionsLabel')}
            currentTitle={t('artifacts.browser.history.current')}
            currentSavedAt={artifact?.updatedAt}
            currentAuthor={currentAuthor}
            currentRestoredFrom={currentProvenance?.restoredFromBodyVersion}
            currentAccepted={current !== undefined && props.acceptedVersions?.has(current) === true}
            currentLabel={t('artifacts.browser.history.now')}
            retentionLabel={earlier.length === 0 ? t('artifacts.browser.history.empty') : t('artifacts.browser.history.keeps', { count: history.data.retentionCount })}
            earlier={earlier}
            writersByVersion={writersByVersion}
            acceptedVersions={props.acceptedVersions}
            selectedVersion={chosen?.bodyVersion ?? null}
            onSelectVersion={handleSelectVersion}
            colors={listColors}
            host={sideBySide ? HISTORY_PANE_HOST : HISTORY_LIST_HOST}
        />
    );

    const preview = chosen ? (
        <View style={sideBySide ? [styles.previewColumn, captionInset] : styles.previewStacked} testID="artifact-history:preview">
            {!sideBySide ? (
                <RoundButton
                    testID="artifact-history:versions"
                    size="small"
                    display="inverted"
                    title={t('artifacts.browser.history.versionsLabel')}
                    leading={<Icon name="caret-left" size={14} color={theme.colors.text.secondary} />}
                    textStyle={{ color: theme.colors.text.secondary }}
                    // Back to the list leads the column, on the text edge, never centred over the preview.
                    style={styles.backToVersions}
                    onPress={() => setSelection(null)}
                />
            ) : null}
            <View style={styles.previewHead}>
                {comparesBySide ? <SegmentedTabBar
                    testIDPrefix="artifact-history:compare"
                    accessibilityLabel={t('artifacts.browser.history.compareLatest')}
                    tabs={[{ id: 'version', label: t('artifacts.browser.history.version', { n: versionNumber(chosen) }) },
                        { id: 'now', label: t('artifacts.browser.history.now') }]}
                    activeTabId={comparedSide}
                    onSelectTab={setComparedSide}
                /> : <Text style={[styles.caption, styles.previewCaption]}>
                    <VersionSavedLine n={versionNumber(chosen)} at={chosen.createdAt} />
                </Text>}
                {/* Its own page: a link to exactly this version, with its Download. */}
                {scope && chosen.bodyVersion !== compareFrom && !opensElsewhere ? <RoundButton
                    testID="artifact-history:open"
                    size="small"
                    display="inverted"
                    title={t('artifacts.browser.history.openVersion')}
                    textStyle={{ color: theme.colors.text.secondary }}
                    onPress={() => {
                        props.onClose();
                        router.push(artifactViewRoute(artifactId, { serverId: scope.serverId, bodyVersion: chosen.bodyVersion }) as never);
                    }}
                /> : null}
            </View>
            <ScrollView style={styles.previewScroll} contentContainerStyle={styles.previewScrollContent}>
                {comparesText
                    ? <ProseDiffViewer mode="text" testID="artifact-history:changes" oldText={chosen.body as string} newText={currentBody as string}
                        prose={{ oldLabel: t('artifacts.browser.history.version', { n: versionNumber(chosen) }), newLabel: t('artifacts.browser.history.now') }} />
                    : shownBody === null ? <Text style={styles.caption}>{t('artifacts.noContent')}</Text>
                        : <ArtifactVersionBody artifact={{ id: artifactId, title: artifact?.title ?? null, headerVersion: artifact?.headerVersion ?? 0,
                            header: artifact?.header, rawHeader: artifact?.rawHeader }}
                            bodyVersion={showsNow ? current : chosen.bodyVersion} body={shownBody} readBytes={readBinary} scope={client.scope}
                            previousPictureMayRemain={(showsNow ? currentProvenance : chosen.provenance)?.previousPictureMayRemain}
                            onReadFailedForGood={showsNow ? undefined : () => setUnreadableBodyVersion(chosen.bodyVersion)} />}
            </ScrollView>
        </View>
    ) : null;

    return (
        <View style={styles.root} testID="artifact-history" onLayout={measureBody}>
            {history.loading || history.failure ? (
                <SurfaceFreshnessLine
                    testID={history.loading ? 'artifact-history:refreshing' : 'artifact-history:stale'}
                    reason={history.loading ? t('common.loading') : resolveActionExecutionErrorMessage(history.failure, t('artifacts.browser.history.loadFailed'), { safeToRetry: true })}
                    busy={history.loading}
                    tone={history.failure ? 'warning' : 'neutral'}
                    actions={historyFailure ? [
                        { label: t('common.retry'), onPress: requestRefresh },
                        { label: t('approvals.technicalDetails'), onPress: () => showActionFailureDetails(presentArtifactActionFailure(historyFailure, '')) },
                    ] : undefined}
                />
            ) : null}
            {compareUnavailableReason ? (
                <SurfaceStateCard
                    testID="artifact-history:compare-unavailable"
                    kind="unavailable"
                    layout="inline"
                    replacesContent={false}
                    title={t('artifacts.browser.history.compareUnavailable')}
                    reason={t(compareUnavailableReason)}
                    accessibilitySemantics="status"
                />
            ) : null}
            {props.memoryReceipt ? <RetainedMemoryChanges receipt={props.memoryReceipt} revisions={history.data.revisions} /> : null}
            <View style={sideBySide ? styles.columns : styles.stack}>
                {sideBySide || chosen === null ? (
                    <ScrollView style={sideBySide ? styles.listPane : styles.previewScroll}
                        contentContainerStyle={sideBySide ? styles.listPaneContent : undefined}>
                        {list}
                    </ScrollView>
                ) : null}
                {preview}
            </View>
            {chosen && ((canRestore && unreadableBodyVersion !== chosen.bodyVersion) || restoreFailure) ? (
                <View style={[styles.footer, !sideBySide ? styles.footerStacked : null]}>
                    {restoreFailure ? (
                        <SurfaceStateCard
                            testID="artifact-history:restore-failed"
                            kind="error"
                            layout="inline"
                            replacesContent={false}
                            title={resolveActionExecutionErrorMessage(restoreFailure, t('artifacts.browser.history.restoreFailed'))}
                            diagnosticCode={restoreFailure.code}
                            accessibilitySemantics="alert"
                        />
                    ) : (
                        <Text style={[styles.note, !sideBySide ? styles.noteStacked : null]}>
                            {t('artifacts.browser.history.restoreNote')}
                        </Text>
                    )}
                    {canRestore && unreadableBodyVersion !== chosen.bodyVersion ? <RoundButton
                        testID="artifact-history:restore"
                        size="small"
                        title={t('artifacts.browser.history.restore', { n: versionNumber(chosen) })}
                        leading={<Icon name="arrow-arc-left" size={14} color={theme.colors.button.primary.tint} />}
                        loading={restoring}
                        onPress={() => { void restore(chosen.bodyVersion); }}
                    /> : null}
                </View>
            ) : null}
        </View>
    );
}

type HistoryModalProps = CustomModalInjectedProps & HistorySubject;

function ArtifactHistoryModal(props: HistoryModalProps): React.ReactElement {
    return <ArtifactHistoryContent artifactId={props.artifactId} client={props.client} currentArtifact={props.currentArtifact} canRestore={props.canRestore}
        compareFromBodyVersion={props.compareFromBodyVersion} memoryReceipt={props.memoryReceipt}
        acceptedVersions={props.acceptedVersions} onClose={props.onClose} />;
}

/** `compareFromBodyVersion` opens History on that version, showing its changes up to the current text. */
export function showArtifactHistorySheet(params: Readonly<{
    artifactId: string;
    /** The Doc's title; when the caller has not read it, the one the app already holds. */
    name?: string;
    /** Callers without an admitted Doc delegate to the retained artifact's access capability. */
    canRestore?: boolean;
    compareFromBodyVersion?: number;
    memoryReceipt?: MemoryReceipt;
    acceptedVersions?: ReadonlySet<number>;
    client?: ArtifactActionsClient;
    /** The caller's retained row belongs to the captured client, including a non-focused Home. */
    currentArtifact?: HistoryArtifact;
    /** Already admitted through this client's canonical Doc reader, including direct Discussion entry. */
    currentDoc?: CurrentDoc;
    commandBridge?: BaseModalConfig['commandBridge'];
}>): void {
    const state = getStorage().getState();
    const client = params.client ?? (state.profileScope ? createArtifactActionsClient(state.profileScope) : null);
    if (!client) return;
    const doc = params.currentDoc?.artifactId === params.artifactId ? params.currentDoc : undefined;
    const currentArtifact: HistoryArtifact | undefined = doc ? {
        id: doc.artifactId, title: typeof doc.header.title === 'string' ? doc.header.title : null, header: undefined, rawHeader: doc.header,
        headerVersion: doc.revision.headerVersion, bodyVersion: doc.revision.bodyVersion, body: doc.body,
        updatedAt: doc.updatedAt, provenance: doc.provenance, seq: doc.seq, access: doc.access,
    } : params.currentArtifact?.id === params.artifactId ? params.currentArtifact
        : areServerAccountScopesEqual(state.profileScope, client.scope) ? state.artifacts[params.artifactId] : undefined;
    Modal.show({
        commandBridge: params.commandBridge,
        component: ArtifactHistoryModal,
        props: { artifactId: params.artifactId, client, currentArtifact,
            canRestore: params.canRestore ?? readArtifactAccessCapabilities(currentArtifact).canEdit,
            ...(params.compareFromBodyVersion === undefined ? {} : { compareFromBodyVersion: params.compareFromBodyVersion }),
            ...(params.memoryReceipt === undefined ? {} : { memoryReceipt: params.memoryReceipt }),
            ...(params.acceptedVersions ? { acceptedVersions: params.acceptedVersions } : {}) },
        chrome: {
            kind: 'card',
            testID: 'artifact-history-modal',
            title: t('artifacts.browser.history.title'),
            subtitle: params.name ?? currentArtifact?.title ?? t('artifacts.untitled'),
            scrollHost: 'body',
            phonePresentation: 'fullscreen',
            bodyScroll: 'none',
            // A calm dialog in the middle of the window (lab A6), not a sheet that fills it; it keeps this size.
            dimensions: { width: 860, maxHeightRatio: 0.66, size: 'lg' },
        },
        closeOnBackdrop: true,
    });
}

const stylesheet = StyleSheet.create((theme) => ({
    root: {
        flex: 1,
        minHeight: 0,
        paddingBottom: theme.space.s16,
    },
    columns: {
        flex: 1,
        minHeight: 0,
        flexDirection: 'row',
    },
    stack: {
        flex: 1,
        minHeight: 0,
    },
    previewColumn: {
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        gap: theme.space.s6,
        paddingHorizontal: theme.space.s24,
    },
    previewStacked: {
        flex: 1,
        minHeight: 0,
        gap: theme.space.s10,
        paddingHorizontal: theme.space.s16,
    },
    backToVersions: {
        alignSelf: 'flex-start',
    },
    previewScroll: {
        flex: 1,
    },
    // A drawn version (a Design, a Workflow) fills the preview; longer text still scrolls.
    previewScrollContent: {
        flexGrow: 1,
    },
    // The list keeps its own width and hairline; the pane only scrolls it, at least as tall as the preview.
    listPane: {
        flexGrow: 0,
        flexShrink: 0,
    },
    listPaneContent: {
        flexGrow: 1,
        flexDirection: 'row',
    },
    memoryChanges: {
        flexGrow: 0,
        maxHeight: '40%',
    },
    memoryChangesContent: {
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s10,
        gap: theme.space.s10,
    },
    previewHead: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s6,
    },
    previewCaption: {
        flexShrink: 1,
    },
    caption: {
        fontSize: 12.5,
        color: theme.colors.text.tertiary,
        fontVariant: ['tabular-nums'],
    },
    footer: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: theme.space.s12,
        paddingHorizontal: theme.space.s16,
        paddingTop: 14,
        marginTop: 14,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.subtle,
    },
    footerStacked: {
        flexDirection: 'column',
        // A wrapping column sizes its line to the widest child (the note), so Restore stopped short of the edge.
        flexWrap: 'nowrap',
        alignItems: 'stretch',
    },
    note: {
        flex: 1,
        fontSize: 12.5,
        color: theme.colors.text.secondary,
    },
    noteStacked: {
        flexGrow: 0,
        flexShrink: 0,
        flexBasis: 'auto',
    },
    // Loading fills the body like the failure state does, so its state sits where the failure will.
    placeholder: {
        flex: 1,
        minHeight: 360,
    },
}));
