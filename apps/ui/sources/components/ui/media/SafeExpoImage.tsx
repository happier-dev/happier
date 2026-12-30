import * as React from 'react';
import { Image as ReactNativeImage, Platform, type ImageURISource, type ImageProps as ReactNativeImageProps } from 'react-native';
import { Image as ExpoImageImport } from 'expo-image';

import { isRenderableElementType } from '@/components/ui/icons/isRenderableElementType';
import { flattenWebStyle } from '@/utils/web/flattenWebStyle';
import { loadHomeCertificateImage, needsHomeCertificateForImage } from './homeCertificateImage';
import { supportsHomeClientCertificateTransport } from '@/sync/runtime/homeClientCertificates/runtime';

export type SafeExpoImageContentFit = 'contain' | 'cover' | 'fill' | 'none' | 'scale-down';

type SafeExpoImageUriSource = Readonly<ImageURISource & {
    thumbhash?: string;
}>;

export type SafeExpoImageProps = Readonly<
    Omit<ReactNativeImageProps, 'resizeMode' | 'source'> & {
        source?: ReactNativeImageProps['source'] | SafeExpoImageUriSource | SafeExpoImageUriSource[];
        contentFit?: SafeExpoImageContentFit;
        /** Which edge or corner stays in sight when `cover` cuts the picture. */
        contentPosition?: 'center' | 'top' | 'top left';
        resizeMode?: ReactNativeImageProps['resizeMode'];
        placeholder?: Readonly<{ thumbhash: string }> | null;
        tintColor?: string;
        allowDownscaling?: boolean;
        alt?: string;
    }
>;

function resolveResizeMode(
    contentFit: SafeExpoImageProps['contentFit'],
    resizeMode: SafeExpoImageProps['resizeMode'],
): ReactNativeImageProps['resizeMode'] {
    if (resizeMode) {
        return resizeMode;
    }

    switch (contentFit) {
        case 'contain':
            return 'contain';
        case 'fill':
            return 'stretch';
        case 'none':
            return 'center';
        case 'scale-down':
            return 'contain';
        case 'cover':
        default:
            return 'cover';
    }
}

function stripThumbhashFromUriSource(source: SafeExpoImageUriSource): ImageURISource {
    const { thumbhash: _thumbhash, ...reactNativeSource } = source;
    return reactNativeSource;
}

function isSafeExpoImageUriSource(source: SafeExpoImageProps['source']): source is SafeExpoImageUriSource {
    return Boolean(source)
        && !Array.isArray(source)
        && typeof source === 'object'
        && 'uri' in source
        && typeof source.uri === 'string';
}

function normalizeReactNativeSource(source: SafeExpoImageProps['source']): ReactNativeImageProps['source'] {
    if (Array.isArray(source)) {
        return source.map(stripThumbhashFromUriSource);
    }

    if (isSafeExpoImageUriSource(source)) {
        return stripThumbhashFromUriSource(source);
    }

    return source;
}

export const SafeExpoImage = React.memo(function SafeExpoImage(props: SafeExpoImageProps) {
    return supportsHomeClientCertificateTransport && isSafeExpoImageUriSource(props.source) && props.source.uri?.startsWith('https:')
        ? <CertificateRemoteImage {...props} source={props.source} key={props.source.uri} /> : <PlatformImage {...props} />;
});

/** A Home behind a client certificate refuses the platform's own picture request, so the App reads it instead. */
function CertificateRemoteImage(props: Omit<SafeExpoImageProps, 'source'> & Readonly<{ source: SafeExpoImageUriSource }>) {
    const { source, onError } = props;
    const uri = source.uri!;
    const [picture, setPicture] = React.useState<string | null | undefined>(() => needsHomeCertificateForImage(uri) ? undefined : null);
    React.useEffect(() => {
        if (picture !== undefined) return;
        let mounted = true;
        void loadHomeCertificateImage(uri).then(loaded => { if (mounted) setPicture(loaded); });
        return () => { mounted = false; };
    }, [picture, uri]);
    const handleError = React.useCallback<NonNullable<SafeExpoImageProps['onError']>>(event => {
        void loadHomeCertificateImage(uri).then(loaded => { if (loaded) setPicture(loaded); else onError?.(event); });
    }, [onError, uri]);
    if (picture) return <PlatformImage {...props} source={{ ...source, uri: picture }} />;
    return <PlatformImage {...props} source={picture === undefined ? undefined : source} onError={handleError} />;
}

function PlatformImage(props: SafeExpoImageProps) {
    const imageLabel = props.alt ?? props.accessibilityLabel ?? '';
    const imageProps = { ...props, alt: imageLabel, accessibilityLabel: imageLabel };
    if (isRenderableElementType(ExpoImageImport)) {
        return React.createElement(
            ExpoImageImport as React.ElementType<SafeExpoImageProps>,
            Platform.OS === 'web' && props.style ? { ...imageProps, style: flattenWebStyle(props.style) } : imageProps,
        );
    }

    const {
        source,
        contentFit,
        contentPosition: _contentPosition,
        resizeMode,
        placeholder: _placeholder,
        tintColor,
        allowDownscaling: _allowDownscaling,
        style,
        ...reactNativeImageProps
    } = imageProps;

    return (
        <ReactNativeImage
            {...reactNativeImageProps}
            source={normalizeReactNativeSource(source)}
            style={tintColor ? [style, { tintColor }] : style}
            resizeMode={resolveResizeMode(contentFit, resizeMode)}
        />
    );
}
