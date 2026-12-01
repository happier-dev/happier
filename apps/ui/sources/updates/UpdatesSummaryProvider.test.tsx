import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleMock({ importOriginal, overrides: {} });
});

// Counts the one classification while delegating to the real implementation.
vi.mock('./items/buildUpdatesSummary', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./items/buildUpdatesSummary')>();
    return { ...actual, buildUpdatesSummary: vi.fn(actual.buildUpdatesSummary) };
});

import { buildUpdatesSummary } from './items/buildUpdatesSummary';
import { UpdatesSummaryProvider, useSharedUpdatesSummary } from './useUpdatesSummary';

const seen: unknown[] = [];

function Entry(): React.ReactElement | null {
    seen.push(useSharedUpdatesSummary());
    return null;
}

describe('UpdatesSummaryProvider', () => {
    it('does no signed-out classification and keeps its consumers mounted through sign-in', async () => {
        vi.mocked(buildUpdatesSummary).mockClear();
        let mounts = 0;
        let setEnabled!: React.Dispatch<React.SetStateAction<boolean>>;
        function Route() {
            React.useEffect(() => { mounts += 1; }, []);
            useSharedUpdatesSummary();
            return null;
        }
        function Shell() {
            const [enabled, set] = React.useState(false);
            setEnabled = set;
            return <UpdatesSummaryProvider enabled={enabled}><Route /></UpdatesSummaryProvider>;
        }
        const screen = await renderScreen(<Shell />);
        try {
            expect(vi.mocked(buildUpdatesSummary).mock.calls.length).toBe(0);
            await React.act(async () => setEnabled(true));
            expect(vi.mocked(buildUpdatesSummary).mock.calls.length).toBe(1);
            await React.act(async () => setEnabled(false));
            expect(mounts).toBe(1);
        } finally {
            await screen.unmount();
        }
    });

    it('classifies once for every always-mounted entry (pill, rail, header, Settings, tray)', async () => {
        vi.mocked(buildUpdatesSummary).mockClear();
        seen.length = 0;
        await renderScreen(
            <UpdatesSummaryProvider>
                <Entry />
                <Entry />
                <Entry />
                <Entry />
                <Entry />
            </UpdatesSummaryProvider>,
        );
        expect(vi.mocked(buildUpdatesSummary)).toHaveBeenCalledTimes(1);
        expect(new Set(seen).size).toBe(1);
    });
});
