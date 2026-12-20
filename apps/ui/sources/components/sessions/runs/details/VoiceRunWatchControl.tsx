import * as React from 'react';
import { View } from 'react-native';
import type { VoiceVisualRunWatchResult } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { PoliteAccessibilityStatus } from '@/components/ui/accessibility/PoliteAccessibilityStatus';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { getGlobalVoiceVisualAttemptId, getRegisteredVoiceVisualFeature, subscribeToVoiceSessionSnapshot } from '@/voice/session/voiceSessionStore';
import type { VoiceVisualFeatureRegistration } from '@/voice/visual/registerVoiceVisualFeature';

type Watch = Extract<VoiceVisualFeatureRegistration, { available: true }>['runWatch'];
const noSubscription = () => () => {};

export function VoiceRunWatchControl({ scope, runKey, running, wait }: Readonly<{
    scope: ServerAccountScope;
    runKey: string;
    running: boolean;
    wait(signal: AbortSignal): Promise<VoiceVisualRunWatchResult>;
}>) {
    const readAttempt = () => getGlobalVoiceVisualAttemptId(scope);
    const attemptId = React.useSyncExternalStore(subscribeToVoiceSessionSnapshot, readAttempt, readAttempt);
    const [mounted, setMounted] = React.useState<Readonly<{
        attemptId: string;
        watch: Watch;
    }> | null>(null);
    React.useEffect(() => {
        if (!attemptId) return;
        const registration = getRegisteredVoiceVisualFeature(attemptId);
        if (!registration) return;
        let listening = true;
        fireAndForget(registration.then(feature => {
            if (listening && feature?.available) setMounted({ attemptId, watch: feature.runWatch });
        }), { tag: 'VoiceRunWatch.mount' });
        return () => { listening = false; };
    }, [attemptId]);

    const watch = mounted?.attemptId === attemptId ? mounted?.watch : null;
    const read = () => watch?.read(runKey) ?? null;
    const state = React.useSyncExternalStore(watch?.subscribe ?? noSubscription, read, read);
    if (!watch) return null;
    const status = state?.status;
    const result = status === 'finished' ? t('voicePresence.runWatch.finished')
        : status === 'unavailable' ? t('voicePresence.runWatch.unavailable') : null;
    if (!running && status !== 'watching' && !result) return null;
    return <View style={{ alignItems: 'flex-start' }}>
        {status === 'watching'
            ? <RoundButton testID="session-run-voice-watch-stop" size="small" display="secondary" title={t('voicePresence.runWatch.stop')} onPress={() => watch.stop(runKey)} />
            : running && <RoundButton testID="session-run-voice-watch-start" size="small" display="secondary" title={t('voicePresence.runWatch.start')} onPress={() => watch.start(runKey, wait)} />}
        {result && <Text testID="session-run-voice-watch-result">{result}</Text>}
        <PoliteAccessibilityStatus statusTestID="session-run-voice-watch-announcement" transitionKey={status ?? 'idle'} announcement={result ?? ''} />
    </View>;
}
