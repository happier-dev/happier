import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { SessionSurfaceItemV1 } from '@happier-dev/protocol/sessions/board';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { VisualSnapshotWords } from '@/components/artifacts/VisualSnapshotWords';
import type { HostedHtmlVisualSnapshotReader } from '@/components/plugins/hostedWeb/hostedHtmlVisualSnapshotCapture';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { HtmlDocumentFrame } from '@/components/ui/surfaces/framed/HtmlDocumentFrame';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { WidgetFlowPanel } from '@/components/widgets/flow/WidgetFlowPanel';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import type { VisualSnapshotCapture, VisualSnapshotPreview } from './visualSnapshot';
import { useVisualSnapshot } from './useVisualSnapshot';

type Form = 'page' | 'words';
/** Both forms take the same room, so switching never moves the panel; a longer one scrolls inside it. */
const PREVIEW_HEIGHT_PX = 340;

/**
 * Post a snapshot of a live page: the copy is taken once when this opens, and both of its forms are seen before it is
 * kept: the page as it looks now, and the same facts as words and links. What is kept is exactly what was shown here.
 */
export function SessionPageSnapshotPanel(props: Readonly<{
    account: ServerAccountScope;
    sessionId: string;
    itemId: string;
    revision: string;
    item: SessionSurfaceItemV1;
    readPage: HostedHtmlVisualSnapshotReader;
    onClose: () => void;
    testID: string;
}>): React.ReactElement {
    const { item, itemId, onClose, readPage, revision, sessionId, testID } = props;
    const router = useRouter();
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
    const awaitsApproval = outcome !== null && 'approvalId' in outcome;
    const captureFailure = snapshot.failure?.code;
    const captureFailureTitle = captureFailure === 'home_unreachable' ? t('sidebarFooter.homeStartupUnreachableTitle')
        : captureFailure === 'account_mode_pending' ? t('sessionBoard.item.loading.title') : t('keptPages.snapshotFailed');

    const post = async () => {
        const result = await snapshot.post();
        if (!result || 'approvalId' in result || !result.ok) return;
        const { artifactId } = result.value;
        publishPresentationNotice({
            key: `${sessionId}:${itemId}:snapshot`, severity: 'info', message: t('keptPages.snapshotKept'),
            action: { label: t('common.open'), run: () => router.push(artifactViewRoute(artifactId, { serverId: props.account.serverId }) as never) },
        });
        onClose();
    };

    return (
        <WidgetFlowPanel
            title={t('keptPages.snapshotTitle')}
            hint={t('keptPages.snapshotHint')}
            testID={testID}
            error={snapshot.failure && preview ? t('keptPages.failed') : null}
            note={awaitsApproval ? t('widgetAdd.areaApprovalPending') : null}
            onCancel={awaitsApproval ? undefined : onClose}
            primary={awaitsApproval ? { label: t('common.done'), onPress: onClose } : {
                label: t('keptPages.snapshotPost'), testID: `${testID}.post`,
                onPress: () => { void post(); },
                disabled: preview === null, busy: preview !== null && snapshot.pending,
            }}
        >
            {preview ? (
                <View style={styles.forms}>
                    <SegmentedTabBar<Form>
                        tabs={[{ id: 'page', label: t('keptPages.snapshotPage') }, { id: 'words', label: t('keptPages.snapshotWords') }]}
                        activeTabId={form}
                        onSelectTab={setForm}
                        testIDPrefix={`${testID}.form`}
                        accessibilityLabel={t('keptPages.snapshotTitle')}
                    />
                    <View style={styles.paper}>
                        <View style={styles.heading}>
                            <Text variant="label" style={styles.title} numberOfLines={1}>{title}</Text>
                            <Text variant="meta" style={styles.quiet}>{formatAsOfTime(Date.parse(preview.asOf))}</Text>
                        </View>
                        <View style={styles.form}>
                            {form === 'page'
                                ? <SnapshotPage preview={preview} title={title} testID={testID} />
                                : <VisualSnapshotWords words={preview.words} maxHeight={PREVIEW_HEIGHT_PX} testID={`${testID}.words`} />}
                        </View>
                    </View>
                    <Text testID={`${testID}.note`} variant="meta" style={styles.quiet}>
                        {form === 'words' ? t('keptPages.snapshotWordsHint')
                            : preview.unavailablePlaces > 0 ? t('keptPages.snapshotMissing') : ' '}
                    </Text>
                </View>
            ) : snapshot.failure ? (
                <SurfaceStateCard testID={`${testID}.failed`} kind="error" size="line" title={captureFailureTitle}
                    action={{ label: t('common.retry'), onPress: () => { void snapshot.capture(); } }} />
            ) : <SurfaceStateCard testID={`${testID}.loading`} kind="loading" size="line" title={t('common.loading')} />}
        </WidgetFlowPanel>
    );
}

function SnapshotPage({ preview, title, testID }: Readonly<{ preview: VisualSnapshotPreview; title: string; testID: string }>) {
    const [failed, setFailed] = React.useState(false);
    return <HtmlDocumentFrame
        testID={`${testID}.frameHost`} frameTestID={`${testID}.frame`} frameKey={preview.asOf} title={title} height={PREVIEW_HEIGHT_PX}
        state={failed ? { phase: 'failed' } : { phase: 'ready', bundle: preview.bundle }}
        onError={() => setFailed(true)}
        // A device that can't draw the page shows what such a reader gets.
        failure={<VisualSnapshotWords words={preview.words} maxHeight={PREVIEW_HEIGHT_PX} testID={`${testID}.words`} />}
        loading={null} />;
}

const styles = StyleSheet.create(theme => ({
    forms: { gap: theme.space.s12 },
    paper: {
        gap: theme.space.s10,
        padding: theme.space.s14,
        borderRadius: theme.borderRadius.lg,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.edge.cardFill,
    },
    form: { height: PREVIEW_HEIGHT_PX },
    heading: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: theme.space.s12 },
    title: { flex: 1, minWidth: 0, color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
}));
