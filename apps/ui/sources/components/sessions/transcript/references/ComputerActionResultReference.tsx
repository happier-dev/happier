import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { glassContentFill } from '@/components/ui/glass/glassSurfacePaint';
import type { ComputerApprovalDisplayV1 } from '@happier-dev/protocol/computer/v1';
import type { ToolCall } from '@happier-dev/session-core/messages';

import { openComputerTargetPickerForSession } from '@/components/computer/openComputerTargetPickerForSession';
import { useOpenSessionComputerScreen } from '@/components/computer/useOpenSessionComputerScreen';
import { noteSessionComputerMachine } from '@/sync/domains/computer/sessionComputerMachines';
import { resolveServerScopedMachine, type ServerScopedMachineTarget } from '@/sync/domains/machines/resolveServerScopedMachine';
import { useServerScopedMachineRecordSelection } from '@/sync/store/hooks';
import { readDisplayedMachineName } from '@/utils/sessions/machineDisplayNames';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { SessionStoredImageThumbnail } from '@/components/sessions/media/SessionStoredImageThumbnail';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { useBrowserSessionAgentIdentity } from '@/components/browser/copresence/BrowserShellPresence';
import { useSessionViewerSourceAccountLifetime } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import { useCurrentUiContextCommandBridge } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { resolveTranscriptComputerActionReference, type TranscriptComputerActionReference, type TranscriptComputerVerb } from './transcriptComputerActionReference';

const stylesheet = StyleSheet.create((theme) => ({
    ask: {
        marginTop: theme.space.s4,
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s10,
        padding: theme.space.s12,
        borderRadius: 12,
        borderCurve: 'continuous',
        backgroundColor: glassContentFill(theme.colors.surface.inset, theme.colors),
    },
    askText: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s2,
    },
    askTitle: {
        ...Typography.variant('label', 'semiBold'),
        color: theme.colors.text.primary,
    },
    askBody: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    askActions: {
        flexDirection: 'row',
        gap: theme.space.s8,
        marginTop: theme.space.s8,
    },
    watch: {
        paddingTop: theme.space.s4,
        flexDirection: 'row',
    },
    // The browser reference's row anatomy (`BrowserActionResultReference`): one line, then the picture.
    actionRoot: {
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
    actionRunning: {
        color: theme.colors.text.secondary,
    },
    outcome: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        flexShrink: 2,
    },
    outcomeWarning: {
        color: theme.colors.state.warning.textForeground,
    },
    shot: {
        flexDirection: 'row',
        alignItems: 'flex-end',
        gap: theme.space.s8,
    },
}));

const VERB_ICON = {
    capture: 'camera',
    query: 'text-aa',
    move: 'cursor',
    click: 'hand',
    type: 'text-aa',
    press: 'text-aa',
    drag: 'hand',
    wheel: 'hand',
} as const satisfies Record<TranscriptComputerVerb, IconName>;

function describeComputerAction(reference: Extract<TranscriptComputerActionReference, { kind: 'action' }>): string {
    const running = reference.running || reference.outcome === 'stopped';
    switch (reference.verb) {
        case 'capture': return t(running ? 'computerUse.tool.captureRunning' : 'computerUse.tool.capture');
        case 'query': return t(running ? 'computerUse.tool.queryRunning' : 'computerUse.tool.query');
        case 'drag': return t(running ? 'browserPresence.doing.drag' : 'computerUse.tool.drag');
        case 'wheel': return t(running ? 'browserPresence.doing.scroll' : 'computerUse.tool.wheel');
        case 'move': return t(running ? 'computerUse.tool.moveRunning' : 'computerUse.tool.move');
        case 'click': return !running && reference.targetLabel
            ? t('computerUse.tool.clickTarget', { target: reference.targetLabel })
            : t(running ? 'computerUse.tool.clickRunning' : 'computerUse.tool.click');
        case 'type': return !running && reference.targetLabel
            ? t('computerUse.tool.typeTarget', { target: reference.targetLabel })
            : t(running ? 'computerUse.tool.typeRunning' : 'computerUse.tool.type');
        case 'press': return running
            ? t('computerUse.tool.pressRunning')
            : reference.key ? t('computerUse.tool.pressKey', { key: reference.key }) : t('computerUse.tool.press');
    }
}

/** Opens the Session's shared window: Details where it exists, the cockpit's Tabs surface on a phone. */
function ComputerWatchButton(props: Readonly<{ sessionId: string; serverId: string | null; machineId: string; testID: string }>): React.ReactElement | null {
    const open = useOpenSessionComputerScreen({ sessionId: props.sessionId, serverId: props.serverId, machineId: props.machineId });
    if (!open) return null;
    return <RoundButton size="small" display="secondary" title={t('computerUse.request.watch')}
        onPress={open.open} disabled={Boolean(open.disabledReason)} accessibilityHint={open.disabledReason ?? undefined} testID={props.testID} />;
}

/** What the agent did on the shared window: the act in words, its screenshot, and Watch. */
function ComputerActionLine(props: Readonly<{
    reference: Extract<TranscriptComputerActionReference, { kind: 'action' }>;
    sessionId: string;
    serverId: string | null;
    mediaPreviewEnabled: boolean;
    testID: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const { reference } = props;
    const outcomeLabel = reference.outcome === 'mayHaveLanded' ? t('computerUse.tool.mayHaveLanded')
        : reference.outcome === 'failed' ? t('computerUse.tool.failed')
            : reference.outcome === 'partial' ? t('session.rightPanel.resources.partial')
                : reference.outcome === 'stopped' ? t('machineGuard.session.stopped') : null;
    // A screenshot belongs to the Session that stored it; one from another Session is not this row's.
    const shot = reference.media && reference.media.file.sessionId === props.sessionId ? reference.media : null;
    const media = React.useMemo(() => (shot ? [{
        id: shot.mediaId,
        name: t('computerUse.tool.capture'),
        path: shot.file.path,
        mimeType: shot.file.mimeType,
        sizeBytes: shot.sizeBytes,
        sha256: shot.file.sha256,
        width: shot.width,
        height: shot.height,
        category: 'tool-artifact' as const,
        role: 'output' as const,
    }] : []), [shot]);
    return (
        <View style={stylesheet.actionRoot} testID={props.testID}>
            <View style={stylesheet.line}>
                {reference.running
                    ? <ActivitySpinner size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
                    : <Icon name={VERB_ICON[reference.verb]} size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />}
                <Text style={[stylesheet.action, reference.running ? stylesheet.actionRunning : null]} numberOfLines={1} testID={`${props.testID}-label`}>
                    {describeComputerAction(reference)}
                </Text>
                {outcomeLabel ? (
                    <Text style={[stylesheet.outcome, reference.outcome === 'mayHaveLanded' ? stylesheet.outcomeWarning : null]} numberOfLines={1}>
                        {`· ${outcomeLabel}`}
                    </Text>
                ) : null}
            </View>
            {shot || reference.watch ? (
                <View style={stylesheet.shot}>
                    {shot ? (
                        <SessionStoredImageThumbnail
                            sessionId={props.sessionId}
                            serverId={props.serverId}
                            machineId={reference.machineId}
                            storage={shot.file.storage}
                            media={media}
                            mediaPreviewEnabled={props.mediaPreviewEnabled}
                            testID={`${props.testID}-shot`}
                        />
                    ) : null}
                    {reference.watch ? (
                        <ComputerWatchButton sessionId={props.sessionId} serverId={props.serverId} machineId={reference.machineId} testID={`${props.testID}-watch`} />
                    ) : null}
                </View>
            ) : null}
        </View>
    );
}

const EMPTY_SERVER_SCOPED_MACHINE_TARGETS: readonly ServerScopedMachineTarget[] = Object.freeze([]);

function MountedComputerActionReference(props: Readonly<{
    reference: TranscriptComputerActionReference;
    sessionId: string;
    serverId: string | null;
    mediaPreviewEnabled: boolean;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const { reference, sessionId } = props;
    const accountLifetime = useSessionViewerSourceAccountLifetime();
    const commandBridge = useCurrentUiContextCommandBridge();
    const serverId = props.serverId ?? accountLifetime?.scope.serverId ?? null;
    const identity = useBrowserSessionAgentIdentity({ sessionId, serverId });
    const [shared, setShared] = React.useState<ComputerApprovalDisplayV1 | null>(null);
    const machineTargets = React.useMemo<readonly ServerScopedMachineTarget[]>(
        () => (reference.kind === 'choose' || !reference.machineId
            ? EMPTY_SERVER_SCOPED_MACHINE_TARGETS
            : [{ serverId, machineId: reference.machineId }]),
        [reference.kind, reference.machineId, serverId],
    );
    const cachedMachineName = useServerScopedMachineRecordSelection(
        machineTargets,
        state => (reference.kind === 'choose' || !reference.machineId
            ? null
            : readDisplayedMachineName(resolveServerScopedMachine(state, serverId, reference.machineId))),
    );
    const machineName = reference.kind === 'choose' ? reference.machineName : cachedMachineName;
    // The row is where this device learns the Session uses this machine for computer use.
    React.useEffect(() => {
        noteSessionComputerMachine({ sessionId, serverId, accountLifetime, machineId: reference.machineId, machineName });
    }, [accountLifetime, machineName, reference.machineId, serverId, sessionId]);
    const testID = `transcript-computer-action-${reference.actionId}`;
    const choose = React.useCallback(() => {
        openComputerTargetPickerForSession({
            sessionId,
            serverId,
            accountLifetime,
            commandBridge,
            machineId: reference.machineId,
            machineName,
            onSelected: (selection) => setShared(selection.approvalDisplay),
        });
    }, [accountLifetime, commandBridge, machineName, serverId, reference.machineId, sessionId]);

    if (reference.kind === 'action') {
        return <ComputerActionLine reference={reference} sessionId={sessionId} serverId={props.serverId} mediaPreviewEnabled={props.mediaPreviewEnabled} testID={testID} />;
    }
    const sharedTitle = shared?.target?.title.trim() || null;
    return (
        // The agent asked for a window and none is shared: the person chooses here (lab `computer` TP).
        <View style={stylesheet.ask} testID={testID} accessibilityRole="summary">
            <Icon name="browsers" size={ICON_SIZE.md} color={theme.colors.text.secondary} />
            <View style={stylesheet.askText}>
                <Text style={stylesheet.askTitle}>
                    {sharedTitle
                        ? t('computerUse.request.shared', { target: sharedTitle })
                        : t('computerUse.request.title', { agent: identity.name, machine: machineName ?? t('computerUse.presentation.tabFallback') })}
                </Text>
                {sharedTitle ? null : <Text style={stylesheet.askBody}>{t('computerUse.request.body')}</Text>}
                <View style={stylesheet.askActions}>
                    <RoundButton
                        size="small"
                        display={sharedTitle ? 'secondary' : undefined}
                        title={sharedTitle ? t('computerUse.request.change') : t('computerUse.request.choose')}
                        onPress={choose}
                        testID={`${testID}-choose`}
                    />
                    {sharedTitle ? (
                        <ComputerWatchButton sessionId={sessionId} serverId={props.serverId} machineId={reference.machineId} testID={`${testID}-watch`} />
                    ) : null}
                </View>
            </View>
        </View>
    );
}

/**
 * The transcript row's computer-use reference: where an agent asked for a window and none is shared,
 * the person's choice; where it acted on the shared window, Watch. Read only through the canonical
 * Action-result projection; nothing is guessed from the agent's arguments.
 */
export const ComputerActionResultReference = React.memo(function ComputerActionResultReference(props: Readonly<{
    tool: ToolCall;
    sessionId?: string;
    serverId?: string | null;
    mediaPreviewEnabled?: boolean;
}>): React.ReactElement | null {
    const reference = React.useMemo(() => resolveTranscriptComputerActionReference({
        toolName: props.tool.name,
        state: props.tool.state,
        input: props.tool.input,
        result: props.tool.result,
    }), [props.tool.input, props.tool.name, props.tool.result, props.tool.state]);
    if (!reference || !props.sessionId) return null;
    return <MountedComputerActionReference reference={reference} sessionId={props.sessionId} serverId={props.serverId ?? null} mediaPreviewEnabled={props.mediaPreviewEnabled === true} />;
});
