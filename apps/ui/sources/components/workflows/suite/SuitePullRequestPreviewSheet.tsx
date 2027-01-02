import { listWorkflowPullRequestPictures, renderWorkflowPullRequestComment } from '@happier-dev/protocol/workflows/workflowPullRequestReportV1';
import { createWorkflowRunRoute } from '@happier-dev/protocol/workflows/workflowRunRouteV1';
import { readWorkflowPullRequestPolicyV1 } from '@happier-dev/protocol/workflows/workflowV1';
import * as React from 'react';
import { Image, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import { useRecordingMedia } from '@/components/reviews/tryIt/ReviewTryItPlayer';
import { useStill } from '@/components/reviews/tryIt/useReviewTryItComparison';
import { resolvePublicShareApplicationUrl } from '@/components/sessions/sharing/publicShareApplicationUrl';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import type { FilePreviewSource } from '@/components/ui/media/useFilePreviewSource';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { keepWorkflowPullRequestChoices, tryWorkflowPullRequestChoices } from '@/sync/domains/workflows/workflowPullRequestChoices';
import { t } from '@/text';

import { useWorkflowPullRequestChoices } from '../editor/useWorkflowPullRequestChoices';
import { createWorkflowEditorReadable, useWorkflowEditorSelector, type WorkflowEditorReadable } from '../editor/workflowEditorDraftStore';
import { WorkflowRunStateMark } from '../presentation/WorkflowLifecycleStatus';
import { describeWorkflowSuiteTestStatus } from '../run/workflowSuiteResult';
import { describeMissingWorkflowTestFilm, type WorkflowTestFilm } from '../run/workflowTestFilm';
import { showSuiteSheet, SuiteSheetBody, type SuiteSheetFrame } from './SuiteSheet';
import { useSuiteRead } from './useSuiteRead';
import { formatRunMoment } from './WorkflowSuiteLastRuns';
import type { PreviewedRun, WorkflowPullRequestPreviewSource } from './workflowPullRequestPreviewSource';

/** The suite's last finished Run as its page knows it at this moment. */
export type WorkflowPullRequestPreviewRun =
    | Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'failed'; onRetry: () => void }>
    | Readonly<{ kind: 'none' }>
    | Readonly<{ kind: 'run'; startedAt: number; source: WorkflowPullRequestPreviewSource; onOpen: () => void;
        /** Whose pull requests start it ("owner/name"); null for a start that doesn't say. */
        repositories: readonly (string | null)[] }>;

export type SuitePullRequestPreviewTarget = Parameters<typeof useWorkflowPullRequestChoices>[0] & Readonly<{
    lastRun: WorkflowEditorReadable<WorkflowPullRequestPreviewRun>;
    /** Absent where this suite can't be run from here. */
    onRunNow?: () => void;
    testID: string;
}>;

const readLastRun = (run: WorkflowPullRequestPreviewRun) => run;
const readWritten = (draft: WorkflowEditorDraft) => draft.pullRequests;
const AUDIENCE_WORDS = {
    private: 'workflowSuites.settings.previewPrivate', public: 'workflowSuites.settings.previewPublic',
    unknown: 'workflowSuites.settings.previewAudienceUnknown', checking: 'workflowSuites.settings.previewAudienceChecking',
} as const;
const STATUS_MARKS = { success: 'passed', failure: 'failed', error: 'not_set_up' } as const;

function PullRequestPreviewSheet(props: SuitePullRequestPreviewTarget & SuiteSheetFrame): React.ReactElement {
    const { draftStore, editable, lastRun, onChange, onClose, onRunNow, testID } = props;
    const run = useWorkflowEditorSelector(lastRun, readLastRun);
    const bottomSheet = useIsBottomSheet();
    // Trying a choice changes only what this sheet shows; the suite keeps its own until the person takes them over.
    const [tried] = React.useState(() => { const draft = draftStore.get(); return createWorkflowEditorReadable({ ...draft, pullRequests: tryWorkflowPullRequestChoices(draft.pullRequests) } as WorkflowEditorDraft); });
    const written = useWorkflowEditorSelector(draftStore, readWritten);
    const choices = useWorkflowEditorSelector(tried, readWritten);
    const kept = keepWorkflowPullRequestChoices(written, choices);
    const shown = readWorkflowPullRequestPolicyV1(choices);
    const onlyTrying = shown.comment !== 'off' && shown.pictures !== 'none' && readWorkflowPullRequestPolicyV1(written).pictures === 'none';
    const keep = () => {
        const { pullRequests: before, ...draft } = draftStore.get();
        const next = keepWorkflowPullRequestChoices(before, tried.get().pullRequests);
        if (next !== null) onChange(next.pullRequests === undefined ? draft : { ...draft, pullRequests: next.pullRequests });
        onClose();
    };
    const keepRef = React.useRef(keep);
    keepRef.current = keep;
    const canKeep = editable && run.kind !== 'none';
    const nothingToKeep = kept === null;
    const title = t('workflowSuites.settings.preview');
    const subtitle = run.kind === 'run' ? t('workflowSuites.settings.previewFrom', { when: formatRunMoment(run.startedAt, Date.now()) }) : null;
    const runNow = run.kind === 'none' && onRunNow !== undefined ? () => { onClose(); onRunNow(); } : null;
    const footer = React.useMemo(() => canKeep ? <ModalCardFooterActions cancel={{ onPress: onClose, title: t('common.close'), testID: `${testID}-close` }}>
        <RoundButton testID={`${testID}-keep`} title={t('workflowSuites.settings.previewKeep')} disabled={nothingToKeep} onPress={() => keepRef.current()} />
    </ModalCardFooterActions> : runNow === null
        // A phone's sheet closes at its head.
        ? bottomSheet ? undefined : <ModalCardFooterActions><RoundButton testID={`${testID}-close`} display="secondary" title={t('common.close')} onPress={onClose} /></ModalCardFooterActions>
        : <ModalCardFooterActions cancel={{ onPress: onClose, title: t('common.close'), testID: `${testID}-close` }}>
            <RoundButton testID={`${testID}-run-now`} title={t('workflows.editor.runNow')} onPress={runNow} />
        </ModalCardFooterActions>, [bottomSheet, canKeep, nothingToKeep, onClose, onRunNow, runNow === null, testID]);
    return (
        <SuiteSheetBody setChrome={props.setChrome} title={title} subtitle={subtitle} width="rows" testID={testID} footer={footer}>
            {run.kind === 'none' ? null : <View style={styles.posted}>
                <ItemGroup header="none" constrainToContentWidth={false}>
                    <PullRequestChoiceRows draftStore={tried} onChange={tried.set} editable testIDPrefix={testID} notes={false} />
                </ItemGroup>
                {onlyTrying ? <Text testID={`${testID}-trying`} variant="meta" style={styles.quiet}>{t('workflowSuites.settings.previewTrying')}</Text> : null}
            </View>}
            {run.kind === 'run' ? <RunPreview key={run.source.runId} draftStore={tried} source={run.source} repositories={run.repositories} testID={testID}
                onOpenRun={() => { onClose(); run.onOpen(); }} />
                : run.kind === 'none' ? <SurfaceStateCard testID={`${testID}-no-run`} kind="empty" layout="inline"
                    title={t('workflowSuites.settings.previewNoRun')} reason={t('workflowSuites.settings.previewNoRunNote')} />
                    : <ItemGroup header="none" constrainToContentWidth={false}><ItemLoadStateRows testID={`${testID}-${run.kind}`}
                        state={run.kind === 'loading' ? run : { kind: 'failed', reason: t('workflowSuites.page.runsUnavailable'), onRetry: run.onRetry }} /></ItemGroup>}
        </SuiteSheetBody>
    );
}

/** The two choices as rows. The page explains each; the preview shows what they do instead. */
export function PullRequestChoiceRows({ notes, ...target }: Parameters<typeof useWorkflowPullRequestChoices>[0] & Readonly<{ notes: boolean }>): React.ReactElement {
    return <>{useWorkflowPullRequestChoices(target).map(({ key, label, note, control }) => (
        <Item key={key} testID={`${target.testIDPrefix}-${key}-row`} title={label} {...(note === null || !notes ? {} : { subtitle: note, subtitleLines: 0 })}
            rightElement={control} accessoryLayout="adaptive" showChevron={false} mode="info" />
    ))}</>;
}

type RunPreviewProps = Readonly<{ draftStore: SuitePullRequestPreviewTarget['draftStore']; source: WorkflowPullRequestPreviewSource;
    repositories: readonly (string | null)[]; onOpenRun: () => void; testID: string }>;

function RunPreview(props: RunPreviewProps): React.ReactElement {
    const { testID } = props;
    const read = useSuiteRead(props.source.readRun);
    if (read.value === null) return <ItemGroup header="none" constrainToContentWidth={false}><ItemLoadStateRows testID={`${testID}-${read.error === null ? 'loading' : 'failed'}`}
        state={read.error === null ? { kind: 'loading' } : { kind: 'failed', reason: read.error, onRetry: read.retry }} /></ItemGroup>;
    return <PostedPreview {...props} run={read.value} />;
}

function PostedPreview(props: RunPreviewProps & Readonly<{ run: PreviewedRun }>): React.ReactElement {
    const { onOpenRun, repositories, run, source, testID } = props;
    const policy = useWorkflowEditorSelector(props.draftStore, (draft) => draft.pullRequests);
    const { runId } = source;
    const { serverId } = source.lifetime.scope;
    const report = React.useMemo(() => {
        const route = createWorkflowRunRoute(runId, serverId);
        return run.report(policy, resolvePublicShareApplicationUrl(route, serverId) ?? route);
    }, [policy, run, runId, serverId]);
    const pictures = React.useMemo(() => report === null ? [] : listWorkflowPullRequestPictures(report, policy).flatMap(({ title, recordId }) => {
        const filmId = run.filmRecordId(recordId);
        const test = report.tests.find((item) => item.recordId === recordId);
        return filmId === null ? [] : [{ filmId, title, name: test?.title ?? report.name }];
    }), [policy, report, run]);
    const audiences = useSuiteRead(React.useCallback((signal: AbortSignal) => Promise.all(repositories.map((name) => name === null ? null : source.readAudience(name, signal))), [repositories, source])).value;
    const { films, retry } = usePreviewFilms(source, pictures.map(({ filmId }) => filmId));
    const never = readWorkflowPullRequestPolicyV1(policy).comment === 'off';
    const status = report?.status ?? null;
    // A skipped Run says both in one place: why no test ran, and what that leaves on the pull request.
    const skipped = run.skipped === null ? null : [
        ...(run.skipped.reason === 'no_matching_tests' ? [t('workflowSuites.settings.previewNoMatchNote')] : []),
        ...(report?.comment ? [] : [t(status === null ? 'workflowSuites.settings.previewNothing' : 'workflowSuites.settings.previewNoComment'), t('workflowSuites.settings.previewCommentStays')]),
    ].join(' ');
    const words = run.skipped !== null ? null : never ? t(status === null ? 'workflowSuites.settings.previewNothing' : 'workflowSuites.settings.previewNever')
        : report?.comment === 'update_only' ? t('workflowSuites.settings.previewPassed')
            : report?.comment ? null : t('workflowSuites.settings.previewNoComment');
    // What the posted comment would hold, and the preview can't show.
    const passed = pictures.some(({ filmId }) => films.get(filmId)?.film?.status === 'dropped');
    const missing = pictures.flatMap(({ filmId, name }) => {
        const held = films.get(filmId);
        if (held === undefined || held.failed) return [];
        const reason = held.film === null ? 'workflowSuites.recording.notRecorded' as const : describeMissingWorkflowTestFilm(held.film);
        return reason === null ? [] : [{ filmId, words: `${name}: ${t(reason)}` }];
    });
    return <>
        {run.skipped === null ? null : <SurfaceStateCard testID={`${testID}-skipped`} kind="empty" layout="inline"
            title={run.skipped.reason === 'no_matching_tests' ? t('workflowSuites.settings.previewNoMatch') : run.skipped.words} {...(skipped ? { reason: skipped } : {})} />}
        {words === null ? null : <Text testID={`${testID}-verdict`} variant="meta" style={styles.quiet}>{words}</Text>}
        {!report?.comment ? null : <View style={styles.posted}>
            <View testID={`${testID}-readers`} style={styles.readers}>{repositories.map((repository, at) => <Text key={repository ?? ''} variant="meta" style={styles.quiet}>
                {repository === null ? t('workflowSuites.settings.previewNoRepository') : t(AUDIENCE_WORDS[audiences?.[at] ?? 'checking'], { repository })}
            </Text>)}</View>
            <SurfaceCard testID={`${testID}-comment`} padding="none" style={styles.card}>
                <View style={styles.author}><Text variant="meta" style={styles.quiet}>{t('workflowSuites.settings.previewAuthor')}</Text></View>
                <View style={styles.comment}>
                    <MarkdownView testID={`${testID}-text`} markdown={renderWorkflowPullRequestComment(report)} onLinkPress={() => { onOpenRun(); return true; }} selectable />
                    {pictures.map(({ filmId, name, title }) => {
                        const held = films.get(filmId);
                        const film = held?.film ?? null;
                        if (held !== undefined && !held.failed && film?.status !== 'kept') return null;
                        return <View key={filmId} testID={`${testID}-picture-${filmId}`} style={styles.picture}>
                            <MarkdownView markdown={title} />
                            {held?.failed ? <PictureUnread testID={`${testID}-picture-${filmId}`} onRetry={() => retry(filmId)} />
                                : film?.status === 'kept' ? <FilmPicture film={film} atMs={run.pictureAtMs(filmId, film)} name={name} source={source} testID={`${testID}-picture-${filmId}`} />
                                    : <PictureLoading />}
                        </View>;
                    })}
                </View>
            </SurfaceCard>
            {passed ? <Text testID={`${testID}-passed-pictures`} variant="meta" style={styles.quiet}>{t('workflowSuites.settings.previewPassedPictures')}</Text> : null}
            {missing.map((item) => <Text key={item.filmId} testID={`${testID}-missing-${item.filmId}`} variant="meta" style={styles.quiet}>{item.words}</Text>)}
        </View>}
        {status === null ? null : <ItemGroup title={t('workflowSuites.settings.previewStatus')} constrainToContentWidth={false}>
            <Item testID={`${testID}-status`} mode="info" showChevron={false} title="Happier checks" subtitle={report!.description} subtitleLines={0}
                icon={<WorkflowRunStateMark presentation={describeWorkflowSuiteTestStatus(STATUS_MARKS[status])} />} />
        </ItemGroup>}
    </>;
}

type HeldFilm = Readonly<{ film: WorkflowTestFilm | null; failed: boolean }>;
const NO_FILMS: ReadonlyMap<string, HeldFilm> = new Map();

/** What each pictured test kept of its film. An answer stays while the choices change, so going back to one shows at once. */
function usePreviewFilms(source: WorkflowPullRequestPreviewSource, ids: readonly string[]) {
    const [films, setFilms] = React.useState(NO_FILMS);
    const wanted = ids.filter((id) => !films.has(id)).join('\n');
    const asked = React.useRef(new Set<string>());
    const open = React.useRef<AbortController | null>(null);
    React.useEffect(() => {
        const controller = new AbortController();
        open.current = controller;
        asked.current.clear();
        return () => controller.abort();
    }, [source]);
    React.useEffect(() => {
        const signal = open.current?.signal;
        if (wanted === '' || signal === undefined) return;
        for (const id of wanted.split('\n')) {
            if (asked.current.has(id)) continue;
            asked.current.add(id);
            const hold = (held: HeldFilm) => { if (!signal.aborted) setFilms((current) => new Map(current).set(id, held)); };
            source.readFilm(id, signal).then((film) => hold({ film, failed: false }), () => hold({ film: null, failed: true }));
        }
    }, [source, wanted]);
    const retry = React.useCallback((id: string) => {
        asked.current.delete(id);
        setFilms((current) => new Map([...current].filter(([held]) => held !== id)));
    }, []);
    return { films, retry };
}

/** The frame a posted comment shows, taken from the film the Run kept. */
function FilmPicture(props: Readonly<{ film: Extract<WorkflowTestFilm, { status: 'kept' }>; atMs: number; name: string; source: WorkflowPullRequestPreviewSource; testID: string }>): React.ReactElement {
    const { source } = props;
    const { download } = props.film;
    const file = React.useMemo((): FilePreviewSource => ({
        kind: 'resource', id: JSON.stringify(['workflow-run-film', source.lifetime.scope.serverId, source.lifetime.scope.accountId, source.runId, download.blobId]),
        name: download.blobId, lifetime: source.lifetime, readBytes: (signal) => source.readFile(download, signal),
    }), [download, source]);
    const media = useRecordingMedia(file, { cacheKey: download.sha256, mimeType: download.mime, sizeBytes: download.sizeBytes }, true);
    const still = useStill(media.uri, props.atMs);
    if (media.failed || still?.picture === null) return <PictureUnread testID={props.testID} {...(media.failed ? { onRetry: media.retry } : {})} />;
    if (!still?.picture) return <PictureLoading />;
    const ratio = still.size ? still.size.width / still.size.height : PICTURE_RATIO;
    return <Image testID={`${props.testID}-image`} source={{ uri: still.picture }} accessibilityLabel={props.name} resizeMode="contain"
        style={[styles.frame, { aspectRatio: ratio, maxWidth: PICTURE_MAX_HEIGHT * ratio }]} />;
}

const PictureLoading = () => <View accessibilityLabel={t('common.loading')} style={[styles.frame, { aspectRatio: PICTURE_RATIO }]} />;
const PictureUnread = (props: Readonly<{ testID: string; onRetry?: () => void }>) => <SurfaceStateCard testID={`${props.testID}-unread`} size="line" kind="error"
    title={t('workflowSuites.settings.previewPictureUnread')} {...(props.onRetry ? { action: { label: t('common.retry'), onPress: props.onRetry } } : {})} />;

/** A laptop's window, until the frame says its own size. */
const PICTURE_RATIO = 16 / 10;
/** A phone's tall frame stands whole in the sheet. */
const PICTURE_MAX_HEIGHT = 420;

export const showSuitePullRequestPreview = (target: SuitePullRequestPreviewTarget): void =>
    showSuiteSheet(PullRequestPreviewSheet, { title: t('workflowSuites.settings.preview'), subtitle: null, width: 'rows' }, target);

const styles = StyleSheet.create((theme) => ({
    quiet: { color: theme.colors.text.secondary },
    posted: { gap: theme.space.s8 },
    readers: { gap: theme.space.s4 },
    card: { overflow: 'hidden' },
    author: { paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s8, backgroundColor: theme.colors.surface.inset,
        borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default },
    comment: { paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s12, gap: theme.space.s12 },
    picture: { gap: theme.space.s8 },
    frame: { width: '100%', borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.surface.inset,
        // A light window on a light card still ends somewhere.
        borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default },
}));
