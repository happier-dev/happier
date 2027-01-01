import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import { FileBinaryState } from './FileScreenState';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'android' } });
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

const theme = { colors: { surface: { base: 'base', inset: 'inset' }, border: { default: 'border' }, text: { secondary: 'secondary' } } };
const filePath = 'uploads/photo.jpg';
const NOTICE = 'files.cannotDisplayBinary';

function PhotoState(props: Readonly<{ uri: string | null; loading?: boolean }>) {
    return (
        <FileBinaryState
            theme={theme}
            sessionId="s1"
            filePath={filePath}
            imagePreviewUri={props.uri}
            imagePreviewLoading={props.loading}
        />
    );
}

describe('FileBinaryState (image previews)', () => {
    afterEach(standardCleanup);

    it('does not call a displayed picture a binary file that cannot be displayed', async () => {
        const uri = 'file:///cache/photo.jpg';
        const screen = await renderScreen(<PhotoState uri={uri} />);

        expect(screen.findAllHostsByTestId('file-image-preview-loading')).toHaveLength(1);
        expect(screen.getTextContent()).not.toContain(NOTICE);
        await act(async () => screen.findAllByType('Image')[0].props.onLoad?.({ nativeEvent: { source: { uri, width: 1, height: 1 } } }));

        expect(screen.findAllHostsByTestId('file-image-preview')).toHaveLength(1);
        expect(screen.findAllHostsByTestId('file-image-preview-loading')).toHaveLength(0);
        expect(screen.getTextContent()).toContain(filePath);
        expect(screen.getTextContent()).not.toContain(NOTICE);
        expect(screen.getTextContent()).not.toContain('files.binaryFile');
    });

    it('says the file cannot be displayed once its picture fails to draw, until another picture arrives', async () => {
        const screen = await renderScreen(<PhotoState uri="file:///cache/broken.jpg" />);

        await act(async () => screen.findAllByType('Image')[0].props.onError?.({ nativeEvent: { error: 'decode failed' } }));
        expect(screen.findAllHostsByTestId('file-image-preview-loading')).toHaveLength(0);
        expect(screen.getTextContent()).toContain(NOTICE);

        await screen.update(<PhotoState uri="file:///cache/repaired.jpg" />);
        expect(screen.getTextContent()).not.toContain(NOTICE);
    });

    it('drops the notice when the same picture draws after all', async () => {
        const uri = 'file:///cache/flaky.jpg';
        const screen = await renderScreen(<PhotoState uri={uri} />);
        await act(async () => screen.findAllByType('Image')[0].props.onError?.({ nativeEvent: { error: 'decode failed' } }));
        await screen.update(<PhotoState uri={null} />);

        await screen.update(<PhotoState uri={uri} />);
        await act(async () => screen.findAllByType('Image')[0].props.onLoad?.({ nativeEvent: { source: { uri, width: 1, height: 1 } } }));
        expect(screen.getTextContent()).not.toContain(NOTICE);
    });

    it('shows progress instead of the notice while the picture is still loading', async () => {
        const screen = await renderScreen(<PhotoState uri={null} loading />);

        expect(screen.findAllHostsByTestId('file-image-preview-loading')).toHaveLength(1);
        expect(screen.getTextContent()).not.toContain(NOTICE);

        await screen.update(<PhotoState uri={null} loading={false} />);
        expect(screen.findAllHostsByTestId('file-image-preview-loading')).toHaveLength(0);
        expect(screen.getTextContent()).toContain(NOTICE);
    });
});
