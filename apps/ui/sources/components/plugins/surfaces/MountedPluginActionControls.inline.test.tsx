/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Action } from '@happier-dev/plugin-ui';
import {
  PluginHostApiProvider,
  PluginUiHostPresentationScope,
} from '@happier-dev/plugin-ui/advanced';
import { projectHappierUiEnvironment } from '@happier-dev/plugin-ui/environment';
import type { PluginUiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
  DATABASE_EDITS_APPLY_ACTION_ID_V1,
  DATABASE_PLUGIN_ID_V1,
} from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { DatabaseEditsApplyInputV1Schema } from '@happier-dev/plugin-sdk/database';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { flattenTestStyle, renderScreen, standardCleanup } from '@/dev/testkit';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import { createCanonicalPluginReactNativeHostApiAdapter } from '@/components/plugins/reactNative/hostApi';
import { createPluginSurfaceHostApi } from './createPluginSurfaceHostApi';
import { createPluginSurfaceActionControls } from './pluginSurfaceActionControls';
import { createMountedPluginUiPresentationHost } from './mountedPluginUiPresentationHost';
import { MountedPluginActionControls, PluginInlineActionControl } from './MountedPluginActionControls';
import { PageHeaderMenuRowsContext } from '@/components/ui/layout/pageHeaderMenuRows';
import { SelectableRow } from '@/components/ui/lists/SelectableRow';
import { recordPluginActionControlPlacement, type PluginSurfaceActionControls } from './pluginSurfaceActionControls';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

afterEach(() => {
  standardCleanup();
});

const requestSurface: PluginUiSurfaceContextV1 = {
  pluginId: 'com.acme.fixture',
  contributionId: 'surface',
  surfaceId: 'surface',
  placement: 'appSurface',
  platform: 'web',
  channel: 'internal',
  resourceScope: [],
  diagnostics: [],
};

/**
 * A same-realm author tree that presents itself in a dialog (a details pane over the page) keeps its
 * host Action control where the author declared it: inside the dialog, reachable, in its focus order.
 * The physical host button still owns the gesture; only its place changes.
 */
describe('host Action control placement in a same-realm author tree', () => {
  it.each(['exact', 'changed'] as const)('uses the Production Workbench mounted Review with a cold catalog (%s)', async (variant) => {
    const surface = { ...requestSurface, pluginId: DATABASE_PLUGIN_ID_V1 };
    const environment = { serverId: 'home', projectSourceId: 'sales', environmentId: 'production' };
    const change = (value: string) => ({ kind: 'insert', values: [{ column: 'status', value: { kind: 'value', cell: { type: 'text', value } } }] });
    const reviewed = DatabaseEditsApplyInputV1Schema.parse({
      operation: 'edits.apply',
      target: { kind: 'deployment_service', environment, deploymentId: 'deployed-sales', targetLinkId: 'postgres', serviceId: 'postgres', database: 'sales' },
      relation: { schema: 'public', name: 'orders' },
      changes: [change('paid')],
    });
    const prepared = variant === 'exact' ? reviewed : DatabaseEditsApplyInputV1Schema.parse({ ...reviewed, changes: [change('canceled')] });
    const action = parseQualifiedPluginActionId(DATABASE_EDITS_APPLY_ACTION_ID_V1)!;
    const outcome = { ok: true as const, result: { applied: true } };
    // The host transport is the boundary here. The physical button, preparation exchange,
    // Workbench carrier and exact-input admission all run through their real owners.
    const requestOrdinaryExecution = vi.fn(async () => ({ ok: false as const, error: 'action_interactive_review_required', errorCode: 'action_interactive_review_required' }));
    const requestReviewedExecution = vi.fn(async () => outcome);
    const lifetime = new AbortController();
    const controls = createPluginSurfaceActionControls({
      pluginId: surface.pluginId, surfaceId: surface.surfaceId,
      hostAction: { execute: Object.assign(requestOrdinaryExecution, { confirmed: requestReviewedExecution }), context: { serverId: environment.serverId } },
      environmentDatabaseTarget: { kind: 'deploymentEnvironment', ...environment, controllerMachineId: 'production-controller' },
      resolveContributedAction: () => null,
      signal: lifetime.signal, isPageFromOwnComputer: () => true, isCurrent: () => true, captureCurrentBinding: () => () => true,
    });
    const host = createPluginSurfaceHostApi({ surfaceContext: surface, handlers: { actionControl: controls.handleRequest } });
    const context = createPluginSurfaceContextFixture({ mount: { kind: 'destination', destination: { pluginId: surface.pluginId,
      localId: surface.contributionId }, container: 'rightPane' } });
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface: context, requestSurface: surface,
      handleRequest: host.handleRequest, installedMethods: [...host.admissionMethods], isCurrent: () => true });
    const onSettled = vi.fn();
    const screen = await renderScreen(
      <PluginHostApiProvider hostApi={adapter.api}>
        <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context)}
          presentationHost={createMountedPluginUiPresentationHost(undefined, { actionControls: controls })}>
          <Action.Control action={action} title="Apply to Production" reviewedInput={reviewed}
            controller={{ prepare: () => ({ input: prepared }), onSettled }} />
        </PluginUiHostPresentationScope>
      </PluginHostApiProvider>,
    );
    try {
      await vi.waitFor(() => expect(controls.getSnapshot()).toHaveLength(1));
      await screen.pressByTestIdAsync(`plugin-surface-action-control:${controls.getSnapshot()[0]!.id}`);
      await vi.waitFor(() => expect(onSettled).toHaveBeenCalledOnce());
      if (variant === 'exact') {
        expect(onSettled).toHaveBeenCalledWith(outcome);
        expect(requestReviewedExecution).toHaveBeenCalledExactlyOnceWith(ACTION_INVOKE_ACTION_ID_V1, { action, input: reviewed },
          expect.objectContaining({ externalActionTarget: { kind: 'machine', machineId: 'production-controller' } }));
      } else {
        expect(onSettled).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: 'approval_stale', effectAttempted: false }));
        expect(requestReviewedExecution).not.toHaveBeenCalled();
      }
      expect(requestOrdinaryExecution).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
      lifetime.abort();
      adapter.dispose?.();
      host.dispose?.();
      controls.dispose();
    }
  });

  it.each([
    ['its result', { ok: true as const, result: { closed: true } }],
    ['its refusal', { ok: false as const, errorCode: 'permission_denied', error: 'Not allowed' }],
  ] as const)('sends the press and returns %s when preparing it takes the pressed button off the page', async (_name, outcome) => {
    const execute = vi.fn(async () => outcome);
    const lifetime = new AbortController();
    const controls = createPluginSurfaceActionControls({
      pluginId: requestSurface.pluginId, surfaceId: requestSurface.surfaceId,
      hostAction: { execute, context: {} }, signal: lifetime.signal,
      isPageFromOwnComputer: () => true, isCurrent: () => true, captureCurrentBinding: () => () => true,
    });
    const host = createPluginSurfaceHostApi({ surfaceContext: requestSurface, handlers: { actionControl: controls.handleRequest } });
    const context = createPluginSurfaceContextFixture();
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface: context, requestSurface,
      handleRequest: host.handleRequest, installedMethods: [...host.admissionMethods], isCurrent: () => true });
    const onSettled = vi.fn();
    const action = 'projects.compute.exec';
    // The page shows the new status at once, so the button that set it is no longer drawn.
    let showNewValue = () => {};
    const prepare = () => { queueMicrotask(showNewValue); return { input: { status: 'closed' } }; };
    function Page() {
      const [closed, setClosed] = React.useState(false);
      showNewValue = () => { act(() => setClosed(true)); };
      if (closed) return <View testID="closed" />;
      return <Action.Control action={action} title="Close" controller={{ prepare, onSettled }} />;
    }
    const screen = await renderScreen(
      <PluginHostApiProvider hostApi={adapter.api}>
        <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context)}
          presentationHost={createMountedPluginUiPresentationHost(undefined, { actionControls: controls })}>
          <Page />
        </PluginUiHostPresentationScope>
      </PluginHostApiProvider>,
    );
    try {
      await vi.waitFor(() => expect(controls.getSnapshot()).toHaveLength(1));
      // Outside `act`, so that the redraw commits while the press is still on its way, as in the browser.
      screen.findByTestId(`plugin-surface-action-control:${controls.getSnapshot()[0]!.id}`)!.props.onPress();
      await vi.waitFor(() => expect(onSettled).toHaveBeenCalledOnce());
      expect(screen.findByTestId('closed')).not.toBeNull();
      expect(execute).toHaveBeenCalledExactlyOnceWith(action, { status: 'closed' }, expect.objectContaining({ authority: 'present_user' }));
      expect(onSettled).toHaveBeenCalledWith(outcome);
    } finally {
      await screen.unmount(); lifetime.abort(); adapter.dispose?.(); host.dispose?.(); controls.dispose();
    }
  });

  it('stands as a row of the folded page menu, and the row still asks the control to prepare', async () => {
    const control = {};
    recordPluginActionControlPlacement(control, 'delete');
    const presentation = { title: 'Delete query', variant: 'plain' as const };
    const snapshot = [{ id: 'delete', presentation, busy: false }];
    const press = vi.fn(async () => {});
    const controls = { getSnapshot: () => snapshot, getSlotSnapshot: () => [], placeInline: () => () => {}, subscribe: () => () => {},
      press, commit: async () => undefined, invalidatePreparations() {}, handleRequest: () => undefined, dispose() {} } as unknown as PluginSurfaceActionControls;
    const screen = await renderScreen(<PageHeaderMenuRowsContext.Provider value>
      <PluginInlineActionControl controls={controls} control={control} presentation={presentation} />
    </PageHeaderMenuRowsContext.Provider>);
    expect(screen.root.findByType(SelectableRow).props).toMatchObject({ presentation: 'menu', variant: 'slim', title: 'Delete query' });
    await screen.pressByTestIdAsync('plugin-surface-action-control:delete');
    expect(press).toHaveBeenCalledExactlyOnceWith('delete', undefined);
    await screen.unmount();
  });

  it('renders the host control inside the presentation that hosts its declaration, and its press prepares', async () => {
    // The Action executor's Project transport is the boundary; the control registry, Host API
    // handler and the native carrier stay real.
    const projectAction = vi.fn(async () => ({
      ok: true as const,
      result: {},
    }));
    const executor = createActionExecutor(
      createActionExecutorBoundaryFixture({ projectAction }),
    );
    const lifetime = new AbortController();
    const controls = createPluginSurfaceActionControls({
      pluginId: requestSurface.pluginId,
      surfaceId: requestSurface.surfaceId,
      hostAction: { execute: executor.execute, context: {} },
      signal: lifetime.signal,
      isPageFromOwnComputer: () => true, isCurrent: () => true,
      captureCurrentBinding: () => () => true,
    });
    const mount = createPluginSurfaceHostApi({
      surfaceContext: requestSurface,
      isCurrent: () => true,
      handlers: { actionControl: controls.handleRequest },
    });
    const context = createPluginSurfaceContextFixture();
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({
      surface: context,
      requestSurface,
      handleRequest: mount.handleRequest,
      installedMethods: [...mount.admissionMethods],
      getAdmissionMethods: () => [...mount.admissionMethods],
      isCurrent: () => true,
    });
    const prepare = vi.fn(() => null);
    const controller = { prepare, onSettled: () => {} };
    // `surfaceActivity` is the host's private provider prop, as the physical host passes it.
    const hostProps = { hostApi: adapter.api, surfaceActivity: { active: true } };
    const screen = await renderScreen(
      <PluginHostApiProvider
        {...hostProps}
      >
        <PluginUiHostPresentationScope
          environment={projectHappierUiEnvironment(context)}
          presentationHost={createMountedPluginUiPresentationHost(undefined, {
            actionControls: controls,
          })}
        >
          <View testID="details-dialog" role="dialog" aria-modal>
            <Action.Control
              action="projects.compute.exec"
              controller={controller}
              title="Create task"
              size="small"
            />
          </View>
        </PluginUiHostPresentationScope>
        {/* The mount's slot for carriers whose author tree the host cannot reach. */}
        <View testID="page-band">
          <MountedPluginActionControls controls={controls} />
        </View>
      </PluginHostApiProvider>,
    );
    try {
      await expect.poll(() => controls.getSnapshot().length).toBe(1);
      const id = controls.getSnapshot()[0]!.id;
      const testID = `plugin-surface-action-control:${id}`;
      await expect
        .poll(
          () =>
            screen.root.findAll(
              (node) =>
                node.props.testID === testID && typeof node.type === 'string',
            ).length,
        )
        .toBe(1);
      const dialog = screen.findByTestId('details-dialog')!;
      const band = screen.findByTestId('page-band')!;
      expect(
        dialog.findAll((node) => node.props.testID === testID).length,
      ).toBeGreaterThan(0);
      expect(band.findAll((node) => node.props.testID === testID)).toHaveLength(
        0,
      );
      // Beside an author's small Buttons it stands at their height.
      const pill = dialog.findAll((node) => String(node.type) === 'Animated.View')[0]!;
      expect(flattenTestStyle(pill.props.style).minHeight).toBe(HAPPIER_PAGE_METRICS.smallControlHeightPx);
      await screen.pressByTestIdAsync(testID);
      await expect.poll(() => prepare.mock.calls.length).toBe(1);
      expect(projectAction).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
      lifetime.abort();
      adapter.dispose?.();
      mount.dispose?.();
    }
  });
});
