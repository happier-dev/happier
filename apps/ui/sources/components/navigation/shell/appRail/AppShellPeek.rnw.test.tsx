/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { motionTokens } from '@/components/ui/motion';
import { describe, expect, it, vi } from 'vitest';

// The OS view boundary uses RNW elements so real web focus and Escape are exercised.
vi.mock('react-native', () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

import { AppShellPeekCovered, AppShellPeekLayer, AppShellPeekProvider, useAppShellPeek } from './AppShellPeek';
import { useLayoutPresentationActive, usePluginSurfaceCurrentUiContextEligibility, usePluginSurfaceFocusEligibility } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

function RailTrigger() {
    const peek = useAppShellPeek();
    return <button onClick={() => peek?.openFocused('plugin:acme.triage:triage')}>PRs &amp; Issues</button>;
}

// A mounted plugin runtime is the shell's output boundary. Its focus consumer stays real.
function PluginColumnProbe() {
    const eligible = usePluginSurfaceFocusEligibility();
    const current = usePluginSurfaceCurrentUiContextEligibility();
    const presented = useLayoutPresentationActive();
    return <button data-testid="column-focus" data-eligible={String(eligible)} data-current={String(current)} data-presented={String(presented)}>Views</button>;
}

describe('app shell column focus on web', () => {
    it.each(['keyboard', 'input', 'escape', 'hover'] as const)('keeps the delayed Projects column focus intent for %s', async (interaction) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const projects = createDeferred<void>();
        function Projects() {
            React.use(projects.promise);
            return <button data-testid="project-control">Project</button>;
        }
        let hoverProjects: (() => void) | undefined;
        function ProjectsTrigger() {
            const peek = useAppShellPeek();
            hoverProjects = peek?.triggerProps('projects')?.onPointerEnter;
            return <button onKeyDown={event => {
                if (event.key === 'ArrowRight') peek?.openFocused('projects');
            }}>Projects</button>;
        }
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        try {
            await act(async () => root.render(<AppShellPeekProvider enabled currentId="sessions" columnShown>
                <ProjectsTrigger />
                <AppShellPeekLayer widthPx={320}
                    resolveColumn={() => ({ kind: 'builtin', id: 'projects' })}
                    renderColumn={() => <React.Suspense fallback={<span data-testid="project-loading" />}><Projects /></React.Suspense>} />
            </AppShellPeekProvider>));
            const trigger = container.querySelector('button')!;
            trigger.focus();
            await act(async () => {
                if (interaction === 'hover') {
                    hoverProjects?.();
                    await vi.advanceTimersByTimeAsync(motionTokens.overlay.popover.dockHoverOpenDelayMs);
                } else {
                    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
                }
            });
            expect(container.querySelector('[data-testid="project-loading"]')).not.toBeNull();
            expect(document.activeElement).toBe(trigger);
            if (interaction === 'input') {
                trigger.dispatchEvent(new Event('input', { bubbles: true }));
            } else if (interaction === 'escape') {
                await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
            }
            await act(async () => projects.resolve());
            if (interaction === 'keyboard') {
                const row = container.querySelector('[data-testid="project-control"]');
                expect(row).not.toBeNull();
                expect(document.activeElement).toBe(row);
            } else {
                expect(document.activeElement).toBe(trigger);
            }
        } finally {
            await act(async () => root.unmount());
            container.remove();
            vi.useRealTimers();
        }
    });

    it('withdraws covered navigation input and presentation until the peek closes, keeping its controls mounted', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        try {
            await act(async () => root.render(
                <>
                    <AppShellPeekProvider enabled currentId="sessions" columnShown>
                        <RailTrigger />
                        <AppShellPeekCovered><PluginColumnProbe /></AppShellPeekCovered>
                        <AppShellPeekLayer widthPx={320}
                            resolveColumn={() => ({ kind: 'builtin', id: 'plugins' })}
                            renderColumn={() => <button data-testid="peek-control">Plugins</button>} />
                    </AppShellPeekProvider>
                </>,
            ));
            const coveredControl = container.querySelector<HTMLElement>('[data-testid="column-focus"]')!;
            expect(coveredControl.dataset.eligible).toBe('true');
            expect(coveredControl.dataset.current).toBe('true');
            expect(coveredControl.closest('[inert]')).toBeNull();
            const trigger = container.querySelector('button')!;
            trigger.focus();
            await act(async () => trigger.click());
            expect(coveredControl.closest('[inert]')).not.toBeNull();
            expect(coveredControl.closest('[aria-hidden="true"]')).not.toBeNull();
            expect(coveredControl.dataset).toMatchObject({ eligible: 'false', current: 'false', presented: 'false' });
            expect(document.activeElement).toBe(container.querySelector('[data-testid="peek-control"]'));
            await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
            expect(container.querySelector('[data-testid="column-focus"]')).toBe(coveredControl);
            expect(coveredControl.closest('[inert]')).toBeNull();
            expect(coveredControl.dataset).toMatchObject({ eligible: 'true', current: 'true', presented: 'true' });
            expect(document.activeElement).toBe(trigger);
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('admits focused peek targets, transfers focus and returns to the rail without becoming semantic current', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        try {
            await act(async () => root.render(
                <AppShellPeekProvider enabled currentId="sessions" columnShown>
                    <RailTrigger />
                    <AppShellPeekLayer widthPx={320}
                        resolveColumn={() => ({ kind: 'plugin', destinationId: 'plugin:acme.triage:triage' })}
                        renderColumn={() => <PluginColumnProbe />} />
                </AppShellPeekProvider>,
            ));
            const trigger = container.querySelector('button')!;
            trigger.focus();
            await act(async () => trigger.click());
            const column = container.querySelector<HTMLElement>('[data-testid="column-focus"]')!;
            expect(column.dataset.eligible).toBe('true');
            expect(column.dataset.current).toBe('false');
            expect(document.activeElement).toBe(column);
            await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
            expect(document.activeElement).toBe(trigger);
            const retained = container.querySelector<HTMLElement>('[data-testid="column-focus"]');
            if (retained) {
                expect(retained.dataset.eligible).toBe('false');
                expect(retained.dataset.presented).toBe('false');
            }
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
});
