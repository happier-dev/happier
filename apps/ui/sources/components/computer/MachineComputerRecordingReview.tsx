import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { ComputerRecordingSessionV1 } from '@happier-dev/protocol/computer/recording';

import { readAttachmentsUploadConfig } from '@/components/sessions/attachments/useAttachmentsUploadConfig';
import { appendToSessionDraft } from '@/components/sessions/composer/appendToSessionDraft';
import { SessionChooser } from '@/components/sessions/selection/SessionChooser';
import { readSessionChooserPage, readSessionSelectionSnapshot, type SessionChooserPageRequest } from '@/components/sessions/selection/readSessionChooserPage';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { formatPlaybackTime } from '@/components/workspaces/files/file/filePageMediaFacts';
import { HeldVideoPlayer } from '@/components/workspaces/files/file/HeldVideoPlayer';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import type { ComputerActionExecute } from '@/sync/domains/computer/computerControlClient';
import { previewComputerRecording } from '@/sync/domains/computer/computerRecording';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { readPreviewSourceBytes, type SessionFilePreviewSource } from '@/sync/domains/sessionFilePreviews/createSessionFilePreviewSource';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';

/** The clip Play fetched, held on this device until the review closes. */
type HeldRecording = Readonly<{ source: SessionFilePreviewSource; name: string }>;
type Refusal = Readonly<{ ok: false; errorCode: string; error: string }>;

const styles = StyleSheet.create(theme => ({
    review: { gap: theme.space.s8, paddingVertical: theme.space.s8 },
    controls: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, alignItems: 'center' },
    video: { width: '100%', aspectRatio: 16 / 9, backgroundColor: theme.colors.surface.inset },
}));

function refuse(errorCode: string): Refusal {
    return { ok: false, errorCode, error: errorCode };
}

function releasePreview(source: SessionFilePreviewSource): void {
    if (source.kind === 'object-url') source.revoke();
    else void source.delete();
}

function RecordingPreview({ source }: { source: SessionFilePreviewSource }) {
    const [decodeFailed, setDecodeFailed] = React.useState(false);
    const onDecodeError = React.useCallback(() => setDecodeFailed(true), []);
    return (
        <View style={styles.video}>
            {decodeFailed ? <SurfaceStateCard kind="error" title={t('screenCapture.recording.mediaFailed')} />
                : <HeldVideoPlayer uri={source.uri} title={t('screenCapture.recording.title')} isActive onError={onDecodeError} />}
        </View>
    );
}

export function MachineComputerRecordingReview(props: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    recording: ComputerRecordingSessionV1;
    execute: ComputerActionExecute;
    onDiscard: () => void;
}>) {
    const { accountLifetime, recording, execute } = props;
    const { serverId, accountId } = accountLifetime.scope;
    const lifetime = React.useRef<AbortController | null>(null);
    const [active, setActive] = React.useState<HeldRecording | null>(null);
    React.useEffect(() => active ? () => releasePreview(active.source) : undefined, [active]);
    React.useEffect(() => {
        const controller = new AbortController();
        lifetime.current = controller;
        const retirement = accountLifetime.onRetire(() => { controller.abort(); setActive(null); });
        return () => { controller.abort(); retirement.dispose(); };
    }, [accountLifetime]);

    const [attached, setAttached] = React.useState<SessionAddress | null>(null);
    const [destination, setDestination] = React.useState<Readonly<{ address: SessionAddress; label: string }> | null>(null);
    const [choosing, setChoosing] = React.useState(false);
    const [busy, setBusy] = React.useState(false);
    const [failure, setFailure] = React.useState<Refusal | null>(null);
    const chip = React.useRef<View>(null);
    const navigateToSession = useNavigateToSession();
    const readPage = React.useCallback((request: SessionChooserPageRequest) => readSessionChooserPage(request, {
        serverId, requireImageInput: false,
    }), [serverId]);

    async function openReview(signal: AbortSignal): Promise<Refusal | void> {
        const opened = await previewComputerRecording({
            recording: { machineId: recording.machineId, recordingId: recording.recordingId },
            execute, accountLifetime, signal,
        });
        if (!opened.ok) return opened;
        if (signal.aborted) {
            releasePreview(opened.source);
            return;
        }
        setDestination(null);
        setActive({ source: opened.source, name: opened.name });
    }

    async function run(operation: (signal: AbortSignal) => Promise<Refusal | void>) {
        const signal = lifetime.current?.signal;
        if (busy || !signal || signal.aborted) return;
        setBusy(true);
        setFailure(null);
        try {
            const result = await operation(signal);
            if (result && !signal.aborted) setFailure(result);
        } catch {
            if (!signal.aborted) setFailure(refuse('computer_recording_transfer_unavailable'));
        } finally { if (!signal.aborted) setBusy(false); }
    }

    return (
        <View style={styles.review} testID="machine-computer-recording-review">
            {active ? <RecordingPreview source={active.source} /> : null}
            {failure ? <SurfaceStateCard kind="error" title={resolveActionExecutionFailureMessage(failure, t('common.requestFailed')) ?? t('common.requestFailed')} /> : null}
            <View style={styles.controls}>
                <Text variant="label" testID="machine-computer-recording-name">{joinHappierFacts(t('screenCapture.recording.title'),
                    recording.durationMs ? formatPlaybackTime(recording.durationMs / 1000) : null)}</Text>
                {!active ? (
                    <>
                        <RoundButton size="small" title={t('screenCapture.recording.play')} loading={busy}
                            testID="machine-computer-recording-play" onPress={() => void run(openReview)} />
                        <RoundButton size="small" display="secondary" title={t('screenCapture.window.discard')} disabled={busy} onPress={props.onDiscard} />
                    </>
                ) : null}
                {active ? (
                    <>
                        <View ref={chip} collapsable={false}>
                            <RoundButton size="small" display="secondary" title={destination?.label ?? t('screenCapture.window.chooseSession')}
                                disabled={busy} onPress={() => setChoosing(true)} />
                        </View>
                        <SessionChooser open={choosing} anchorRef={chip} readPage={readPage} selected={destination?.address ?? null}
                            title={t('screenCapture.chooser.attachTo')} enterHint={t('screenCapture.window.addToDraft')}
                            onSelect={address => {
                                const target = readSessionSelectionSnapshot().find(session =>
                                    areSessionAddressesEqual({ serverId: session.serverId, sessionId: session.id }, address));
                                if (target) setDestination({ address, label: getSessionName(target) });
                                setChoosing(false);
                            }} onClose={() => setChoosing(false)} />
                        <RoundButton size="small" title={t('screenCapture.window.addToDraft')} loading={busy}
                            disabled={!destination} onPress={() => void run(async signal => {
                                if (!destination) return;
                                if (destination.address.serverId !== serverId || !accountLifetime.isCurrent()) {
                                    return refuse('action_account_scope_changed');
                                }
                                const { source, name } = active;
                                if (source.byteLength > readAttachmentsUploadConfig().maxFileBytes) return refuse('attachment_too_large');
                                const bytes = await readPreviewSourceBytes(source, signal);
                                signal.throwIfAborted();
                                const result = await appendToSessionDraft({
                                    sessionTarget: { ...destination.address, accountId }, items: [{ kind: 'video', source: {
                                        kind: 'memory', bytes, name, mimeType: source.mimeType,
                                    } }],
                                });
                                if (result.status !== 'applied') {
                                    return refuse(result.status === 'invalidOperation' ? result.reason : result.status);
                                }
                                signal.throwIfAborted();
                                setActive(null);
                                setAttached(destination.address);
                            })} />
                        <RoundButton size="small" display="secondary" title={t('common.close')} disabled={busy}
                            onPress={() => setActive(null)} />
                    </>
                ) : null}
                {attached && !active ? (
                    <RoundButton size="small" title={t('screenCapture.chooser.openInHappier')}
                        onPress={() => {
                            if (accountLifetime.isCurrent()) {
                                void navigateToSession(attached.sessionId, { serverId: attached.serverId });
                            }
                        }} />
                ) : null}
            </View>
        </View>
    );
}
