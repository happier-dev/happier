import * as React from 'react';
import { APP_FEATURE_PAGE_FOLDER } from '@happier-dev/protocol/qa/appFeaturePageV1';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ReviewTryItRecordingV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import type { ImageRectV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { BrowserStreamedTarget } from '@/components/browser/adapters/BrowserStreamedTarget';
import { useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import { useSessionWorkspaceNotShared, useSessionWorkspacePreviewTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import type { PageHeaderPrimaryAction } from '@/components/ui/layout/PageHeader';
import type { FilePreviewSource } from '@/components/ui/media/useFilePreviewSource';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { leafFolderName } from '@/utils/path/pathUtils';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { workspaceFileSystemTargetFromScope } from '@/sync/ops/workspaceFileSystem/workspaceTarget';

import { readAppFeatureMoments, resolveAppFeatureEvidence, type AppFeatureSource } from './appFeatureEvidence';
import { readAppMapDraft, writeAppMapDraft, type AppFeaturePictureChoice, type AppMapEdit } from './appMapDraft';
import { AppMapKeepSheet, keepSheetChrome } from './AppMapKeepSheet';
import { AppMapMaking } from './AppMapMaking';
import { AppMapOutcome } from './AppMapOutcome';
import type { AppMapItem } from './AppMapPicture';
import { AppMapPictureSheet, pictureSheetChrome, type AppMapPictureOption } from './AppMapPictureSheet';
import { AppMapProposal } from './AppMapProposal';
import { createAppMapProposal, effectiveAppMapEdits, type AppMapFeature, type ExistingAppFeaturePage } from './appMapProposal';
import type { AppMapFile, AppMapWriter, AppMapWriteResult, AppMapWriteWay } from './appMapWriter';
import { readExistingAppFeaturePages, type ExistingAppFeaturePagesRead } from './readExistingAppFeaturePages';
import { useAppMapExploration, type AppMapFound } from './useAppMapExploration';
import { useAppMapWriter } from './useAppMapWriter';
import { useAppMapPictures } from './useAppMapPictures';
import { useTesterScreen } from './useTesterScreen';
import type { TilePlaces } from './useTileGlide';

type Round = ReviewArtifactV1['rounds'][number];
type ReadPart = (sessionId: string, crop: ImageRectV1) => Promise<Uint8Array | null>;

export type AppMapReviewProps = Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    reviewId: string;
    title: string;
    round: Round | undefined;
    workflowRunId: string | null;
    /** This round may be going through the app: only testers, no code to compare. */
    enabled: boolean;
    /** The page is the one in front; behind another one nothing is read or streamed. */
    active: boolean;
    nameOf: (reviewerId: string) => string;
    stop: PageHeaderPrimaryAction | null;
    /** What offers `stop`; it stays mounted with either page. */
    stopWatch: React.ReactNode;
    /** Why a round that didn't get to its end stopped; empty when there is nothing more to say. */
    stopped: string | null;
    writer?: AppMapWriter | null;
    /** The Review as every other round shows it. */
    children: React.ReactNode;
}>;

/**
 * The page of a round that goes through the whole app: the live screen with the map filling beside it, then everything it
 * found, to correct and keep. A round explores once a tester has reported a feature of the app from its Session.
 */
export function AppMapReview(props: AppMapReviewProps) {
    const readPart = React.useRef<ReadPart | null>(null);
    const { found, testers } = useAppMapExploration({ lifetime: props.lifetime, round: props.round, workflowRunId: props.workflowRunId, enabled: props.enabled && props.active, readPart });
    // The one switch between the two pages. A stored fact about the round would take its place here.
    const explores = props.enabled && found.length > 0;
    if (!explores || !props.lifetime || !props.round) return <>{props.children}</>;
    return <ExploredApp key={`${props.reviewId}:${props.round.ordinal}`} {...props} round={props.round} lifetime={props.lifetime} found={found} testerSessionId={found.at(-1)?.tester.sessionId ?? testers.at(-1)?.sessionId ?? null} readPart={readPart} />;
}

const dayOf = (ms: number) => { const day = new Date(ms); return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`; };
const NO_EXISTING: readonly ExistingAppFeaturePage[] = [];
const SAVED = 'saved';

function ExploredApp(props: AppMapReviewProps & Readonly<{ round: Round; lifetime: ServerAccountScopeLifetime; found: readonly AppMapFound[]; testerSessionId: string | null; readPart: React.RefObject<ReadPart | null> }>) {
    const { found, lifetime, readPart, reviewId, round, testerSessionId } = props;
    const { scope } = lifetime;
    const router = useRouter();
    const running = round.state === 'running';
    const [phase, setPhase] = React.useState<Readonly<{ making: boolean; from: TilePlaces | null }>>(() => ({ making: running, from: null }));
    const [written, setWritten] = React.useState<Extract<AppMapWriteResult, { kind: 'committed' | 'pull_request' }> | null>(null);

    const live = useTesterScreen({ sessionId: testerSessionId, serverId: scope.serverId, enabled: props.active && phase.making && running });
    React.useEffect(() => {
        readPart.current = (sessionId, crop) => sessionId === testerSessionId ? live.readPart(crop) : Promise.resolve(null);
        return () => { readPart.current = null; };
    }, [live.readPart, readPart, testerSessionId]);

    // A Review opened from a list finds its tester's Session not loaded yet, and the project's folder is in there.
    useHydrateSession(testerSessionId ?? '', 'AppMapReview.testerSession', { serverId: scope.serverId, hydrateMessages: false });
    const target = useSessionWorkspacePreviewTarget(testerSessionId, scope.serverId);
    const notShared = useSessionWorkspaceNotShared(testerSessionId ?? '', scope.serverId);
    const unreachable = target?.status === 'unavailable' && !notShared;
    const project = target?.status === 'ready' ? target : null;
    const projectScope = React.useMemo(() => project ? { serverId: project.serverId, machineId: project.machineId, rootPath: project.rootPath, ...(project.workspace ? { workspace: project.workspace } : {}) } : null,
        [project?.machineId, project?.rootPath, project?.serverId, project?.workspace]); // eslint-disable-line react-hooks/exhaustive-deps
    const [attempt, setAttempt] = React.useState(0);
    const resolved = useAppMapWriter({ lifetime, scope: projectScope, active: props.active && !phase.making && props.writer === undefined, attempt });
    const writer = props.writer === undefined ? resolved.writer : props.writer;
    const appName = (projectScope && leafFolderName(projectScope.rootPath)) || props.title;

    const [existing, setExisting] = React.useState<ExistingAppFeaturePagesRead | null>(null);
    React.useEffect(() => {
        if (phase.making || !projectScope) return undefined;
        const controller = new AbortController();
        setExisting(null);
        readExistingAppFeaturePages(workspaceFileSystemTargetFromScope(projectScope), controller.signal)
            .then(read => { if (!controller.signal.aborted) setExisting(read); }, () => undefined);
        return () => controller.abort();
    }, [attempt, phase.making, projectScope]);
    const pages = existing?.state === 'ready' ? existing.pages : NO_EXISTING;
    const existingUnread = existing?.state === 'ready' ? Boolean(existing.unreadable)
        : existing?.reason === 'unreadable';
    const canKeep = existing?.state === 'ready' && !existingUnread;

    const [edits, setEdits] = React.useState<readonly AppMapEdit[]>(() => readAppMapDraft(scope, reviewId));
    const latest = React.useRef(edits);
    const change = useEventCallback((next: readonly AppMapEdit[]) => { latest.current = next; setEdits(next); writeAppMapDraft(scope, reviewId, next); });
    const edit = useEventCallback((next: Exclude<AppMapEdit, { kind: 'undo' }>, said?: Readonly<{ text: string; emphasis: string }>) => {
        const before = effectiveAppMapEdits(latest.current).length;
        change([...latest.current, next]);
        if (!said) return;
        publishPresentationNotice({ key: `app-map:${reviewId}`, severity: 'info', message: said.text, emphasis: said.emphasis, undo: { label: t('common.undo'), run: () => {
            // What was changed since belongs to it: the name two joined features got.
            const steps = Math.max(0, effectiveAppMapEdits(latest.current).length - before);
            change([...latest.current, ...Array.from({ length: steps }, () => ({ kind: 'undo' as const }))]);
        } } });
    });

    const reports = round.reviewerOutcomes;
    const evidence = React.useMemo(() => new Map(found.map(({ tester, update }) => {
        const report = reports?.find(({ reviewerId }) => reviewerId === tester.reviewerId)?.tryIt;
        const source: AppFeatureSource | null = report ? { address: { reviewId, roundOrdinal: round.ordinal, reviewerId: tester.reviewerId }, sessionId: tester.sessionId, report } : null;
        return [update.discovery.page.name, { update, source, own: source ? resolveAppFeatureEvidence(update, source) : {} }];
    })), [found, reports, reviewId, round.ordinal]);
    const recordings = React.useMemo(() => {
        const byId = new Map<string, ReviewTryItRecordingV1>();
        if (!phase.making) for (const { reviewerId, tryIt } of reports ?? []) if (found.some(({ tester }) => tester.reviewerId === reviewerId)) {
            for (const recording of tryIt?.recordings ?? []) if (recording.mediaRef?.mediaKind === 'video') byId.set(recording.recordingId, recording);
        }
        return [...byId.values()];
    }, [found, phase.making, reports]);
    const pictures = useAppMapPictures(lifetime, recordings);

    const pictureDate = dayOf(round.finishedAt ?? round.startedAt);
    const proposal = React.useMemo(() => createAppMapProposal({ existing: pages, edits, pictureDate, discoveries: found.map(({ update: { discovery } }, index) => {
        const { own } = evidence.get(discovery.page.name)!;
        const shows = own.cover && !pictures.failed.has(own.cover.recording.recordingId);
        return { page: { ...discovery.page, order: discovery.page.order ?? index + 1, ...(own.recording ? { recording: own.recording } : {}) }, ...(shows && discovery.picture ? { cover: discovery.picture } : {}) };
    }) }), [edits, evidence, found, pages, pictureDate, pictures.failed]);

    /** The frame a chosen picture stands for: in the feature's own recording, or in one it was joined with. */
    const coverOf = React.useCallback((names: readonly string[], choice: AppFeaturePictureChoice | undefined) => {
        if (!choice) return null;
        for (const name of names) {
            const item = evidence.get(name);
            const cover = item?.source ? resolveAppFeatureEvidence(item.update, item.source, choice).cover : undefined;
            if (cover) return cover;
        }
        return null;
    }, [evidence]);
    const namesOf = (feature: Pick<AppMapFeature, 'page' | 'joined'>) => [feature.page.name, ...(feature.joined ?? [])];
    const stills = React.useMemo(() => new Map(found.flatMap(({ still, update }): [string, FilePreviewSource][] => still ? [[update.discovery.page.name, { kind: 'bytes', bytes: still, name: 'picture.png' }]] : [])), [found]);
    const pictureOf = React.useCallback((feature: Pick<AppMapFeature, 'page' | 'cover' | 'joined'>): FilePreviewSource | null => {
        const cover = coverOf(namesOf(feature), feature.cover);
        if (cover) return pictures.sourceOf(cover);
        return feature.page.picture && !feature.cover && projectScope ? { kind: 'workspace', scope: projectScope, filePath: `${APP_FEATURE_PAGE_FOLDER}/${feature.page.picture.file}` } : null;
    }, [coverOf, pictures.sourceOf, projectScope]); // eslint-disable-line react-hooks/exhaustive-deps
    const items = React.useMemo((): AppMapItem[] => proposal.features.map(feature => ({ page: feature.page, joined: feature.joined !== undefined,
        picture: pictureOf(feature), still: stills.get(feature.page.name) ?? null })), [pictureOf, proposal.features, stills]);
    // While it goes on, only what was found is there: no corrections, and the pictures are the ones just taken.
    const filling = React.useMemo((): AppMapItem[] => found.map(({ update: { discovery: { page } } }, index) => ({ page: { ...page, order: page.order ?? index + 1 }, joined: false, picture: stills.get(page.name) ?? null })), [found, stills]);

    const partOf = React.useCallback((name: string) => {
        const crop = found.find(({ update }) => update.discovery.page.name === name)?.update.discovery.picture?.crop;
        const size = live.measuredOn;
        return crop && size ? { x: crop.x / size.width, y: crop.y / size.height, width: crop.width / size.width, height: crop.height / size.height } : null;
    }, [found, live.measuredOn]);

    const openPicture = useEventCallback((name: string) => {
        const feature = proposal.features.find(({ page }) => page.name === name);
        if (!feature) return;
        const names = namesOf(feature);
        const options = new Map<string, AppMapPictureOption>();
        const offer = (choice: AppFeaturePictureChoice | undefined) => {
            const cover = coverOf(names, choice);
            const source = cover && !pictures.failed.has(cover.recording.recordingId) ? pictures.sourceOf(cover) : null;
            if (!cover || !source) return null;
            const key = `${cover.recording.recordingId}:${cover.atMs}`;
            if (!options.has(key)) options.set(key, { key, choice, source });
            return key;
        };
        let current = offer(feature.cover);
        if (current === null && feature.page.picture) {
            const source = pictureOf(feature);
            if (source) { options.set(SAVED, { key: SAVED, choice: undefined, source }); current = SAVED; }
        }
        for (const from of names) {
            const item = evidence.get(from);
            offer(item?.update.discovery.picture);
            if (item?.source) readAppFeatureMoments(item.update, item.source).forEach(offer);
        }
        Modal.show({ component: AppMapPictureSheet, chrome: pictureSheetChrome(feature.page.title), props: { title: feature.page.title, words: feature.page.worksWhen, options: [...options.values()], current, writer,
            onUse: (choice: AppFeaturePictureChoice | null | undefined) => { if (choice !== undefined) edit({ kind: 'picture', name, cover: choice }); } } });
    });

    const covers = proposal.pagesToWrite.filter(({ cover }) => cover !== undefined).length;
    const write = async (way: AppMapWriteWay, signal: AbortSignal): Promise<AppMapWriteResult> => {
        if (!writer || !canKeep || signal.aborted || !lifetime.isCurrent()) return { kind: 'not_run' };
        const before = new Map(pages.map(({ page, text }) => [`${APP_FEATURE_PAGE_FOLDER}/${page.name}.md`, text]));
        const files: AppMapFile[] = proposal.filesToRemove.map(path => ({ path, content: null, previousText: before.get(path) }));
        for (const { cover, page, previousText, text } of proposal.pagesToWrite) {
            files.push({ path: `${APP_FEATURE_PAGE_FOLDER}/${page.name}.md`, content: text, ...(previousText === undefined ? {} : { previousText }) });
            if (!cover) continue;
            const frame = coverOf(namesOf(proposal.features.find(feature => feature.page.name === page.name)!), cover);
            if (!frame) return { kind: 'refused', message: t('appMap.pictureGone', { title: page.title }) };
            const png = await pictures.bytesOf(frame, signal).catch(() => null);
            // A picture that can't be made stops everything before the first file is written.
            if (!png) return { kind: 'refused', message: t('appMap.pictureGone', { title: page.title }) };
            files.push({ path: `${APP_FEATURE_PAGE_FOLDER}/${page.name}.png`, content: png });
        }
        return writer.write({ way, title: t('appMap.commitTitle', { app: appName }), files }, signal);
    };
    const keep = useEventCallback(() => {
        if (!writer || !canKeep) return;
        let writing = false;
        const counts = { pages: proposal.pagesToWrite.length, pictures: covers };
        Modal.show({ component: AppMapKeepSheet, chrome: keepSheetChrome(counts), onDismissRequest: () => !writing, props: {
            pages: proposal.pagesToWrite.map(({ page, previousText, text }) => ({ name: page.name, title: page.title, text, previousText, words: page.worksWhen, notReached: page.notReached !== undefined,
                picture: items.find(item => item.page.name === page.name)?.picture ?? null })),
            pictures: covers, removed: proposal.filesToRemove, writer, write, onWritten: setWritten, onWriting: (next: boolean) => { writing = next; } } });
    });
    const leave = useEventCallback(() => safeRouterBack({ router, fallbackHref: '/reviews' }));

    const counts = { pages: proposal.pagesToWrite.length, pictures: covers };
    let page: React.ReactNode;
    if (phase.making) {
        page = <AppMapMaking appName={appName} agentName={props.nameOf(found.at(-1)?.tester.reviewerId ?? '')} address={live.address} items={filling} partOf={partOf} ended={!running} stop={props.stop}
            onDone={from => setPhase({ making: false, from })}
            renderScreen={onPageRect => <BrowserStreamedTarget runtime={live.runtime} agentName={props.nameOf(found.at(-1)?.tester.reviewerId ?? '')} testID="app-map:live" onPageRectChange={onPageRect} />} />;
    } else if (written) {
        const fan = proposal.pagesToWrite.flatMap(({ page: { name } }) => items.find(item => item.page.name === name && item.page.picture)?.picture ?? []);
        page = written.kind === 'committed'
            ? <AppMapOutcome testID="app-map:committed" title={t('appMap.canDo', { app: appName })} headline={t('appMap.committed', { branch: written.branch, repository: writer?.repository ?? appName })} line={t('appMap.committedLine', counts)} pictures={fan} />
            : <AppMapOutcome testID="app-map:pull-request" title={t('appMap.canDo', { app: appName })} headline={written.number === null ? t('reviewTests.howToTry.opened', { number: null }) : t('appMap.waiting', { number: written.number })} line={t('appMap.waitingLine', counts)} pictures={fan}
                action={writer ? { title: t('appMap.openPullRequest'), onPress: () => writer.openUrl(written.url) } : undefined} />;
    } else if (items.length === 0 && found.length === 0) {
        page = <AppMapOutcome testID="app-map:nothing" title={t('appMap.goingThrough', { app: appName })} headline={props.stopped || t('appMap.stoppedEarly')} line={t('appMap.nothingLine')} pictures={[]} />;
    } else {
        page = <AppMapProposal appName={appName} items={items} writer={canKeep ? writer : null} changes={proposal.pagesToWrite.length + proposal.filesToRemove.length > 0} stopped={props.stopped}
            unread={unreachable || resolved.unread || existingUnread ? () => setAttempt(count => count + 1) : null} enterFrom={phase.from} onEdit={edit} onOpenPicture={openPicture} onKeep={keep} onLeave={leave} />;
    }
    return <>{props.stopWatch}{page}{pictures.holders}</>;
}
