import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WhereItStands } from '@happier-dev/plugin-ui/presentation';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { useWorkTheme, WORK_HOST } = await import('./workTheme');

function InApp() {
    return <WhereItStands theme={useWorkTheme()} host={WORK_HOST} accessibilityLabel="Where it stands" testID="stands" steps={[
        { key: 'accepted', label: 'Accepted', detail: 'by you', state: 'done' },
        { key: 'sent', label: 'Send', detail: 'to Nora', state: 'open' },
    ]} />;
}

describe('WhereItStands in the App', () => {
    afterEach(standardCleanup);

    it('draws outside a plugin page, with the App\'s own theme and text', async () => {
        const screen = await renderScreen(<InApp />);
        expect(screen.getTextContent()).toContain('Send');
        expect(screen.findByTestId('stands.sent')?.props['aria-current']).toBe('step');
    });
});
