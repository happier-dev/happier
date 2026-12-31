import * as React from 'react';
import { View } from 'react-native';
import { ScopedTheme, StyleSheet, useUnistyles } from 'react-native-unistyles';
import { ARTIFACT_HTML_BUNDLE_MIME_V1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import type { SessionSurfaceItemV1 } from '@happier-dev/protocol/sessions/board';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { usePageHeight } from '@/components/artifacts/usePageHeight';
import { VisualSnapshotWords } from '@/components/artifacts/VisualSnapshotWords';
import { buildDiscussionRouteHref } from '@/components/discussions/discussionRoutes';
import type { HostedHtmlVisualSnapshotReader } from '@/components/plugins/hostedWeb/hostedHtmlVisualSnapshotCapture';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { HtmlDocumentFrame } from '@/components/ui/surfaces/framed/HtmlDocumentFrame';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { usePopoverScrollSourceRef } from '@/components/ui/popover/PopoverScrollSource';
import { shadowLevelStyle } from '@/shadowElevation';

import { snapshotDay } from './PageSnapshotCard';
import type { VisualSnapshotCapture, VisualSnapshotPreview } from './visualSnapshot';
import { useSnapshotPlace } from './useSnapshotPlace';
import { useVisualSnapshot } from './useVisualSnapshot';

type Form = 'page' | 'words';
/** Both forms take the same room, so switching never moves the window; a longer one scrolls inside it. */
const PREVIEW_HEIGHT_PX = 420;
const PAGE_MOST_PX = 320;

export type SessionPageSnapshotInput = Readonly<{
    account: ServerAccountScope;
    sessionId: string;
    itemId: string;
    revision: string;
    item: SessionSurfaceItemV1;
    readPage: HostedHtmlVisualSnapshotReader;
}>;

/** Opens the window from the page's own card. */
export function useSessionPageSnapshotWindow(): (input: SessionPageSnapshotInput) => void {
    const router = useRouter();
    return React.useCallback(input => {
        Modal.show({
            component: SessionPageSnapshotWindow,
            webPlacement: 'top',
            chrome: { kind: 'card', header: 'question', title: t('keptPages.snapshotTitle'), subtitle: t('keptPages.snapshotHint'), phonePresentation: 'sheet',
                scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md', width: 560 }, testID: 'page-snapshot' },
            props: { ...input, onOpen: (href: string) => router.push(href as never) },
        });
    }, [router]);
}

/**
 * Post a snapshot of a live page: the copy is taken once when this opens, and both of its forms are seen before it is
 * kept: the page as it looks now, and the same facts as words and links. What is kept is exactly what was shown here.
 */
export function SessionPageSnapshotWindow(props: SessionPageSnapshotInput & CustomModalInjectedProps & Readonly<{
    onOpen: (href: string) => void;
}>): React.ReactElement {
    const { item, itemId, onClose, onOpen, readPage, revision, sessionId, setChrome } = props;
    const gutter = useFlowSheetGutterPx();
    const title = item.title ?? t('sessionBoard.item.untitled');
    // The page shown when this opened; a newer version of it must not move the copy under the person.
    const [capture] = React.useState<VisualSnapshotCapture>(() => {
        const { source } = item;
        if (source.kind !== 'declarative') return { kind: 'hostedHtml', read: readPage };
        return { kind: 'declarative', read: () => ({
            document: source.document, frozenByPath: new Map(), digests: [], readIdentity: revision,
            readAuthorized: true, current: true, refresh: () => Promise.resolve(),
        }) };
    });
    const [source] = React.useState(() => ({ sessionId, itemId, revision }));
    const snapshot = useVisualSnapshot({ home: props.account, source, title, capture });
    const take = React.useRef(snapshot.capture);
    React.useEffect(() => { void take.current(); }, []);
    const { outcome, preview } = snapshot;
    const [form, setForm] = React.useState<Form>('page');
    // A device that can't draw the page shows what such a reader gets.
    const [undrawable, setUndrawable] = React.useState(false);
    const awaitsApproval = outcome !== null && 'approvalId' in outcome;
    const captureFailure = snapshot.failure?.code;
    const captureFailureTitle = captureFailure === 'home_unreachable' ? t('sidebarFooter.homeStartupUnreachableTitle')
        : captureFailure === 'account_mode_pending' ? t('sessionBoard.item.loading.title') : t('keptPages.snapshotFailed');

    const { post } = snapshot;
    const { serverId } = props.account;
    const place = useSnapshotPlace(props.account);
    const { place: to, post: postTo } = place;
    const person = to?.kind === 'person' ? to.name : null;
    const [sending, setSending] = React.useState(false);
    // Cancel can't take back what is on its way, so it waits. The window can always be closed, also when a lost connection
    // keeps an answer away; what came of it is then said outside.
    const open = React.useRef(true);
    React.useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);
    const keep = React.useCallback(async () => {
        if (!preview) return;
        // One for each snapshot, so what came of an earlier one isn't replaced by the next.
        const noticeKey = `snapshot:${preview.artifactId}`;
        const failed = (message: string) => { if (!open.current) publishPresentationNotice({ key: noticeKey, severity: 'error', message }); };
        const done = (message: string, href: string) => {
            publishPresentationNotice({ key: noticeKey, severity: 'info', message,
                action: { label: t('common.open'), run: () => onOpen(href) } });
            onClose();
        };
        if (!to) {
            const result = await post();
            if (!result || !('approvalId' in result) && !result.ok) failed(t('keptPages.failed'));
            else if (!('approvalId' in result)) done(t('keptPages.snapshotKept'), artifactViewRoute(result.value.artifactId, { serverId }));
            return;
        }
        setSending(true);
        // The person's own snapshot is what the copy is made of, and the only one that says where it came from.
        const sent = await postTo({ artifactId: preview.artifactId, bodyVersion: 1, title: `${title}, ${printedDay(preview.asOf)}`,
            kind: 'html', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 }, async () => {
            const result = await post();
            if (!result || 'approvalId' in result || !result.ok) throw new Error('page_snapshot_not_kept');
        }).finally(() => setSending(false));
        if (sent.kind === 'posted') done(to.kind === 'person' ? t('keptPages.snapshotSent', { name: to.name }) : t('keptPages.snapshotInDiscussion', { title: to.title }),
            buildDiscussionRouteHref({ target: { kind: 'discussion', address: { serverId }, discussionId: sent.discussionId } }));
        else failed(sent.message);
    }, [onClose, onOpen, post, postTo, preview, serverId, title, to]);
    const ready = preview !== null;
    const reach = to === null ? t('memoryContext.memory.accessPrivate') : to.kind === 'person' ? t(place.everybody ? 'keptPages.snapshotOnlySees' : 'keptPages.snapshotGoesOnlyTo', { name: to.name })
        : place.everybody ? t('keptPages.snapshotEverybody', { title: to.title }) : t('keptPages.snapshotGoesTo', { title: to.title });
    const posting = ready && (snapshot.pending || sending);
    const problem = posting || !ready ? null : snapshot.failure ? t('keptPages.failed') : place.problem;
    const status = [problem, place.openAlready].filter(Boolean).join(' ') || null;
    // Who can read it and what went wrong belong to the place, so both leave the whole of it in view above the footer.
    // With nothing to add, the window stays where it is and its title in sight.
    const scroll = usePopoverScrollSourceRef();
    React.useEffect(() => {
        if (!place.readersSaid && status === null) return undefined;
        const frame = requestAnimationFrame(() => scroll?.current?.scrollToEnd?.({ animated: true }));
        return () => cancelAnimationFrame(frame);
    }, [place.readersSaid, scroll, status, to]);
    const missing = ready && preview.unavailablePlaces > 0;
    const footer = React.useMemo(() => awaitsApproval ? (
        <ModalCardFooterActions note={t('widgetAdd.areaApprovalPending')}>
            <RoundButton title={t('common.done')} onPress={onClose} />
        </ModalCardFooterActions>
    ) : (
        <ModalCardFooterActions cancel={{ onPress: onClose, disabled: posting }} phoneCancel status={status} statusTone={problem ? 'danger' : undefined}
            lead={status || place.nobodyOpens ? undefined : <ReachNote icon={to === null ? 'lock' : 'users'} words={reach} />}>
            <RoundButton testID="page-snapshot.post" title={t('keptPages.snapshotPost')} disabled={!ready || posting || !place.ready} loading={posting} onPress={() => { void keep(); }} />
        </ModalCardFooterActions>
    ), [awaitsApproval, keep, onClose, place.nobodyOpens, place.ready, posting, problem, reach, ready, status, to]);
    useModalCardChrome(setChrome, React.useMemo(() => ({ kind: 'card' as const, footer }), [footer]));

    return (
        <View style={[styles.root, { paddingHorizontal: gutter }]}>
            <View style={styles.choice}>
                <SegmentedTabBar<Form>
                    role="radiogroup"
                    segmentSizing="content"
                    tabs={person === null ? [{ id: 'page', label: t('keptPages.snapshotPage') }, { id: 'words', label: t('keptPages.snapshotWords') }]
                        : [{ id: 'page', label: t('keptPages.snapshotPersonSees', { name: person }) }, { id: 'words', label: t('keptPages.snapshotWithoutPage') }]}
                    activeTabId={form}
                    onSelectTab={setForm}
                    testIDPrefix="page-snapshot.form"
                    accessibilityLabel={t('keptPages.snapshotTitle')}
                />
            </View>
            <View style={styles.well}>
                {!preview ? snapshot.failure
                    ? <SurfaceStateCard testID="page-snapshot.failed" kind="error" title={captureFailureTitle}
                        action={{ label: t('common.retry'), onPress: () => { void snapshot.capture(); } }} />
                    : <SurfaceStateCard testID="page-snapshot.loading" kind="loading" title={t('common.loading')} />
                    : form === 'page' && !undrawable ? <ScopedTheme name="light"><SnapshotPrint preview={preview} title={title} onError={() => setUndrawable(true)} /></ScopedTheme>
                        : <SnapshotAsWords preview={preview} title={title} />}
            </View>
            {place.field}
            {missing ? <Text testID="page-snapshot.note" variant="meta" style={styles.missing}>{t('keptPages.snapshotMissing')}</Text> : null}
        </View>
    );
}

/** Who sees what is posted. */
function ReachNote({ icon, words }: Readonly<{ icon: 'lock' | 'users'; words: string }>) {
    const { theme } = useUnistyles();
    return <View style={styles.reach}>
        <Icon name={icon} size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
        <Text testID="page-snapshot.reach" variant="body" style={styles.reachWords}>{words}</Text>
    </View>;
}

/** The day it says, on the print and over its words. */
const printedDay = (asOf: string) => snapshotDay(Date.parse(asOf));

/** The page as a print with its date on it, lying in its well a little askew: this one stays as it is. White paper in every theme. */
function SnapshotPrint({ preview, title, onError }: Readonly<{ preview: VisualSnapshotPreview; title: string; onError: () => void }>) {
    const phone = useIsBottomSheet();
    // The paper ends where the page does. Until that is known the well goes on loading, so the print never changes its size.
    const { height, probe } = usePageHeight(preview.bundle, PAGE_MOST_PX);
    return <>
        {height === null ? <SurfaceStateCard testID="page-snapshot.loading" kind="loading" title={t('common.loading')} /> : null}
        <View style={[styles.print, phone ? styles.printPhone : styles.printWide, height === null ? styles.unseen : null]}>
            <View style={styles.heading}>
                <Text variant="label" emphasis="semiBold" style={styles.title} numberOfLines={1}>{title}</Text>
                <Text variant="meta" emphasis="semiBold" style={styles.day}>{printedDay(preview.asOf)}</Text>
            </View>
            <View>
                {probe}
                <HtmlDocumentFrame
                    testID="page-snapshot.frameHost" frameTestID="page-snapshot.frame" frameKey={preview.asOf} title={title} height={height ?? PAGE_MOST_PX}
                    state={{ phase: 'ready', bundle: preview.bundle }}
                    onError={onError} failure={null} loading={null} />
            </View>
        </View>
    </>;
}

function SnapshotAsWords({ preview, title }: Readonly<{ preview: VisualSnapshotPreview; title: string }>) {
    return <View style={styles.words}>
        <Text variant="body" style={styles.quiet}>{t('keptPages.snapshotWordsHint')}</Text>
        <Text variant="heading">{`${title}, ${printedDay(preview.asOf)}`}</Text>
        <View style={styles.wordsBody}><VisualSnapshotWords words={preview.words} testID="page-snapshot.words" /></View>
    </View>;
}

const styles = StyleSheet.create(theme => ({
    root: { gap: theme.space.s16 },
    choice: { alignItems: 'center' },
    well: { height: PREVIEW_HEIGHT_PX, justifyContent: 'center', overflow: 'hidden', borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    print: {
        position: 'absolute', gap: theme.space.s12, padding: theme.space.s16, borderRadius: theme.borderRadius.sm,
        backgroundColor: theme.colors.surface.base, ...shadowLevelStyle(theme.colors.shadowLevels[3]), transform: [{ rotate: '-1.2deg' }],
    },
    unseen: { opacity: 0 },
    printWide: { left: '14%', right: '14%' },
    printPhone: { left: theme.space.s12, right: theme.space.s12 },
    heading: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: theme.space.s12 },
    title: { flex: 1, minWidth: 0, color: theme.colors.text.primary },
    day: { color: theme.colors.text.primary },
    words: { flex: 1, minHeight: 0, gap: theme.space.s12, padding: theme.space.s16 },
    wordsBody: { flex: 1, minHeight: 0 },
    quiet: { color: theme.colors.text.secondary },
    missing: { color: theme.colors.text.secondary, textAlign: 'center' },
    reach: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    reachWords: { flexShrink: 1, color: theme.colors.text.secondary },
}));
