import * as React from 'react';
import { Image as RNImage, PixelRatio, View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import {
    Canvas,
    ColorMatrix,
    FilterMode,
    Image as SkiaImage,
    MipmapMode,
    Skia,
    type SkImage,
} from '@shopify/react-native-skia';
import { cancelAnimation, useDerivedValue, useSharedValue } from 'react-native-reanimated';
import type { ImageProps } from 'expo-image';

import type { ResolvedPetAnimationFrame } from '@/components/pets/contract/resolvePetAnimationFrame';
import { startBotFaceSteps } from '@/components/sessions/bots/face/botFaceSteps';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';

import { petSpriteLayout, type PetSpriteFit } from './petSpriteGeometry';
import type { PetSpriteTrack } from './PetSprite';

type PetSpriteDataProps = ViewProps & Readonly<{
    dataSet: Readonly<{ petState: ResolvedPetAnimationFrame['state'] }>;
    'data-pet-state': ResolvedPetAnimationFrame['state'];
}>;

type NativeSkiaDataSource = string | number | Uint8Array | null | undefined;

export type { PetSpriteTrack } from './PetSprite';

export type PetSpriteProps = Readonly<{
    frame: ResolvedPetAnimationFrame;
    spriteVersionNumber?: 1 | 2;
    spritesheetSource?: ImageProps['source'];
    scale?: number;
    fit?: PetSpriteFit;
    track?: PetSpriteTrack | null;
    monochrome?: boolean;
    testID?: string;
    style?: StyleProp<ViewStyle>;
}>;

/** Every pet size is a downscale of the atlas: linear filtering over linear mipmaps keeps eyes and outline. */
const SMOOTH_SAMPLING = Object.freeze({
    filter: FilterMode.Linear,
    mipmap: MipmapMode.Linear,
});
/** Rec. 709 luminance, for the notch's not-live faces. */
const GREYSCALE = [
    0.2126, 0.7152, 0.0722, 0, 0,
    0.2126, 0.7152, 0.0722, 0, 0,
    0.2126, 0.7152, 0.0722, 0, 0,
    0, 0, 0, 1, 0,
];
const NO_OFFSETS: readonly Readonly<{ x: number; y: number }>[] = Object.freeze([]);

function resolveSkiaDataSource(source: ImageProps['source'] | undefined): NativeSkiaDataSource {
    if (typeof source === 'string' || typeof source === 'number' || source instanceof Uint8Array) {
        return source;
    }
    if (source && typeof source === 'object' && 'uri' in source && typeof source.uri === 'string') {
        return source.uri;
    }
    return undefined;
}

type SharedPetSkiaImageEntry = {
    refCount: number;
    image: SkImage | null;
    disposed: boolean;
    subscribers: Set<(image: SkImage | null) => void>;
};

const sharedPetSkiaImagesByKey = new Map<string, SharedPetSkiaImageEntry>();
const sharedPetSkiaImagesByBytes = new WeakMap<Uint8Array, SharedPetSkiaImageEntry>();

function getSharedPetSkiaImageEntry(source: NonNullable<NativeSkiaDataSource>): SharedPetSkiaImageEntry | undefined {
    if (source instanceof Uint8Array) return sharedPetSkiaImagesByBytes.get(source);
    const key = typeof source === 'number' ? `n:${source}` : `s:${source}`;
    return sharedPetSkiaImagesByKey.get(key);
}

function setSharedPetSkiaImageEntry(source: NonNullable<NativeSkiaDataSource>, entry: SharedPetSkiaImageEntry): void {
    if (source instanceof Uint8Array) {
        sharedPetSkiaImagesByBytes.set(source, entry);
        return;
    }
    const key = typeof source === 'number' ? `n:${source}` : `s:${source}`;
    sharedPetSkiaImagesByKey.set(key, entry);
}

function deleteSharedPetSkiaImageEntryIfCurrent(source: NonNullable<NativeSkiaDataSource>, entry: SharedPetSkiaImageEntry): void {
    if (source instanceof Uint8Array) {
        if (sharedPetSkiaImagesByBytes.get(source) === entry) sharedPetSkiaImagesByBytes.delete(source);
        return;
    }
    const key = typeof source === 'number' ? `n:${source}` : `s:${source}`;
    if (sharedPetSkiaImagesByKey.get(key) === entry) sharedPetSkiaImagesByKey.delete(key);
}

async function decodeSharedPetSkiaImage(source: NonNullable<NativeSkiaDataSource>): Promise<SkImage | null> {
    if (source instanceof Uint8Array) {
        const data = Skia.Data.fromBytes(source);
        try {
            return Skia.Image.MakeImageFromEncoded(data);
        } finally {
            data?.dispose?.();
        }
    }
    const uri = typeof source === 'number'
        ? (typeof RNImage?.resolveAssetSource === 'function' ? RNImage.resolveAssetSource(source)?.uri : undefined)
        : source;
    if (!uri) return null;
    const data = await Skia.Data.fromURI(uri);
    if (!data) return null;
    try {
        return Skia.Image.MakeImageFromEncoded(data);
    } finally {
        data?.dispose?.();
    }
}

/**
 * Shares one decoded Skia atlas texture across every mounted PetSprite using the same
 * spritesheet source (for example all 9 cells in PetPoseGrid or rows in a session list),
 * disposes temporary SkData immediately, and disposes the SkImage when the last consumer unmounts.
 */
function useSharedPetSkiaImage(source: NativeSkiaDataSource): SkImage | null {
    const [image, setImage] = React.useState<SkImage | null>(() => {
        if (source == null) return null;
        const existing = getSharedPetSkiaImageEntry(source);
        return existing && !existing.disposed ? existing.image : null;
    });

    React.useEffect(() => {
        if (source == null) {
            setImage(null);
            return;
        }
        let entry = getSharedPetSkiaImageEntry(source);
        if (!entry || entry.disposed) {
            const nextEntry: SharedPetSkiaImageEntry = {
                refCount: 0,
                image: null,
                disposed: false,
                subscribers: new Set(),
            };
            entry = nextEntry;
            setSharedPetSkiaImageEntry(source, nextEntry);
            void decodeSharedPetSkiaImage(source).then(
                (decoded) => {
                    if (nextEntry.disposed) {
                        decoded?.dispose?.();
                        return;
                    }
                    if (!decoded) {
                        deleteSharedPetSkiaImageEntryIfCurrent(source, nextEntry);
                        return;
                    }
                    nextEntry.image = decoded;
                    for (const notify of nextEntry.subscribers) {
                        notify(decoded);
                    }
                },
                () => {
                    if (!nextEntry.disposed) {
                        deleteSharedPetSkiaImageEntryIfCurrent(source, nextEntry);
                    }
                },
            );
        }
        const activeEntry = entry;
        activeEntry.refCount += 1;
        activeEntry.subscribers.add(setImage);
        setImage(activeEntry.image);
        return () => {
            activeEntry.subscribers.delete(setImage);
            activeEntry.refCount -= 1;
            if (activeEntry.refCount <= 0) {
                activeEntry.disposed = true;
                deleteSharedPetSkiaImageEntryIfCurrent(source, activeEntry);
                const toDispose = activeEntry.image;
                activeEntry.image = null;
                toDispose?.dispose?.();
            }
        };
    }, [source]);

    return image;
}

const TrackedPetSpriteImage = React.memo(function TrackedPetSpriteImage(props: Readonly<{
    image: SkImage | null;
    track: PetSpriteTrack;
    layout: ReturnType<typeof petSpriteLayout>;
    still: Readonly<{ x: number; y: number }>;
    monochrome?: boolean;
}>): React.ReactElement {
    const { track, layout, still } = props;
    const offsets = React.useMemo(() => track.cells.map(layout.offset), [track, layout]);
    // −1: the still frame; otherwise the step the UI-thread track shows.
    const step = useSharedValue(-1);
    useHostActivelyViewedEffect((viewed) => {
        if (!viewed) {
            if (track.steps.iterations !== Infinity) track.onFinish?.();
            return;
        }
        startBotFaceSteps(step, track.steps, track.onFinish);
        return () => {
            cancelAnimation(step);
            step.set(-1);
        };
    }, [step, track]);
    const x = useDerivedValue(() => offsets[step.get()]?.x ?? still.x, [offsets, still.x]);
    const y = useDerivedValue(() => offsets[step.get()]?.y ?? still.y, [offsets, still.y]);

    return (
        <SkiaImage
            image={props.image}
            x={x}
            y={y}
            width={layout.atlasWidth}
            height={layout.atlasHeight}
            sampling={SMOOTH_SAMPLING}
        >
            {props.monochrome ? <ColorMatrix matrix={GREYSCALE} /> : null}
        </SkiaImage>
    );
});

export const PetSprite = React.memo(function PetSprite(props: PetSpriteProps): React.ReactElement {
    const { cellWidth, cellHeight } = props.frame;
    const box = props.fit?.box;
    const bounds = props.fit?.bounds;
    const layout = React.useMemo(
        () => petSpriteLayout({ cellWidth, cellHeight, spriteVersionNumber: props.spriteVersionNumber, scale: props.scale, fit: box === undefined ? undefined : { box, bounds }, dpr: PixelRatio.get() }),
        [cellWidth, cellHeight, props.spriteVersionNumber, props.scale, box, bounds],
    );
    const still = layout.offset(props.frame);
    const image = useSharedPetSkiaImage(resolveSkiaDataSource(props.spritesheetSource));
    const { track } = props;

    const rootStyle = React.useMemo<ViewStyle>(() => ({
        width: layout.width,
        height: layout.height,
        backgroundColor: 'transparent',
        overflow: 'hidden',
    }), [layout.height, layout.width]);
    const containerStyle = React.useMemo(
        () => (props.style ? [rootStyle, props.style] : rootStyle),
        [props.style, rootStyle],
    );
    const canvasStyle = React.useMemo(() => ({
        position: 'absolute' as const,
        ...layout.clip,
    }), [layout.clip]);
    const dataSet = React.useMemo(() => ({ petState: props.frame.state }), [props.frame.state]);
    const dataProps: PetSpriteDataProps = {
        testID: props.testID ?? 'pet-companion-sprite',
        dataSet,
        'data-pet-state': props.frame.state,
        style: containerStyle,
    };

    return (
        <View {...dataProps}>
            {props.spritesheetSource ? (
                <Canvas style={canvasStyle}>
                    {track ? (
                        <TrackedPetSpriteImage
                            image={image}
                            track={track}
                            layout={layout}
                            still={still}
                            monochrome={props.monochrome}
                        />
                    ) : (
                        <SkiaImage
                            image={image}
                            x={still.x}
                            y={still.y}
                            width={layout.atlasWidth}
                            height={layout.atlasHeight}
                            sampling={SMOOTH_SAMPLING}
                        >
                            {props.monochrome ? <ColorMatrix matrix={GREYSCALE} /> : null}
                        </SkiaImage>
                    )}
                </Canvas>
            ) : null}
        </View>
    );
});
