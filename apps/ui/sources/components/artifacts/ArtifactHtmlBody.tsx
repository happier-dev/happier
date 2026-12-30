import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { projectArtifactVisualSnapshotWordsV1, readArtifactHtmlDescriptionV1 } from '@happier-dev/protocol/artifacts/artifactHtmlDocumentV1';
import type { ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import type { ArtifactBodyV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { ArtifactHtmlPreview } from '@/sync/domains/artifacts/artifactTypes';
import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { SideChatLauncherReserveContext } from '@/components/sessions/sideChat/sideChatLauncherReserve';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { HtmlDocumentFrame } from '@/components/ui/surfaces/framed/HtmlDocumentFrame';
import { BaseModal } from '@/modal/components/BaseModal';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

import { usePublishArtifactBodyActions, type ArtifactBodyActions } from './artifactBodyActions';
import { artifactOpenFailedTitle } from './artifactKindPresentation';
import { useArtifactWorkHeight } from './useArtifactWorkHeight';
import { usePageHeight } from './usePageHeight';
import { VisualSnapshotWords } from './VisualSnapshotWords';

type Preview = Readonly<{ key: string; body: ArtifactBodyV1 | null | undefined }> & (
    | Readonly<{ phase: 'loading' }>
    | Readonly<{ phase: 'failed'; failure?: unknown; snapshot?: ArtifactHtmlBundleV1 }>
    | (Readonly<{ phase: 'ready' }> & ArtifactHtmlPreview)
);

/** Sync owns authorized bundle delivery; this view owns the opaque frame's lifetime. */
export function ArtifactHtmlBody(props: Readonly<{
    artifactId: string;
    headerVersion: number;
    bodyVersion?: number;
    body: ArtifactBodyV1 | null | undefined;
    name: string;
    readPreview: (artifactId: string, signal?: AbortSignal) => Promise<ArtifactHtmlPreview>;
    /** Private opened content prepared in the parent view's finite operation. */
    preview?: ArtifactHtmlPreview;
    onRetry?: () => void;
}>) {
    // A page is read in most of the window; a shorter one ends where it ends.
    const most = useArtifactWorkHeight();
    const key = `${props.artifactId}:${props.headerVersion}:${props.bodyVersion ?? ''}`;
    const [preview, setPreview] = React.useState<Preview>({ key, body: props.body, phase: 'loading' });
    const [attempt, setAttempt] = React.useState(0);
    React.useEffect(() => {
        const controller = new AbortController();
        const body = props.body;
        setPreview({ key, body, phase: 'loading' });
        void (props.preview ? Promise.resolve(props.preview) : props.readPreview(props.artifactId, controller.signal)).then(value => {
            if (controller.signal.aborted) return;
            setPreview({ key, body, phase: 'ready', bundle: value.bundle });
        }).catch(failure => {
            if (!controller.signal.aborted) setPreview({ key, body, phase: 'failed', failure });
        });
        return () => controller.abort();
    }, [key, props.artifactId, props.body, props.readPreview, props.preview, attempt]);

    const current = preview.key === key && preview.body === props.body ? preview : null;
    const fail = () => setPreview(value => value === current ? { key, body: props.body, phase: 'failed',
        ...(current?.phase === 'ready' && current.bundle.inert ? { snapshot: current.bundle } : {}) } : value);
    // A device that can't draw a page snapshot reads the same facts as words and links.
    const words = React.useMemo(() => preview.phase === 'failed' && preview.snapshot
        ? projectArtifactVisualSnapshotWordsV1(preview.snapshot) : null, [preview]);
    const ready = current?.phase === 'ready';
    const { height, probe } = usePageHeight(ready ? current.bundle : null, most);
    const [opened, setOpened] = React.useState(false);
    const snapshot = current?.phase === 'ready' && current.bundle.inert ? current.bundle : null;
    const sentence = React.useMemo(() => snapshot ? readArtifactHtmlDescriptionV1(snapshot) ?? undefined : undefined, [snapshot]);
    const actions = React.useMemo<ArtifactBodyActions>(() => ({ sentence, openFullScreen: ready ? () => setOpened(true) : null, download: null, downloading: false }), [ready, sentence]);
    usePublishArtifactBodyActions(actions);
    return <View style={ready ? styles.page : null}>
        {height === null ? <View style={styles.settling}><SurfaceStateCard testID="artifact:htmlPreviewSettling" kind="loading" title={t('common.loading')} /></View> : null}
        {probe}
        {ready && opened ? <OpenedPage name={props.name} onClose={() => setOpened(false)}>
            {room => <HtmlDocumentFrame testID="artifact:openedPage" frameTestID="artifact:openedPage-frame" frameKey={key} title={props.name}
                height={room} state={current} onError={() => { setOpened(false); fail(); }} failure={null} loading={null} />}
        </OpenedPage> : null}
        <View style={height === null ? styles.unseen : null}><HtmlDocumentFrame testID="artifact:htmlBody" frameTestID="artifact:htmlPreview" frameKey={key} title={props.name} height={height ?? most}
        state={current?.phase === 'ready' ? current : { phase: current?.phase ?? 'loading' }}
        onError={fail}
        failure={words ? <VisualSnapshotWords words={words} testID="artifact:htmlSnapshotWords" /> : <SurfaceStateCard
            testID="artifact:htmlPreviewFailed"
            kind="error"
            title={artifactOpenFailedTitle('page')}
            reason={resolveActionExecutionErrorMessage(current?.phase === 'failed' ? current.failure : undefined,
                t('artifacts.browser.loadFailedBody'), { safeToRetry: true, transportTarget: 'home' })}
            action={{ label: t('common.retry'), testID: 'artifact:htmlPreviewRetry', onPress: props.onRetry ?? (() => setAttempt(value => value + 1)) }}
            accessibilitySemantics="alert"
        />}
        loading={<SurfaceStateCard
            testID="artifact:htmlPreviewLoading" kind="loading" title={t('common.loading')}
        />} /></View>
    </View>;
}

/** The page on the whole screen, as somebody who gets it sees it. */
function OpenedPage(props: Readonly<{ name: string; onClose: () => void; children: (height: number) => React.ReactNode }>) {
    const [room, setRoom] = React.useState(0);
    const phone = useDeviceType() === 'phone';
    return <BaseModal visible placement="fullscreen" scrollHost="body" showBackdrop={false} closeOnBackdrop={false} onClose={props.onClose}>
        {/* The page's Side Chat launcher lies under this screen, so its head keeps no room for it. */}
        <SideChatLauncherReserveContext.Provider value={0}>
            <View style={styles.opened} testID="artifact:openedPage-screen">
                <PaneHeader testID="artifact:openedPage-head" size="band" title={props.name}
                    navigation={phone ? { onBack: props.onClose, includeTopInset: true } : undefined}
                    actions={phone ? undefined : <ToolbarButton testID="artifact:openedPage-close" label={t('common.close')} onPress={props.onClose} />} />
                <View style={styles.openedPage} onLayout={event => setRoom(event.nativeEvent.layout.height)}>{room > 0 ? props.children(room) : null}</View>
            </View>
        </SideChatLauncherReserveContext.Provider>
    </BaseModal>;
}

const styles = StyleSheet.create(theme => ({
    // A page is a picture of a screen: it ends where its own edge says, not in the reader around it.
    page: { borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.subtle, borderRadius: theme.borderRadius.lg, overflow: 'hidden' },
    // Its height isn't known yet: the page is already loading underneath, so it never appears and then shrinks.
    settling: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1 },
    unseen: { opacity: 0 },
    opened: { flex: 1, minHeight: 0, minWidth: 0, alignSelf: 'stretch', backgroundColor: theme.colors.surface.base },
    openedPage: { flex: 1, minHeight: 0, minWidth: 0 },
}));
