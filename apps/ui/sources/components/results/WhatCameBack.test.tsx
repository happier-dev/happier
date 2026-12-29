import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { WhatCameBack } from './WhatCameBack';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

afterEach(standardCleanup);

describe('WhatCameBack', () => {
    it.each([
        ['answers that it could not', async () => false],
        ['fails', async () => { throw new Error('PRIVATE_CAUSE'); }],
    ] as const)('says a result is unavailable when opening it %s, and opens it on the next press', async (_case, first) => {
        const onOpen = vi.fn<() => Promise<boolean>>().mockImplementationOnce(first).mockResolvedValue(true);
        const screen = await renderScreen(<WhatCameBack items={[{ key: 'page', testID: 'result', onOpen,
            reference: { kind: 'preview_url', url: 'https://preview.example.test/sale' } }]} />);

        await pressTestInstanceAsync(screen.findHostByTestId('result'));
        expect(screen.getTextContent()).toContain(t('common.unavailable'));
        expect(screen.getTextContent()).not.toContain('PRIVATE_CAUSE');

        await pressTestInstanceAsync(screen.findHostByTestId('result'));
        expect(screen.getTextContent()).not.toContain(t('common.unavailable'));
        expect(onOpen).toHaveBeenCalledTimes(2);
    });
});
