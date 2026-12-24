import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen } from '@/dev/testkit';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

const protectedOrigin = 'https://home.example.test:8443';
const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47);

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Platform: { OS: 'ios' }, AppState: { currentState: 'active' },
}));
// The operating system's certificate store and its local connection.
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({ homeClientCertificateNative: {
    async prepareBinding(origin: string) {
        return origin === 'https://home.example.test:8443' ? { status: 'ready', bindingId: 'approved' } : { status: 'unbound' };
    },
    async startEndpoint() { return { handle: '1', port: 49_151, capability: 'local-header' }; },
    async stopEndpoint() {},
    async isEndpointListening() { return true; },
} }));
// The picture component of the platform: it can only load what needs no client certificate.
vi.mock('expo-image', () => ({ Image: (props: object) => React.createElement('ExpoImage', props) }));

import { prepareHomeClientCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { SafeExpoImage } from './SafeExpoImage';

afterEach(() => { resetRuntimeFetch(); });

function answerProtectedPictures() {
    const requested: string[] = [];
    setRuntimeFetch(async (input, init) => {
        const url = String(input);
        requested.push(url);
        return new Headers(init?.headers).get('x-happier-home-client-certificate-admission') === 'local-header'
            ? new Response(png, { headers: { 'content-type': 'image/png' } }) : new Response(null, { status: 400 });
    });
    return requested;
}

describe('SafeExpoImage on a phone', () => {
    it('shows a picture of a Home that answers only with this phone’s certificate', async () => {
        const requested = answerProtectedPictures();
        const screen = await renderScreen(<SafeExpoImage testID="face" source={{ uri: `${protectedOrigin}/files/a/face.png` }} />);
        await act(async () => { screen.findByTestId('face')?.props.onError?.({ error: 'HTTP 400' }); });
        await vi.waitFor(() => expect(screen.findByTestId('face')?.props.source.uri).toBe('data:image/png;base64,iVBORw=='));
        expect(requested).toEqual(['http://127.0.0.1:49151/files/a/face.png']);
    });

    it('asks with the certificate from the start while the App is connected with it', async () => {
        const requested = answerProtectedPictures();
        const connected = await prepareHomeClientCertificateEndpoint(protectedOrigin, null);
        try {
            const screen = await renderScreen(<SafeExpoImage testID="logo" source={{ uri: `${protectedOrigin}/files/a/logo.png` }} />);
            expect(screen.findByTestId('logo')?.props.source?.uri).not.toBe(`${protectedOrigin}/files/a/logo.png`);
            await vi.waitFor(() => expect(screen.findByTestId('logo')?.props.source.uri).toBe('data:image/png;base64,iVBORw=='));
            expect(requested).toEqual(['http://127.0.0.1:49151/files/a/logo.png']);
        } finally { await connected?.endpoint.release(); }
    });

    it('reports the failure of any other picture and asks nothing more', async () => {
        const requested = answerProtectedPictures();
        const failed = vi.fn();
        const screen = await renderScreen(<SafeExpoImage testID="other" onError={failed} source={{ uri: 'https://pictures.example.test/face.png' }} />);
        await act(async () => { screen.findByTestId('other')?.props.onError?.({ error: 'HTTP 404' }); });
        await vi.waitFor(() => expect(failed).toHaveBeenCalledWith({ error: 'HTTP 404' }));
        expect(screen.findByTestId('other')?.props.source.uri).toBe('https://pictures.example.test/face.png');
        expect(requested).toEqual([]);
    });
});
