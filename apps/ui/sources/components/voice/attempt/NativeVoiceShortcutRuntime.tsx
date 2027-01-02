import * as React from 'react';
import { AppState } from 'react-native';
import { VoiceConversationActionOutputSchemas } from '@happier-dev/protocol/actions/voiceConversationActionFamily';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { readVoiceStartRefusalRecovery } from './presentVoiceStartRefusal';
import { Modal } from '@/modal';
import { useActiveServerAccountScope, useLocalSetting } from '@/sync/domains/state/storage';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useSettingsReady } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';
import { subscribeAppStateChange } from '@/utils/runtime/isRuntimeActive';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { VoiceShortcutRequest } from '@/voice/session/nativeVoiceShortcut';

const isForeground = () => AppState.currentState === 'active';

export function NativeVoiceShortcutRuntime({ isAuthenticated, request }: Readonly<{
    isAuthenticated: boolean;
    request: VoiceShortcutRequest;
}>) {
    const enabled = useLocalSetting('voiceShortcutEnabled');
    React.useEffect(() => {
        if (!isAuthenticated || !enabled) request.finish();
    }, [enabled, isAuthenticated, request]);
    return isAuthenticated && enabled ? <AdmitShortcut request={request} /> : null;
}

function AdmitShortcut({ request }: Readonly<{ request: VoiceShortcutRequest }>) {
    const router = useRouter();
    const account = useActiveServerAccountScope();
    const settingsReady = useSettingsReady();
    const foreground = React.useSyncExternalStore(subscribeAppStateChange, isForeground, () => false);
    const { executeForPresentation, ready } = useMountedActionExecution(account);

    React.useEffect(() => {
        if (!foreground || !isForeground() || !settingsReady || !ready || !request.claim()) return;

        fireAndForget((async () => {
            const result = await executeForPresentation('ui.voice_global.start', {
                target: { kind: 'default' },
                expectedAttempt: null,
            });
            if (!result || !isForeground()) return;
            if (!result.ok) {
                Modal.alert(t('voicePresence.title'), presentActionExecutionFailure(result, t('errors.voiceSessionFailed')).reason);
                return;
            }
            const output = VoiceConversationActionOutputSchemas['ui.voice_global.start'].parse(result.result);
            if (output.voice.canStop || (output.status === 'unavailable' && output.code === 'stale_voice_attempt')) return;
            const failureMessage = output.voice.presentation?.failureMessage;
            if (failureMessage) {
                const recovery = output.status === 'unavailable' ? readVoiceStartRefusalRecovery(output.voice) : null;
                if (recovery) Modal.alert(t('voicePresence.title'), failureMessage, [
                    { text: t('common.cancel'), style: 'cancel' },
                    { text: recovery.label, onPress: () => router.push(recovery.target) },
                ]);
                else Modal.alert(t('voicePresence.title'), failureMessage);
            } else if (output.status === 'unavailable') {
                Modal.alert(t('voicePresence.title'), t('errors.voiceSessionFailed'));
            }
        })().finally(request.finish), { tag: 'NativeVoiceShortcut.start' });
    }, [executeForPresentation, foreground, ready, request, router, settingsReady]);
    return null;
}
