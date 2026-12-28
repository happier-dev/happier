import type { ActionContract } from '@happier-dev/plugin-sdk/actions';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginUiHostApi, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { PLUGIN_UI_HOST_API_VERSION_V1 } from '@happier-dev/protocol/plugins/ui/client';
import type { ReactNode } from 'react';
import { act, Suspense, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { Action, ActionPanel } from './Action.js';
import { projectPluginActionRejectionV1, projectPluginActionControlExecutionV1, useExecutePluginAction } from '../hostApi/executeAction.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import { createPluginUiHostApiClientFromTransport } from '../../../plugin-sdk/src/ui/clientTransport.js';
import { createPluginTestkit, createPluginUiTestkit, type PluginUiTestkitHostHandlers } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { LinkedSessionFacts, sessionLinkPlugin } from '../../../plugin-sdk/fixtures/authoring-inference/sessionLinkAuthoring.js';
import { defineUiSurface } from '../surfaceEntry.js';
import { useSurfaceContext } from './PluginUiProvider.js';

declare const updateReview: ActionContract;
declare const completeReview: ActionContract;

/**
 * EU-7, family `Action` — the §3.10.9.2 "plugin adapters" row.
 *
 * This is the family every deciding author journey ends in: J1 runs a typed
 * action from a status panel, J3 groups per-item actions in an `ActionPanel`,
 * J4's Inspector refreshes and copies. Until it graduates, an author can render
 * a surface but cannot make anything happen from it.
 *
 * RED at 2026-08-07: `Action` was a single inert `happier-plugin-action` custom
 * element carrying a `PluginUiPortableAction` object nothing ever executed, and
 * `ActionPanel`, `ActionPanel.Section` and `useExecutePluginAction` did not
 * exist at all. A surface that declared an action rendered a dead element with
 * no role, no accessible name and no dispatch.
 *
 * §8.2's both-consumers rule explicitly does NOT apply here: these adapters have
 * no Happier core counterpart and must not acquire a fake one. What they must
 * not do is become a SECOND action owner — every branch below asserts the call
 * lands on the canonical `PluginUiHostApi` method, with the author's own
 * reference and input, unparsed and unreinterpreted (§3.5).
 *
 * Supporting evidence only (§7 excludes jsdom from layer 6); the packed browser
 * and device lanes own the gate.
 */
function mountSurface(children: ReactNode, hostApi: PluginUiHostApi, context?: SurfaceContext) {
  const resolved = context ?? createSurfaceContext();
  return mountThroughReactNativeWeb(
    <PluginUiProvider hostApi={hostApi} context={resolved}>
      {children}
    </PluginUiProvider>,
  );
}

/** Uses React's root-level strict-effects probe so cleanup → setup replays are observable in jsdom. */
function mountStrictEffectsSurface(children: ReactNode, hostApi: PluginUiHostApi, context?: SurfaceContext) {
  const resolved = context ?? createSurfaceContext();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container, { unstable_strictMode: true });
  act(() => {
    root.render(
      <PluginUiProvider hostApi={hostApi} context={resolved}>
        {children}
      </PluginUiProvider>,
    );
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function pressableByLabel(container: HTMLElement, label: string): HTMLElement {
  const element = [...container.querySelectorAll<HTMLElement>('[role="button"]')]
    .find((candidate) => (candidate.getAttribute('aria-label') ?? candidate.textContent ?? '').includes(label));
  expect(element, `no accessible button carrying "${label}" was rendered`).toBeTruthy();
  return element!;
}

async function press(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

describe('plugin-ui Action family dispatches through the canonical host API', () => {
  it('preserves a short Action.Control title while its accessible identity updates', async () => {
    type HostInput = Parameters<NonNullable<PluginUiTestkitHostHandlers['actionControl']>>[0];
    const requests: HostInput['request'][] = [];
    const controller = { prepare: () => null, onSettled() {} };
    const context = createSurfaceContext();
    function AuthorControl() {
      const { locale } = useSurfaceContext();
      if (locale === context.locale) return null;
      return <Action.Control action="projects.compute.exec" title="Resolve"
        accessibilityLabel={locale === 'de-CH' ? 'Resolve comment #123' : 'Resolve comment #456'} controller={controller} />;
    }
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'action-control-label', mountNonce: 'action-control-label-mount' },
      authorPlugin: { id: 'com.acme.action-control', version: '1.0.0' },
      surface: defineUiSurface(AuthorControl), surfaceContext: context,
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { actionControl(input) { requests.push(input.request); } },
    });
    try {
      await act(async () => { await fixture.updateSurface({ ...context, locale: 'de-CH' }); });
      await vi.waitFor(() => expect(requests.find(request => request.kind === 'bind')).toMatchObject({
        presentation: { title: 'Resolve', accessibilityLabel: 'Resolve comment #123' },
      }));
      await act(async () => { await fixture.updateSurface({ ...context, locale: 'fr-CH' }); });
      await vi.waitFor(() => expect(requests.at(-1)).toMatchObject({ kind: 'update',
        presentation: { title: 'Resolve', accessibilityLabel: 'Resolve comment #456' },
      }));
    } finally { await fixture.dispose(); }
  });

  it.each([true, false])('registers and updates Action.Control through the public testkit when optional presentation props are omitted (%s)', async omitted => {
    type HostInput = Parameters<NonNullable<PluginUiTestkitHostHandlers['actionControl']>>[0];
    const requests: HostInput['request'][] = [];
    let publish: HostInput['publish'] | undefined;
    const onUnavailable = vi.fn();
    const onSettled = vi.fn();
    const execution = { ok: true as const, result: { operationId: 'original' } };
    const controller = { prepare: () => ({ input: { reviewed: true } }), onSettled };
    function AuthorControl() {
      const { locale } = useSurfaceContext();
      if (locale === context.locale) return null;
      return <Action.Control action="projects.compute.exec" title={`Run (${locale})`} controller={controller} onUnavailable={onUnavailable}
        {...(omitted ? {} : { disabled: false, variant: 'plain' as const })} />;
    }
    const context = createSurfaceContext();
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'action-control-author', mountNonce: 'action-control-author-mount' },
      authorPlugin: { id: 'com.acme.action-control', version: '1.0.0' },
      surface: defineUiSurface(AuthorControl), surfaceContext: context,
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { actionControl(input) {
        requests.push(input.request);
        if (input.request.kind === 'bind') publish = input.publish;
        if (input.request.kind === 'prepared') input.publish({ kind: 'settled', requestId: input.request.requestId, execution });
      } },
    });
    try {
      await act(async () => { await fixture.updateSurface({ ...context, locale: 'de-CH' }); });
      await vi.waitFor(() => expect(requests.find(request => request.kind === 'bind')).toMatchObject({
        presentation: { title: 'Run (de-CH)' },
      }));
      expect(onUnavailable).not.toHaveBeenCalled();
      await act(async () => { publish!({ kind: 'prepare', requestId: 'host-press' }); });
      await vi.waitFor(() => expect(onSettled).toHaveBeenCalledExactlyOnceWith(execution));
      expect(requests).toContainEqual(expect.objectContaining({ kind: 'prepared', preparation: { input: { reviewed: true } } }));
      await act(async () => { await fixture.updateSurface({ ...context, locale: 'fr-CH' }); });
      await vi.waitFor(() => expect(requests.at(-1)).toMatchObject({ kind: 'update', presentation: { title: 'Run (fr-CH)' } }));
      expect(onUnavailable).not.toHaveBeenCalled();
    } finally { await fixture.dispose(); }
  });
  it('ignores a retired presentation failure after the Action reference changes', async () => {
    let rejectOldUpdate: ((error: Error) => void) | undefined;
    const onUnavailable = vi.fn();
    const controller = { prepare: () => null, onSettled() {} };
    const host = createHostApiStub(createSurfaceContext(), {
      version: () => ({ apiVersion: '1.0.0', wireVersion: 1, methods: ['actionControl'] }),
      actionControl: async control => ({ dispose() {}, update: async presentation => {
        if (control.action === 'projects.compute.exec' && presentation.title === 'Again') {
          await new Promise<void>((_resolve, reject) => { rejectOldUpdate = reject; });
        }
      } }),
    });
    const renderControl = (action: 'projects.compute.exec' | 'projects.worker.preferences.set', title: string) =>
      <Action.Control action={action} title={title} controller={controller} onUnavailable={onUnavailable} fallback={<output>Unavailable</output>} />;
    const mount = mountSurface(renderControl('projects.compute.exec', 'Run'), host);
    try {
      await act(async () => {});
      await mount.render(<PluginUiProvider hostApi={host} context={createSurfaceContext()}>{renderControl('projects.compute.exec', 'Again')}</PluginUiProvider>);
      expect(rejectOldUpdate).toBeTypeOf('function');
      await mount.render(<PluginUiProvider hostApi={host} context={createSurfaceContext()}>{renderControl('projects.worker.preferences.set', 'Again')}</PluginUiProvider>);
      await act(async () => { rejectOldUpdate!(new Error('retired')); });
      expect(onUnavailable).not.toHaveBeenCalled();
      expect(mount.container.querySelector('output')).toBeNull();
    } finally { mount.unmount(); }
  });
  it('withdraws the old host Action before a changed reference can receive a commit-time gesture', async () => {
    const offered = new Map<string, import('@happier-dev/plugin-sdk/ui').PluginUiActionControlController>();
    const oldAction = 'projects.compute.exec';
    const nextAction = 'projects.worker.preferences.set';
    const prepared = vi.fn(() => ({ input: null }));
    const controller = { prepare: prepared, onSettled() {} };
    const host = createHostApiStub(createSurfaceContext(), {
      version: () => ({ apiVersion: '1.0.0', wireVersion: 1, methods: ['actionControl'] }),
      actionControl: async (control, binding) => {
        const key = String(control.action);
        offered.set(key, binding);
        return { dispose: () => { offered.delete(key); }, update: async () => {} };
      },
    });
    function CommitGesture({ changed }: { changed: boolean }) {
      useLayoutEffect(() => {
        if (changed) void offered.get(oldAction)?.prepare({ signal: new AbortController().signal });
      }, [changed]);
      return null;
    }
    const mount = mountSurface(<><Action.Control action={oldAction} title="Run" controller={controller} /><CommitGesture changed={false} /></>, host);
    try {
      await act(async () => {});
      await mount.render(<PluginUiProvider hostApi={host} context={createSurfaceContext()}>
        <Action.Control action={nextAction} title="Allow" controller={controller} /><CommitGesture changed />
      </PluginUiProvider>);
      expect(prepared).not.toHaveBeenCalled();
    } finally { mount.unmount(); }
  });
  it('never prepares a host control from an uncommitted suspended controller', async () => {
    let bound: import('@happier-dev/plugin-sdk/ui').PluginUiActionControlController | undefined;
    const host = createHostApiStub(createSurfaceContext(), {
      version: () => ({ apiVersion: '1.0.0', wireVersion: 1, methods: ['actionControl'] }),
      actionControl: async (_control, controller) => {
        bound = controller;
        return { dispose() {}, update: async () => {} };
      },
    });
    const stalled = new Promise<void>(() => {});
    function Suspend({ pending }: { pending: boolean }) { if (pending) throw stalled; return null; }
    const first = { prepare: () => ({ input: 'committed' }), onSettled() {} };
    const second = { prepare: () => ({ input: 'uncommitted' }), onSettled() {} };
    const mount = mountSurface(<Suspense fallback={null}>
      <Action.Control action="projects.compute.exec" title="Run" controller={first} /><Suspend pending={false} />
    </Suspense>, host);
    try {
      await act(async () => {});
      await mount.render(<PluginUiProvider hostApi={host} context={createSurfaceContext()}><Suspense fallback={null}>
        <Action.Control action="projects.compute.exec" title="Run" controller={second} /><Suspend pending />
      </Suspense></PluginUiProvider>);
      expect(await bound!.prepare({ signal: new AbortController().signal })).toEqual({ input: 'committed' });
    } finally { mount.unmount(); }
  });
  it('binds a host-rendered control without adding an author gesture entry and retains the preparing controller', async () => {
    expect(Action).toHaveProperty('Control');
    let bound: import('@happier-dev/plugin-sdk/ui').PluginUiActionControlController | undefined;
    let bindings = 0;
    let releases = 0;
    const updates: string[] = [];
    const firstSettled = vi.fn();
    const secondSettled = vi.fn();
    const first = { prepare: () => ({ input: { reviewed: 1 } }), onSettled: firstSettled };
    const second = { prepare: () => ({ input: { reviewed: 2 } }), onSettled: secondSettled };
    const host = createHostApiStub(createSurfaceContext(), {
      version: () => ({ apiVersion: '1.0.0', wireVersion: 1, methods: ['actionControl'] }),
      actionControl: async (_control, controller) => {
        bindings += 1;
        bound = controller;
        return { dispose: () => { releases += 1; }, update: async presentation => { updates.push(presentation.title); } };
      },
    });
    const mount = mountSurface(<Action.Control action="projects.compute.exec" title="Run" controller={first} />, host);
    try {
      await act(async () => {});
      expect(mount.container.querySelector('[role="button"]')).toBeNull();
      const signal = new AbortController().signal;
      expect(await bound!.prepare({ signal })).toEqual({ input: { reviewed: 1 } });
      await mount.render(<PluginUiProvider hostApi={host} context={createSurfaceContext()}>
        <Action.Control action="projects.compute.exec" title="Run again" controller={second} />
      </PluginUiProvider>);
      bound!.onSettled({ ok: true, result: { operationId: 'original' } });
      expect(firstSettled).toHaveBeenCalledWith({ ok: true, result: { operationId: 'original' } });
      expect(secondSettled).not.toHaveBeenCalled();
      expect(bindings).toBe(1);
      expect(updates).toContain('Run again');
    } finally { mount.unmount(); }
    expect(releases).toBe(1);
  });
  it('exposes the host mount approval fact while an Action is pending and clears it at settlement', async () => {
    let settle: ((value: JsonValue) => void) | undefined;
    let publish: ((context: SurfaceContext) => void) | undefined;
    const context = createSurfaceContext();
    const hostApi = createHostApiStub(context, {
      executeAction: vi.fn(() => new Promise<JsonValue>(resolve => { settle = resolve; })) as PluginUiHostApi['executeAction'],
      watchContext: async listener => { publish = listener; return { dispose: () => { publish = undefined; } }; },
    });
    function ApprovalHarness() {
      const controller = useExecutePluginAction('review.refresh');
      return <>
        <button onClick={() => { void controller.execute(); }}>Run</button>
        <output>{JSON.stringify(Reflect.get(controller, 'pendingApproval') ?? null)}</output>
      </>;
    }
    const mount = mountSurface(<ApprovalHarness />, hostApi, context);
    const approval = { artifactId: 'approval-a', href: '/inbox/approvals/approval-a?serverId=home-a' };
    try {
      await act(async () => { mount.container.querySelector<HTMLButtonElement>('button')!.click(); });
      await act(async () => { publish?.({ ...context, pendingApproval: approval }); });
      expect(JSON.parse(mount.container.querySelector('output')!.textContent!)).toEqual(approval);
      await act(async () => { publish?.({ ...context, pendingApproval: null }); });
      expect(mount.container.querySelector('output')!.textContent).toBe('null');
      await act(async () => { publish?.({ ...context, pendingApproval: approval }); settle?.({ updated: true }); });
      expect(mount.container.querySelector('output')!.textContent).toBe('null');
    } finally { mount.unmount(); }
  });
  it('disables the button as "Waiting for approval" while the mount holds an approval, and draws no notice or link of its own', async () => {
    let settle: ((value: JsonValue) => void) | undefined;
    let publish: ((context: SurfaceContext) => void) | undefined;
    const context = createSurfaceContext();
    const hostApi = createHostApiStub(context, {
      executeAction: vi.fn(() => new Promise<JsonValue>(resolve => { settle = resolve; })) as PluginUiHostApi['executeAction'],
      watchContext: async listener => { publish = listener; return { dispose: () => { publish = undefined; } }; },
    });
    const mount = mountSurface(<Action.Execute action="review.refresh" title="Add DeepSeek" testID="add" />, hostApi, context);
    const approval = { artifactId: 'approval-a', href: '/inbox/approvals/approval-a?serverId=home-a' };
    try {
      await press(pressableByLabel(mount.container, 'Add DeepSeek'));
      // In flight without an approval: the ordinary busy button.
      expect(pressableByLabel(mount.container, 'Add DeepSeek').getAttribute('aria-busy')).toBe('true');

      await act(async () => { publish?.({ ...context, pendingApproval: approval }); });
      // The host's mount notice is the one notice and link; the Action only says why it is not pressable.
      const waiting = pressableByLabel(mount.container, 'Waiting for approval');
      expect(waiting.getAttribute('aria-disabled')).toBe('true');
      expect(waiting.getAttribute('aria-busy')).toBeNull();
      expect(mount.container.querySelector('[aria-live="polite"]')).toBeNull();
      expect(mount.container.querySelector('[data-testid$=".open"]')).toBeNull();
      expect(mount.container.textContent?.match(/Waiting for approval/gu)).toHaveLength(1);

      await act(async () => { settle?.({ updated: true }); });
      const settled = pressableByLabel(mount.container, 'Add DeepSeek');
      expect(settled.getAttribute('aria-disabled')).not.toBe('true');
      expect(settled.getAttribute('aria-busy')).toBeNull();
    } finally { mount.unmount(); }
  });
  it('keeps contributed Action refs on the structural JSON transport contract', () => {
    if (false) {
      const update = useExecutePluginAction(updateReview, { title: 'Rename review' });
      const complete = useExecutePluginAction(completeReview, null);
      expectTypeOf(update.execute).parameter(0).toEqualTypeOf<JsonValue | undefined>();
      if (update.execution.status === 'success') {
        expectTypeOf(update.execution.result).toEqualTypeOf<JsonValue>();
      }
      if (complete.execution.status === 'success') {
        expectTypeOf(complete.execution.result).toEqualTypeOf<JsonValue>();
      }

      const action = (
        <Action.Execute
          action={updateReview}
          input={{ title: 'Rename review' }}
          onSettled={(settled) => {
            if (settled.status === 'success') {
              expectTypeOf(settled.result).toEqualTypeOf<JsonValue>();
            }
          }}
        />
      );
      void action;

      useExecutePluginAction(updateReview, { title: 7 });
      const invalidAction = <Action.Execute action={updateReview} input={{ title: 7 }} />;
      void invalidAction;
    }
  });

  it('renders an ActionPanel as a real named toolbar, never a marker element', () => {
    const mount = mountSurface(
      <ActionPanel title="Review actions" testID="review-actions">
        <ActionPanel.Section title="Findings">
          <Action.Copy value="4 findings" title="Copy summary" />
        </ActionPanel.Section>
      </ActionPanel>,
      createHostApiStub(),
    );

    expect(mount.container.innerHTML).not.toContain('happier-plugin-');
    const toolbar = mount.container.querySelector('[role="toolbar"]');
    expect(toolbar, 'ActionPanel did not render a toolbar role').not.toBeNull();
    expect(toolbar?.getAttribute('aria-label')).toBe('Review actions');
    // The section is a named group inside the toolbar, not a second toolbar:
    // nested toolbars would make a screen reader announce two action contexts.
    expect(mount.container.querySelectorAll('[role="toolbar"]').length).toBe(1);
    const group = mount.container.querySelector('[role="group"]');
    expect(group?.getAttribute('aria-label')).toBe('Findings');

    mount.unmount();
  });

  it('executes the author\'s exact action reference and input through hostApi.executeAction', async () => {
    const executeAction = vi.fn(async () => ({ findings: 4 }));
    const mount = mountSurface(
      <Action.Execute
        action={{ pluginId: 'acme.review', localId: 'refresh' }}
        input={{ scope: 'workspace' }}
        title="Run review"
      />,
      createHostApiStub(createSurfaceContext(), { executeAction } as unknown as Partial<PluginUiHostApi>),
    );

    await press(pressableByLabel(mount.container, 'Run review'));

    expect(executeAction).toHaveBeenCalledTimes(1);
    expect(executeAction.mock.calls[0]?.[0]).toEqual({ pluginId: 'acme.review', localId: 'refresh' });
    expect(executeAction.mock.calls[0]?.[1]).toEqual({ scope: 'workspace' });

    mount.unmount();
  });

  it('preserves an omitted Action input instead of coercing it to null', async () => {
    const executeAction = vi.fn(async () => null);
    const mount = mountSurface(
      <Action.Execute action="review.refresh" title="Refresh review" />,
      createHostApiStub(createSurfaceContext(), { executeAction } as unknown as Partial<PluginUiHostApi>),
    );

    await press(pressableByLabel(mount.container, 'Refresh review'));

    expect(executeAction).toHaveBeenCalledOnce();
    expect(executeAction).toHaveBeenCalledWith('review.refresh', undefined, expect.any(Object));

    mount.unmount();
  });

  it('keeps an explicit null execution override instead of reusing the bound input', async () => {
    const executeAction = vi.fn(async () => null);

    function ExecutionHarness() {
      const { execute } = useExecutePluginAction('review.refresh', { scope: 'bound' });
      return <button type="button" onClick={() => { void execute(null); }}>Clear input</button>;
    }

    const mount = mountSurface(
      <ExecutionHarness />,
      createHostApiStub(createSurfaceContext(), { executeAction } as unknown as Partial<PluginUiHostApi>),
    );
    const trigger = mount.container.querySelector<HTMLButtonElement>('button');

    await act(async () => {
      trigger?.click();
      await Promise.resolve();
    });

    expect(executeAction).toHaveBeenCalledWith('review.refresh', null, expect.any(Object));
    mount.unmount();
  });

  it('announces the pending action as busy and refuses a second press until it settles', async () => {
    let settle: (() => void) | undefined;
    const executeAction = vi.fn(() => new Promise((resolve) => {
      settle = () => resolve(null);
    }));
    const mount = mountSurface(
      <Action.Execute action="review.refresh" title="Run review" />,
      createHostApiStub(createSurfaceContext(), { executeAction } as unknown as Partial<PluginUiHostApi>),
    );

    const button = pressableByLabel(mount.container, 'Run review');
    await press(button);
    expect(pressableByLabel(mount.container, 'Run review').getAttribute('aria-busy')).toBe('true');

    // A second press while the first is in flight must not dispatch again: a
    // mutation executed twice because the user pressed twice is exactly what
    // §2's no-blind-retry rule exists to prevent.
    await press(pressableByLabel(mount.container, 'Run review'));
    expect(executeAction).toHaveBeenCalledTimes(1);

    await act(async () => {
      settle?.();
    });
    expect(pressableByLabel(mount.container, 'Run review').getAttribute('aria-busy')).toBeNull();

    mount.unmount();
  });

  it('starts replacement action state fresh and ignores settlement from the replaced action', async () => {
    let settleRefresh: ((value: JsonValue) => void) | undefined;
    const executeAction = vi.fn((action: unknown) => action === 'review.refresh'
      ? new Promise<JsonValue>((resolve) => { settleRefresh = resolve; })
      : Promise.resolve({ completed: true }));

    function ExecutionHarness({ action }: Readonly<{ action: 'review.refresh' | 'review.complete' }>) {
      const { execution, execute } = useExecutePluginAction(action);
      return (
        <>
          <button type="button" onClick={() => { void execute(); }}>Run direct hook</button>
          <output data-testid="action-execution-status">{execution.status}</output>
        </>
      );
    }

    const hostApi = createHostApiStub(
      createSurfaceContext(),
      { executeAction } as unknown as Partial<PluginUiHostApi>,
    );
    const context = createSurfaceContext();
    const mount = mountSurface(<ExecutionHarness action="review.refresh" />, hostApi, context);
    const status = () => mount.container.querySelector('[data-testid="action-execution-status"]')?.textContent;

    await act(async () => { mount.container.querySelector<HTMLButtonElement>('button')?.click(); });
    expect(status()).toBe('pending');

    await mount.render(
      <PluginUiProvider hostApi={hostApi} context={context}>
        <ExecutionHarness action="review.complete" />
      </PluginUiProvider>,
    );
    expect(status()).toBe('idle');

    await act(async () => { settleRefresh?.({ stale: true }); });
    expect(status()).toBe('idle');

    await act(async () => { mount.container.querySelector<HTMLButtonElement>('button')?.click(); });
    expect(executeAction.mock.calls.map(([action]) => action)).toEqual(['review.refresh', 'review.complete']);
    expect(status()).toBe('success');
    mount.unmount();
  });

  it('starts replacement host state fresh and does not cancel the prior host effect', async () => {
    let settleFirst: ((value: JsonValue) => void) | undefined;
    const firstExecute = vi.fn(() => new Promise<JsonValue>((resolve) => { settleFirst = resolve; }));
    const secondExecute = vi.fn(async () => ({ host: 'second' }));
    const context = createSurfaceContext();

    function ExecutionHarness() {
      const { execution, execute } = useExecutePluginAction('review.refresh');
      return (
        <>
          <button type="button" onClick={() => { void execute(); }}>Run direct hook</button>
          <output data-testid="action-execution-status">{execution.status}</output>
        </>
      );
    }

    const firstHost = createHostApiStub(context, { executeAction: firstExecute } as unknown as Partial<PluginUiHostApi>);
    const secondHost = createHostApiStub(context, { executeAction: secondExecute } as unknown as Partial<PluginUiHostApi>);
    const mount = mountSurface(<ExecutionHarness />, firstHost, context);
    const status = () => mount.container.querySelector('[data-testid="action-execution-status"]')?.textContent;

    await act(async () => { mount.container.querySelector<HTMLButtonElement>('button')?.click(); });
    await mount.render(<PluginUiProvider hostApi={secondHost} context={context}><ExecutionHarness /></PluginUiProvider>);
    expect(status()).toBe('idle');
    expect(firstExecute).toHaveBeenCalledOnce();

    await act(async () => { settleFirst?.({ host: 'first' }); });
    expect(status()).toBe('idle');
    await act(async () => { mount.container.querySelector<HTMLButtonElement>('button')?.click(); });
    expect(secondExecute).toHaveBeenCalledOnce();
    expect(status()).toBe('success');
    mount.unmount();
  });

  it('surfaces a failed execution without retrying it', async () => {
    const executeAction = vi.fn(async () => {
      throw new PluginError({ code: 'denied', retryable: false, message: 'The review service refused.',
        details: { requestId: 'review-request-1', privatePayload: 'must not be projected' },
        diagnostics: [{ code: 'plugin_action_scope_denied', severity: 'error' }] });
    });
    const onSettled = vi.fn();
    const mount = mountSurface(
      <Action.Execute action="review.refresh" title="Run review" onSettled={onSettled} />,
      createHostApiStub(createSurfaceContext(), { executeAction } as unknown as Partial<PluginUiHostApi>),
    );

    await press(pressableByLabel(mount.container, 'Run review'));

    expect(executeAction).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls[0]?.[0]).toMatchObject({ status: 'error', code: 'denied', retryable: false,
      requestId: 'review-request-1',
      diagnostics: [{ code: 'plugin_action_scope_denied', severity: 'error' }] });
    // PLUGIN-REFUSAL-ADAPTERS-1112: preserve author data; the host presenter owns safe disclosure.
    expect(onSettled.mock.calls[0]?.[0]).toHaveProperty('details', { privatePayload: 'must not be projected', requestId: 'review-request-1' });

    mount.unmount();
  });

  it.each(['strings', 'sdk'] as const)('settles an exact host confirmation decline quietly and preserves a real permission denial (%s)', async representation => {
    // The mounted host's Action transport reports a declined prompt as denied
    // with this exact diagnostic; ordinary permission denial has another cause.
    const refusals = [
      representation === 'strings'
        ? Object.assign(new Error('denied'), { code: 'denied', diagnostics: ['plugin_action_current_intent_rejected'] })
        : new PluginError({ code: 'denied', diagnostics: [{ code: 'plugin_action_current_intent_rejected', severity: 'error' }] }),
      Object.assign(new Error('denied'), { code: 'denied', diagnostics: ['plugin_action_scope_denied'] }),
    ];
    const executeAction = vi.fn(async () => { throw refusals.shift(); });
    const onSettled = vi.fn();
    const mount = mountSurface(
      <Action.Execute action="review.refresh" title="Run review" onSettled={onSettled} />,
      createHostApiStub(createSurfaceContext(), { executeAction } as unknown as Partial<PluginUiHostApi>),
    );
    try {
      await press(pressableByLabel(mount.container, 'Run review'));
      expect(onSettled.mock.calls[0]?.[0]).toEqual({ status: 'idle' });
      expect(pressableByLabel(mount.container, 'Run review').getAttribute('aria-busy')).toBeNull();
      await press(pressableByLabel(mount.container, 'Run review'));
      expect(onSettled.mock.calls[1]?.[0]).toMatchObject({ status: 'error', code: 'denied' });
    } finally { mount.unmount(); }
  });

  it('preserves the typed host decline code for domain outcome projections', () => {
    const execution = projectPluginActionRejectionV1(new PluginError({ code: 'denied',
      diagnostics: [{ code: 'plugin_action_current_intent_rejected', severity: 'error' }] }),
    (_key, fallback) => fallback ?? 'Host refusal');
    expect(execution).toMatchObject({ status: 'error', code: 'plugin_action_current_intent_rejected' });
    expect(projectPluginActionRejectionV1(new PluginError({ code: 'denied',
      diagnostics: [{ code: 'plugin_action_scope_denied', severity: 'error' }] }),
    (_key, fallback) => fallback ?? 'Host refusal')).toMatchObject({ status: 'error', code: 'denied' });
  });

  it('keeps a superseded mount pending until the current projection rebinds its host, without replaying the Action', async () => {
    const context = createSurfaceContext({ machineExecutionReady: true });
    const executeAction = vi.fn(async () => { throw Object.assign(new Error('Plugin occurrenceId is stale'), { code: 'stale_surface' }); });
    const hostApi = createHostApiStub(context, { executeAction } as unknown as Partial<PluginUiHostApi>);
    function ExecutionHarness() {
      const { execution, execute } = useExecutePluginAction('review.refresh');
      return <><button onClick={() => { void execute(); }}>Run</button><output>{JSON.stringify(execution)}</output></>;
    }
    const mount = mountSurface(<ExecutionHarness />, hostApi, context);
    const execution = () => JSON.parse(mount.container.querySelector('output')!.textContent!);
    try {
      await act(async () => { mount.container.querySelector('button')!.click(); });
      expect(execution()).toEqual({ status: 'pending' });
      const executeCurrent = vi.fn(async () => ({ read: true }));
      const currentHost = createHostApiStub(context, { executeAction: executeCurrent } as unknown as Partial<PluginUiHostApi>);
      await mount.render(<PluginUiProvider hostApi={currentHost} context={context}><ExecutionHarness /></PluginUiProvider>);
      expect(execution()).toEqual({ status: 'idle' });
      expect(executeAction).toHaveBeenCalledOnce();
      expect(executeCurrent).not.toHaveBeenCalled();
      await act(async () => { mount.container.querySelector('button')!.click(); });
      expect(execution()).toEqual({ status: 'success', result: { read: true } });
    } finally { mount.unmount(); }
  });

  it('says what a host refusal means in words and keeps an author sentence as written', async () => {
    // Host API refusals cross the mount as `{ code }` alone, so the client error's
    // message IS the code (`unavailable`). A page that prints `execution.message`
    // must still read as a sentence; an author's own sentence is never replaced.
    const refusals: unknown[] = [
      Object.assign(new Error('unavailable'), { code: 'unavailable' }),
      Object.assign(new Error('The review service refused.'), { code: 'denied' }),
    ];
    const executeAction = vi.fn(async () => { throw refusals.shift(); });
    const onSettled = vi.fn();
    const mount = mountSurface(
      <Action.Execute action="review.refresh" title="Run review" onSettled={onSettled} />,
      createHostApiStub(createSurfaceContext(), { executeAction } as unknown as Partial<PluginUiHostApi>),
    );

    await press(pressableByLabel(mount.container, 'Run review'));
    await press(pressableByLabel(mount.container, 'Run review'));

    const [hostRefusal, authorRefusal] = onSettled.mock.calls.map((call) => call[0] as { code: string; message: string });
    expect(hostRefusal).toMatchObject({ status: 'error', code: 'unavailable' });
    expect(hostRefusal?.message).not.toContain('unavailable');
    expect(hostRefusal?.message).toMatch(/\s/u);
    expect(authorRefusal).toMatchObject({ status: 'error', code: 'denied', message: 'The review service refused.' });

    mount.unmount();
  });

  it.each([
    { authorMessage: undefined, hostReason: undefined, title: 'Something went wrong' },
    { authorMessage: 'Choose a different deployment.', hostReason: undefined, title: 'Choose a different deployment.' },
    { authorMessage: undefined, hostReason: 'The deployment has no read role.', title: 'The deployment has no read role.' },
  ])('discloses an unknown refusal code with $title', async ({ authorMessage, hostReason, title }) => {
    const code = 'deployment_target_role_unavailable';
    const details = { providerStatus: 403, privatePayload: 'opaque diagnostic' };
    const context = createSurfaceContext();
    const executeAction = vi.fn(async () => { throw new PluginError({ code, message: authorMessage, details }); });
    const presentActionFailure = vi.fn<NonNullable<PluginUiHostApi['presentActionFailure']>>(async () => ({
      reason: hostReason ?? title, nextStep: null, technicalDetails: [
        { key: 'code', label: 'Code', value: code },
        { key: 'providerStatus', label: 'Provider status', value: '403' },
      ],
    }));
    const host = createHostApiStub(context, {
      executeAction,
      ...(hostReason === undefined ? {} : {
        version: () => ({ apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, wireVersion: 1, methods: ['presentActionFailure'] }),
        presentActionFailure,
      }),
    });
    function Surface() {
      const { execution, execute } = useExecutePluginAction('review.refresh');
      return <><button onClick={() => void execute()}>Run review</button>
        <Action.Failure execution={execution} /></>;
    }
    const mount = mountSurface(<Surface />, host, context);
    try {
      await press(mount.container.querySelector('button')!);
      expect(mount.container.textContent).toContain(title);
      expect(mount.container.textContent).not.toContain(code);
      await press(pressableByLabel(mount.container, 'Details'));
      expect(mount.container.textContent).toContain(code);
      if (hostReason !== undefined) {
        expect(presentActionFailure.mock.calls[0]?.[0]).toMatchObject({ errorCode: code, details });
        // Each disclosed value keeps the label its presenter gave it; a bare "403" names nothing.
        expect(mount.container.textContent).toContain('Provider status: 403');
      }
      expect(mount.container.textContent).not.toContain(details.privatePayload);
    } finally { mount.unmount(); }
  });

  it('puts the reason under the title of the screen that names what failed', async () => {
    const context = createSurfaceContext();
    const host = createHostApiStub(context, {
      version: () => ({ apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, wireVersion: 1, methods: ['presentActionFailure'] }),
      presentActionFailure: async () => ({ reason: 'Der Zugriff wurde verweigert.', nextStep: null, technicalDetails: [] }),
    });
    const execution = { status: 'error', code: 'report_denied', message: 'Access was denied.', retryable: false } as const;
    const mount = mountSurface(<Action.Failure execution={execution} title="Der Bericht konnte nicht gelesen werden" layout="centered" />, host, context);
    try {
      await act(async () => {});
      expect(mount.container.textContent).toContain('Der Bericht konnte nicht gelesen werden');
      expect(mount.container.textContent).toContain('Der Zugriff wurde verweigert.');
      expect(mount.container.textContent).not.toContain('Access was denied.');
    } finally { mount.unmount(); }
  });

  it.each([
    { retryable: true, reason: 'Could not load the defaults.' },
    { retryable: false, reason: 'No answer came back in time, so it may still finish.' },
  ])('presents the host-settled timeout for a retryable read ($retryable)', async ({ retryable, reason }) => {
    const context = createSurfaceContext();
    const executeAction = vi.fn(async () => {
      throw new PluginError({ code: 'timeout', message: 'No answer came back in time, so it may still finish.', retryable });
    });
    const host = createHostApiStub(context, {
      executeAction,
      version: () => ({ apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, wireVersion: 1, methods: ['presentActionFailure'] }),
      presentActionFailure: async failure => ({ reason: failure.message ?? '', nextStep: null, technicalDetails: [] }),
    });
    const loadCopy = { readTimeoutMessage: 'Could not load the defaults.' };
    function Surface() {
      const { execution, execute } = useExecutePluginAction('review.refresh');
      return <><button onClick={() => void execute()}>Run review</button>
        <Action.Failure execution={execution} {...loadCopy} /></>;
    }
    const mount = mountSurface(<Surface />, host, context);
    try {
      await press(mount.container.querySelector('button')!);
      expect(mount.container.textContent).toContain(reason);
      expect(executeAction).toHaveBeenCalledOnce();
    } finally { mount.unmount(); }
  });

  it.each(['invalid_response_method', 'transport_unavailable'])('keeps a code-only %s rejection outcome-neutral without replay', async (code) => {
    const executeAction = vi.fn(async () => { throw { code }; });
    const onSettled = vi.fn();
    const context = createSurfaceContext({ translations: { 'happier.plugin-ui.state.error': 'Une erreur est survenue' } });
    const mount = mountSurface(
      <Action.Execute action="review.complete" title="Complete review" onSettled={onSettled} />,
      createHostApiStub(context, { executeAction } as unknown as Partial<PluginUiHostApi>), context,
    );
    await press(pressableByLabel(mount.container, 'Complete review'));
    expect(executeAction).toHaveBeenCalledOnce();
    expect(onSettled.mock.calls[0]?.[0]).toMatchObject({ status: 'error', code, retryable: false });
    expect(onSettled.mock.calls[0]?.[0].message).not.toMatch(/nothing changed|didn.t go through/iu);
    expect(onSettled.mock.calls[0]?.[0].message).toBe(context.translations['happier.plugin-ui.state.error']);
    mount.unmount();
  });

  it('settles success and failure after Strict Mode replays the action hook effect', async () => {
    let resolveFirst: ((value: unknown) => void) | undefined;
    let rejectSecond: ((error: Error) => void) | undefined;
    const executeAction = vi.fn(() => {
      if (executeAction.mock.calls.length === 1) {
        return new Promise((resolve) => { resolveFirst = resolve; });
      }
      return new Promise((_resolve, reject) => { rejectSecond = reject; });
    });

    function ExecutionHarness() {
      const { execution, execute } = useExecutePluginAction('review.refresh');
      return (
        <>
          <button type="button" onClick={() => { void execute(); }}>Run direct hook</button>
          <output data-testid="action-execution-status">{execution.status}</output>
        </>
      );
    }

    const mount = mountStrictEffectsSurface(
      <ExecutionHarness />,
      createHostApiStub(createSurfaceContext(), { executeAction } as unknown as Partial<PluginUiHostApi>),
    );
    const trigger = mount.container.querySelector<HTMLButtonElement>('button');
    const status = () => mount.container.querySelector('[data-testid="action-execution-status"]')?.textContent;

    await act(async () => { trigger?.click(); });
    expect(status()).toBe('pending');
    await act(async () => { resolveFirst?.({ completed: true }); });
    expect(status()).toBe('success');

    await act(async () => { trigger?.click(); });
    expect(status()).toBe('pending');
    await act(async () => { rejectSecond?.(Object.assign(new Error('denied'), { code: 'denied' })); });
    expect(status()).toBe('error');
    mount.unmount();
  });

  it('reports a timed-out execution as outcome-unknown rather than a plain failure', async () => {
    // The canonical client rejects a dispatched request with `timeout` (and a
    // post-dispatch cancellation with `aborted`). The request reached the host,
    // so the author must not be told the action definitely failed — that is the
    // reading that produces a duplicated mutation on retry.
    const executeAction = vi.fn(async () => {
      throw Object.assign(new Error('timeout'), { code: 'timeout', retryable: false });
    });
    const onSettled = vi.fn();
    const mount = mountSurface(
      <Action.Execute action="review.refresh" title="Run review" onSettled={onSettled} />,
      createHostApiStub(createSurfaceContext(), { executeAction } as unknown as Partial<PluginUiHostApi>),
    );

    await press(pressableByLabel(mount.container, 'Run review'));

    expect(onSettled.mock.calls[0]?.[0]).toMatchObject({ status: 'outcomeUnknown', code: 'timeout' });

    mount.unmount();
  });

  it('retains the real transport request identity with a successful typed unavailable read', async () => {
    const context = createSurfaceContext();
    const identity = { instanceId: 'source-read', mountNonce: 'source-read-nonce' };
    let receive: ((value: unknown) => void) | undefined;
    let issuedId: string | undefined;
    const result = { kind: 'unavailable', failure: { class: 'rateLimited', code: 'provider-rate-limited' } };
    const hostApi = await createPluginUiHostApiClientFromTransport({ identity, transport: {
      subscribe(listener) { receive = listener; return { dispose() { receive = undefined; } }; },
      send(message) {
        if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
          apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['context', 'watchContext', 'executeAction'] });
        if (message.kind === 'subscribe') receive?.({ wireVersion: 1, kind: 'result', identity,
          requestId: message.requestId, method: message.method, result: {} });
        if (message.kind !== 'request') return;
        if (message.method === 'executeAction') issuedId = message.requestId;
        receive?.({ wireVersion: 1, kind: 'result', identity, requestId: message.requestId,
          method: message.method, result: message.method === 'executeAction' ? result : { surface: context, activity: { active: true } } });
      },
    } });
    const onSettled = vi.fn();
    const mount = mountSurface(<Action.Execute action="review.refresh" title="Read source" onSettled={onSettled} />, hostApi, context);
    try {
      await press(pressableByLabel(mount.container, 'Read source'));
      expect(issuedId).toBeTruthy();
      expect(onSettled.mock.calls[0]?.[0]).toEqual({ status: 'success', result, requestId: issuedId });
    } finally { mount.unmount(); }
  });

  it.each([undefined, 'failure-request'])('keeps the review refusal receipt and request reference (%s)', async failureId => {
    const context = createSurfaceContext();
    const identity = { instanceId: 'review-refusal', mountNonce: 'review-refusal-nonce' };
    const code = 'execution_run_target_unavailable';
    const failureCause = { phase: 'dispatch', errorClass: 'Error', errorCode: code, httpStatus: null } as const;
    const review = { reviewId: 'review-1', roundOrdinal: 1 };
    const details = {
      review,
      reviewResult: { reviewRound: review, results: [{ ok: false, errorCode: code }] },
      ...(failureId === undefined ? {} : { requestId: failureId }),
    };
    let receive: ((value: unknown) => void) | undefined;
    let issuedId: string | undefined;
    const hostApi = await createPluginUiHostApiClientFromTransport({ identity, transport: {
      subscribe(listener) { receive = listener; return { dispose() { receive = undefined; } }; },
      send(message) {
        if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
          apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['context', 'watchContext', 'executeAction'] });
        if (message.kind === 'subscribe') receive?.({ wireVersion: 1, kind: 'result', identity,
          requestId: message.requestId, method: message.method, result: {} });
        if (message.kind !== 'request') return;
        const envelope = { wireVersion: 1, identity, requestId: message.requestId, method: message.method };
        if (message.method === 'executeAction') {
          issuedId = message.requestId;
          receive?.({ ...envelope, kind: 'error', error: { name: 'PluginError', code, details, failureCause } });
        } else {
          receive?.({ ...envelope, kind: 'result', result: { surface: context, activity: { active: true } } });
        }
      },
    } });
    const onSettled = vi.fn();
    const mount = mountSurface(<Action.Execute action="review.start" title="Start review" onSettled={onSettled} />, hostApi, context);
    try {
      await press(pressableByLabel(mount.container, 'Start review'));
      expect(issuedId).toBeTruthy();
      expect(onSettled.mock.calls[0]?.[0]).toMatchObject({
        status: 'error', code, details, failureCause, requestId: failureId ?? issuedId,
      });
    } finally { mount.unmount(); }
  });

  it('keeps a lost post-issue receipt outcome-unknown from the real SDK transport without replay', async () => {
    const context = createSurfaceContext();
    const identity = { instanceId: 'lost-receipt', mountNonce: 'lost-receipt-nonce' };
    let receive: ((value: unknown) => void) | undefined;
    let issued = 0;
    const hostApi = await createPluginUiHostApiClientFromTransport({ identity, transport: {
      subscribe(listener) { receive = listener; return { dispose() { receive = undefined; } }; },
      send(message) {
        if (message.kind === 'negotiate') receive?.({ wireVersion: 1, kind: 'negotiated', identity,
          apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, methods: ['context', 'watchContext', 'executeAction'] });
        if (message.kind === 'subscribe') receive?.({ wireVersion: 1, kind: 'result', identity,
          requestId: message.requestId, method: message.method, result: {} });
        if (message.kind !== 'request') return;
        if (message.method === 'executeAction') {
          issued++;
          receive?.({ wireVersion: 1, kind: 'disconnected', identity, reason: 'daemon_offline' });
        } else receive?.({ wireVersion: 1, kind: 'result', identity, requestId: message.requestId,
          method: message.method, result: { surface: context, activity: { active: true } } });
      },
    } });
    const onSettled = vi.fn();
    const mount = mountSurface(<Action.Execute action="review.refresh" title="Run review" onSettled={onSettled} />, hostApi, context);
    try {
      await press(pressableByLabel(mount.container, 'Run review'));
      expect(onSettled.mock.calls[0]?.[0]).toMatchObject({ status: 'outcomeUnknown', code: 'daemon_offline' });
      expect(issued).toBe(1);
    } finally { mount.unmount(); }
  });

  it('routes copy, external link, surface navigation and refresh to their own host owners', async () => {
    const writeClipboard = vi.fn(async () => undefined);
    const openExternalLink = vi.fn(async () => undefined);
    const onRefresh = vi.fn();
    const mount = mountSurface(
      <ActionPanel title="Row actions">
        <Action.Copy value="sha256:abcd" title="Copy digest" />
        <Action.OpenExternal url="https://happier.dev/docs" title="Open docs" />
        <Action.Refresh onRefresh={onRefresh} title="Refresh" />
      </ActionPanel>,
      createHostApiStub(createSurfaceContext(), {
        writeClipboard,
        openExternalLink,
      } as unknown as Partial<PluginUiHostApi>),
    );

    await press(pressableByLabel(mount.container, 'Copy digest'));
    await press(pressableByLabel(mount.container, 'Open docs'));
    await press(pressableByLabel(mount.container, 'Refresh'));

    expect(writeClipboard).toHaveBeenCalledWith('sha256:abcd');
    expect(openExternalLink).toHaveBeenCalledWith('https://happier.dev/docs');
    expect(onRefresh).toHaveBeenCalledTimes(1);

    mount.unmount();
  });

  it('opens a window destination through the public testkit host, as an author tests it', async () => {
    type OpenSurfaceInput = Parameters<NonNullable<PluginUiTestkitHostHandlers['openSurface']>>[0];
    const opened: Omit<OpenSurfaceInput, 'signal'>[] = [];
    const context = createSurfaceContext();
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'action-open-surface-author', mountNonce: 'action-open-surface-author-mount' },
      authorPlugin: { id: 'com.acme.action-open-surface', version: '1.0.0' },
      surface: defineUiSurface(() => (
        <Action.OpenSurface view={{ pluginId: 'acme.review', localId: 'detail' }} input={{ id: '7' }} presentation="window" title="Open detail" />
      )),
      surfaceContext: context,
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { openSurface: ({ signal: _signal, ...request }) => { opened.push(request); } },
    });
    try {
      await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Open detail' })); });
      expect(opened).toEqual([{ view: { pluginId: 'acme.review', localId: 'detail' }, input: { id: '7' }, presentation: 'window' }]);
    } finally { await fixture.dispose(); }
  });

  it.each([
    ['session-42', 'Linked Session: session-42'],
    ['session-withdrawn', 'Choose another Session to link.'],
  ])('shows the authored link outcome for %s through the mounted Action hook', async (sessionId, outcomeText) => {
    const host = await createPluginTestkit({ manifest: sessionLinkPlugin.manifest, module: sessionLinkPlugin });
    try {
      const page = await createPluginUiTestkit({
        identity: { instanceId: 'session-link', mountNonce: 'session-link-mount' },
        authorPlugin: { id: sessionLinkPlugin.manifest.id, version: sessionLinkPlugin.manifest.version },
        surface: defineUiSurface(() => <LinkedSessionFacts selectedSessionId={sessionId} />),
        surfaceContext: createSurfaceContext(),
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        handlers: { async executeAction({ action, input, signal }) {
          const contract = sessionLinkPlugin.actionContracts['link-session'];
          expect(action).toEqual({ pluginId: contract.pluginId, localId: contract.localId });
          return (await host.invokeAction(contract.localId, input ?? null, { surface: 'ui', signal })) ?? null;
        } },
      });
      try {
        await act(async () => { await page.press(await page.getByRole('button', { name: 'Link Session' })); });
        const outcome = sessionId === 'session-42' ? page.getByRole('group', { name: outcomeText }) : page.getByText(outcomeText);
        await expect(outcome).resolves.toBeDefined();
      } finally { await page.dispose(); }
    } finally { await host.dispose(); }
  });

  it('resolves a declared translation key for the action label and falls back to author text', () => {
    const context = createSurfaceContext({ translations: { 'acme.review.run': 'Lancer la revue' } });
    const mount = mountSurface(
      <ActionPanel titleKey="acme.review.actions" title="Review actions">
        <Action.Execute action="review.refresh" titleKey="acme.review.run" title="Run review" />
        <Action.Execute action="review.clear" titleKey="acme.review.absent" title="Clear findings" />
      </ActionPanel>,
      createHostApiStub(context),
      context,
    );

    expect(mount.container.textContent).toContain('Lancer la revue');
    expect(mount.container.textContent).toContain('Clear findings');
    expect(mount.container.textContent).not.toContain('acme.review.absent');

    mount.unmount();
  });

  it('resolves framework-owned default action labels through the host translation bundle', () => {
    const context = createSurfaceContext({
      translations: {
        'happier.plugin-ui.action.execute': 'Ausführen',
        'happier.plugin-ui.action.copy': 'Kopieren',
        'happier.plugin-ui.action.open': 'Öffnen',
        'happier.plugin-ui.action.refresh': 'Aktualisieren',
      },
    });
    const mount = mountSurface(
      <ActionPanel title="Review actions">
        <Action.Execute action="review.refresh" />
        <Action.Copy value="sha256:abcd" />
        <Action.OpenExternal url="https://happier.dev/docs" />
        <Action.OpenSurface view="review.detail" />
        <Action.Refresh onRefresh={() => undefined} />
      </ActionPanel>,
      createHostApiStub(context),
      context,
    );

    for (const label of ['Ausführen', 'Kopieren', 'Öffnen', 'Aktualisieren']) {
      expect(pressableByLabel(mount.container, label)).toBeTruthy();
    }
    expect([...mount.container.querySelectorAll<HTMLElement>('[role="button"]')]
      .filter((button) => (button.getAttribute('aria-label') ?? button.textContent ?? '').includes('Öffnen')))
      .toHaveLength(2);

    mount.unmount();
  });
});

it('keeps typed refusal metadata available to the existing host presenter', () => {
  const failureCause = { phase: 'execution_authorization', errorClass: 'Error', errorCode: null, httpStatus: null } as const;
  const error = new PluginError({ code: 'credential_scope_denied', message: 'Choose another credential',
    details: { requestId: 'issued-refusal', effectAttempted: false }, failureCause, remediation: { kind: 'retry' } });
  expect(projectPluginActionRejectionV1(error, (_key, fallback) => fallback ?? '')).toMatchObject({
    status: 'error', code: error.code, requestId: 'issued-refusal', effectAttempted: false,
    details: error.details, failureCause, remediation: { kind: 'retry' },
  });
});

it('preserves the same typed Action failure in control settlements', () => {
  const failureCause = { phase: 'execution_authorization', errorClass: 'Error', errorCode: null, httpStatus: null } as const;
  expect(projectPluginActionControlExecutionV1({ ok: false, errorCode: 'credential_scope_denied',
    error: 'Choose another credential', requestId: 'control-refusal', effectAttempted: false,
    failureCause, details: { reason: 'credential_scope_denied' } }, (_key, fallback) => fallback ?? '')).toMatchObject({
      status: 'error', code: 'credential_scope_denied', requestId: 'control-refusal', effectAttempted: false,
      failureCause, details: { reason: 'credential_scope_denied' },
    });
});
