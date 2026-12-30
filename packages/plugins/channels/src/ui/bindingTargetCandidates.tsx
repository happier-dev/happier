import * as React from 'react';
import { Button, List, Row, Stack, Text, useExecutePluginAction, type ListSectionData } from '@happier-dev/plugin-ui';
import { CONVERSATION_MANAGEMENT_ACTION_IDS_V1 } from '@happier-dev/channels-protocol/v1';
import { AutomationConversationTargetsListResultV1Schema,
  type AutomationConversationTargetExecutionV1, type AutomationConversationTargetsListItemV1 } from '@happier-dev/plugin-sdk/automations';
import type { Translate } from './conversationRows.js';
import type { SessionCandidate, useDiscussionCandidatePages, useSessionCandidatePages } from './useSessionCandidatePages.js';

/** Facts projected by the Workflow target-list owner, never inferred here. */
export type BindingCreateAutomationExecution = Readonly<AutomationConversationTargetExecutionV1>;
export type BindingCreateAutomationCandidate = Readonly<AutomationConversationTargetsListItemV1>;

type BindingCreateAutomationPage = Readonly<{
  candidates: readonly BindingCreateAutomationCandidate[];
  nextCursor?: string;
}>;

function parseBindingCreateAutomationPage(value: unknown): BindingCreateAutomationPage | undefined {
  const parsed = AutomationConversationTargetsListResultV1Schema.safeParse(value);
  if (!parsed.success) return undefined;
  const { items, nextCursor } = parsed.data;
  return { candidates: items, ...(nextCursor === null ? {} : { nextCursor }) };
}

/** Create and retarget share one Workflow target acquisition and cursor owner. */
export function useBindingAutomationTargetPages(options: Readonly<{
  signal: AbortSignal;
  isLocked: () => boolean;
  onStarted: () => void;
  onUnavailable: () => void;
}>) {
  const action = useExecutePluginAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingAutomationTargetsList);
  const optionsRef = React.useRef(options);
  optionsRef.current = options;
  const mountedRef = React.useRef(true);
  const [candidates, setCandidates] = React.useState<readonly BindingCreateAutomationCandidate[]>([]);
  const [nextCursor, setNextCursor] = React.useState<string | undefined>();
  React.useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const execute = action.execute;
  const load = React.useCallback(async (cursor?: string) => {
    const current = optionsRef.current;
    if (current.isLocked() || current.signal.aborted) return;
    current.onStarted();
    const settled = await execute({ limit: 100, ...(cursor === undefined ? {} : { cursor }) });
    if (!mountedRef.current || current.signal.aborted) return;
    if (settled.status !== 'success') {
      current.onUnavailable();
      return;
    }
    const page = parseBindingCreateAutomationPage(settled.result);
    if (page === undefined) {
      current.onUnavailable();
      return;
    }
    setCandidates(previous => {
      if (cursor === undefined) return page.candidates;
      const seen = new Set(previous.map(candidate => candidate.automationId));
      return [...previous, ...page.candidates.filter(candidate => {
        if (seen.has(candidate.automationId)) return false;
        seen.add(candidate.automationId);
        return true;
      })];
    });
    setNextCursor(page.nextCursor);
  }, [execute]);
  const resetExecution = action.reset;
  const reset = React.useCallback(() => {
    setCandidates([]);
    setNextCursor(undefined);
    resetExecution();
  }, [resetExecution]);
  const empty = candidates.length === 0 && nextCursor === undefined
    && action.execution.status === 'success'
    && parseBindingCreateAutomationPage(action.execution.result)?.candidates.length === 0;
  return { candidates, nextCursor, load, reset, empty, loading: action.execution.status === 'pending' };
}

type TargetRow =
  | Readonly<{ kind: 'session' | 'discussion'; candidate: SessionCandidate }>
  | Readonly<{ kind: 'automation'; candidate: BindingCreateAutomationCandidate }>;

/** Each kind of target is its own page section, as tall as its rows; the page's own scroller windows them. */
const TARGET_PAGE_LAYOUT = { sectionSheets: { gap: 'medium' } } as const;

/** One virtualized collection for every paged binding target family. */
export function BindingTargetCandidateList(props: Readonly<{
  sessionCandidates: readonly SessionCandidate[];
  discussionCandidates: readonly SessionCandidate[];
  automationCandidates: readonly BindingCreateAutomationCandidate[];
  disabled: boolean;
  onSession: (candidate: SessionCandidate) => void;
  onDiscussion: (candidate: SessionCandidate) => void;
  onAutomation: (candidate: BindingCreateAutomationCandidate) => void;
  t: Translate;
}>): React.ReactElement {
  const sections = React.useMemo<readonly ListSectionData<TargetRow>[]>(() => [
    { key: 'session', title: props.t('plugins.channels.surface.bindingCreateSession', 'Sessions'),
      data: props.sessionCandidates.map(candidate => ({ kind: 'session' as const, candidate })) },
    { key: 'discussion', title: props.t('plugins.channels.surface.bindingTargetDiscussions', 'Discussions'),
      data: props.discussionCandidates.map(candidate => ({ kind: 'discussion' as const, candidate })) },
    { key: 'automation', title: props.t('plugins.channels.surface.bindingCreateAutomation', 'Workflows'),
      data: props.automationCandidates.map(candidate => ({ kind: 'automation' as const, candidate })) },
  ], [props.automationCandidates, props.discussionCandidates, props.sessionCandidates, props.t]);
  const renderItem = React.useCallback((row: TargetRow) => (
    <List.Item
      testID={`channels-binding-target-${row.kind}:${row.kind === 'automation' ? row.candidate.automationId : row.candidate.id}`}
      title={row.candidate.label}
      showChevron
      disabled={props.disabled}
      onPress={() => {
        if (row.kind === 'automation') props.onAutomation(row.candidate);
        else if (row.kind === 'discussion') props.onDiscussion(row.candidate);
        else props.onSession(row.candidate);
      }}
    />
  ), [props.disabled, props.onAutomation, props.onDiscussion, props.onSession]);
  const targetSearchText = React.useCallback((row: TargetRow) => ({ label: row.candidate.label }), []);
  return (
    <List
      sections={sections}
      pageLayout={TARGET_PAGE_LAYOUT}
      keyForItem={row => `${row.kind}:${row.kind === 'automation' ? row.candidate.automationId : row.candidate.id}`}
      renderItem={renderItem}
      search={{
        label: props.t('plugins.channels.surface.bindingCreateTargetSearch', 'Search loaded targets'),
        placeholder: props.t('plugins.channels.surface.bindingCreateTargetSearchPlaceholder', 'Search Sessions, Discussions and Workflows'),
        testID: 'channels-binding-target-search', text: targetSearchText,
      }}
      accessibilityLabel={props.t('plugins.channels.surface.bindingCreateTarget', 'Choose where messages go')}
      testID="channels-binding-target-candidates"
    />
  );
}

/** What the list doesn't show yet, loaded from one row right under it, in create and retarget alike. */
export function BindingTargetLoadControls(props: Readonly<{
  sessions: ReturnType<typeof useSessionCandidatePages>;
  discussions: ReturnType<typeof useDiscussionCandidatePages>;
  automations: ReturnType<typeof useBindingAutomationTargetPages>;
  disabled: boolean;
  t: Translate;
}>): React.ReactElement {
  const { sessions, discussions, automations, t } = props;
  const load = (title: string, busy: boolean, onPress: () => void) => (
    <Button variant="secondary" title={title} busy={busy} disabled={props.disabled} onPress={onPress} />
  );
  return (
    <Stack gap="small">
      {discussions.unavailable ? <Text tone="warning" value={t('plugins.channels.surface.bindingDiscussionUnavailable', 'Discussions could not be loaded. Try again.')} /> : null}
      {discussions.incomplete ? <Text tone="secondary" value={t('plugins.channels.surface.bindingDiscussionIncomplete', 'Some Discussions could not be opened.')} /> : null}
      {discussions.loaded && !discussions.unavailable && !discussions.incomplete && discussions.candidates.length === 0 && discussions.nextCursor === undefined
        ? <Text tone="secondary" value={t('plugins.channels.surface.bindingDiscussionEmpty', 'There are no active Discussions you can post to.')} /> : null}
      {automations.empty
        ? <Text tone="secondary" value={t('plugins.channels.surface.bindingAutomationEmpty', 'There are no Workflows available to link.')} /> : null}
      <Row gap="small" align="center" wrap>
        {load(t('plugins.channels.surface.bindingCreateSessionReload', 'Reload Sessions'), sessions.loading, () => { void sessions.load(); })}
        {sessions.nextCursor === undefined ? null
          : load(t('plugins.channels.surface.bindingCreateSessionLoadMore', 'Show more Sessions'), sessions.loading, () => { void sessions.load(sessions.nextCursor); })}
        {automations.candidates.length > 0 ? null
          : load(t('plugins.channels.surface.bindingCreateAutomationLoad', 'Show Workflows'), automations.loading, () => { void automations.load(); })}
        {automations.nextCursor === undefined ? null
          : load(t('plugins.channels.surface.bindingCreateAutomationLoadMore', 'Show more Workflows'), automations.loading, () => { void automations.load(automations.nextCursor); })}
        {load(discussions.unavailable
          ? t('plugins.channels.surface.bindingDiscussionRetry', 'Retry Discussions')
          : discussions.loaded
            ? t('plugins.channels.surface.bindingDiscussionReload', 'Reload Discussions')
            : t('plugins.channels.surface.bindingDiscussionLoad', 'Show Discussions'),
        discussions.loading, () => { void (discussions.unavailable ? discussions.retry() : discussions.load()); })}
        {discussions.nextCursor === undefined ? null
          : load(t('plugins.channels.surface.bindingDiscussionLoadMore', 'Show more Discussions'), discussions.loading, () => { void discussions.load(discussions.nextCursor); })}
      </Row>
    </Stack>
  );
}
