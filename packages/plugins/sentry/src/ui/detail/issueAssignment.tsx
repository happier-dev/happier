import * as React from 'react';
import type { PluginActionExecution } from '@happier-dev/plugin-ui/hostApi';
import { Button, PropertyList, Row, Stack, Text, useExecutePluginAction, usePluginTranslation, useTabPanelActivity } from '@happier-dev/plugin-ui';
import { TriageSourceReadFailureDetails, useTriageDetailRequest, type TriageSourceWriteSettlementV1 } from '@happier-dev/triage-sources/ui';
import type { TriageDetailSurfaceInputV1, TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import { SentryReadIssueResultV1Schema } from '../../detail/detailContracts.js';
import type { SentryAssigneeV1, SentryIssueAssignmentProjectionV1 } from '../../detail/assignment.js';
import { SENTRY_ACTION_IDS, SENTRY_PLUGIN_ID } from '../../sentryContracts.js';
import { dispatchFailure } from './panelReaders.js';

const UNASSIGNED_CHOICE_ID = '__unassigned__';
const READ_FAILED_CODE = 'sentry-detail-read-failed';

/** Assignment choices live only while this source's changes section is consumed. */
export function SentryIssueAssignment({ input, current, held, settle }: Readonly<{
  input: TriageDetailSurfaceInputV1;
  current: SentryAssigneeV1 | null | undefined;
  held: boolean;
  settle: (id: string, execution: PluginActionExecution) => TriageSourceWriteSettlementV1 | null;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const request = useTriageDetailRequest(input);
  const { active, activeSignal } = useTabPanelActivity();
  const readAction = React.useMemo(() => ({ pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_ACTION_IDS.readIssue }), []);
  const assignAction = React.useMemo(() => ({ pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_ACTION_IDS.assign }), []);
  const { execute: read } = useExecutePluginAction(readAction);
  const { execute: assign } = useExecutePluginAction(assignAction);
  const [requestState, setRequestState] = React.useState<{ request: typeof request; revision: number }>({
    request,
    revision: 0,
  });
  const revision = requestState.request === request ? requestState.revision : 0;
  const requested = revision > 0;
  const refresh = React.useCallback(() => {
    setRequestState(previous => ({
      request,
      revision: (previous.request === request ? previous.revision : 0) + 1,
    }));
  }, [request]);
  const openDirectory = React.useCallback(() => {
    setRequestState(previous => (
      previous.request === request && previous.revision > 0
        ? previous
        : { request, revision: 1 }
    ));
  }, [request]);
  const [result, setResult] = React.useState<SentryIssueAssignmentProjectionV1 | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [failure, setFailure] = React.useState<TriageSourceFailureV1 | null>(null);
  const pending = requested && (loading || (result === null && failure === null));
  const readFailed = !pending && failure !== null;
  React.useEffect(() => {
    if (revision === 0) {
      setResult(null);
      setFailure(null);
      setLoading(false);
      return;
    }
    if (!active || activeSignal.aborted) return;
    const controller = new AbortController();
    const abort = () => controller.abort();
    activeSignal.addEventListener('abort', abort);
    setLoading(true);
    void (async () => {
      try {
        const execution = await read({ v: 1, ...request, projection: 'assignment' }, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const parsed = execution.status === 'success' ? SentryReadIssueResultV1Schema.safeParse(execution.result) : null;
        const settled = parsed?.success ? parsed.data : null;
        const assignment = settled?.kind === 'assignment' ? settled : null;
        if (assignment !== null) setResult(assignment);
        const sourceFailure = settled?.kind === 'assignment' || settled?.kind === 'unavailable' ? settled.failure : undefined;
        setFailure(assignment !== null && sourceFailure === undefined && assignment.omittedCandidateCount === 0 ? null
          : dispatchFailure(execution, READ_FAILED_CODE, sourceFailure));
      } catch { if (!controller.signal.aborted) setFailure({ class: 'unknown', code: READ_FAILED_CODE }); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => { controller.abort(); activeSignal.removeEventListener('abort', abort); };
  }, [active, activeSignal, read, request, revision]);

  const assignee = result === null ? current : result.assignee;
  const candidates = result?.candidates ?? [];
  const known = assignee == null ? assignee : candidates.find(candidate => candidate.type === assignee.type && candidate.id === assignee.id) ?? assignee;
  const unassigned = text('plugins.sentry.ui.assignment.unassigned', 'Unassigned');
  // A removed person remains the checked current value; only directory candidates can be assigned.
  const displayed = known != null && !candidates.some(candidate => candidate.type === known.type && candidate.id === known.id)
    ? [known, ...candidates] : candidates;
  const choices = displayed.flatMap(candidate => candidate.name === undefined ? [] : [{
    id: `${candidate.type}:${candidate.id}`, label: candidate.name,
    subtitle: candidate.type === 'user' ? text('plugins.sentry.ui.assignment.member', 'Member')
      : candidate.memberCount === undefined ? text('plugins.sentry.ui.assignment.team', 'Team')
        : text('plugins.sentry.ui.assignment.teamCount', 'Team · {count} people', { count: candidate.memberCount }),
  }]);
  const emptyDirectory = requested && !pending && !readFailed && candidates.length === 0;
  const readyWithCandidates = requested && !pending && !readFailed && candidates.length > 0;
  // Single-select Menu radio groups require at least one radio item; keep the resting Unassigned state checked while loading.
  const effectiveChoices = choices.length > 0 ? choices : [{ id: UNASSIGNED_CHOICE_ID, label: unassigned }];
  const editorValue = choices.length === 0 ? UNASSIGNED_CHOICE_ID
    : assignee == null ? null : `${assignee.type}:${assignee.id}`;
  const directory = {
    status: pending ? 'loading' as const : readFailed ? 'unavailable' as const : 'ready' as const,
    onOpen: openDirectory,
    ...(readFailed ? { retry: refresh } : {}),
  };
  return <Stack gap="small">
    {known === undefined || (known !== null && known.name === undefined) ? null : <PropertyList disabled={held || emptyDirectory} items={[{
      id: 'assignee', label: text('plugins.sentry.ui.assignment.label', 'Assignee'),
      value: known === null ? unassigned : known.name!, clearLabel: unassigned,
      clearable: readyWithCandidates,
      editor: { kind: 'choice', searchable: true, value: editorValue, choices: effectiveChoices,
        directory,
        onCommit: async next => {
          if (held || pending || (next === null && !readyWithCandidates)) return;
          const selected = next === null ? null : candidates.find(candidate => `${candidate.type}:${candidate.id}` === next);
          if (selected === undefined) return;
          const execution = await assign({ v: 1, ...request, assignee: selected === null ? null : { type: selected.type, id: selected.id } });
          if (activeSignal.aborted) return;
          const outcome = settle('assignment', execution);
          if (outcome?.kind === 'applied' || outcome?.kind === 'uncertain') refresh();
          // The group renders the outcome once and owns any uncertain hold.
          return undefined;
        } },
    }]} />}
    {pending ? <Text variant="meta" tone="secondary">{text('plugins.sentry.ui.assignment.loading', 'Loading people…')}</Text>
      : readFailed ? <Row gap="small"><Text variant="meta">{text('plugins.sentry.ui.assignment.failed', 'Could not load people.')}</Text>
        <Button variant="plain" title={text('plugins.sentry.ui.assignment.retry', 'Retry')} onPress={refresh} /></Row>
        : emptyDirectory ? <Text variant="meta" tone="secondary">{text('plugins.sentry.ui.assignment.empty', 'No one to assign in {project}', { project: result?.projectName ?? input.observation.snapshot.scopeLabel })}</Text> : null}
    {readFailed ? <TriageSourceReadFailureDetails failures={[failure]} /> : null}
  </Stack>;
}
