// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { MjpegImageRenderer } from './MjpegImageRenderer.web';

vi.mock('react-native', async () => vi.importActual('react-native-web'));

it('reports each picture size the page loads, also when it changes', async () => {
    // jsdom loads no pictures: supply the size and load event a browser gives the picture in the page.
    const onImageSize = vi.fn();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const show = async (frameUrl: string, width: number, height: number) => {
        await act(async () => root.render(<MjpegImageRenderer frameUrl={frameUrl} testID="mjpeg-frame" onImageSize={onImageSize} />));
        const picture = host.querySelector('img')!;
        expect(picture.src).toBe(frameUrl);
        Object.defineProperties(picture, {
            naturalWidth: { configurable: true, value: width },
            naturalHeight: { configurable: true, value: height },
        });
        await act(async () => { picture.dispatchEvent(new Event('load')); });
        expect(onImageSize).toHaveBeenLastCalledWith(width, height);
    };
    try {
        await show('data:image/jpeg;base64,AQID', 640, 240);
        await show('data:image/jpeg;base64,AQIE', 599, 719);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
