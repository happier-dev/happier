import * as React from 'react';
import type {
    VoicePresenceProps,
    VoiceMarkProps,
    VoiceStatusLineProps,
    VoiceTransportProps,
    VoiceCompactTranscriptProps,
} from '@happier-dev/plugin-ui';
import type { VoiceAttemptControlProjection } from '@/components/voice/attempt/useVoiceAttemptControl';
import type { VoiceReadAloud } from '@/components/voice/presence/VoiceReadAloud';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';

export const PluginVoiceContext = React.createContext<VoiceAttemptControlProjection | null>(null);
export const PluginReadAloudContext = React.createContext<VoiceReadAloud | null>(null);

export function usePluginVoiceAttempt() {
    return React.useContext(PluginVoiceContext)?.publicPresentation ?? null;
}

export function usePluginVoiceReadAloudPhase() {
    return React.useContext(PluginReadAloudContext)?.phase ?? null;
}

const LazyPluginVoicePresenceRuntime = retryableLazy<VoicePresenceProps>(
    () => import('./PluginVoicePresenceRuntime').then((module) => ({ default: module.PluginVoicePresenceRuntime })),
);
const LazyPluginVoiceMarkRuntime = retryableLazy<VoiceMarkProps>(
    () => import('./PluginVoicePresenceRuntime').then((module) => ({ default: module.PluginVoiceMarkRuntime })),
);
const LazyPluginVoiceStatusLineRuntime = retryableLazy<VoiceStatusLineProps>(
    () => import('./PluginVoicePresenceRuntime').then((module) => ({ default: module.PluginVoiceStatusLineRuntime })),
);
const LazyPluginVoiceCompactTranscriptRuntime = retryableLazy<VoiceCompactTranscriptProps>(
    () => import('./PluginVoicePresenceRuntime').then((module) => ({ default: module.PluginVoiceCompactTranscriptRuntime })),
);
const LazyPluginVoiceTransportRuntime = retryableLazy<VoiceTransportProps>(
    () => import('./PluginVoicePresenceRuntime').then((module) => ({ default: module.PluginVoiceTransportRuntime })),
);

/** Context only: lifecycle, subscription and presentation decisions stay in the existing hook. */
export function PluginVoicePresence(props: VoicePresenceProps): React.ReactElement {
    return (
        <React.Suspense fallback={props.children}>
            <LazyPluginVoicePresenceRuntime {...props} />
        </React.Suspense>
    );
}

export function PluginVoiceMark(props: VoiceMarkProps): React.ReactElement {
    return (
        <React.Suspense fallback={null}>
            <LazyPluginVoiceMarkRuntime {...props} />
        </React.Suspense>
    );
}

export function PluginVoiceStatusLine(props: VoiceStatusLineProps): React.ReactElement {
    return (
        <React.Suspense fallback={null}>
            <LazyPluginVoiceStatusLineRuntime {...props} />
        </React.Suspense>
    );
}

export function PluginVoiceCompactTranscript(props: VoiceCompactTranscriptProps): React.ReactElement {
    return (
        <React.Suspense fallback={null}>
            <LazyPluginVoiceCompactTranscriptRuntime {...props} />
        </React.Suspense>
    );
}

export function PluginVoiceTransport(props: VoiceTransportProps): React.ReactElement {
    return (
        <React.Suspense fallback={null}>
            <LazyPluginVoiceTransportRuntime {...props} />
        </React.Suspense>
    );
}
