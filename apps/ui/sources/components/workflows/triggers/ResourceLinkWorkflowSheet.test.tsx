import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ResourceAutomationLinkResult } from './useResourceAutomationsSection';
import type { TriggerWhenValue } from './sessionTriggerForm';
import type { ResourceWorkflowTriggerStartOption } from './workflowTriggerStarts';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);
vi.mock('@/utils/web/radixCjs', async () =>
  (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock(),
);
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
    importOriginal,
    { maxHeight: 640, maxWidth: 600, placement: 'bottom' },
  ),
);

const { ResourceLinkWorkflowSheet } =
  await import('./ResourceLinkWorkflowSheet');
const { ActionTriggerPolicyRows } = await import('./WorkflowTriggerBlock');
const { TriggerPluginEventRows } = await import('./TriggerPluginEventRows');
const { SelectionList } = await import('@/components/ui/selectionList');

/** The sheet opens on the workflow list (pick first, then configure); choosing one opens the form. */
async function pickWorkflow(screen: Awaited<ReturnType<typeof renderScreen>>, ref: string) {
  await act(async () => screen.findAllByType(SelectionList)[0]!.props.onSelect(ref));
}
const { ValueFieldSelect } =
  await import('@/components/ui/forms/ValueFieldSelect');
const { SegmentedTabBar } =
  await import('@/components/ui/navigation/SegmentedTabBar');

afterEach(() => standardCleanup());

const subject = {
  kind: 'environment' as const,
  serverId: 'home',
  environmentId: 'production',
};
const before = {
  kind: 'action' as const,
  phase: 'before' as const,
  actionIds: ['machines.command.run'],
  subject,
};
const option = {
  id: 'action.before:machines.command.run',
  label: 'Run a command',
  relation: 'before' as const,
  subject,
  setupRequired: false as const,
  when: before,
  trigger: { ...before, enabled: true },
};

function linkFor(missingAudience: readonly PrincipalRefV1[]) {
  return {
    whenOptions: [option],
    whenStatus: 'ready' as const,
    audienceNames: new Map<string, string>(),
    draft: null,
    setDraft: vi.fn(),
    missingAudience,
    loading: false,
    issue: undefined,
    retryWhen: vi.fn(),
    retryReview: vi.fn(),
    submit: vi.fn(async (decision: 'accept' | 'decline') =>
      decision === 'decline'
        ? {
            ok: false as const,
            phase: 'declined' as const,
            shared: [] as const,
          }
        : {
            ok: false as const,
            phase: 'link' as const,
            shared: [],
            error: new Error('offline'),
          },
    ),
  } satisfies React.ComponentProps<typeof ResourceLinkWorkflowSheet>['link'];
}

// 05 S5 Link + D8: Workflow, When from the resource's starts, the before wait policy, and the same-step share question.
describe('Link a workflow to a resource', () => {
  it.each([undefined, 'wait'] as const)('keeps approval when reselecting Wait (%s)', async mode => {
    const initial: Extract<TriggerWhenValue, { kind: 'action' }> = {
      ...before, ...(mode === undefined ? {} : { mode }), onFailure: 'ask',
    };
    let latest = initial;
    function Fixture() {
      const [when, setWhen] = React.useState(initial);
      return <ActionTriggerPolicyRows testID="wait-policy" when={when} onChange={(next) => {
        latest = next;
        setWhen(next);
      }} />;
    }
    const screen = await renderScreen(<Fixture />);
    await screen.pressByTestIdAsync('wait-policy-mode:wait');
    expect(latest).toEqual(initial);
    await screen.pressByTestIdAsync('wait-policy-mode:notify');
    expect(latest).toEqual({ ...before, mode: 'notify' });
    expect(screen.findByTestId('wait-policy-on-failure:ask')).toBeNull();
    await screen.unmount();
  });

  it('recovers the When choices through the visible unavailable-state Retry', async () => {
    function Fixture() {
      const [recovered, setRecovered] = React.useState(false);
      return <ResourceLinkWorkflowSheet anchorRef={React.createRef<never>()}
        resourceName="Production" link={{ ...linkFor([]),
          whenStatus: recovered ? 'ready' : 'unavailable', whenOptions: recovered ? [option] : [],
          retryWhen: () => setRecovered(true),
        }} serverId={null} machineId={null} accountLifetime={null}
        onRequestClose={() => undefined} onLinked={() => undefined} />;
    }
    const screen = await renderScreen(<Fixture />);
    try {
      await pickWorkflow(screen, 'builtin:review-and-converge');
      const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
      const unavailable = screen.findAllByType(SurfaceStateCard).find(card => card.props.testID === 'resource-link-starts-unavailable');
      expect(unavailable).toBeDefined();
      await act(async () => unavailable!.props.action.onPress());
      expect(screen.findByTestId('resource-link-starts-unavailable')).toBeNull();
      const when = screen.findAllByType(ValueFieldSelect).find(field => field.props.testID === 'resource-link-when');
      expect(when!.props.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: option.id })]));
    } finally { await screen.unmount(); }
  });

  it('retains the configured Event and its subject when choosing another Workflow', async () => {
    const eventRef = { pluginId: 'acme.deploy', localId: 'released' };
    const eventOption = {
      id: 'event:acme.deploy/released', label: 'Released', relation: 'event', subject,
      setupRequired: true, when: { kind: 'pluginEvent', value: null, eventRef }, trigger: null,
      eventSeed: { eventRef, monitoringMachineId: 'runner', setupInput: {} },
    } satisfies ResourceWorkflowTriggerStartOption;
    const configured: Extract<TriggerWhenValue, { kind: 'pluginEvent' }> = {
      kind: 'pluginEvent', value: {
        kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: 'production', sourceContractVersion: 1,
        sourceConfig: { environment: 'production' }, displayLabel: 'Production release', filter: null,
        maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull',
          watcherMaterializationRef: { machineId: 'runner', pluginId: 'acme.deploy', materializationId: 'deploy' } },
      },
    };
    const link = { ...linkFor([]), whenOptions: [eventOption] };
    const screen = await renderScreen(<ResourceLinkWorkflowSheet anchorRef={React.createRef<never>()}
      resourceName="Production" link={link} serverId={null} machineId={null} accountLifetime={null}
      onRequestClose={() => undefined} onLinked={() => undefined} />);
    try {
      await pickWorkflow(screen, 'builtin:review-and-converge');
      const [workflowSelect, whenSelect] = screen.findAllByType(ValueFieldSelect);
      await act(async () => whenSelect!.props.onSelect(eventOption.id));
      expect(screen.findByTestId('resource-link-event-configure-event')).not.toBeNull();
      expect(screen.findByTestId('resource-link-blocked')).not.toBeNull();
      expect(screen.getTextContent()).toContain('workflows.triggers.link.finishEventSetup');
      // The real Event editor's accepted configuration is the presentation owner's input.
      await act(async () => screen.findAllByType(TriggerPluginEventRows)[0]!.props.onChange(configured));
      expect(screen.findAllByType(TriggerPluginEventRows)[0]!.props.when).toMatchObject(configured);
      expect(screen.findByTestId('resource-link-event-configure-event')?.props.accessibilityLabel)
        .toMatch(/Production$/);
      expect(link.setDraft).toHaveBeenLastCalledWith({ workflow: 'builtin:review-and-converge', trigger: configured.value }, eventOption);
      await act(async () => workflowSelect!.props.onSelect('builtin:plan-with-a-panel'));
      expect(link.setDraft).toHaveBeenLastCalledWith({ workflow: 'builtin:plan-with-a-panel', trigger: configured.value }, eventOption);
    } finally { await screen.unmount(); }
  });

  it('uses the generic title and configured source for an unnamed plugin subject', async () => {
    const subject = { kind: 'plugin', serverId: 'home', pluginId: 'acme.deploy',
      subjectKindId: 'release', identity: { releaseId: 'production' } } as const;
    const eventRef = { pluginId: subject.pluginId, localId: 'released' };
    const eventOption = {
      id: 'event:acme.deploy/released', label: 'Released', relation: 'event', subject,
      setupRequired: true, when: { kind: 'pluginEvent', value: null, eventRef }, trigger: null,
      eventSeed: { eventRef, monitoringMachineId: 'runner', setupInput: {} },
    } satisfies ResourceWorkflowTriggerStartOption;
    const screen = await renderScreen(<ResourceLinkWorkflowSheet anchorRef={React.createRef<never>()}
      resourceName="" link={{ ...linkFor([]), whenOptions: [eventOption] }} serverId={null} machineId={null}
      accountLifetime={null} onRequestClose={() => undefined} onLinked={() => undefined} />);
    try {
      expect(screen.findAllByType(SelectionList)[0]!.props.listAccessibilityLabel).toBe('workflows.triggers.section.link');
      await pickWorkflow(screen, 'builtin:review-and-converge');
      const [, whenSelect] = screen.findAllByType(ValueFieldSelect);
      await act(async () => whenSelect!.props.onSelect(eventOption.id));
      const eventRows = screen.findAllByType(TriggerPluginEventRows)[0]!;
      expect(eventRows.props.initialEventSeed.sourceLabel).toBeUndefined();
      await act(async () => eventRows.props.onChange({ kind: 'pluginEvent', value: {
        kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId: 'production', sourceContractVersion: 1,
        sourceConfig: { releaseId: 'production' }, displayLabel: '', filter: null, maximumObservationAgeMs: null,
        observationTransport: { kind: 'checkpointedPull',
          watcherMaterializationRef: { machineId: 'runner', pluginId: subject.pluginId, materializationId: 'deploy' } },
      } } satisfies TriggerWhenValue));
      expect(screen.findByTestId('resource-link-event-configure-event')?.props.accessibilityLabel)
        .toContain('automations.form.trigger.sourceConfigured');
    } finally { await screen.unmount(); }
  });

  it('sets up an Event as the sheet\'s own step, so only one footer shows at a time', async () => {
    const eventRef = { pluginId: 'acme.deploy', localId: 'released' };
    const eventOption = {
      id: 'event:acme.deploy/released', label: 'Released', relation: 'event', subject,
      setupRequired: true, when: { kind: 'pluginEvent', value: null, eventRef }, trigger: null,
      eventSeed: { eventRef, monitoringMachineId: 'runner', setupInput: {} },
    } satisfies ResourceWorkflowTriggerStartOption;
    const screen = await renderScreen(<ResourceLinkWorkflowSheet anchorRef={React.createRef<never>()}
      resourceName="Production" link={{ ...linkFor([]), whenOptions: [eventOption] }} serverId={null} machineId={null}
      accountLifetime={null} onRequestClose={() => undefined} onLinked={() => undefined} />);
    try {
      await pickWorkflow(screen, 'builtin:review-and-converge');
      const [, whenSelect] = screen.findAllByType(ValueFieldSelect);
      await act(async () => whenSelect!.props.onSelect(eventOption.id));
      await screen.pressByTestIdAsync('resource-link-event-configure-event');
      // The Link footer leaves with the sheet; the Event step brings its own.
      expect(screen.findByTestId('resource-link-submit')).toBeNull();
      expect(screen.findByTestId('resource-link-sheet')).toBeNull();
      expect(screen.findAllByType(TriggerPluginEventRows)[0]!.props.editing).toBe(true);
      await act(async () => screen.findAllByType(TriggerPluginEventRows)[0]!.props.onEditingChange(false));
      expect(screen.findByTestId('resource-link-submit')).not.toBeNull();
    } finally { await screen.unmount(); }
  });

  it('opens on the workflow list grouped as yours, shared with you, then built-in, and configures after the pick', async () => {
    const screen = await renderScreen(<ResourceLinkWorkflowSheet anchorRef={React.createRef<never>()}
      resourceName="Production" link={linkFor([]) as never} serverId={null} machineId={null} accountLifetime={null}
      onRequestClose={() => undefined} onLinked={() => undefined} />);
    try {
      // D6: no Workflow menu hangs over the sheet; the sheet is the list until a workflow is chosen.
      expect(screen.findAllByType(ValueFieldSelect)).toHaveLength(0);
      const step = screen.findAllByType(SelectionList)[0]!.props.rootStep;
      const builtinGroup = step.sections.find((section: { id: string }) => section.id === 'builtin');
      expect(builtinGroup?.title).toBe('workflows.triggers.link.builtIn');
      expect(builtinGroup?.options.some((row: { id: string }) => row.id === 'builtin:review-and-converge')).toBe(true);
      await pickWorkflow(screen, 'builtin:review-and-converge');
      expect(screen.findAllByType(SelectionList)).toHaveLength(0);
      const [workflowSelect] = screen.findAllByType(ValueFieldSelect);
      expect(workflowSelect!.props.selectedId).toBe('builtin:review-and-converge');
      const builtin = workflowSelect!.props.items.find((item: { id: string }) => item.id === 'builtin:review-and-converge');
      expect(builtin?.category).toBe('workflows.triggers.link.builtIn');
    } finally { await screen.unmount(); }
  });

  it('finds a start by name, because the menu holds every Action twice', async () => {
    const screen = await renderScreen(<ResourceLinkWorkflowSheet anchorRef={React.createRef<never>()}
      resourceName="Production" link={linkFor([]) as never} serverId={null} machineId={null} accountLifetime={null}
      onRequestClose={() => undefined} onLinked={() => undefined} />);
    try {
      await pickWorkflow(screen, 'builtin:review-and-converge');
      const when = screen.findAllByType(ValueFieldSelect).find(field => field.props.testID === 'resource-link-when');
      expect(when!.props.searchPlaceholder).toBe('workflows.triggers.card.searchTriggers');
    } finally { await screen.unmount(); }
  });

  it('drafts a before link that waits by default, offers If it fails, and asks to share on a shared resource', async () => {
    const link = linkFor([
      { kind: 'team', teamId: 'team-studio' } as PrincipalRefV1,
    ]);
    link.audienceNames.set('team:team-studio', 'Studio');
    const anchor = React.createRef<never>();
    const screen = await renderScreen(
      <ResourceLinkWorkflowSheet
        anchorRef={anchor}
        resourceName="Production"
        link={link}
        serverId={null}
        machineId={null}
        accountLifetime={null}
        onRequestClose={() => undefined}
        onLinked={() => undefined}
      />,
    );
    await pickWorkflow(screen, 'builtin:review-and-converge');
    const [, whenSelect] = screen.findAllByType(ValueFieldSelect);
    await act(async () => {
      whenSelect!.props.onSelect(option.id);
    });
    expect(link.setDraft).toHaveBeenLastCalledWith({
      workflow: 'builtin:review-and-converge',
      trigger: { ...before, mode: 'wait', enabled: true },
    });
    // Wait shows If it fails; choosing Let a person approve drafts the override policy.
    const policy = screen.findAllByType(SegmentedTabBar);
    expect(policy).toHaveLength(2);
    await act(async () => {
      policy[1]!.props.onSelectTab('ask');
    });
    expect(link.setDraft).toHaveBeenLastCalledWith({
      workflow: 'builtin:review-and-converge',
      trigger: { ...before, mode: 'wait', onFailure: 'ask', enabled: true },
    });
    expect(screen.findByTestId('resource-link-share')).not.toBeNull();
    expect(screen.getTextContent()).toContain(
      'workflows.triggers.link.shareAndLink',
    );
    await act(async () => {
      screen.findByTestId('resource-link-cancel')!.props.onPress();
    });
    expect(link.submit).toHaveBeenLastCalledWith('decline');
    await screen.unmount();
  });

  it('withholds sharing when its exact recipient has no name', async () => {
    const link = { ...linkFor([{ kind: 'account', accountId: 'unresolved' }]),
      draft: { workflow: 'builtin:review-and-converge', trigger: { ...before, mode: 'wait' as const, enabled: true } } };
    const screen = await renderScreen(<ResourceLinkWorkflowSheet anchorRef={React.createRef<never>()}
      resourceName="Production" link={link} serverId={null} machineId={null} accountLifetime={null}
      onRequestClose={() => undefined} onLinked={() => undefined} />);
    try {
      await pickWorkflow(screen, 'builtin:review-and-converge');
      expect(screen.findByTestId('resource-link-share')).toBeNull();
      expect(screen.findByTestId('resource-link-review')).not.toBeNull();
      const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
      const submit = screen.findAllByType(RoundButton).find(button => button.props.testID === 'resource-link-submit');
      expect(submit?.props.disabled).toBe(true);
      await act(async () => submit?.props.onPress());
      expect(link.submit).not.toHaveBeenCalled();
    } finally { await screen.unmount(); }
  });

  it.each([
    { phase: 'sharing', granted: ['studio'], shown: 'Studio' },
    { phase: 'link', granted: ['studio', 'operations'], shown: 'Studio, Operations' },
    { phase: 'link', granted: [], shown: null },
  ] as const)('reports only acknowledged recipients when linking fails (%s)', async ({ phase, granted, shown }) => {
    const missingAudience: readonly PrincipalRefV1[] = granted.length === 0 ? [] : [
      { kind: 'team', teamId: 'studio' }, { kind: 'team', teamId: 'operations' },
    ];
    const link: React.ComponentProps<typeof ResourceLinkWorkflowSheet>['link'] = {
      ...linkFor(missingAudience),
      draft: { workflow: 'builtin:review-and-converge', trigger: option.trigger },
      audienceNames: new Map([['team:studio', 'Studio'], ['team:operations', 'Operations']]),
      submit: vi.fn(async (): Promise<ResourceAutomationLinkResult> => ({
        ok: false, phase, shared: granted.map(teamId => ({ kind: 'team', teamId })),
        error: { code: 'artifact_access_forbidden', message: 'Access denied', retryable: false },
      })),
    };
    const screen = await renderScreen(<ResourceLinkWorkflowSheet anchorRef={React.createRef<never>()}
      resourceName="Production" link={link} serverId={null} machineId={null} accountLifetime={null}
      onRequestClose={() => undefined} onLinked={() => undefined} />);
    try {
      await pickWorkflow(screen, 'builtin:review-and-converge');
      const when = screen.findAllByType(ValueFieldSelect).find(field => field.props.testID === 'resource-link-when');
      await act(async () => when!.props.onSelect(option.id));
      await act(async () => screen.findByTestId('resource-link-submit')!.props.onPress());
      expect(link.submit).toHaveBeenCalledWith('accept');
      const feedback = screen.findByTestId('resource-link-failure')?.props.children;
      expect(String(feedback)).toContain(phase === 'sharing' ? 'workflows.triggers.link.shareFailed' : 'workflows.triggers.link.linkFailed');
      if (shown === null) expect(String(feedback)).not.toContain('projects.sources.sharedWithTeam');
      else expect(String(feedback)).toContain(`projects.sources.sharedWithTeam(team=${shown})`);
    } finally { await screen.unmount(); }
  });

  // QA-B E10: the section hands a new setter on a later render; the chosen Workflow and When must stay drafted.
  it('keeps the draft while the section re-renders with a new setter, and drops it only on close', async () => {
    const first = linkFor([]);
    const sheet = (link: ReturnType<typeof linkFor>) => <ResourceLinkWorkflowSheet anchorRef={React.createRef<never>()}
      resourceName="Studio" link={link} serverId={null} machineId={null} accountLifetime={null}
      onRequestClose={() => undefined} onLinked={() => undefined} />;
    const screen = await renderScreen(sheet(first));
    await pickWorkflow(screen, 'builtin:review-and-converge');
    const [, whenSelect] = screen.findAllByType(ValueFieldSelect);
    await act(async () => whenSelect!.props.onSelect(option.id));
    const drafted = first.setDraft.mock.calls.at(-1)?.[0];
    expect(drafted).toMatchObject({ workflow: 'builtin:review-and-converge' });
    const second = { ...linkFor([]), draft: drafted };
    await act(async () => screen.update(sheet(second)));
    expect(first.setDraft).not.toHaveBeenLastCalledWith(null);
    expect(second.setDraft).not.toHaveBeenCalled();
    await screen.unmount();
    expect(second.setDraft).toHaveBeenLastCalledWith(null);
  });

  it('links without a share question on a private resource and says why a link failed', async () => {
    const link = linkFor([]);
    const screen = await renderScreen(
      <ResourceLinkWorkflowSheet
        anchorRef={React.createRef<never>()}
        resourceName="Production"
        link={
          {
            ...link,
            draft: { workflow: 'w', trigger: { ...before, enabled: true } },
          } as never
        }
        serverId={null}
        machineId={null}
        accountLifetime={null}
        onRequestClose={() => undefined}
        onLinked={() => undefined}
      />,
    );
    await pickWorkflow(screen, 'w');
    await act(async () => screen.findAllByType(ValueFieldSelect)[1]!.props.onSelect(option.id));
    expect(screen.findByTestId('resource-link-share')).toBeNull();
    expect(screen.getTextContent()).toContain('workflows.triggers.link.link');
    await act(async () => {
      screen.findByTestId('resource-link-submit')!.props.onPress();
    });
    expect(link.submit).toHaveBeenLastCalledWith('accept');
    expect(screen.findByTestId('resource-link-failure')).not.toBeNull();
    await screen.unmount();
  });
});
