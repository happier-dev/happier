import '@/unistyles';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { PluginUiProvider } from '@happier-dev/plugin-ui/advanced';
import { Button, PropertyList, RelationList, Row, TargetedSurface } from '@happier-dev/plugin-ui/components';
import type { ContributionSurfaceHandle } from '@happier-dev/plugin-sdk/contributions';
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
import { TriageTaskStory, TriageTaskTopScope } from '../../../../../../packages/plugins/triage/src/ui/detail/taskStory';
import { createMountedPluginUiPresentationHost } from '@/components/plugins/surfaces/mountedPluginUiPresentationHost';
import { ModalProvider } from '@/modal/ModalProvider';
import { WorkspaceBrowserPresentation } from './WorkspaceBrowserPresentation';

/**
 * A Happier task's detail opened cold (delta checks 37–39): the source's task read lands late, as on a cold deep link,
 * and the browser test samples every frame from first paint to settled. Above the story stands the task's real pill
 * row with the action verbs as its trailing (the header); Notes is a real `TargetedSurface` in its line placement whose
 * child, like the app host's targeted child on a cold mount, draws nothing on its first commit and the real source body
 * (`InternalTaskDetail`) a moment later; Blocked by is the real chapter.
 */
const READ_LANDS_AFTER_MS = 1_200;
/** About when the live child host drew its first content after its empty first commit (delta check 39: ~60 ms). */
const CHILD_DRAWS_AFTER_MS = 60;

/** The source's detail contribution the Notes chapter mounts (its identity only; the child below stands in for it). */
const NOTES_SURFACE = {
  point: { pointId: 'triage-details', protocol: { id: 'triage-source', version: 1 } },
  contributor: {
    pluginId: 'happier.triage', contributionId: 'internal-task-detail', occurrenceId: 'triage-occurrence',
    sourceCustody: { kind: 'development', registeredRootId: 'triage-root' },
  },
  role: 'detail',
  presentation: 'content',
} as const satisfies ContributionSurfaceHandle<Readonly<Record<string, never>>, 'triage-details'>;

/** The targeted child on a cold mount: its first commit draws nothing, then the source's body arrives. */
function ColdTargetedChild(props: Readonly<{ children: React.ReactNode }>) {
  const [drawn, setDrawn] = React.useState(false);
  React.useEffect(() => {
    const timer = setTimeout(() => setDrawn(true), CHILD_DRAWS_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return drawn ? <>{props.children}</> : null;
}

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

const NO_CHOICES = Object.freeze([]);
const HEADER_PILLS = Object.freeze([
  { id: 'assignee', label: 'Assignees', value: null, clearLabel: 'Nobody', icon: 'assigned' as const,
    editor: { kind: 'choices' as const, value: NO_CHOICES, searchable: true, choices: NO_CHOICES, onCommit: () => undefined } },
  { id: 'labels', label: 'Labels', value: null, icon: 'tag' as const,
    editor: { kind: 'list' as const, value: NO_CHOICES, chips: true, onCommit: () => undefined } },
  { id: 'dueDate', label: 'Due date', value: null,
    editor: { kind: 'list' as const, value: NO_CHOICES, onCommit: () => undefined } },
  { id: 'parent', label: 'Parent', value: null, behindMore: true,
    editor: { kind: 'choice' as const, value: null, searchable: true, choices: NO_CHOICES, onCommit: () => undefined } },
]);

const PAGE_STYLE = Object.freeze({
  margin: HAPPIER_PAGE_METRICS.pageTextInsetPx,
  width: 683,
});

function ColdTaskDetail() {
  const context = React.useMemo(() => createSurfaceContextFixture(), []);
  const hostApi = React.useMemo(() => browserHostApi(context), [context]);
  const input = React.useMemo(launchInput, []);
  // The surface component takes its render context as props; only the launch input matters to its body.
  const body = (
    <InternalTaskDetail
      {...({ launchInput: input } as unknown as Parameters<
        typeof InternalTaskDetail
      >[0])}
    />
  );
  const host = React.useMemo(
    () => createMountedPluginUiPresentationHost(undefined, {
      renderTargetedSurface: () => <ColdTargetedChild>{body}</ColdTargetedChild>,
    }),
    // The body is this page's one constant element.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const notes = (
    <TargetedSurface surface={NOTES_SURFACE} input={{}} size="line"
      fallback={<RelationList accessibilityLabel="unavailable" entries={[]} emptyLabel="This source's detail view is unavailable" />} />
  );
  // The task's header row: its state and properties, with the action verbs ending the first line.
  const header = (
    <PropertyList
      presentation="pills"
      accessibilityLabel="Task properties"
      leading={<Button title="To do" variant="secondary" size="small" onPress={() => undefined} />}
      items={HEADER_PILLS}
      trailing={(
        <Row gap="small" align="center">
          <Button title="Ask" variant="secondary" size="small" onPress={() => undefined} />
          <Button title="Start with Claude" size="small" onPress={() => undefined} />
          <Button title="Start options" variant="secondary" size="small" onPress={() => undefined} />
        </Row>
      )}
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
  const task = {
    lead: null,
    controls: null,
    edit: { open: () => undefined, disabled: false, label: 'Edit' },
    form: null,
    relations: {
      blockedBy: { title: 'Blocked by', summary: 'None yet', list },
      subTasks: null,
    },
  };
  return (
    <PluginUiProvider hostApi={hostApi} context={context}>
      <PluginUiPresentationHostProviderInternal host={host}>
        <View style={PAGE_STYLE}>
          {header}
          <TriageTaskTopScope task={task} review={null} own={false} unstarted={false} readyForReview={false}
            agentName={undefined} agentMark={null} acceptedBy={undefined} mergeFailure={null} narrow={false}>
            {top => <TriageTaskStory notes={notes} renderAgentStep={() => null} task={task} top={top} />}
          </TriageTaskTopScope>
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
