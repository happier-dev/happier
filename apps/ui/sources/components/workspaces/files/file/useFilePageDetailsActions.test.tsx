import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

import { FilePageInfoDialog } from './FilePageInfoDialog';
import { useFilePageDetailsActions } from './useFilePageDetailsActions';

afterEach(standardCleanup);

describe('File Info decoding facts', () => {
    it.each([false, true])('renders the saved-byte decoding metadata without inventing an encoding (%s)', async nonUtf8 => {
        const hook = await renderHook(() => useFilePageDetailsActions({
            path: 'docs/note.txt', kind: 'text', language: 'text', content: {
                content: 'note\n', isBinary: false,
                encoding: { hasBom: false, editable: !nonUtf8, eol: 'lf', mixedEol: false,
                    ...(nonUtf8 ? { reason: 'notUtf8' as const } : {}) },
            },
        }));
        const screen = await renderScreen(<FilePageInfoDialog facts={hook.getCurrent().info} onClose={() => {}} />);
        expect(screen.findByTestId('file-info-dialog')).not.toBeNull();
        if (nonUtf8) expect(screen.findByTestId('file-info-encoding')).not.toBeNull();
        else expect(screen.findByTestId('file-info-encoding')).toBeNull();
        await hook.unmount();
    });
    it.each(['head', 'tail'] as const)('gives the whole size and no line count for the %s of a large file', async slice => {
        const content = 'one\ntwo\n';
        const whole = { path: 'logs/build.log', kind: 'text', language: 'text', content: { content, isBinary: false } };
        const hook = await renderHook(useFilePageDetailsActions, { initialProps: { ...whole, content: { ...whole.content,
            partial: { slice, offset: slice === 'head' ? 0 : 4_999_992, length: 8, totalBytes: 5_000_000 } } } as Parameters<typeof useFilePageDetailsActions>[0] });
        expect(hook.getCurrent().info).toMatchObject({ sizeBytes: 5_000_000, lineCount: null });
        await hook.rerender(whole);
        expect(hook.getCurrent().info).toMatchObject({ lineCount: 2 });
        await hook.unmount();
    });
});
