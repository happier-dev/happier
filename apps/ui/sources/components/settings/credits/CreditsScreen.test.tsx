import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// Virtualization needs native layout; the testkit list renders every row through the real renderItem.
vi.mock('@shopify/flash-list', async () => {
    const { createCapturingFlashListMock } = await import('@/dev/testkit/mocks/flashList');
    return createCapturingFlashListMock().module;
});

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

describe('CreditsScreen', () => {
    afterEach(() => resetRuntimeFetch());

    it('lists supporters who chose no public name by number, beside the named ones, and links nowhere', async () => {
        setRuntimeFetch(async () => Response.json({
            schemaVersion: 1,
            generatedAt: '2026-11-29T08:00:00Z',
            total: 3,
            entries: [
                { number: 1, name: 'Ada Lovelace', link: 'https://ada.example', since: 2026 },
                { number: 2, name: null, since: 2026 },
                // The live API row is exactly { number, name }; a published copy of it has no year.
                { number: 3, name: 'Grace Hopper' },
            ],
        }));
        const { CreditsScreen } = await import('./CreditsScreen');
        const screen = await renderScreen(<CreditsScreen />);
        await flush();

        const shown = screen.getTextContent();
        expect(shown).toContain('Ada Lovelace');
        expect(shown).toContain('Supporter No. 0002');
        expect(shown).toContain('Grace Hopper');
        expect(screen.root.findAll((node) => node.props.title !== undefined && typeof node.props.onPress === 'function')).toHaveLength(0);
    });
});
