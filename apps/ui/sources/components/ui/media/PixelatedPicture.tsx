import * as React from 'react';
import { View, type ImageStyle, type LayoutChangeEvent, type StyleProp } from 'react-native';
import { File } from 'expo-file-system';
import { Canvas, FilterMode, Image, MipmapMode, Skia, type SkImage } from '@shopify/react-native-skia';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { dataUriBytes } from '@/utils/files/dataUriBytes';

import { loadHomeCertificateImage, needsHomeCertificateForImage } from './homeCertificateImage';
import { isTinyPicture } from './resolveImageWellFit';
import type { SafeExpoImageContentFit, SafeExpoImageProps } from './SafeExpoImage';

type Size = Readonly<{ width: number; height: number }>;

const overlayStyle = { position: 'absolute' } as const;
const hiddenStyle = { opacity: 0 };

function isAnimatedImage(bytes: Uint8Array): boolean {
    const matches = (offset: number, tag: string) =>
        [...tag].every((letter, index) => bytes[offset + index] === letter.charCodeAt(0));
    if (matches(0, 'GIF87a') || matches(0, 'GIF89a')) return true;

    if (matches(0, 'RIFF') && matches(8, 'WEBP') && matches(12, 'VP8X')) {
        return bytes.length > 20 && (bytes[20]! & 0x02) !== 0;
    }

    if (bytes.length < 16 || !matches(4, 'ftyp')) return false;
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const boxSize = header.getUint32(0);
    const brandOffset = boxSize === 1 ? 16 : 8;
    const boxEnd = boxSize === 1 && bytes.length >= 24
        ? (header.getUint32(8) === 0 ? header.getUint32(12) : bytes.length)
        : boxSize || bytes.length;
    if (matches(brandOffset, 'avis')) return true;
    // The four bytes after the major brand are a version, followed by compatible brands.
    for (let offset = brandOffset + 8; offset + 4 <= Math.min(boxEnd, bytes.length); offset += 4) {
        if (matches(offset, 'avis')) return true;
    }
    return false;
}

async function readEncodedPicture(uri: string, signal: AbortSignal): Promise<Uint8Array | null> {
    if (uri.startsWith('data:')) return dataUriBytes(uri);
    if (uri.startsWith('file:') || uri.startsWith('content:')) return new File(uri).bytes();
    if (needsHomeCertificateForImage(uri)) {
        const inline = await loadHomeCertificateImage(uri);
        return inline ? dataUriBytes(inline) : null;
    }
    if (!uri.startsWith('https:') && !uri.startsWith('http:')) return null;
    const response = await fetch(uri, { signal });
    return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
}

function decodeStillPicture(bytes: Uint8Array): SkImage | null {
    if (isAnimatedImage(bytes)) return null;
    const data = Skia.Data.fromBytes(bytes);
    try {
        return Skia.Image.MakeImageFromEncoded(data);
    } finally {
        data.dispose();
    }
}

export function PixelatedPicture(props: Readonly<{
    enabled: boolean;
    uri: string;
    fit: SafeExpoImageContentFit;
    scale?: number;
    onLoad: (size: Size) => void;
    style: StyleProp<ImageStyle>;
    accessibilityLabel?: string;
    testID?: string;
    fallback: React.ReactElement<SafeExpoImageProps>;
}>) {
    const { enabled, uri } = props;
    const reportLoad = useEventCallback(props.onLoad);
    const [decodedPicture, setDecodedPicture] = React.useState<Readonly<{ uri: string; image: SkImage }> | null>(null);
    const [size, setSize] = React.useState<Size | null>(null);
    React.useEffect(() => {
        if (!enabled) {
            setDecodedPicture(null);
            setSize(null);
            return;
        }
        const controller = new AbortController();
        let decoded: SkImage | null = null;
        void readEncodedPicture(uri, controller.signal).then(bytes => {
            if (controller.signal.aborted || !bytes) return;
            decoded = decodeStillPicture(bytes);
            // Drawn at the enlarged size: only for pictures whose enlargement stays small.
            if (!decoded || !isTinyPicture(decoded.width(), decoded.height())) return;
            setDecodedPicture({ uri, image: decoded });
            reportLoad({ width: decoded.width(), height: decoded.height() });
        }).catch(() => {
            // Expo owns load failures for formats and URIs this decoder cannot handle.
        });
        return () => {
            controller.abort();
            decoded?.dispose();
        };
    }, [enabled, reportLoad, uri]);

    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const { width, height } = event.nativeEvent.layout;
        setSize(previous => previous?.width === width && previous.height === height ? previous : { width, height });
    }, []);

    const image = enabled && decodedPicture?.uri === uri ? decodedPicture.image : null;
    const scale = props.scale ?? 1;
    const width = (size?.width ?? 0) * scale;
    const height = (size?.height ?? 0) * scale;
    const ready = image !== null && size !== null && width > 0 && height > 0;
    return (
        <>
            {/* Keep Expo's decoded picture in the same slot so fit can show it immediately. */}
            {ready ? React.cloneElement(props.fallback, {
                style: [props.fallback.props.style, hiddenStyle],
                accessible: false,
                accessibilityElementsHidden: true,
                importantForAccessibility: 'no-hide-descendants',
                testID: undefined,
                onLoad: undefined,
                onError: undefined,
            }) : props.fallback}
            {image ? (
                <View accessible={ready} accessibilityRole="image" pointerEvents="none"
                    accessibilityLabel={ready ? props.accessibilityLabel : undefined}
                    testID={ready ? props.testID : undefined}
                    style={[props.style, overlayStyle]} onLayout={onLayout}>
                    {ready ? (
                        <Canvas pointerEvents="none" importantForAccessibility="no"
                            style={{
                                position: 'absolute', width, height,
                                // The stage scales its picture frame. Render at the settled output size.
                                left: (size.width - width) / 2, top: (size.height - height) / 2,
                                transform: [{ scale: 1 / scale }],
                            }}>
                            <Image image={image} x={0} y={0} width={width} height={height}
                                fit={props.fit === 'scale-down' ? 'scaleDown' : props.fit}
                                sampling={{ filter: FilterMode.Nearest, mipmap: MipmapMode.None }} />
                        </Canvas>
                    ) : null}
                </View>
            ) : null}
        </>
    );
}
