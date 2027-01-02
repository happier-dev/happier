import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useOptionalAppPaneScopeLayout } from '@/components/appShell/panes/hooks/useAppPaneScopeLayout';
import { useOptionalDetailsTabOpener } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { createBrowserLaunchpadDetailsTab } from '@/components/browser/surfaces/browserSurfaceDetailsTabModel';
import { resolveBrowserViewTargetReplacementTab } from '@/components/browser/surfaces/openBrowserTargetInWorkspace';
import { SessionMediaInlineImages } from '@/components/sessions/media/SessionMediaInlineImages';
import { SessionStoredImageThumbnail } from '@/components/sessions/media/SessionStoredImageThumbnail';
import { useSessionMachineTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { useSessionMachinePresenceId } from '@/components/sessions/model/useSessionMachineTarget';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { useDestinationPaneScopeId } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { buildSessionDestinationRouteHref } from '@/components/workspaceCockpit/session/sessionCockpitNavigation';
import { Typography } from '@/constants/Typography';
import type { ToolCall } from '@happier-dev/session-core/messages';
import type { OpenApprovalArtifactForSession } from '@/sync/domains/artifacts/approvalArtifacts';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { usePreferredServerIdForSession } from '@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession';
import { listBrowserDaemonViewsViaMachineRpc } from '@/sync/domains/browser/control/machineRpc';
import { resolveBrowserDaemonStreamTarget } from '@/sync/domains/browser/store';
import { readRegisteredBrowserRuntimeControlAdapter } from '@/sync/domains/browser/actions/runtimeControlRegistry';
import { isDaemonAuthoritativeBrowserView } from '@/sync/domains/browser/control/commands';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { describeBrowserCall, readBrowserCallOutcome, type BrowserCallOutcome } from './browserActionPhrase';
import {
    resolveTranscriptBrowserActionReference,
    type TranscriptBrowserActionReference,
} from './transcriptBrowserActionReference';

const stylesheet = StyleSheet.create((theme) => ({
    root: {
        paddingTop: theme.space.s4,
        gap: theme.space.s4,
    },
    line: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        minWidth: 0,
    },
    action: {
        ...Typography.variant('meta'),
        color: theme.colors.text.primary,
        flexShrink: 1,
    },
    page: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        flexShrink: 2,
    },
    shot: {
        flexDirection: 'row',
        alignItems: 'flex-end',
        gap: theme.space.s8,
    },
}));

function iconForVerb(verb: TranscriptBrowserActionReference['verb']): IconName {
    switch (verb) {
        case 'open':
        case 'reload':
        case 'back':
        case 'forward':
        case 'look':
        case 'other':
            return 'globe';
        case 'screenshot':
            return 'image';
        case 'recordingStarted':
        case 'recordingStopped':
            return 'circle';
        default:
            return 'hand';
    }
}

/**
 * What the agent did in the browser, shown with the tool call it came from (lab `browser` T): the
 * action in words, the page, the screenshot when the call produced one, and Watch to open the page
 * in the browser. It is the call's OUTCOME, so it sits at row level beside the other Action result
 * references rather than inside the collapsible diagnostic body.
 *
 * Nothing here is guessed: a thumbnail appears only for a session screenshot the result names, and
 * Watch resolves the exact named view through its owner, never by reopening the input URL.
 */
export const BrowserActionResultReference = React.memo(function BrowserActionResultReference(props: Readonly<{
    sessionId?: string;
    serverId?: string | null;
    mediaPreviewEnabled?: boolean;
} & (
    | { tool: ToolCall; approvalRequests?: readonly OpenApprovalArtifactForSession[]; actionResult?: never }
    | { tool?: never; approvalRequests?: never; actionResult: Readonly<{ actionId: string; result: unknown }> }
)>): React.ReactElement | null {
    const toolName = props.tool?.name ?? props.actionResult?.actionId ?? '';
    const input = props.tool?.input;
    const result = props.tool ? props.tool.result : props.actionResult.result;
    const state = props.tool?.state ?? 'completed';
    const reference = React.useMemo(() => resolveTranscriptBrowserActionReference({
        toolName, state, input, result,
    }), [toolName, state, input, result]);
    if (!reference) return null;
    // The approval row already owns the Action label and outcome.
    const outcome = props.tool ? readBrowserCallOutcome(props.tool, props.approvalRequests) : null;
    return (
        <MountedBrowserActionReference
            reference={reference}
            outcome={outcome}
            line={props.tool ? describeBrowserCall(reference, props.tool, props.approvalRequests) : null}
            sessionId={props.sessionId ?? null}
            serverId={props.serverId ?? null}
            mediaPreviewEnabled={props.mediaPreviewEnabled === true}
        />
    );
});

function MountedBrowserActionReference(props: Readonly<{
    reference: TranscriptBrowserActionReference;
    outcome: BrowserCallOutcome | null;
    line: string | null;
    sessionId: string | null;
    serverId: string | null;
    mediaPreviewEnabled: boolean;
}>): React.ReactElement | null {
    const { theme } = useUnistyles();
    const { reference } = props;
    const showPage = reference.pageLabel !== null && reference.verb !== 'open';
    // A screenshot belongs to the Session that stored it; one from another Session is not this
    // row's to show.
    const screenshot = reference.screenshot && reference.screenshot.sessionId === props.sessionId
        ? reference.screenshot
        : null;
    const media = React.useMemo(() => (screenshot ? [{
        id: screenshot.mediaId,
        name: t('browserTool.screenshot'),
        path: screenshot.path,
        mimeType: 'image/png',
        sizeBytes: screenshot.sizeBytes,
        sha256: screenshot.sha256,
        width: screenshot.width,
        height: screenshot.height,
        category: 'tool-artifact' as const,
        role: 'output' as const,
    }] : []), [screenshot]);
    const testID = `transcript-browser-action-${reference.actionId}`;
    // An open that failed, or still waits for its answer, has no page yet, so there is nothing to watch.
    const watch = props.outcome === null || props.outcome === 'failed' || (props.outcome === 'pending' && reference.verb === 'open')
        ? null : reference.watch;
    if (props.outcome === null && !screenshot && !reference.cleanupFailure) return null;

    return (
        <View style={stylesheet.root} testID={testID}>
            {props.line !== null ? <View style={stylesheet.line}>
                <Icon name={iconForVerb(reference.verb)} size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
                <Text style={stylesheet.action} numberOfLines={1} testID={`${testID}-label`}>{props.line}</Text>
                {showPage ? <Text style={stylesheet.page} numberOfLines={1}>{`· ${reference.pageLabel}`}</Text> : null}
            </View> : null}
            {reference.cleanupFailure ? <Text style={stylesheet.action}>
                {t(reference.cleanupFailure.commandStatus === 'failed' ? 'browserPresence.closeRefused' : 'browserPresence.replacedTabKept')}
            </Text> : null}
            {screenshot || (watch && props.sessionId) ? (
                <View style={stylesheet.shot}>
                    {screenshot && props.sessionId ? (
                        <BrowserScreenshotThumbnail
                            sessionId={props.sessionId}
                            serverId={props.serverId}
                            storage={screenshot.storage}
                            media={media}
                            mediaPreviewEnabled={props.mediaPreviewEnabled}
                            testID={testID}
                        />
                    ) : null}
                    {watch && props.sessionId ? (
                        <BrowserActionWatchButton
                            watch={watch}
                            sessionId={props.sessionId}
                            serverId={props.serverId}
                            testID={`${testID}-watch`}
                        />
                    ) : null}
                </View>
            ) : null}
        </View>
    );
}

/**
 * The call's screenshot, read from whichever store holds it: the Session's working directory, or —
 * for the managed browser's captures — the daemon's Session media store under its home directory
 * (W2B writes those with `storage: 'daemon'`, relative to that home, as the CLI's own trusted image
 * reader resolves them).
 */
function BrowserScreenshotThumbnail(props: Readonly<{
    sessionId: string;
    serverId: string | null;
    storage: 'session' | 'daemon';
    media: React.ComponentProps<typeof SessionMediaInlineImages>['media'];
    mediaPreviewEnabled: boolean;
    testID: string;
}>): React.ReactElement | null {
    const daemonStored = props.storage === 'daemon';
    const serverId = usePreferredServerIdForSession({ sessionId: props.sessionId, serverId: props.serverId });
    // The managed browser's daemon is the Session's own machine, for somebody it is shared with too.
    const machineId = useSessionMachinePresenceId(daemonStored ? props.sessionId : '', serverId);
    return (
        <SessionStoredImageThumbnail
            sessionId={props.sessionId}
            serverId={props.serverId}
            machineId={machineId}
            storage={props.storage}
            media={props.media}
            mediaPreviewEnabled={props.mediaPreviewEnabled}
            testID={props.testID}
        />
    );
}

/**
 * Watches the addressed view in the enclosing Session's Details workspace,
 * or opens that Session's Browser from an embedded transcript.
 */
function BrowserActionWatchButton(props: Readonly<{
    watch: NonNullable<TranscriptBrowserActionReference['watch']>;
    sessionId: string;
    serverId: string | null;
    testID: string;
}>): React.ReactElement {
    const { push } = useRouter();
    const deviceType = useDeviceType();
    const multiPaneEnabled = useLocalSetting('uiMultiPanePanelsEnabled') !== false;
    const serverId = usePreferredServerIdForSession({ sessionId: props.sessionId, serverId: props.serverId });
    const machineId = useSessionMachineTarget(props.sessionId, serverId)?.machineId ?? null;
    const [opening, setOpening] = React.useState(false);
    const paneScopeLayout = useOptionalAppPaneScopeLayout();
    const scopeId = useDestinationPaneScopeId(createSessionPaneScopeId(props.sessionId, serverId ?? undefined));
    const openDetailsTab = useOptionalDetailsTabOpener(scopeId);
    const fullPageBrowser = deviceType === 'phone' || !multiPaneEnabled;
    const watchInDetails = !fullPageBrowser && paneScopeLayout?.detailsAvailable
        && paneScopeLayout.detailsWorkspaceScopeId === scopeId ? openDetailsTab : null;
    const { watch } = props;
    const lifetime = React.useMemo(() => ({ current: true, controller: null as AbortController | null }),
        [watchInDetails, machineId, props.sessionId, serverId, watch.browserSessionId, watch.viewId]);
    React.useEffect(() => {
        lifetime.current = true;
        setOpening(false);
        return () => {
            lifetime.current = false;
            lifetime.controller?.abort();
        };
    }, [lifetime]);
    const open = React.useCallback(async () => {
        if (!lifetime.current) return;
        if (!watchInDetails) {
            push(buildSessionDestinationRouteHref({
                sessionId: props.sessionId, serverId, cockpitEnabled: fullPageBrowser,
                surface: 'browser', rightTabId: 'browser',
                query: { browserSessionId: watch.browserSessionId, browserViewId: watch.viewId },
            }) as Href);
            return;
        }
        lifetime.controller?.abort();
        const controller = new AbortController();
        lifetime.controller = controller;
        setOpening(true);
        try {
            const localView = readRegisteredBrowserRuntimeControlAdapter(watch.browserSessionId)?.readState()?.viewsById[watch.viewId];
            let target = localView?.browserSessionId === watch.browserSessionId && !isDaemonAuthoritativeBrowserView(localView)
                ? localView.target : null;
            if (!target && serverId) {
                const result = await listBrowserDaemonViewsViaMachineRpc({
                    // Somebody the Session is shared with reaches its page through the Session, as the Browser pane does.
                    ...(machineId ? { machineId } : { sessionId: props.sessionId }), serverId, browserSessionId: watch.browserSessionId,
                    signal: controller.signal,
                });
                if (controller.signal.aborted || !lifetime.current) return;
                const view = result.ok ? result.views.find(candidate => candidate.browserSessionId === watch.browserSessionId
                    && candidate.viewId === watch.viewId) : null;
                target = view ? resolveBrowserDaemonStreamTarget(view) : null;
                if (!target && result.ok) {
                    // The page has ended. The Session's Browser says so and offers to open it again.
                    watchInDetails(createBrowserLaunchpadDetailsTab(), { intent: 'pinned' });
                    return;
                }
            }
            if (!target) {
                Modal.alert(t('common.error'), t('browserLaunchpad.status.unavailableGeneric'));
                return;
            }
            watchInDetails(resolveBrowserViewTargetReplacementTab({
                target, browserSessionId: watch.browserSessionId, viewId: watch.viewId,
            }), { intent: 'default' });
        } finally {
            if (lifetime.current && lifetime.controller === controller) setOpening(false);
        }
    }, [fullPageBrowser, lifetime, machineId, props.sessionId, push, serverId, watch, watchInDetails]);
    return (
        <RoundButton
            size="small"
            display="secondary"
            title={t('browserTool.watch')}
            accessibilityHint={t('browserTool.watchA11y')}
            onPress={open}
            loading={opening}
            disabled={opening}
            testID={props.testID}
        />
    );
}
