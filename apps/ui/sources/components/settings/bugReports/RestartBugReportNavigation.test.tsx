/** @vitest-environment jsdom */
import * as React from 'react';
import { afterAll, expect, it, vi } from 'vitest';

import { withPrepaintedSessionLaunch } from '@/components/appShell/workspace/prepaintedSessionLaunchTestHarness';
import { RestartBugReportNavigation } from './RestartBugReportNavigation';

afterAll(() => vi.unstubAllGlobals());

it('keeps a restart report pending through cached Session prepaint, then opens it once and returns to the Session', async () => {
    const onDispatched = vi.fn();
    const sessionPath = '/session/held-session';
    const reportPath = '/settings/report-issue';
    const pushState = vi.spyOn(window.history, 'pushState');
    const reportPushes = () => pushState.mock.calls.filter(([, , href]) => href === reportPath);

    function PendingRestartReport() {
        const [pending, setPending] = React.useState(true);
        const dispatch = React.useCallback(() => {
            onDispatched();
            setPending(false);
        }, []);
        return <>
            {React.createElement('PendingRestartReportProbe', { pending })}
            <RestartBugReportNavigation pending={pending} onDispatched={dispatch} />
        </>;
    }

    try {
        await withPrepaintedSessionLaunch({ home: 'admitted', children: <PendingRestartReport /> }, async ({ screen, answerHome, paint }) => {
            const workspace = () => screen.root.findByType('WorkspaceProbe').props;
            const pending = () => screen.root.findByType('PendingRestartReportProbe').props.pending;
            expect(workspace()).toMatchObject({ active: true, inputPending: true });
            expect(window.location.pathname).toBe(sessionPath);
            expect(onDispatched).not.toHaveBeenCalled();
            expect(pending()).toBe(true);
            expect(reportPushes()).toHaveLength(0);

            await answerHome();
            await vi.waitFor(() => {
                expect(workspace()).toMatchObject({ active: true, inputPending: false });
                expect(window.location.pathname).toBe(reportPath);
            });
            expect(onDispatched).toHaveBeenCalledOnce();
            expect(pending()).toBe(false);
            expect(reportPushes()).toHaveLength(1);

            window.history.back();
            await vi.waitFor(() => {
                expect(window.location.pathname).toBe(sessionPath);
                expect(workspace().target).toMatchObject({ kind: 'session', params: { id: 'held-session' } });
            });
            await paint();
            expect(window.location.pathname).toBe(sessionPath);
            expect(onDispatched).toHaveBeenCalledOnce();
            expect(reportPushes()).toHaveLength(1);
        });
    } finally {
        pushState.mockRestore();
    }
});
