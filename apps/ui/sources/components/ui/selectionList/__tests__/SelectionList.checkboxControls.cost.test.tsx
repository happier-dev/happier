import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

// Work at the recycler boundary (a cell redraws only when its item or the list's `extraData` changes) and inside a row:
// every row draws one details caret, so a caret render is a row render.
const work = vi.hoisted(() => ({ cells: 0, rows: new Set<string>() }));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({
        renderItems: true, memoizeItems: true, onRenderItem: () => { work.cells += 1; },
    }));
vi.mock('@/components/ui/buttons/IconButton', () => ({
    IconButton: (props: { testID: string }) => { work.rows.add(props.testID); return null; },
}));

it('redraws one row and one heading for one toggle in the full Settings → Actions catalog', async () => {
    const { ACTION_ENTRIES, ACTION_FAMILIES, ActionPickerConsumer, EMPTY_DRAFT, isGrantable } = await import('./actionPickerConsumer.testSupport');
    expect(ACTION_ENTRIES.length).toBeGreaterThan(1_700);
    const family = ACTION_FAMILIES.find((candidate) => candidate.entries.filter(isGrantable).length > 1)!;
    const id = family.entries.find(isGrantable)!.actionId as string;
    function Host() {
        const [draft, setDraft] = React.useState(EMPTY_DRAFT);
        return <ActionPickerConsumer draft={draft} onDraft={setDraft} />;
    }
    const screen = await renderScreen(<Host />);
    await act(async () => { await Promise.resolve(); });
    expect(work.rows.size).toBe(ACTION_ENTRIES.length);

    for (let press = 0; press < 2; press += 1) {
        work.cells = 0;
        work.rows.clear();
        await act(async () => { screen.pressByTestId(`picker:root:option:${id}`); });
        // The heading's "n of N" is the only list item that changed; no option cell is redrawn by the recycler.
        expect(work.cells).toBe(1);
        expect([...work.rows]).toEqual([`details:${id}`]);
    }
}, 120_000);
