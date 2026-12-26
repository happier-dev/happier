import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';

vi.mock('@/components/qr', () => ({ QRCode: () => null }));

describe('PlansPromptsPreviewDevSection', () => {
    const rows = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.root
        .findAll((node) => String(node.props.testID ?? '').startsWith('dev-preview-') && typeof node.props.onPress === 'function')
        .map((node) => node.props.testID);

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('offers the five plans and prompts previews wherever the Developer settings are offered', async () => {
        const { PlansPromptsPreviewDevSection } = await import('./PlansPromptsPreviewDevSection');
        const expected = [
            'dev-preview-star-ask',
            'dev-preview-supporter-prompt',
            'dev-preview-keep-or-let-go',
            'dev-preview-home-copies',
            'dev-preview-supporter-thanks',
        ];

        // A release build without Developer Mode offers nothing.
        vi.stubGlobal('__DEV__', false);
        storage.getState().applyLocalSettings({ devModeEnabled: false });
        expect(rows(await renderScreen(<PlansPromptsPreviewDevSection />))).toEqual([]);

        // A release build with Developer Mode switched on.
        storage.getState().applyLocalSettings({ devModeEnabled: true });
        expect([...new Set(rows(await renderScreen(<PlansPromptsPreviewDevSection />)))]).toEqual(expected);

        // A dev build shows the Developer settings without the switch, so the previews follow.
        vi.stubGlobal('__DEV__', true);
        storage.getState().applyLocalSettings({ devModeEnabled: false });
        expect([...new Set(rows(await renderScreen(<PlansPromptsPreviewDevSection />)))]).toEqual(expected);
    });
});
