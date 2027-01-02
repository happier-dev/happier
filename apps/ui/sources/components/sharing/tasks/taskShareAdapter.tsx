import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { InternalTaskReadOutput, TaskRecipientReadinessV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { HappierMetadata, type HappierMetadataEntry } from '@happier-dev/plugin-ui/presentation';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import type { SelectionListOption } from '@/components/ui/selectionList';
import { Typography } from '@/constants/Typography';
import { getTranslationValue, t } from '@/text';
import {
  describeMonthlySpendingLimit,
  describeWorkSpendingLimit,
} from '@/components/sessions/stayInCharge/spendingLimitTerms';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { readBundledPluginName } from '@/sync/domains/plugins/ui/installedPluginText';
import { sharePrincipalKey } from '../sharePrincipalPresentation';
import { taskGrantLevel } from '../resourceGrantLevels';
import { shareRecipientReadinessLabels } from '../shareRecipientReadinessLabels';
import type {
  ShareSheetAdapter,
  ShareLevelPresentation,
  ShareUiError,
  ShareUiReason,
} from '../shareSheetTypes';

/** The parts of a task record that travel with it: sharing grants the whole stored task. */
type TaskReadApplied = Extract<InternalTaskReadOutput, { status: 'applied' }>;
export type TaskShareSnapshot = TaskReadApplied['todo'];
export type TaskShareDisclosure = TaskShareSnapshot & { sharePreviewGroup?: TaskReadApplied['sharePreviewGroup'] };

/** Administrative and derived fields that have no separate content row. */
type TaskShareTechnicalField =
  | 'id' | 'version'
  | 'done' | 'readiness' // The current state, hold and blockers are shown below.
  | 'takeReceipt' | 'labelChange' | 'planWorker' // Replay, change tracking and worker checkout data.
  | 'ownerAccountId' | 'sharedByName' | 'access' | 'canChooseSavedLead' | 'startedByRequester' // Grant identity, viewer relationship and permissions.
  | 'labelColors' // Display metadata for labels.
  | 'start' | 'lifecycle' | 'creationIntent' | 'trackerCopyAttempt' | 'startWorkspaceRefId' // The answer to one start, and what only the owner gets.
  | 'savedLeadSessionId' | 'parentId' | 'completedBy'; // The common recipient projection omits these.

/** What leads the preview; every other field is a fact behind the row that names them all. */
type TaskShareLeadingField = 'title' | 'notes' | 'about' | 'report' | 'results' | 'links' | 'linkedSessions';
type TaskShareRows = Record<TaskShareLeadingField, SelectionListOption | readonly SelectionListOption[] | null>;
type TaskShareFacts = Record<Exclude<keyof TaskShareSnapshot, TaskShareTechnicalField | TaskShareLeadingField>,
  HappierMetadataEntry | null>;

/**
 * Whether one grantee can open an encrypted task yet. Keyless reasons are the Account readiness
 * owner's; a Team counts its members still waiting for an envelope.
 */
export type TaskShareRecipientState = TaskRecipientReadinessV1;

/** The tracker by its name and the issue there, a number as "#397". An issue's opaque id says nothing to a person. */
function formatReference(ref: NonNullable<TaskShareSnapshot['about']>): string {
  const name = readBundledPluginName(ref.source.pluginId) ?? ref.source.pluginId;
  if (/^\d+$/.test(ref.entryId)) return `${name} · #${ref.entryId}`;
  return ref.kindId === 'issue' ? name : `${name} · ${ref.entryId}`;
}

type TaskShareNames = ReadonlyMap<string, string> | null;

/** The people a Task names, for the sheet's one exact name read. */
export function readTaskShareNamedPeople(task: TaskShareSnapshot): readonly PrincipalRefV1[] {
  return [
    task.owner, task.createdBy, task.ask?.by, task.ask?.to,
    ...[task.assignee, task.hold?.by, ...(task.returnAcceptances ?? []).map(({ acceptedBy }) => acceptedBy)]
      .map(actor => actor?.kind === 'person' ? actor.accountId : undefined),
  ].flatMap(accountId => accountId ? [{ kind: 'account' as const, accountId }] : []);
}

function formatPerson(accountId: string, names: TaskShareNames): string {
  return names?.get(sharePrincipalKey({ kind: 'account', accountId })) ?? t('message.forgeEvidence.author.person');
}

function formatActor(actor: NonNullable<TaskShareSnapshot['assignee']>
  | NonNullable<TaskShareSnapshot['returnAcceptances']>[number]['acceptedBy'], names: TaskShareNames): string {
  switch (actor.kind) {
    case 'person': return formatPerson(actor.accountId, names);
    case 'session': return t('sessionsList.library.session');
    case 'bot': return t('message.forgeEvidence.author.bot');
    case 'workflowRun': return t('tools.workflowView.run');
  }
}

function lines(...values: (string | undefined)[]): string {
  return values.filter(Boolean).join('\n');
}

function accountFact(
  key: 'plugins.triage.tasks.steps.asked' | 'plugins.triage.tasks.steps.took',
  params: Readonly<Record<string, string>>,
): string {
  return resolvePluginLocalizedStringV2Text({
    key, fallback: getTranslationValue(key, 'en'), params,
  }, t(key));
}

function date(timestamp: number, dateOnly = false): string {
  return formatWithCachedDateTimeFormatter(timestamp, undefined, {
    dateStyle: 'medium', ...(dateOnly ? {} : { timeStyle: 'short' }),
  });
}

type DisclosureIconName = 'check-square' | 'note' | 'link' | 'file' | 'chat-circle' | 'list' | 'pencil-simple';

function DisclosureIcon(
  props: Readonly<{ name: DisclosureIconName }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  return (
    <Icon
      name={props.name}
      size={ICON_SIZE.md}
      color={theme.colors.text.secondary}
    />
  );
}

/** Notes and a report as the person who gets them reads them, in the size and ink of the row's other words. */
function DisclosureText(props: Readonly<{ markdown: string }>): React.ReactElement {
  const { theme } = useUnistyles();
  return <MarkdownView markdown={props.markdown} profile="document"
    textStyle={{ ...Typography.variant('meta'), color: theme.colors.text.secondary }} />;
}

function DisclosureFacts(props: Readonly<{ entries: readonly HappierMetadataEntry[]; testID: string }>): React.ReactElement {
  const { theme } = useUnistyles();
  return <HappierMetadata presentation="columns" theme={usePluginUiTheme(theme)} entries={props.entries} testID={props.testID} />;
}

const STATE_LABEL = {
  backlog: 'plugins.triage.tasks.backlog',
  unstarted: 'plugins.triage.tasks.unstarted',
  started: 'plugins.triage.tasks.started',
  ready_for_review: 'plugins.triage.status.readyForReview',
  completed: 'plugins.triage.tasks.completed',
  canceled: 'plugins.triage.tasks.canceled',
} as const;

/** The fields that don't lead the preview, in the order a person reads a Task. */
export function readTaskShareFacts(task: TaskShareDisclosure, names: TaskShareNames): readonly HappierMetadataEntry[] {
  const fact = (label: string, value: string | undefined) => value ? { label, value } : null;
  const { ask, handoff, hold, workSpendingLimit: limit } = task;
  const linkedTasks = task.blockedBy?.filter(blocker => typeof blocker === 'string').length ?? 0;
  return Object.values({
    state: fact(t('plugins.triage.tasks.column.status'), t(STATE_LABEL[task.state])),
    group: fact(t('tools.agentTeamView.type'), task.group
      ? t(task.sharePreviewGroup === 'phase' ? 'plugins.triage.tasks.job.phase' : 'plugins.github.localRun.job') : undefined),
    // A person who is responsible and an agent that works on it stand together.
    owner: fact(t('plugins.triage.tasks.fields.assigneeIds'), lines(
      task.owner ? formatPerson(task.owner, names) : undefined,
      task.assignee ? formatActor(task.assignee, names) : undefined,
    )),
    assignee: null,
    savedPlanJobTaskId: null,
    ask: fact(t('plugins.triage.surface.session.ask'), ask ? lines(
      accountFact('plugins.triage.tasks.steps.asked', {
        name: formatPerson(ask.by, names), to: formatPerson(ask.to, names), date: date(ask.at),
      }),
      ask.answer === 'taken' ? accountFact('plugins.triage.tasks.steps.took', {
        name: formatPerson(ask.to, names), date: date(ask.answeredAt ?? ask.at),
      }) : undefined,
      ask.answer === 'not_now' ? [t('plugins.triage.prWatch.offer.notNow'),
        ...(ask.answeredAt === undefined ? [] : [date(ask.answeredAt)])].join(' · ') : undefined,
    ) : undefined),
    labels: fact(t('plugins.triage.tasks.fields.labelIds'), task.labels?.join(', ')),
    dueAt: fact(t('plugins.triage.tasks.fields.dueDate'), task.dueAt === undefined ? undefined : date(task.dueAt, true)),
    hold: fact(t('plugins.triage.tasks.hold.title'), hold
      ? lines(hold.reason, `${formatActor(hold.by, names)} · ${date(hold.at)}`) : undefined),
    howTested: fact(t('plugins.triage.tasks.fields.howTested'), task.howTested),
    blockedBy: fact(t('shareSheet.tasks.disclosure.blockedBy'), lines(
      linkedTasks ? t('shareSheet.tasks.disclosure.tasks', { count: linkedTasks }) : undefined,
      ...(task.blockedBy ?? []).map(blocker => typeof blocker === 'string' ? undefined : formatReference(blocker)),
    )),
    branch: fact(t('sessionsList.library.branch'), task.branch),
    handoff: fact(t('sessionsList.library.pullRequest'), handoff ? lines(
      handoff.prRef.url,
      handoff.sentryIssueRef ? formatReference(handoff.sentryIssueRef) : undefined,
      handoff.deploymentOutcome === 'clean' ? t('projects.deployments.stateSucceeded')
        : handoff.deploymentOutcome === 'regression' ? t('projects.deployments.stateFailed') : undefined,
    ) : undefined),
    discussion: fact(t('plugins.triage.tasks.fields.discussion'), task.discussion ? t('shareSheet.tasks.disclosure.linked') : undefined),
    attemptBinding: fact(t('plugins.triage.tasks.job.working'), task.attemptBinding || task.claimedAt !== undefined
      ? task.claimedAt === undefined ? t('sessionsList.library.session') : date(task.claimedAt) : undefined),
    claimedAt: null,
    runLink: fact(t('tools.workflowView.run'), task.runLink ? t('shareSheet.tasks.disclosure.linked') : undefined),
    lastReturned: fact(t('plugins.triage.tasks.activity'), task.lastReturned || task.hadEarlierWorker
      ? t('plugins.triage.tasks.earlier.title') : undefined),
    lastAttemptFailed: fact(t('plugins.triage.tasks.activity'), task.lastAttemptFailed
      ? t('plugins.triage.surface.detail.agent.failed') : undefined),
    hadEarlierWorker: null,
    returnAcceptances: fact(t('plugins.triage.stands.accepted'), lines(...(task.returnAcceptances ?? []).map(
      acceptance => formatActor(acceptance.acceptedBy, names),
    ))),
    workSpendingLimit: fact(t('stayInCharge.limitMonthly'), limit ? lines(
      limit.period.kind === 'month' ? describeMonthlySpendingLimit(limit) : describeWorkSpendingLimit(limit),
      t(limit.response === 'tell' ? 'stayInCharge.limitTell' : limit.response === 'ask' ? 'stayInCharge.limitAsk' : 'stayInCharge.pauseNew'),
    ) : undefined),
    workSpendingLimitReachedAt: fact(t('stayInCharge.limitReached'),
      task.workSpendingLimitReachedAt === undefined ? undefined : date(task.workSpendingLimitReachedAt)),
    ownerDisplayName: fact(t('shareSheet.owner'), task.ownerDisplayName ?? undefined),
    createdBy: fact(t('plugins.triage.sessionLinks.fact.author'), task.createdBy ? formatPerson(task.createdBy, names) : undefined),
    createdAt: fact(t('sessionsList.library.created'), date(task.createdAt)),
    updatedAt: fact(t('sessionsList.library.updated'), date(task.updatedAt)),
    completedAt: fact(t('plugins.triage.tasks.completed'), task.completedAt === undefined ? undefined : date(task.completedAt)),
  } satisfies TaskShareFacts).flatMap(entry => entry ?? []);
}

function disclosureOptions(
  task: TaskShareDisclosure,
  idPrefix: string,
  input: Readonly<{ names?: TaskShareNames; facts?: TaskShareFactsDisclosure; editTitle?: () => void }>,
): SelectionListOption[] {
  const row = (id: string, label: string, subtitle: string | undefined, icon: DisclosureIconName) => ({
    id: `disclosure:${id}`,
    testID: `${idPrefix}task-share-disclosure:${id}`,
    label,
    ...(subtitle === undefined ? {} : { subtitle }),
    labelLines: 0,
    subtitleLines: 0,
    icon: () => <DisclosureIcon name={icon} />,
  });
  const text = (id: string, label: string, value: string | undefined, icon: DisclosureIconName) =>
    value ? row(id, label, value, icon) : null;
  const written = (id: string, label: string, markdown: string | undefined, icon: DisclosureIconName): SelectionListOption | null =>
    markdown?.trim() ? {
      ...row(id, label, undefined, icon),
      expandedContentVisibility: 'always',
      expandedContentInset: 'text',
      expandedContent: () => <DisclosureText markdown={markdown} />,
    } : null;
  const { editTitle } = input;
  const rows = {
    title: {
      ...row('task-title', task.title, undefined, 'check-square'),
      onSelect: editTitle,
      ...(editTitle ? {
        accessibilityLabel: `${t('shareSheet.tasks.editTitle.title')}: ${task.title}`,
        rightAccessory: () => <DisclosureIcon name="pencil-simple" />,
      } : {}),
    },
    notes: written('notes', t('shareSheet.tasks.disclosure.notes'), task.notes, 'note'),
    about: text('issue', t(task.about?.kindId === 'pull-request'
      ? 'plugins.triage.sessionLinks.kind.pullRequest' : 'plugins.triage.sessionLinks.kind.issue'), task.about && formatReference(task.about), 'link'),
    report: written('report', t('shareSheet.tasks.disclosure.report'), task.report, 'file'),
    results: (task.results ?? []).map(({ artifactId, bodyVersion }, index) => row(
      `result:${artifactId}:${bodyVersion}`,
      t('shareSheet.tasks.disclosure.result', { number: index + 1, version: bodyVersion }),
      t('shareSheet.tasks.disclosure.resultAccess'),
      'file',
    )),
    links: text('links', t('shareSheet.tasks.disclosure.links'), task.links?.map(link => lines(link.title, link.url)).join('\n'), 'link'),
    linkedSessions: text('sessions', t('shareSheet.tasks.disclosure.linkedSessions'), Object.values(task.linkedSessions ?? {})
      .sort((a, b) => b.linkedAt - a.linkedAt)
      .map(entry => entry.title.trim() || t('sessionsList.library.session'))
      .join('\n'), 'chat-circle'),
  } satisfies TaskShareRows;
  const facts = readTaskShareFacts(task, input.names ?? null);
  const open = input.facts?.open === true;
  return [
    ...Object.values(rows).flatMap<SelectionListOption>(option => option ?? []),
    {
      ...row('facts', t('shareSheet.tasks.disclosure.more'), facts.map(({ label }) => label).join(', '), 'list'),
      disclosure: true,
      onSelect: input.facts?.toggle,
      hideSubtitleWhenExpanded: true,
      expandedContentInset: 'text',
      ...(open ? {
        expandedContentVisibility: 'always' as const,
        expandedContent: () => <DisclosureFacts entries={facts} testID={`${idPrefix}task-share-disclosure:facts-content`} />,
      } : {}),
    },
  ];
}

export type TaskShareFactsDisclosure = Readonly<{ open: boolean; toggle: () => void }>;

/** Whether the facts behind the preview's last row are shown, for the sheet's life. */
export function useTaskShareFactsDisclosure(): TaskShareFactsDisclosure {
  const [open, toggle] = React.useReducer((value: boolean) => !value, false);
  return { open, toggle };
}

/**
 * The task meaning of the one share sheet: "Can view" / "Can edit" over explicit Account, Team and
 * Group grants, the disclosed content reviewed above the roster, and each grantee's readiness when
 * the owner's tasks are end-to-end encrypted.
 */
export function createTaskShareAdapter(
  input: Readonly<{
    disclosure: TaskShareDisclosure | null;
    editTitle?: () => void;
    /** The people the Task names, once read; until then nobody is called by an ID. */
    names?: TaskShareNames;
    facts?: TaskShareFactsDisclosure;
    /** The owner's persisted Account mode decides this, never key presence. */
    encrypted: boolean;
    readiness: ReadonlyMap<string, TaskShareRecipientState>;
    /** Prepares envelopes for admitted recipients still waiting; absent when the viewer can't. */
    sendKeys?: () => void;
    sendingKeys?: boolean;
    loading: boolean;
    issue?: ShareUiError;
    notice?: ShareUiReason;
    readOnly: boolean;
    retryContent(): void;
  }>,
): Omit<ShareSheetAdapter, 'levels'> & Readonly<{ levels: Readonly<Record<Exclude<ResourceAccessLevelV1, 'admin'>, ShareLevelPresentation>> }> {
  const pendingKeys = [...input.readiness.values()].some(
    (state) => state.pendingCount > 0,
  );
  return {
    namespace: 'task-share',
    showLeadingOnDirectorySteps: true,
    title: t('shareSheet.tasks.title'),
    levels: {
      view: taskGrantLevel('view'),
      edit: taskGrantLevel('edit'),
    },
    notes: [
      t('shareSheet.tasks.notes.linkedAccess'),
      ...(input.encrypted ? [t('shareSheet.tasks.notes.encrypted')] : []),
    ],
    principalTags: (principal) => shareRecipientReadinessLabels(
      input.readiness.get(principal.key), principal.ref.kind !== 'account',
    ),
    sections: (context) => {
      const options = input.disclosure
        ? disclosureOptions(input.disclosure, context.idPrefix, input)
        : [];
      const leading = options.length
        ? [
            {
              kind: 'static' as const,
              id: 'disclosure',
              title: t('shareSheet.tasks.disclosure.title'),
              options,
            },
          ]
        : undefined;
      const notices: SelectionListOption[] = [];
      if (input.loading)
        notices.push({
          id: 'loading',
          label: t('common.loading'),
          loading: true,
          disabled: true,
        });
      const issue = input.issue;
      if (issue)
        notices.push({
          id: 'issue',
          label: issue.message,
          onSelect: issue.retryable ? input.retryContent : undefined,
          ...(issue.retryable ? { subtitle: t('common.retry') } : {}),
        });
      if (input.notice)
        notices.push({
          id: 'notice',
          label: input.notice.message,
          disabled: true,
        });
      if (input.readOnly)
        notices.push({
          id: 'read-only',
          label: t('shareSheet.tasks.errors.ownerOnly'),
          disabled: true,
        });
      if (pendingKeys && input.sendKeys && !input.readOnly)
        notices.push({
          id: 'send-keys',
          testID: `${context.idPrefix}task-share-send-keys`,
          label: t('shareSheet.tasks.readiness.sendKeys'),
          loading: input.sendingKeys === true,
          onSelect: input.sendKeys,
        });
      return {
        ...(leading ? { leading } : {}),
        ...(notices.length
          ? {
              trailing: [
                { kind: 'static' as const, id: 'status', options: notices },
              ],
            }
          : {}),
      };
    },
  };
}
