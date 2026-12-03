import '@/unistyles';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { PluginUiProvider } from '@happier-dev/plugin-ui/advanced';
import { RelationList } from '@happier-dev/plugin-ui/components';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { PUBLIC_TOOLCHAIN_COMPATIBILITY_V1 } from '@happier-dev/plugin-sdk/browser';
import type {
  PluginUiHostApi,
  SurfaceContext,
} from '@happier-dev/plugin-sdk/ui';
import { TriageDetailSurfaceInputV1Schema } from '@happier-dev/triage-protocol/v1';

import { PluginUiPresentationHostProviderInternal } from '../../../../../../packages/plugin-ui/src/presentationHost/context';
import { createSurfaceContextFixture } from '../../../../../../packages/plugin-sdk/src/ui/surfaceContext.fixture';
import { createTriageSourceV1Fixture } from '../../../../../../packages/triage-protocol/src/testing/v1/fixtures';
import { InternalTaskDetail } from '../../../../../../packages/plugins/triage/src/internalTasks/detail';
import {
  INTERNAL_TASK_DRAFT_V1,
  INTERNAL_TASK_SOURCE_V1,
  internalTaskLocalRefV1,
} from '../../../../../../packages/plugins/triage/src/internalTasks/source';
import { TriageTaskStory } from '../../../../../../packages/plugins/triage/src/ui/detail/taskStory';
import { createPluginUiPrivatePresentationHost } from '@/components/plugins/surfaces/pluginUiPrivatePresentationHost';
import { ModalProvider } from '@/modal/ModalProvider';
import { WorkspaceBrowserPresentation } from './WorkspaceBrowserPresentation';

/**
 * A Happier task's detail story opened cold (delta check 37): the source's task read lands late, as on a cold deep
 * link, and the browser test samples every frame from first paint to settled. Notes is the real source body
 * (`InternalTaskDetail`) and Blocked by the real chapter, through the app's real presentation host.
 */
const READ_LANDS_AFTER_MS = 1_200;

/** The plugin host API at its boundary: the context, the task read (late), and a refusal for anything else. */
function browserHostApi(context: SurfaceContext): PluginUiHostApi {
  const known: Partial<PluginUiHostApi> = {
    version: () => ({
      apiVersion: PUBLIC_TOOLCHAIN_COMPATIBILITY_V1.ui.hostApiVersion,
      wireVersion: 1,
      methods: [],
    }),
    context: async () => context,
    watchContext: async () => ({ dispose() {} }),
    publishCurrentUiContext: () => undefined,
    diagnostic: () => undefined,
    executeAction: (async () => {
      await new Promise((resolve) => setTimeout(resolve, READ_LANDS_AFTER_MS));
      return {
        status: 'applied',
        scope: { serverId: 'home-a', accountId: 'account-a' },
        todo: {
          id: 'task-a',
          title: 'Approval sheet loses the wrapped command',
          state: 'unstarted',
          done: false,
          createdAt: 1,
          updatedAt: 1,
        },
      };
    }) as unknown as PluginUiHostApi['executeAction'],
  };
  // A Proxy answers the remaining methods of a boundary this page does not exercise; the cast is that boundary's.
  return new Proxy(known, {
    get: (target, key) =>
      Reflect.get(target, key) ??
      (async () => {
        throw new Error(`Not offered here: ${String(key)}`);
      }),
  }) as PluginUiHostApi;
}

function launchInput() {
  const basis = createTriageSourceV1Fixture().detailInput;
  return TriageDetailSurfaceInputV1Schema.parse({
    ...basis,
    instance: {
      ...basis.instance,
      binding: INTERNAL_TASK_DRAFT_V1.binding,
      localInstanceKey: INTERNAL_TASK_DRAFT_V1.localInstanceKey,
      configuration: INTERNAL_TASK_DRAFT_V1.configuration,
      instance: { ...basis.instance.instance, source: INTERNAL_TASK_SOURCE_V1 },
    },
    observation: {
      ...basis.observation,
      entryRef: {
        source: INTERNAL_TASK_SOURCE_V1,
        ...internalTaskLocalRefV1('task-a'),
      },
    },
  });
}

const PAGE_STYLE = Object.freeze({
  margin: HAPPIER_PAGE_METRICS.pageTextInsetPx,
  width: 683,
});

function ColdTaskDetail() {
  const context = React.useMemo(() => createSurfaceContextFixture(), []);
  const hostApi = React.useMemo(() => browserHostApi(context), [context]);
  const host = React.useMemo(
    () => createPluginUiPrivatePresentationHost(undefined),
    [],
  );
  const input = React.useMemo(launchInput, []);
  // The surface component takes its render context as props; only the launch input matters to its body.
  const notes = (
    <InternalTaskDetail
      {...({ launchInput: input } as unknown as Parameters<
        typeof InternalTaskDetail
      >[0])}
    />
  );
  const list = React.useCallback(
    () => (
      <RelationList
        accessibilityLabel="Blocked by"
        testID="rel"
        entries={[]}
        add={{
          label: 'Add a blocker',
          choices: [{ id: 'b', label: 'Fix totals' }],
          onAdd: () => undefined,
        }}
      />
    ),
    [],
  );
  return (
    <PluginUiProvider hostApi={hostApi} context={context}>
      <PluginUiPresentationHostProviderInternal host={host}>
        <View style={PAGE_STYLE}>
          <TriageTaskStory
            notes={notes}
            renderAgentStep={() => null}
            task={{
              lead: null,
              controls: null,
              edit: { open: () => undefined, disabled: false },
              form: null,
              relations: {
                blockedBy: { title: 'Blocked by', summary: 'None yet', list },
                subTasks: null,
              },
            }}
          />
        </View>
      </PluginUiPresentationHostProviderInternal>
    </PluginUiProvider>
  );
}

Object.assign(globalThis, {
  triageColdDetailBrowser: {
    mount() {
      createRoot(document.getElementById('root')!).render(
        <WorkspaceBrowserPresentation>
          <SafeAreaProvider
            initialMetrics={{
              frame: { x: 0, y: 0, width: innerWidth, height: innerHeight },
              insets: { top: 0, right: 0, bottom: 0, left: 0 },
            }}
          >
            <ModalProvider>
              <ColdTaskDetail />
            </ModalProvider>
          </SafeAreaProvider>
        </WorkspaceBrowserPresentation>,
      );
    },
  },
});
