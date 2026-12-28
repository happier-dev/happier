import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

describe('InlineCode', () => {
    it('preserves an unmatched backtick run and the source offsets for search', async () => {
        const { renderHappierInlineCodeText } = await import('@happier-dev/plugin-ui/presentation');
        const text = 'Keep `` literal before `path` and after';
        const code = vi.fn((value: string) => value);
        const plain = vi.fn((value: string) => value);

        renderHappierInlineCodeText(text, code, plain);

        expect(code.mock.calls).toEqual([['path', text.indexOf('path')]]);
        expect(plain.mock.calls).toEqual([
            ['Keep `` literal before ', 0],
            [' and after', text.indexOf(' and after')],
        ]);
    });

    it('keeps the shared chip identifier on its rendered core text host', async () => {
        const { InlineCode } = await import('./InlineCode');
        const screen = await renderScreen(<InlineCode testID="service-port">443</InlineCode>);

        expect(screen.findHostByTestId('service-port')).not.toBeNull();
        expect(screen.getTextContent()).toBe('443');
    });
});
