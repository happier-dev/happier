import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { resolveComputerAccess, type ComputerSelectedTargetResponseV1 } from '@happier-dev/protocol/computer/v1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useVoiceAttemptControl, VOICE_ATTEMPT_IDLE_TARGET_GLOBAL } from '@/components/voice/attempt/useVoiceAttemptControl';
import { Modal } from '@/modal';
import { subscribeToComputerSourceRetirement, type ComputerActionExecute, type ComputerMachinePersonScope } from '@/sync/domains/computer/computerControlClient';
import { readProductionMachineRpcLocalMachineId } from '@/sync/domains/machines/peer/mediation/rpc/productionRoute';
import { readServerAccountScopeOwnerLifetime, areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { desktopHostKind, desktopHostPlatform } from '@/utils/platform/desktopHost';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { readVoiceVisualPreferences } from '@/voice/visual/readVoiceVisualPreferences';
import type { VoiceVisualFeatureRegistration } from '@/voice/visual/registerVoiceVisualFeature';

import type { HeldComputerAnnotationProps } from './HeldComputerAnnotation';
import type { ComputerScreenPicture } from './computerPicture';

const noSubscription = () => () => {};
const readNoComputerShare = () => null;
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
    const nativeHere = active && desktopHostKind() === 'tauri' && desktopHostPlatform() === 'macos'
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
    React.useEffect(() => {
        if (!feature || !active || !nativeHere || !nativeReady || !guidedPictureId) return;
        const lifetime = new AbortController();
        fireAndForget((async () => {
            const { primaryMonitor } = await import('@tauri-apps/api/window');
            const monitor = await primaryMonitor();
            if (!monitor || lifetime.signal.aborted) return;
            await feature.showComputerDesktopGuidance(active, {
                read: nativePicture.read, subscribe: nativePicture.subscribe,
                primaryDisplayHeight: monitor.size.height / monitor.scaleFactor,
            }, lifetime.signal);
        })(), { tag: 'computer.voice.nativeGuidance', logError: false });
        return () => lifetime.abort();
    }, [active, feature, guidedPictureId, nativeHere, nativePicture, nativeReady]);
    const onPictureChange = nativeHere ? nativePicture.report : undefined;
    const target = selection?.selectedTarget;
    const provider = selection?.provider;
    const heldAnnotation: HeldComputerAnnotationProps | undefined = active && picture?.uri && (editing || guidance?.marks.length)
        ? {
            id: picture.id, source: { uri: picture.uri, ...picture.image }, document: active.marks.read()!.person,
            guidance: guidance ?? undefined,
            onDocumentChange: document => { active.marks.update(picture, 'person', document.marks); },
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
                <RoundButton size="small" display="secondary" testID="computer-voice-mark" disabled={pending}
                    title={t(heldAnnotation ? 'common.done' : 'files.annotate.annotate')} onPress={() => {
                        if (heldAnnotation) {
                            setEditing(false);
                            active.marks.present(null);
                        } else fireAndForget(annotate(), { tag: 'computer.voice.annotate', logError: false });
                    }} />
                <RoundButton size="small" display="secondary" testID="computer-voice-stop"
                    title={`${t('voicePresence.title')} · ${t('computerUse.picker.stopSharing')}`} onPress={stopVoiceSharing} />
            </> : <ShareWithVoice disabled={pending} onShare={share} />}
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
