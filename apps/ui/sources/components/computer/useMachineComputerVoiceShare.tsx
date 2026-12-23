import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { resolveComputerAccess, type ComputerSelectedTargetResponseV1 } from '@happier-dev/protocol/computer/v1';

import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { VoiceVisualComputerFrame, VoiceVisualGuidancePresentationResult } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { PoliteAccessibilityStatus } from '@/components/ui/accessibility/PoliteAccessibilityStatus';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useVoiceAttemptControl, VOICE_ATTEMPT_IDLE_TARGET_GLOBAL } from '@/components/voice/attempt/useVoiceAttemptControl';
import { Modal } from '@/modal';
import { subscribeToComputerSourceRetirement, type ComputerActionExecute, type ComputerMachinePersonScope } from '@/sync/domains/computer/computerControlClient';
import { readProductionMachineRpcLocalMachineId } from '@/sync/domains/machines/peer/mediation/rpc/productionRoute';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { readServerAccountScopeOwnerLifetime, areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { desktopHostKind, desktopHostPlatform } from '@/utils/platform/desktopHost';
import { decodeImageRgba } from '@/utils/image/decodeImageRgba';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { readVoiceVisualPreferences } from '@/voice/visual/readVoiceVisualPreferences';
import type { VoiceVisualFeatureRegistration } from '@/voice/visual/registerVoiceVisualFeature';

import type { HeldComputerAnnotationProps } from './HeldComputerAnnotation';
import type { ComputerScreenPicture } from './computerPicture';

type NativeGuidance = Extract<VoiceVisualGuidancePresentationResult, { ok: true }>;
type GuidancePresentation = Readonly<{
    binding: VoiceVisualComputerBinding;
    pictureId: string;
    state: Readonly<{ handle: NativeGuidance } | { code: string }>;
}>;

function readGuidanceFailureCode(error: unknown): string {
    return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
        ? error.code : 'native_failure';
}

const noSubscription = () => () => {};
const readNoComputerShare = () => null;
const FRAME_DATA_URL = /^data:(image\/(?:png|jpeg|webp));base64,/;

type LivePicture = Readonly<{
    read(): ComputerScreenPicture | null;
    subscribe(listener: () => void): () => void;
}>;

/**
 * The viewer's live frames for a region watch, decoded one at a time (the newest waiting frame wins). A frame identical to the
 * last one is never decoded. The watch ends with a reason when the picture goes down or the viewer that feeds it unmounts.
 */
function subscribeLiveFrames(picture: LivePicture, viewer: AbortSignal) {
    return (receive: (frame: VoiceVisualComputerFrame) => void, signal: AbortSignal) => {
        let last: string | undefined;
        let waiting: string | undefined;
        let decoding = false;
        const end = (code: string, cause?: unknown) => { if (!signal.aborted) receive({ status: 'unavailable', code, ...(cause ? { cause } : {}) }); };
        async function drain() {
            decoding = true;
            while (waiting && !signal.aborted) {
                const url = waiting;
                waiting = undefined;
                const header = FRAME_DATA_URL.exec(url);
                if (!header) { end('computer_frame_unreadable'); break; }
                try {
                    const { width, height, rgba } = await decodeImageRgba(decodeBase64(url.slice(header[0].length)), header[1]!);
                    if (!signal.aborted) receive({ status: 'frame', width, height, rgba });
                } catch (cause) {
                    end('computer_frame_unreadable', cause);
                    break;
                }
            }
            decoding = false;
        }
        const onPicture = () => {
            const current = picture.read();
            if (current && !current.up) { end('computer_picture_unavailable'); return; }
            const url = current?.frameUrl;
            if (!url || url === last) return;
            last = url;
            waiting = url;
            if (!decoding) void drain();
        };
        const hidden = () => end('viewer_hidden');
        viewer.addEventListener('abort', hidden, { once: true });
        const unsubscribe = picture.subscribe(onPicture);
        onPicture();
        return () => {
            viewer.removeEventListener('abort', hidden);
            unsubscribe();
        };
    };
}
const styles = StyleSheet.create(theme => ({
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, paddingVertical: theme.space.s8 },
}));

export function useMachineComputerVoiceShare(input: Readonly<{
    feature: Extract<VoiceVisualFeatureRegistration, { available: true }> | null;
    scope: ComputerMachinePersonScope;
    accountLifetime: ServerAccountScopeLifetime;
    selection: ComputerSelectedTargetResponseV1 | null;
    targetTitle?: string | null;
    execute: ComputerActionExecute;
}>) {
    const { feature, scope, accountLifetime, selection, targetTitle, execute } = input;
    const sourceId = selection?.sourceId;
    const readShare = feature?.readComputerShare ?? readNoComputerShare;
    const binding = React.useSyncExternalStore(feature?.subscribeComputerShare ?? noSubscription, readShare, readShare);
    const active = binding && binding.sourceId === sourceId && binding.source.machineId === scope.machineId
        && areServerAccountScopesEqual(binding.accountScope, accountLifetime.scope) ? binding : null;
    const [editing, setEditing] = React.useState(false);
    const [pending, setPending] = React.useState(false);
    const mount = React.useRef<AbortController | null>(null);
    React.useLayoutEffect(() => {
        const lifetime = new AbortController();
        mount.current = lifetime;
        setPending(false);
        setEditing(false);
        return () => lifetime.abort();
    }, [accountLifetime, feature, sourceId]);

    React.useLayoutEffect(() => {
        setEditing(false);
        setPending(false);
    }, [active]);
    const subscribe = active?.marks.subscribe ?? noSubscription;
    const readPicture = () => active?.marks.read()?.picture ?? null;
    const readGuidance = () => active?.marks.read()?.voice ?? null;
    const picture = React.useSyncExternalStore(subscribe, readPicture, readPicture);
    const guidance = React.useSyncExternalStore(subscribe, readGuidance, readGuidance);
    const regionWatch = feature?.regionWatch;
    const readRegion = () => active && regionWatch ? regionWatch.read(active) : null;
    const region = React.useSyncExternalStore(regionWatch?.subscribe ?? noSubscription, readRegion, readRegion);
    const watchingRegion = region?.status === 'watching';
    const nativeHere = !!active && desktopHostKind() === 'tauri' && desktopHostPlatform() === 'macos'
        && readProductionMachineRpcLocalMachineId(accountLifetime.scope.serverId) === scope.machineId;
    const nativePicture = React.useMemo(() => {
        let current: ComputerScreenPicture | null = null;
        const listeners = new Set<() => void>();
        return {
            read: () => current,
            available: () => current?.up === true && !!current.nativeGeometry,
            subscribe(listener: () => void) {
                listeners.add(listener);
                return () => { listeners.delete(listener); };
            },
            report(next: ComputerScreenPicture) {
                current = next;
                for (const listener of listeners) listener();
            },
        };
    }, [active]);
    const nativeReady = React.useSyncExternalStore(nativePicture.subscribe, nativePicture.available, nativePicture.available);
    const guidedPictureId = guidance?.marks.length ? picture?.id : null;
    const [presentation, setPresentation] = React.useState<GuidancePresentation | null>(null);
    const currentPresentation = nativeReady && nativeHere && presentation?.binding === active
        && presentation?.pictureId === guidedPictureId ? presentation : null;
    React.useEffect(() => {
        if (!feature || !active || !nativeHere || !nativeReady || !guidedPictureId) return;
        const lifetime = new AbortController();
        const publish = (state: GuidancePresentation['state']) => {
            if (!lifetime.signal.aborted && !active.signal.aborted) {
                setPresentation({ binding: active, pictureId: guidedPictureId, state });
            }
        };
        // Any handle or fallback from the previous geometry belongs to its retired presentation.
        setPresentation(null);
        void (async () => {
            try {
                const { primaryMonitor } = await import('@tauri-apps/api/window');
                const monitor = await primaryMonitor();
                if (lifetime.signal.aborted) return;
                if (!monitor) { publish({ code: 'surface_unavailable' }); return; }
                const shown = await feature.showComputerDesktopGuidance(active, {
                    read: nativePicture.read, subscribe: nativePicture.subscribe,
                    primaryDisplayHeight: monitor.size.height / monitor.scaleFactor,
                }, lifetime.signal);
                if (!shown.ok) { publish({ code: readGuidanceFailureCode(shown.error) }); return; }
                publish({ handle: shown });
                const terminal = await shown.done;
                if (!lifetime.signal.aborted && !active.signal.aborted) {
                    setPresentation(current => current && 'handle' in current.state && current.state.handle === shown
                        ? { ...current, state: { code: terminal.code } } : current);
                }
            } catch (error) {
                publish({ code: readGuidanceFailureCode(error) });
            }
        })();
        return () => lifetime.abort();
    }, [active, feature, guidedPictureId, nativeHere, nativePicture, nativeReady]);
    const nativeState = currentPresentation?.state;
    const nativeHandle = nativeState && 'handle' in nativeState ? nativeState.handle : null;
    const nativeRefusal = nativeState && 'code' in nativeState ? nativeState.code : null;

    async function setGuidanceMode(mode: 'point' | 'draw') {
        if (!nativeHandle || !currentPresentation) return;
        try {
            await nativeHandle.annotate(mode);
        } catch (error) {
            setPresentation(held => held === currentPresentation ? { ...held, state: { code: readGuidanceFailureCode(error) } } : held);
            fireAndForget(nativeHandle.close(), { tag: 'computer.voice.nativeGuidance.close' });
        }
    }

    // Live frames are read only for the native overlay or a running region watch.
    const onPictureChange = nativeHere || watchingRegion ? nativePicture.report : undefined;
    function toggleRegionWatch() {
        const viewer = mount.current?.signal;
        if (!active || !regionWatch || !viewer || viewer.aborted) return;
        if (watchingRegion) regionWatch.stop(active);
        else regionWatch.start(active, subscribeLiveFrames(nativePicture, viewer));
    }
    function leaveHeldPicture() {
        setEditing(false);
        active?.marks.present(null);
    }
    const regionMessage = region?.status === 'changed' || (region?.status === 'watching' && 'changes' in region)
        ? t('voicePresence.heldPicture.changed')
        : region?.status === 'unavailable' ? resolveActionExecutionFailureMessage(
            region.cause ?? { ok: false, errorCode: region.code }, t('voicePresence.heldPicture.unavailable'),
        ) ?? t('voicePresence.heldPicture.unavailable') : '';
    const target = selection?.selectedTarget;
    const provider = selection?.provider;
    const heldAnnotation: HeldComputerAnnotationProps | undefined = active && picture?.uri && (editing || guidance?.marks.length)
        ? {
            id: picture.id, source: { uri: picture.uri, ...picture.image }, document: active.marks.read()!.person,
            guidance: guidance ?? undefined,
            onDocumentChange: document => { active.marks.update(picture, 'person', document.marks); },
            onInteract: leaveHeldPicture,
            ...(regionWatch ? { onWatchRegion: toggleRegionWatch, watchingRegion } : {}),
        } : undefined;

    function stopVoiceSharing() {
        active?.release();
        setEditing(false);
        setPending(false);
    }

    if (!feature || !sourceId || !target || !provider) return { heldAnnotation, controls: null, stopVoiceSharing, onPictureChange };
    const registered = feature;

    async function share(processingDestination: string) {
        const lifetime = mount.current;
        if (!lifetime || lifetime.signal.aborted || !sourceId || !target || !provider) return;
        setPending(true);
        try {
            const availableAccess = resolveComputerAccess(selection?.access ?? selection?.approvalDisplay.access);
            const defaultAccess = readVoiceVisualPreferences(accountLifetime.scope).defaultAccess;
            const review = registered.reviewComputerShare({
                source: { machineId: scope.machineId, target, provider },
                access: availableAccess === 'use' ? defaultAccess : availableAccess,
                processingDestination,
            }, { sourceId, accountLifetime: readServerAccountScopeOwnerLifetime(accountLifetime), signal: lifetime.signal });
            const disclosure = review.disclosure;
            const title = targetTitle || t('computerUse.presentation.tabFallback');
            const see = t('computerUse.picker.accessSeeHint', { agent: disclosure.processingDestination });
            const use = t('computerUse.picker.accessUseHint', { agent: disclosure.processingDestination });
            const display = t('computerUse.picker.wholeDisplayBody', { display: title });
            const confirmed = await Modal.confirm(t('voicePresence.title'),
                [disclosure.access === 'see' ? see : use, ...(disclosure.mayIncludeNotifications ? [display] : [])].join('\n\n'), {
                    signal: lifetime.signal, confirmText: t('computerUse.picker.share'),
                    facts: [{ label: t('computerUse.presentation.sourceA11y'), value: title }],
                });
            if (!confirmed) return;
            const next = await review.share();
            if (!('marks' in next) || next.signal.aborted) return;
            subscribeToComputerSourceRetirement({ ...scope, serverId: accountLifetime.scope.serverId }, next.sourceId, next.signal, next.release);
        } finally {
            if (!lifetime.signal.aborted) setPending(false);
        }
    }

    async function annotate() {
        if (!active || active.signal.aborted) return;
        if (picture?.uri) { setEditing(true); return; }
        const paneSignal = mount.current?.signal;
        if (!paneSignal || paneSignal.aborted) return;
        setPending(true);
        try {
            const answer = await execute('computer.capture', { ...active.source, sourceId: active.sourceId }, {
                surface: 'ui', authority: 'present_user', runtimeAccountId: accountLifetime.scope.accountId,
                expectedAccountId: accountLifetime.scope.accountId, serverId: accountLifetime.scope.serverId, signal: active.signal,
            });
            if (active.signal.aborted) return;
            const presented = registered.presentComputerCapture(active, answer);
            if (paneSignal.aborted) return;
            if (presented.ok && active.marks.read()?.picture.uri) setEditing(true);
            else Modal.alert(t('computerUse.presentation.screenUnavailableTitle', { machine: targetTitle ?? scope.machineId }),
                t('computerUse.presentation.screenUnavailableBody'));
        } finally {
            if (!active.signal.aborted && !paneSignal.aborted) setPending(false);
        }
    }

    return {
        heldAnnotation, stopVoiceSharing, onPictureChange,
        controls: <View style={styles.actions}>
            {active ? <>
                {nativeHandle ? <>
                    <RoundButton size="small" display="secondary" testID="computer-voice-guidance-point"
                        title={t('voicePresence.nativeGuidance.point')} onPress={() => void setGuidanceMode('point')} />
                    <RoundButton size="small" display="secondary" testID="computer-voice-guidance-draw"
                        title={t('files.annotate.tools.freehand')} onPress={() => void setGuidanceMode('draw')} />
                </> : null}
                {guidedPictureId && (!nativeHere || !nativeReady || nativeRefusal) ? <SurfaceStateCard
                    kind="unavailable" size="line" testID="computer-voice-guidance-fallback"
                    title={t(nativeHere ? 'voicePresence.nativeGuidance.viewerFallback' : 'voicePresence.nativeGuidance.localMacOnly')}
                    diagnosticCode={nativeRefusal} /> : null}
                <RoundButton size="small" display="secondary" testID="computer-voice-mark" disabled={pending}
                    title={t(heldAnnotation ? 'common.done' : 'files.annotate.annotate')} onPress={() => {
                        if (heldAnnotation) leaveHeldPicture();
                        else fireAndForget(annotate(), { tag: 'computer.voice.annotate', logError: false });
                    }} />
                {watchingRegion && !heldAnnotation ? <RoundButton size="small" display="secondary" testID="computer-voice-watch-stop"
                    title={t('voicePresence.heldPicture.stopWatch')} onPress={toggleRegionWatch} /> : null}
                <RoundButton size="small" display="secondary" testID="computer-voice-stop"
                    title={`${t('voicePresence.title')} · ${t('computerUse.picker.stopSharing')}`} onPress={stopVoiceSharing} />
            </> : <ShareWithVoice disabled={pending} onShare={share} />}
            {active && regionMessage ? <Text variant="meta" testID="computer-voice-watch-result">{regionMessage}</Text> : null}
            {active ? <PoliteAccessibilityStatus statusTestID="computer-voice-watch-announcement"
                transitionKey={region ? `${region.status}:${'changes' in region ? region.changes : 0}` : 'idle'} announcement={regionMessage} /> : null}
        </View>,
    };
}

function ShareWithVoice({ disabled, onShare }: Readonly<{
    disabled: boolean; onShare(destination: string): Promise<void>;
}>) {
    const { serviceTitle } = useVoiceAttemptControl(VOICE_ATTEMPT_IDLE_TARGET_GLOBAL);
    return <RoundButton size="small" display="secondary" testID="computer-voice-share"
        title={`${t('voicePresence.title')} · ${t('computerUse.picker.share')}`} disabled={disabled || !serviceTitle}
        onPress={() => { if (serviceTitle) fireAndForget(onShare(serviceTitle), { tag: 'computer.voice.share', logError: false }); }} />;
}
