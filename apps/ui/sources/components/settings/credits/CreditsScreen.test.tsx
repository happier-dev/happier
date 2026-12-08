import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { resetRuntimeFetch, setRuntimeFetch } from '@/sync/http/client';
import { CreditsScreen } from './CreditsScreen';
import { WorkspaceRouteBody } from '../../../app/(app)/settings/credits';

vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true, memoizeItems: true });
});

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

describe('CreditsScreen', () => {
    afterEach(() => resetRuntimeFetch());

    it('opens the Settings Credits destination and shows the published supporters there', async () => {
        await upsertAndActivateServer({ serverUrl: 'https://credits.example.test' });
        const features = createRootLayoutFeaturesResponse({ features: { supporter: { enabled: true } } });
        primeServerFeaturesSnapshot({ serverId: getActiveServerSnapshot().serverId, snapshot: { status: 'ready', features } });
        setRuntimeFetch(async (input) => String(input).endsWith('/supporters.json')
            ? Response.json({ schemaVersion: 1, generatedAt: '2026-12-08', total: 1, entries: [{ number: 10, name: 'Published Supporter' }] })
            : Response.json(features));

        const screen = await renderScreen(<WorkspaceRouteBody />);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Published Supporter'));
    });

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
        const screen = await renderScreen(<CreditsScreen />);
        await flush();

        const shown = screen.getTextContent();
        expect(shown).toContain('Ada Lovelace');
        expect(shown).toContain('Supporter No. 0002');
        expect(shown).toContain('Grace Hopper');
        expect(screen.root.findAll((node) => node.props.title !== undefined && typeof node.props.onPress === 'function')).toHaveLength(0);
    });
});
