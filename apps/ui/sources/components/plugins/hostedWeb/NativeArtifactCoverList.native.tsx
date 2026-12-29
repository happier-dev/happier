import * as React from 'react';
import { Image } from 'expo-image';
import { PixelRatio, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import type { ArtifactCoverFrame, ArtifactCoverPresenter, ArtifactCoverRequest } from '@happier-dev/plugin-ui/advanced';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';

import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { createNativeAccountCoverFiles } from '@/sync/runtime/files/nativeCacheFileSink';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { subscribeRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { HostedInlineDocumentFrame } from './HostedArtifactFrame.native';
import type { HostedInlineDocumentFrameUnavailableCode } from './hostedInlineDocumentFrameTypes';
import { createArtifactCoverQueue } from './artifactCoverQueue';
import { ARTIFACT_COVER_PAGE } from './artifactCoverPage';

type Size = Readonly<{ width: number; height: number }>;
type SizedCover = ArtifactCoverRequest & Readonly<{ size: Size; backgroundColor: string }>;

function createCoverFrameChannel() {
    let nextId = 0;
    let pending: Readonly<{ id: number; dispatch(): void; finish(png: string | null): void }> | undefined;
    let send: ((message: unknown) => void) | undefined;
    let ready = false;
    let unavailable = false;
    return {
        draw(frames: readonly ArtifactCoverFrame[], size: Size, backgroundColor: string, signal: AbortSignal): Promise<string | null> {
            if (signal.aborted || unavailable) return Promise.resolve(null);
            return new Promise(resolve => {
                const id = ++nextId;
                const cancel = () => finish(null);
                const finish = (png: string | null) => {
                    signal.removeEventListener('abort', cancel);
                    if (pending?.id === id) pending = undefined;
                    resolve(png);
                };
                signal.addEventListener('abort', cancel, { once: true });
                const dispatch = () => send?.({ id, frames, ...size, backgroundColor });
                pending = { id, dispatch, finish };
                if (ready) dispatch();
            });
        },
        attach(post: (message: unknown) => void) {
            send = post;
            if (ready) pending?.dispatch();
            return () => {
                if (send !== post) return;
                ready = false;
                send = undefined;
                pending?.finish(null);
            };
        },
        loaded() {
            if (ready) return;
            ready = true;
            pending?.dispatch();
        },
        unavailable(code: HostedInlineDocumentFrameUnavailableCode) {
            unavailable = code === 'native_frame_adapter_unavailable' || code === 'hosted_web_profile_isolation_unavailable';
            ready = false;
            send = undefined;
            pending?.finish(null);
            return !unavailable;
        },
        receive(raw: unknown) {
            if (typeof raw !== 'string' || !pending) return;
            try {
                const message: unknown = JSON.parse(raw);
                if (!message || typeof message !== 'object' || Reflect.get(message, 'id') !== pending.id) return;
                const png: unknown = Reflect.get(message, 'png');
                pending.finish(typeof png === 'string' && png.startsWith('iVBORw0KGgo') ? png : null);
            } catch {
                pending?.finish(null);
            }
        },
    };
}

const CoverQueue = React.createContext<Readonly<{
    active: boolean;
    lifetime: ServerAccountScopeLifetime;
    request(input: Omit<SizedCover, 'size'>, size: Size, publish: (uri: string | null) => void): () => void;
}> | null>(null);
const styles = StyleSheet.create({
    worker: { position: 'absolute', width: 1, height: 1, opacity: 0 },
});

export function NativeArtifactCoverList({ active, lifetime, children }: React.PropsWithChildren<Readonly<{
    active: boolean;
    lifetime: ServerAccountScopeLifetime;
}>>) {
    const [frameNeeded, setFrameNeeded] = React.useState(false);
    const [frameGeneration, replaceFrame] = React.useReducer(generation => generation + 1, 0);
    const channel = React.useMemo(createCoverFrameChannel, [lifetime]);
    const [bundle] = React.useState(() => artifactHtmlBundleFromBodyV1(ARTIFACT_COVER_PAGE));
    const queue = React.useMemo(() => createArtifactCoverQueue<SizedCover>(
        createNativeAccountCoverFiles(lifetime.scope, () => lifetime.isCurrent()),
        (frames, signal, { size, backgroundColor }) => channel.draw(frames, size, backgroundColor, signal),
        setFrameNeeded,
    ), [channel, lifetime]);
    const request = React.useCallback((input: Omit<SizedCover, 'size'>, size: Size, publish: (uri: string | null) => void) =>
        queue.request({ ...input, size }, publish), [queue]);
    React.useLayoutEffect(() => {
        if (!active) {
            queue.clear();
            return;
        }
        const subscription = lifetime.onRetire(queue.clear);
        return () => {
            subscription.dispose();
            queue.clear();
        };
    }, [active, lifetime, queue]);
    const context = React.useMemo(() => ({ active, lifetime, request }), [active, lifetime, request]);
    return (
        <CoverQueue.Provider value={context}>
            {children}
            {active && frameNeeded ? (
                <View style={styles.worker} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                    <HostedInlineDocumentFrame
                        key={frameGeneration}
                        testID="native-artifact-cover-frame"
                        title="Artifact cover"
                        bundle={bundle}
                        network="none"
                        allowedNavigationOrigins={[]}
                        attachHostMessages={channel.attach}
                        onLoadEnd={channel.loaded}
                        onMessage={event => channel.receive(event.nativeEvent?.data)}
                        onUnavailable={code => { if (channel.unavailable(code)) replaceFrame(); }}
                    />
                </View>
            ) : null}
        </CoverQueue.Provider>
    );
}

export const NativeArtifactCoverPicture: ArtifactCoverPresenter['Picture'] = function NativeArtifactCoverPicture(input) {
    const list = React.useContext(CoverQueue);
    const reducedMotion = useReducedMotionPreference();
    const [size, setSize] = React.useState<Size | null>(null);
    const { artifactId, revision, theme, prepare, backgroundColor } = input;
    const demand = React.useMemo(() => ({ artifactId, revision, theme, prepare, backgroundColor }),
        [artifactId, revision, theme, prepare, backgroundColor]);
    const [picture, setPicture] = React.useState<Readonly<{ demand: typeof demand; list: typeof list; uri: string }> | null>(null);
    const onLayout = React.useCallback(({ nativeEvent }: LayoutChangeEvent) => {
        const width = PixelRatio.getPixelSizeForLayoutSize(nativeEvent.layout.width);
        const height = PixelRatio.getPixelSizeForLayoutSize(nativeEvent.layout.height);
        if (width > 0 && height > 0) setSize(current => current?.width === width && current.height === height ? current : { width, height });
    }, []);
    React.useEffect(() => {
        if (!list?.active || !size) return;
        const cancel = list.request(demand, size, uri =>
            setPicture(uri === null ? null : { demand, list, uri }));
        const retire = () => {
            cancel();
            setPicture(null);
        };
        const release = subscribeRegisteredStorageState((next, previous) => {
            if (!areServerAccountScopesEqual(next.profileScope, list.lifetime.scope)) return;
            // A later revision replaces the picture when the list brings it; only a removed row takes it away.
            if (next.artifacts[artifactId] === undefined && previous?.artifacts[artifactId] !== undefined) retire();
        }, { artifacts: [artifactId] });
        const retirement = list.lifetime.onRetire(retire);
        return () => {
            cancel();
            release();
            retirement.dispose();
        };
    }, [artifactId, demand, list, size]);
    const uri = picture && picture.list === list && picture.demand === demand ? picture.uri : null;
    return (
        <View testID="native-artifact-cover-slot" style={StyleSheet.absoluteFill} onLayout={onLayout} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {list?.active && uri ? <Image
                testID="native-artifact-cover-picture"
                style={StyleSheet.absoluteFill}
                source={{ uri }}
                contentFit="contain"
                cachePolicy="none"
                transition={reducedMotion ? 0 : 180}
                onError={() => setPicture(null)}
            /> : null}
        </View>
    );
};

export function createNativeArtifactCoverPresenter(lifetime: ServerAccountScopeLifetime): ArtifactCoverPresenter {
    return {
        renderList: props => <NativeArtifactCoverList {...props} lifetime={lifetime} />,
        Picture: NativeArtifactCoverPicture,
    };
}
