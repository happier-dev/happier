/** @vitest-environment jsdom */
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
import { usePrimaryFocusReturn } from './focusReturn';
import { requestInboxEmptyFocus, useInboxEmptyFocusRequest } from '@/activity/source/pendingNavigationRuntime';

it('focuses an already empty Inbox for every Next invocation', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    function EmptyInbox() {
        const ref = usePrimaryFocusReturn(useInboxEmptyFocusRequest());
        return <h2 ref={ref} tabIndex={-1}>Nothing needs you</h2>;
    }
    try {
        await React.act(async () => root.render(<EmptyInbox />));
        for (let invocation = 0; invocation < 2; invocation++) {
            document.body.tabIndex = -1;
            document.body.focus();
            await React.act(async () => { requestInboxEmptyFocus(); });
            expect(document.activeElement).toBe(container.firstChild);
        }
    } finally {
        await React.act(async () => root.unmount());
        container.remove();
        document.body.removeAttribute('tabindex');
    }
});

it('hands selection focus to the next primary control, then the empty list, without stealing it on refresh', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    function List({ selected, active = true }: { selected: string | null; active?: boolean }) {
        const ref = usePrimaryFocusReturn(selected, active);
        return <div ref={ref} tabIndex={-1} data-testid="list">
            {selected ? <button key={selected}>{selected}</button> : <h2>Nothing needs you</h2>}
        </div>;
    }
    try {
        await React.act(async () => root.render(<List selected="first" />));
        expect(document.activeElement?.textContent).toBe('first');
        await React.act(async () => root.render(<List selected="second" active={false} />));
        expect(document.activeElement).toBe(document.body);
        await React.act(async () => root.render(<List selected="second" />));
        expect(document.activeElement?.textContent).toBe('second');
        await React.act(async () => root.render(<List selected={null} />));
        expect(document.activeElement).toBe(container.firstChild);
        document.body.tabIndex = -1;
        document.body.focus();
        await React.act(async () => root.render(<List selected={null} />));
        expect(document.activeElement).toBe(document.body);
    } finally {
        await React.act(async () => root.unmount());
        container.remove();
        document.body.removeAttribute('tabindex');
    }
});
