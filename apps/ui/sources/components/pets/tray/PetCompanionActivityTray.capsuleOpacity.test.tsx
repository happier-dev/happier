import * as React from 'react';
import { StyleSheet } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { PetCompanionTrayItem } from '@/components/pets/activity';

vi.mock('react-native', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native')>();
    return {
        ...actual,
        I18nManager: {
            ...(actual as unknown as { I18nManager?: Record<string, unknown> }).I18nManager,
            isRTL: false,
        },
    };
});

import { PetCompanionActivityTray } from './PetCompanionActivityTray';

const item: PetCompanionTrayItem = {
    id: 'review:session-1:100',
    dismissKey: 'review:session-1:100',
    sessionId: 'session-1',
    status: 'review',
    priority: 3,
    title: 'Review session',
    subtitle: null,
    activityAtMs: 100,
    expiresAtMs: null,
    actions: { open: true, dismiss: true, quickReply: true },
};

function renderTray(capsuleOpacity?: number) {
    return renderScreen(
        <PetCompanionActivityTray
            items={[item]}
            open
            onOpenItem={() => {}}
            onDismissItem={() => {}}
            onQuickReply={() => {}}
            capsuleOpacity={capsuleOpacity}
        />,
    );
}

describe('PetCompanionActivityTray capsule opacity', () => {
    afterEach(() => {
        standardCleanup();
    });

    it('applies capsule opacity only to the background and keeps title text opaque', async () => {
        const screen = await renderTray(0);
        const surfaceStyle = StyleSheet.flatten(
            screen.findByTestId('desktop-pet-overlay-tray-surface-session-1')?.props.style,
        );
        const title = screen.root.findAll((node) => node.props?.children === item.title)[0];
        const titleStyle = StyleSheet.flatten(title?.props?.style);

        expect(surfaceStyle?.backgroundColor).toMatch(/^rgba\(255, 255, 255, 0\)$/);
        expect(titleStyle?.color).toMatch(/^#/);
        expect(titleStyle?.opacity).toBeUndefined();
    });

    it('defaults to 65% background opacity when no device preference is supplied', async () => {
        const screen = await renderTray(undefined);
        const surfaceStyle = StyleSheet.flatten(
            screen.findByTestId('desktop-pet-overlay-tray-surface-session-1')?.props.style,
        );

        expect(surfaceStyle?.backgroundColor).toBe('rgba(255, 255, 255, 0.65)');
    });

    it('uses the configured opacity value', async () => {
        const screen = await renderTray(0.25);
        const surfaceStyle = StyleSheet.flatten(
            screen.findByTestId('desktop-pet-overlay-tray-surface-session-1')?.props.style,
        );

        expect(surfaceStyle?.backgroundColor).toBe('rgba(255, 255, 255, 0.25)');
    });
});
