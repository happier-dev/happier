import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { act } from 'react-test-renderer';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { createMachineFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

// The sync runtime is created at app start; its machine refresh is the server request behind Try again.
const refreshMachinesThrottled = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/sync/sync', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/sync')>()),
    sync: { refreshMachinesThrottled },
}));

const home = createHomeGovernanceHarness();
const serverId = 'srv_checkout_reachability';
installHomeGovernanceBoundaries(home);
const { storage } = await import('@/sync/domains/state/storageStore');
const { CheckoutReachabilityLine, CheckoutReachabilityLineView, CheckoutUnreachableState, useCheckoutReachability } = await import('./checkoutReachability');
const { checkoutMachineScopeOfProject, useCheckoutReachabilityPresentation } = await import('./checkoutReachabilityModel');
const { t } = await import('@/text');
const { formatLastSeen } = await import('@/utils/sessions/sessionUtils');

beforeEach(async () => {
    await home.reset();
    await home.addHome({ name: 'Reachability Home', serverUrl: 'https://reachability.example.test',
        serverIdentityId: serverId, accountId: 'account-a' });
});

afterEach(async () => {
    standardCleanup();
    await home.reset();
});

describe('checkout reachability', () => {
    it('shows the Machine’s last heartbeat in the same Project line as its recovery', async () => {
        const lastSeenAt = Date.now() - 3 * 60 * 60 * 1000;
        const machine = createMachineFixture({ id: 'editor-host', activeAt: lastSeenAt });
        storage.getState().applyMachines([{ ...machine, active: false,
            metadata: { ...machine.metadata!, displayName: 'Build box' } }], true, { sourceServerId: serverId });
        const screen = await renderScreen(<CheckoutReachabilityLine scope={{ serverId, machineId: machine.id }} />);
        try {
            await waitForHomeGovernance(() => expect(screen.getTextContent())
                .toContain(t('projects.checkouts.outOfReach', { machine: 'Build box' })));
            expect(screen.getTextContent()).toContain(t('projects.checkouts.lastSeen', { when: formatLastSeen(lastSeenAt) }));
            expect(screen.getTextContent()).toContain(t('common.retry'));
        } finally {
            await screen.unmount();
        }
    });

    it('keeps mounted page and later Files pane ages current from the same offline heartbeat', async () => {
        const { useCheckoutReachabilityPresentation } = await import('./checkoutReachabilityModel');
        const heartbeat = Date.parse('2026-11-23T09:00:00Z');
        const presence = { name: 'devbox', homeDir: null, reachability: 'unreachable' as const,
            presenceOnline: false, lastSeenAt: heartbeat };
        vi.useFakeTimers();
        vi.setSystemTime(heartbeat + 9 * 60_000);
        const page = await renderHook(() => useCheckoutReachabilityPresentation(null, presence));
        let files: typeof page | undefined;
        try {
            expect(page.getCurrent().runtime.label).toContain(t('time.minutesAgo', { count: 9 }));
            await act(async () => { vi.advanceTimersByTime(60_000); });
            await act(async () => { vi.advanceTimersByTime(60_000); });
            files = await renderHook(() => useCheckoutReachabilityPresentation(null, presence));
            expect(page.getCurrent().runtime.label).toBe(files.getCurrent().runtime.label);
            expect(page.getCurrent().runtime.label).toContain(t('time.minutesAgo', { count: 11 }));
        } finally {
            await files?.unmount();
            await page.unmount();
            vi.useRealTimers();
        }
    });

    it('withdraws age wakes while hidden and resumes with the current age', async () => {
        const { useCheckoutReachabilityPresentation } = await import('./checkoutReachabilityModel');
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const heartbeat = Date.parse('2026-11-23T09:00:00Z');
        const presence = { name: 'devbox', homeDir: null, reachability: 'unreachable' as const,
            presenceOnline: false, lastSeenAt: heartbeat };
        let setPresented!: React.Dispatch<React.SetStateAction<boolean>>;
        let renders = 0;
        function Wrapper(props: React.PropsWithChildren) {
            const [presented, set] = React.useState(true);
            setPresented = set;
            return <PluginSurfaceFocusEligibilityProvider active={presented}>{props.children}</PluginSurfaceFocusEligibilityProvider>;
        }
        vi.useFakeTimers();
        vi.setSystemTime(heartbeat + 9 * 60_000);
        const page = await renderHook(() => {
            renders += 1;
            return useCheckoutReachabilityPresentation(null, presence);
        }, { wrapper: Wrapper });
        try {
            await act(async () => { setPresented(false); });
            renders = 0;
            await act(async () => { vi.advanceTimersByTime(2 * 60_000); });
            expect(renders).toBe(0);
            await act(async () => { setPresented(true); });
            expect(page.getCurrent().runtime.label).toContain(t('time.minutesAgo', { count: 11 }));
        } finally {
            await page.unmount();
            vi.useRealTimers();
        }
    });

    it('holds no age wake once the last-seen label has become an absolute date', async () => {
        const { useCheckoutReachabilityPresentation } = await import('./checkoutReachabilityModel');
        const heartbeat = Date.parse('2026-11-10T09:00:00Z');
        const presence = { name: 'devbox', homeDir: null, reachability: 'unreachable' as const,
            presenceOnline: false, lastSeenAt: heartbeat };
        vi.useFakeTimers();
        vi.setSystemTime(heartbeat + 7 * 86_400_000);
        const page = await renderHook(() => useCheckoutReachabilityPresentation(null, presence));
        try {
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            await page.unmount();
            vi.useRealTimers();
        }
    });

    it('an announced wait among sibling sections is one visible line naming the Machine it shows with (owner P1 11-15)', async () => {
        const reachability = { unreachable: true, machineName: 'NLDW3-5-36-33', announced: true,
            runtime: { online: false, status: 'offline' as const, label: '', nextAction: null, showStatus: true,
                unreachableFromHome: false, lastSeenAt: null } };
        const line = t('projects.checkouts.shownWhenReachable', { machine: 'NLDW3-5-36-33' });
        const section = await renderScreen(<CheckoutUnreachableState reachability={reachability} silent testID="section" />);
        try {
            // One line, seen as well as heard: no second cause and no Retry (the page's notice owns both).
            expect(section.getTextContent()).toBe(line);
            const shown = section.root.findAll((node) => node.props.children === line && node.props.style !== undefined)[0];
            const flat = Object.assign({}, ...[shown?.props.style].flat(Infinity).filter(Boolean));
            expect(flat.position).not.toBe('absolute');
            expect(flat.width).not.toBe(1);
        } finally {
            await section.unmount();
        }
    });

    it('an announced wait is one quiet line in a body of its own', async () => {
        const reachability = { unreachable: true, machineName: 'devbox', announced: true,
            runtime: { online: false, status: 'offline' as const, label: '', nextAction: null, showStatus: true,
                unreachableFromHome: false, lastSeenAt: null } };
        const waiting = t('projects.checkouts.waiting', { machine: 'devbox' });
        const body = await renderScreen(<CheckoutUnreachableState reachability={reachability} testID="body" />);
        expect(body.getTextContent()).toContain(waiting);
        // No second cause and no second Retry: the page's line owns both.
        expect(body.getTextContent()).not.toContain(t('common.retry'));
        await body.unmount();
    });
    it('uses the outage scene when a widget owns the checkout notice', async () => {
        const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
        const { WidgetFrameBodyRowsContext } = await import('@/components/widgets/frame/widgetFrameBody');
        const reachability = { unreachable: true, machineName: 'devbox', announced: false,
            runtime: { online: false, status: 'offline' as const, label: '', nextAction: 'retry' as const, showStatus: true,
                unreachableFromHome: false, lastSeenAt: null } };
        const screen = await renderScreen(
            <SurfaceStateSizeProvider size="pane" actions="quiet">
                <WidgetFrameBodyRowsContext.Provider value={2}>
                    <CheckoutUnreachableState reachability={reachability} testID="project-code" />
                </WidgetFrameBodyRowsContext.Provider>
            </SurfaceStateSizeProvider>,
        );
        expect(screen.findByTestId('project-code-scene')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('surfaceState.tryAgain'));
    });

    it.each(['offline', 'unreachable from this Home', 'no heartbeat'] as const)(
        'keeps one reason and the same heartbeat in the Project line and standalone Files card (%s)',
        async (state) => {
            const heartbeat = Date.now() - 3 * 60 * 60 * 1000;
            const presence = {
                name: 'devbox', sentenceName: 'devbox', homeDir: null,
                reachability: 'unreachable' as const,
                presenceOnline: state === 'unreachable from this Home',
                lastSeenAt: state === 'no heartbeat' ? 0 : heartbeat,
            };
            const checkout = await renderHook(() => useCheckoutReachabilityPresentation(null, presence));
            const reachability = checkout.getCurrent();
            const page = await renderScreen(<CheckoutReachabilityLineView reachability={reachability} testID="project" />);
            const files = await renderScreen(<CheckoutUnreachableState reachability={reachability}
                returns={t('projects.checkouts.filesReturn')} testID="files" />);
            try {
                const cause = t('projects.checkouts.outOfReach', { machine: 'devbox' });
                const age = t('projects.checkouts.lastSeen', { when: formatLastSeen(heartbeat) });
                const unknownAge = t('projects.checkouts.lastSeen', { when: t('status.unknown') });
                for (const screen of [page, files]) {
                    const text = screen.getTextContent();
                    expect(text.split(cause)).toHaveLength(2);
                    expect(text).not.toContain(unknownAge);
                    if (state === 'offline') expect(text.split(age)).toHaveLength(2);
                    else expect(text).not.toContain(age);
                }
                expect(page.getTextContent()).toContain(t('common.retry'));
                expect(files.getTextContent()).toContain(t('projects.checkouts.filesReturn'));
                expect(files.getTextContent()).toContain(t('surfaceState.tryAgain'));
                refreshMachinesThrottled.mockClear();
                await files.pressByTestIdAsync('files-action');
                await waitForHomeGovernance(() => expect(refreshMachinesThrottled)
                    .toHaveBeenCalledExactlyOnceWith({ staleMs: 0, force: true }));
            } finally {
                await files.unmount();
                await page.unmount();
                await checkout.unmount();
            }
        },
    );
    it('names the Machine in its sentences only once its name is known', async () => {
        // A Machine whose details are still loading has a placeholder title, never a name for a sentence
        // ("Reading it from Loading…"): the sentence says "this machine" until the name arrives.
        const named = createMachineFixture({ id: 'machine', activeAt: Date.now() });
        storage.getState().applyMachines([{ ...named, metadata: null, availability: undefined }], true, { sourceServerId: serverId });
        const hook = await renderHook(() => useCheckoutReachability({ serverId, machineId: 'machine' }));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().machineName).not.toBe('machine'));
            expect(hook.getCurrent().machineName).toBe(t('machine.thisMachineInSentence'));
            storage.getState().applyMachines([{ ...named, metadata: { ...named.metadata!, displayName: 'Build box' } }], true, { sourceServerId: serverId });
            await waitForHomeGovernance(() => expect(hook.getCurrent().machineName).toBe('Build box'));
        } finally { await hook.unmount(); }
    });
    it('says a saved checkout\'s Machine left the list, once the list has settled, and never for a Session shared with the viewer', async () => {
        const other = createMachineFixture({ id: 'other', activeAt: Date.now() });
        storage.getState().applyMachines([other], true, { sourceServerId: serverId });
        const { CheckoutReachabilityScope } = await import('./checkoutReachabilityModel');
        const project = checkoutMachineScopeOfProject({ id: 'ref', serverId, machineId: 'unshared', rootPath: '/repo', projectKey: 'project', createdAtMs: 1 });
        const settle = async (status: 'loading' | 'idle') => {
            await act(async () => { storage.setState({ machineListStatusByServerId: { [serverId]: status } }); });
        };
        await settle('loading');
        function Body() {
            return <CheckoutUnreachableState testID="widget" reachability={useCheckoutReachability({ serverId, machineId: 'unshared' })} />;
        }
        const page = await renderScreen(<><CheckoutReachabilityLine scope={project} testID="page-line" />
            <CheckoutReachabilityScope scope={project}><Body /></CheckoutReachabilityScope></>);
        const session = await renderHook(() => useCheckoutReachability({ serverId, machineId: 'unshared' }));
        try {
            expect(page.getTextContent()).not.toContain(t('machine.notFound'));
            await settle('idle');
            await waitForHomeGovernance(() => expect(page.getTextContent()).toContain(t('machine.notFoundReason')));
            expect(page.findByTestId('page-line')).not.toBeNull();
            expect(page.getTextContent()).not.toContain(t('common.retry'));
            // The widget inherits it instead of failing on its own, and promises no return.
            expect(page.getTextContent()).not.toContain('unshared');
            expect(session.getCurrent().unreachable).toBe(false);
        } finally { await session.unmount(); await page.unmount(); }
    });
    it('an attached workspace Project is offline when the controller it is reached via is offline (lab project-offline)', async () => {
        // A managed ref has no Machine of its own; its checkout is read through the controller, so that is the Machine
        // the page announces. The raw ref names no Machine and would never read as offline.
        const controller = createMachineFixture({ id: 'controller', activeAt: Date.now() - 60 * 60 * 1000 });
        storage.getState().applyMachines([{ ...controller, active: false,
            metadata: { ...controller.metadata!, displayName: 'nl3' } }], true, { sourceServerId: serverId });
        const ref = { v: 2, kind: 'managed', id: 'checkout', serverId, managedId: 'api-dev', rootPath: '/home/coder/api',
            createdAtMs: 1, controller: { machineId: 'controller', installationId: 'installation' } } satisfies WorkspaceRefV1;
        const hook = await renderHook(() => useCheckoutReachability(checkoutMachineScopeOfProject(ref)));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().unreachable).toBe(true));
            expect(hook.getCurrent().machineName).toBe('nl3');
        } finally { await hook.unmount(); }
    });
    it('an attached workspace\'s page line says which controller it is reached through, with no Retry (QA cut 29 u5-offline)', async () => {
        const controller = createMachineFixture({ id: 'controller', activeAt: Date.now() - 60 * 60 * 1000 });
        storage.getState().applyMachines([{ ...controller, active: false,
            metadata: { ...controller.metadata!, displayName: 'nl3' } }], true, { sourceServerId: serverId });
        const { checkoutMachineScopeOfProject: scopeOfProject } = await import('./checkoutReachabilityModel');
        const scope = scopeOfProject({ v: 2, kind: 'managed', id: 'checkout', serverId, managedId: 'api-dev', rootPath: '/home/coder/api',
            createdAtMs: 1, controller: { machineId: 'controller', installationId: 'installation' } });
        const { CheckoutReachabilityLine } = await import('./checkoutReachability');
        const line = await renderScreen(<CheckoutReachabilityLine scope={scope} testID="page-line" />);
        try {
            await waitForHomeGovernance(() => expect(line.getTextContent())
                .toContain(t('projects.checkouts.reachedThroughOffline', { machine: 'nl3' })));
            expect(line.getTextContent()).not.toContain(t('common.retry'));
        } finally { await line.unmount(); }
    });
});
