import * as React from 'react';

import { PoliteAccessibilityStatus } from '@/components/ui/accessibility/PoliteAccessibilityStatus';
import { getRegisteredVoiceVisualFeature } from '@/voice/session/voiceSessionStore';
import type { VoiceVisualFeatureRegistration } from '@/voice/visual/registerVoiceVisualFeature';
import { resolveComputerRegionWatchMessage } from '@/voice/visual/resolveComputerRegionWatchMessage';

import type { ComputerWatchStream } from './ComputerScreenStreamScope';
import { useComputerScreenStream } from './useComputerScreenStream';

/** Watches are owned by the call even when the Machine route is gone. */
export function ComputerWatchRuntime({ attemptId }: Readonly<{ attemptId: string }>): React.ReactElement | null {
    const [feature, setFeature] = React.useState<Extract<VoiceVisualFeatureRegistration, { available: true }> | null>(null);
    React.useEffect(() => {
        let current = true;
        void getRegisteredVoiceVisualFeature(attemptId)?.then(result => {
            if (current && result?.available) setFeature(result);
        });
        return () => { current = false; };
    }, [attemptId]);
    return feature ? <ActiveComputerWatch feature={feature} /> : null;
}

export function ActiveComputerWatch({ feature }: Readonly<{ feature: Extract<VoiceVisualFeatureRegistration, { available: true }> }>) {
    const { subscribe, read, readSpoken, readStream } = feature.regionWatch;
    const status = React.useSyncExternalStore(subscribe, read, read);
    const stream = React.useSyncExternalStore(subscribe, readStream, readStream);
    const changes = status && 'changes' in status ? status.changes : 0;
    return <>
        {stream ? <WatchRelay stream={stream} /> : null}
        <PoliteAccessibilityStatus statusTestID="computer-voice-watch-announcement"
            transitionKey={`${status?.status ?? 'idle'}:${changes}`}
            announcement={readSpoken() ? '' : resolveComputerRegionWatchMessage(status)} />
    </>;
}

function WatchRelay({ stream }: Readonly<{ stream: ComputerWatchStream }>): null {
    const runtime = useComputerScreenStream(stream.input);
    React.useLayoutEffect(() => stream.publish(runtime), [runtime, stream]);
    React.useLayoutEffect(() => () => stream.publish(null), [stream]);
    return null;
}
