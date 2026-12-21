import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { COMPUTER_RECORDING_ACTION_IDS_V1 as ids } from '@happier-dev/protocol/actions/actionIds';
import { ComputerRecordingCapturePreparedV1Schema, type ComputerRecordingSessionV1 } from '@happier-dev/protocol/computer/recording';
import type { VoiceVisualDraftReceipt, VoiceVisualHandoff } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { readAttachmentsUploadConfig } from '@/components/sessions/attachments/useAttachmentsUploadConfig';
import { appendToSessionDraft } from '@/components/sessions/composer/appendToSessionDraft';
import { readSessionFileUploadAvailability } from '@/components/sessions/files/readSessionFileUploadAvailability';
import { SessionChooser } from '@/components/sessions/selection/SessionChooser';
import { readSessionChooserPage, readSessionSelectionSnapshot, type SessionChooserPageRequest } from '@/components/sessions/selection/readSessionChooserPage';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useFilePreviewSource } from '@/components/ui/media/useFilePreviewSource';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { HeldVideoPlayer } from '@/components/workspaces/files/file/HeldVideoPlayer';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import type { ComputerActionExecute } from '@/sync/domains/computer/computerControlClient';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areSessionAddressesEqual, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { downloadComputerRecording } from '@/sync/domains/transfers/runtime/transferRuntime/families/computerRecordingTransfers';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import type { VoiceVisualFeatureRegistration } from '@/voice/visual/registerVoiceVisualFeature';

type Capture = Readonly<{
    kind: 'recording';
    source: Extract<Awaited<ReturnType<typeof downloadComputerRecording>>, { ok: true }>['source'];
}>;
type Refusal = Readonly<{ ok: false; errorCode: string; error: string }>;
type Handoff = VoiceVisualHandoff<Capture, Refusal, Refusal>;
type Review = NonNullable<ReturnType<Handoff['offer']>>;

const styles = StyleSheet.create(theme => ({
    review: { gap: theme.space.s8, paddingVertical: theme.space.s8 },
    controls: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, alignItems: 'center' },
    video: { width: '100%', aspectRatio: 16 / 9, backgroundColor: theme.colors.surface.inset },
}));

function refuse(errorCode: string): Refusal {
    return { ok: false, errorCode, error: errorCode };
}

function RecordingPreview({ source }: Pick<Capture, 'source'>) {
    const preview = useFilePreviewSource({
        source: { kind: 'bytes', name: source.name, bytes: source.bytes }, mimeType: source.mimeType, enabled: true,
    });
    const [decodeFailed, setDecodeFailed] = React.useState(false);
    const onDecodeError = React.useCallback(() => setDecodeFailed(true), []);
    return (
        <View style={styles.video}>
            {preview.status === 'loaded' && !decodeFailed ? (
                <HeldVideoPlayer uri={preview.uri} title={t('screenCapture.recording.title')} isActive onError={onDecodeError} />
            ) : (
                <SurfaceStateCard kind={preview.status === 'error' || decodeFailed ? 'error' : 'loading'}
                    title={t(preview.status === 'error' || decodeFailed ? 'screenCapture.recording.mediaFailed' : 'screenCapture.recording.openingTitle')} />
            )}
        </View>
    );
}

export function MachineComputerRecordingReview(props: Readonly<{
    feature: Extract<VoiceVisualFeatureRegistration, { available: true }> | null;
    accountLifetime: ServerAccountScopeLifetime;
    recording: ComputerRecordingSessionV1;
    execute: ComputerActionExecute;
    onDiscard: () => void;
}>) {
    const { accountLifetime, recording, execute, feature } = props;
    const { serverId, accountId } = accountLifetime.scope;
    const lifetime = React.useRef<AbortController | null>(null);
    React.useEffect(() => {
        const controller = new AbortController();
        lifetime.current = controller;
        const retirement = accountLifetime.onRetire(() => controller.abort());
        return () => { controller.abort(); retirement.dispose(); };
    }, [accountLifetime]);

    const [active, setActive] = React.useState<Readonly<{ handoff: Handoff; review: Review }> | null>(null);
    const [attached, setAttached] = React.useState<VoiceVisualDraftReceipt | null>(null);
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
        if (!feature?.available || signal.aborted) return refuse('target_unavailable');
        const result = await execute(ids.attachToComposer,
            { machineId: recording.machineId, sourceId: recording.sourceId, recordingId: recording.recordingId, destination: { kind: 'draft' } },
            { signal, surface: 'ui', authority: 'present_user', externalActionTarget: { kind: 'machine', machineId: recording.machineId } });
        if (!result.ok) return result;
        const prepared = ComputerRecordingCapturePreparedV1Schema.safeParse(result.result);
        if (!prepared.success) return refuse('invalid_action_output');
        const transfer = await downloadComputerRecording({
            machineId: recording.machineId, accountLifetime, capture: prepared.data, signal,
            maxBytes: readAttachmentsUploadConfig().maxFileBytes,
        });
        if (!transfer.ok) return { ...transfer, errorCode: transfer.errorCode ?? 'computer_recording_transfer_unavailable' };
        const handoff = feature.createVisualHandoff<Capture, Refusal, Refusal>({
            async attach(capture, destination, attachSignal) {
                if (destination.serverId !== serverId || !accountLifetime.isCurrent()) return refuse('action_account_scope_changed');
                const availability = await readSessionFileUploadAvailability(destination);
                attachSignal.throwIfAborted();
                if (!availability.uploadAvailable) return refuse('session_input_target_unavailable');
                const result = await appendToSessionDraft({
                    sessionTarget: { ...destination, accountId }, items: [{ kind: 'video', source: capture.source }],
                });
                if (result.status !== 'applied') {
                    return refuse(result.status === 'invalidOperation' ? result.reason : result.status);
                }
                return { ok: true, receipt: { destination, attachmentIds: result.attachmentIds } };
            },
            async deliver() {
                // The destination composer displays and submits its whole draft.
                return refuse('session_input_target_unavailable');
            },
        }, signal);
        const review = handoff.offer({ kind: 'recording', source: transfer.source }, signal);
        if (!review) return refuse('tool_cancelled');
        setActive({ handoff, review });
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
            {active ? <RecordingPreview source={active.review.capture.source} /> : null}
            {failure ? <SurfaceStateCard kind="error" title={resolveActionExecutionFailureMessage(failure, t('common.requestFailed')) ?? t('common.requestFailed')} /> : null}
            <View style={styles.controls}>
                {!active && !attached ? (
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
                            disabled={!destination} onPress={() => void run(async () => {
                                if (!destination) return;
                                const result = await active.handoff.attach(active.review, destination.address);
                                if (!result.ok) return result;
                                setActive(null);
                                setAttached(result.receipt);
                            })} />
                        <RoundButton size="small" display="secondary" title={t('common.close')} disabled={busy}
                            onPress={() => { active.handoff.dismiss(active.review); setActive(null); }} />
                    </>
                ) : null}
                {attached ? (
                    <RoundButton size="small" title={t('screenCapture.chooser.openInHappier')}
                        onPress={() => {
                            if (accountLifetime.isCurrent()) {
                                void navigateToSession(attached.destination.sessionId, { serverId: attached.destination.serverId });
                            }
                        }} />
                ) : null}
            </View>
        </View>
    );
}
