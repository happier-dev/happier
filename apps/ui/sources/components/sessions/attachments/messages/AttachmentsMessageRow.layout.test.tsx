import * as React from 'react';
import { StyleSheet } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { installSessionAttachmentCommonModuleMocks } from '../sessionAttachmentTestHelpers';

installSessionAttachmentCommonModuleMocks();

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

describe('AttachmentsMessageRow layout', () => {
    // React Native gives every horizontal ScrollView `flexGrow: 1`. Inside the content-sized user
    // bubble that growth is resolved against the height of the message text, so the bubble ends up
    // several times taller than what it shows and paints over the neighbouring transcript rows.
    it('keeps the chip strip at its own height inside a content-sized bubble', async () => {
        const { AttachmentsMessageRow } = await import('./AttachmentsMessageRow');
        const screen = await renderScreen(
            <AttachmentsMessageRow
                attachments={[{ name: 'clip.mp4', path: 'uploads/clip.mp4', mimeType: 'video/mp4', sizeBytes: 12 }]}
            />,
        );

        const strip = screen.findAll((node) => node.props.horizontal === true)[0];
        expect(strip).toBeDefined();
        expect(StyleSheet.flatten(strip?.props.style)).toMatchObject({ flexGrow: 0 });
    });
});
