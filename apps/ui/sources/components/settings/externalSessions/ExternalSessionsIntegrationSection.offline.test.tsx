import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { installUiListsCommonModuleMocks } from '@/components/ui/lists/uiListsTestHelpers';

installUiListsCommonModuleMocks();
// The third-party recycler is the viewport boundary: it renders every row here.
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

const { ExternalSessionsIntegrationSection } = await import('./ExternalSessionsIntegrationSection');

describe('External Sessions integrations while the Machine is offline', () => {
    it.each([false, true])('keeps the section and says why its integrations cannot be read (virtualized: %s)', async (virtualized) => {
        const screen = await renderScreen(<ExternalSessionsIntegrationSection integrations={null} machineId="studio" agent={null}
            targetOffline virtualized={virtualized} />);
        expect(screen.findByTestId('settings-external-sessions-integrations-offline')).not.toBeNull();
    });

    it('says nothing extra while the Machine answers', async () => {
        const screen = await renderScreen(<ExternalSessionsIntegrationSection integrations={null} machineId="studio" agent={null} />);
        expect(screen.findByTestId('settings-external-sessions-integrations-offline')).toBeNull();
    });
});
