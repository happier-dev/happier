import * as React from 'react';
import type { Image } from 'react-native';

import { MjpegImageRenderer as SharedMjpegImageRenderer } from './MjpegImageRenderer.shared';

type MjpegImageRendererProps = React.ComponentProps<typeof SharedMjpegImageRenderer>;

function revokeObjectUrl(frameUrl: string): void {
    if (!frameUrl.startsWith('blob:')) return;
    const revokeObjectURL = globalThis.URL?.revokeObjectURL;
    if (typeof revokeObjectURL === 'function') {
        revokeObjectURL.call(globalThis.URL, frameUrl);
    }
}

export function MjpegImageRenderer(props: MjpegImageRendererProps): React.ReactElement {
    React.useEffect(() => {
        const frameUrl = props.frameUrl;
        return () => {
            revokeObjectUrl(frameUrl);
        };
    }, [props.frameUrl]);

    // React Native Web's onLoad arrives after decoding, when the browser has already cleared the event's target.
    // The picture it keeps in the page reports its own load; that event does not bubble, so listen while it descends.
    const { onImageSize, ...image } = props;
    const imageRef = React.useRef<Image>(null);
    React.useLayoutEffect(() => {
        const host: unknown = imageRef.current;
        if (!onImageSize || typeof HTMLElement === 'undefined' || !(host instanceof HTMLElement)) return;
        const reportSize = ({ target }: Event) => {
            if (target instanceof HTMLImageElement) onImageSize(target.naturalWidth, target.naturalHeight);
        };
        host.addEventListener('load', reportSize, true);
        return () => host.removeEventListener('load', reportSize, true);
    }, [onImageSize]);

    return <SharedMjpegImageRenderer {...image} imageRef={imageRef} />;
}
