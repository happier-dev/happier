import * as React from 'react';

import { buildInboxSessionPresentation } from '@/activity/presentation/buildInboxSessionPresentation';
import { buildInboxWorkGroups } from '@/activity/presentation/buildInboxWorkGroups';
import { buildActivityOverviewFromSource } from '@/activity/source/buildActivityOverviewFromSource';
import { InboxContentList } from '@/components/inbox/InboxContent';
import { InboxCauseDetail } from '@/components/inbox/sharedCause/InboxCauseDetail';
import { buildInboxItems, type InboxItem } from '@/components/inbox/inboxItems';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { resolveInboxItemPageRoute, type InboxItemFocus } from '@/components/inbox/inboxItemFocus';
import { createInboxAttentionFixture } from '@/dev/testkit/fixtures/inboxFixtures';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { AutomationTriggerReferenceV1Schema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AccountNoticeArtifactBodyV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { formatWorkflowMetricNotice, type WorkflowMetricNoticeCurveV1 } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { createWayNoticeFixture } from '@/components/dev/ways/wayNoticeFixture';
import { InboxWorkItemRow } from '@/components/inbox/workGroups/InboxWorkItemRow';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ResultSheet } from '@/components/results/ReturnedResults';
import { subscribeRunningExecutionRunRoster } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { createQuestionAttentionFixture, HELPER_QUESTION_RUNS } from './questionAttentionFixtures';
import { useAccountCauseFixture } from './accountCauseFixtures';
import { createMachineCauseFixture, useMachineCauseNames } from './machineCauseFixtures';

/**
 * Dev-only specimen of the Inbox's Mentions view (coordination lab V3 P4-Mp) drawn by the real `InboxContent`:
 * mentions from two people with their faces and quoted lines, one from an Agent (no face, its type glyph), and
 * the same rows while a followed Run could not be read (`?scene=failed`: the stale line with its one Retry).
 * Fixture facts only; nothing is read, opened or retried.
 */
export type InboxStatesSpecimenScene = 'mentions' | 'failed' | 'signIn' | 'signInBusy' | 'signInFailed' | 'managedComputer' | 'number' | 'numberBack' | 'numberSealed' | 'numberShared' | 'numberHourly' | 'numberCheck' | 'way' | 'failedStep' | 'questions' | 'questionsOldest' | 'helperQuestions' | 'helperQuestionsOverview' | 'machineCause' | 'machineCauseRepaired' | 'accountCause' | 'accountCauseSignedIn';
const SIGN_IN_SCENES: readonly InboxStatesSpecimenScene[] = ['signIn', 'signInBusy', 'signInFailed'];

const SERVER = 'specimen-home';
const MINUTE = 60_000;

function mention(
  input: Readonly<{
    id: string;
    title: string;
    source: string;
    at: number;
    author: InboxItem['author'];
    excerpt: string;
  }>,
): InboxItem {
  const focus = {
    kind: 'discussion',
    serverId: SERVER,
    id: `discussion-${input.id}`,
    messageId: input.id,
  } as const;
  return {
    key: `discussion:${SERVER}:${focus.id}:${input.id}`,
    producer: 'live',
    type: 'mention',
    view: 'mentions',
    title: input.title,
    context: null,
    createdAt: input.at,
    read: false,
    focus,
    pageRoute: resolveInboxItemPageRoute(focus),
    source: {
      kind: 'discussion',
      id: focus.id,
      serverId: SERVER,
      displayName: input.source,
    },
    author: input.author,
    excerpt: input.excerpt,
  };
}

/**
 * Needs you with a pending machine sign-in (`?scene=signIn|signInBusy|signInFailed`) beside a deletion reminder: the
 * real row and its Confirm sign-in through a fixture answer (confirmed after a beat, still running, or refused).
 */
function signInItems(now: number): InboxItem[] {
  const reminderFocus = { kind: 'managed_machine', serverId: SERVER, id: 'managed-gpu' } as const;
  const signInFocus = { kind: 'managed_machine', serverId: SERVER, id: 'managed-build' } as const;
  return [{
    key: 'sign-in:build', producer: 'live', type: 'approval', view: 'needs_you', title: t('machineSignIn.inboxTitle'),
    context: null, sourceLabel: 'Build box', createdAt: 0, read: false, focus: signInFocus,
    pageRoute: resolveInboxItemPageRoute(signInFocus),
    machineSignIn: { kind: 'managed_machine_sign_in_approval', serverId: SERVER, requesterAccountId: 'account-you',
      homeId: 'home-specimen', managedId: 'managed-build', operationId: 'operation-build', taskId: 'task-build' },
    source: { kind: 'managed_machine_sign_in', serverId: SERVER, id: 'sign-in:build' },
  }, {
    key: 'managed-machine:gpu', producer: 'live', type: 'blocked', view: 'needs_you', title: 'GPU runner',
    context: t('managedRetention.consequence.deleteAt', { time: formatAsOfTime(now + 26 * 60 * MINUTE) }),
    createdAt: now - 40 * MINUTE, read: false, focus: reminderFocus, pageRoute: resolveInboxItemPageRoute(reminderFocus),
    source: { kind: 'managed_machine', serverId: SERVER, id: 'managed-gpu' },
  }, {
    // A failing service's health notice: with the removal reminder it reads under Alerts, not as a blocked session.
    key: `notice:${SERVER}:health-orders`, producer: 'notice', type: 'blocked', view: 'needs_you', title: 'Orders API is failing',
    context: 'It stopped answering its health check on Build box. Open it to see the last log lines.',
    createdAt: now - 12 * MINUTE, read: false, focus: { kind: 'notice', id: 'health-orders', serverId: SERVER },
    pageRoute: resolveInboxItemPageRoute({ kind: 'notice', id: 'health-orders', serverId: SERVER }),
    source: { kind: 'account_notice', id: 'health-orders', serverId: SERVER, displayName: null },
  }];
}

function confirmFor(scene: InboxStatesSpecimenScene): InboxModel['confirmMachineSignIn'] {
  return () => new Promise<ActionExecuteResult>((resolve) => {
    if (scene === 'signInBusy') return;
    setTimeout(() => resolve(scene === 'signInFailed'
      ? { ok: false, errorCode: 'auth_request_expired', error: 'auth_request_expired' } : { ok: true, result: { ok: true } }), 1_200);
  });
}

/** A request the person approved whose effect then failed, as its receipt is stored. */
function failedStep(id: string, at: number, sessionId: string | null, facts: Readonly<Record<string, unknown>>) {
  const actionId = facts.actionId;
  const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'failed', createdAtMs: at - MINUTE, updatedAtMs: at,
    createdBy: { surface: 'agent', ...(sessionId ? { sessionId } : {}) }, requestedSurface: 'agent',
    executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' }, serverId: SERVER,
      accountId: 'account-you', actionId, requestId: id, ...(sessionId ? { sessionId } : {}) },
    decision: { kind: 'approve', decidedAtMs: at, authority: 'present_user' }, ...facts });
  return { id, isDecrypted: true as const, title: request.summary, header: buildApprovalRequestArtifactHeaderV1(request),
    body: JSON.stringify(request), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: at - MINUTE, updatedAt: at };
}

export const INBOX_SPECIMEN_BASKETS_CHECK = AutomationTriggerReferenceV1Schema.parse({
  automationId: 'baskets', triggerId: 'c0aecc53-6cca-4a2d-b103-f3d0947abedf',
});

const FELL = [62, 61, 63, 60, 62, 61, 58, 60, 62, 62, 63, 41];
const DAY = 86_400_000;

/** What the Home tells an encrypted Account: it can't read the number, its limit or what the View is called. */
function sealedNumberNotice(now: number, scope: ServerAccountScope | null) {
  const source = { kind: 'host', topic: 'notify_me', actionRequestId: 'specimen-sealed', open: { kind: 'data_view', artifactId: 'view-specimen-sealed', revision: 1 } } as const;
  const artifact = createAccountNoticeArtifactFixture({ id: 'specimen-sealed', createdAt: now - 16 * MINUTE, sourceServerId: scope?.serverId ?? SERVER,
    ...(scope ? { ownerAccountId: scope.accountId } : {}), header: { title: 'Your alert was reached', source, page: undefined, type: 'blocked' },
    body: JSON.stringify(AccountNoticeArtifactBodyV1Schema.parse({ v: 1, source, type: 'blocked', resolved: false })) });
  return { artifact, header: artifact.header };
}

/** Told by somebody else's check on a shared chart: a number past its limit, one that is back, and what an encrypted Account gets. */
function sharedNumberNotices(now: number, scope: ServerAccountScope | null) {
  const HOUR = 60 * MINUTE;
  const until = Math.floor(now / DAY) * DAY - DAY + 11 * HOUR;
  const notice = (id: string, event: 'noticed' | 'recovered', at: number, values?: readonly number[]) => {
    const source = { kind: 'host', topic: 'shared_chart_check', event, occurredAtMs: until, chartRef: { artifactId: `view-${id}` } } as const;
    const artifact = createAccountNoticeArtifactFixture({ id, createdAt: at, sourceServerId: scope?.serverId ?? SERVER,
      ...(scope ? { ownerAccountId: scope.accountId } : {}), header: { title: 'shared_chart_check', source, page: undefined, type: 'update' },
      body: JSON.stringify(AccountNoticeArtifactBodyV1Schema.parse({ v: 1, source, type: 'update', resolved: false, ...(values ? { metricCurve: {
        points: values.map((value, index) => ({ value, periodStart: until - (values.length - index) * HOUR, periodEnd: until - (values.length - 1 - index) * HOUR })),
        pointIndex: values.length - 1, limit: { value: 5, side: 'above' } } } : {}) })) });
    return { artifact, header: artifact.header };
  };
  return [
    notice('specimen-shared-told', 'noticed', now - 3 * HOUR, [2, 3, 2, 4, 3, 3, 12]),
    notice('specimen-shared-back', 'recovered', now - 4 * HOUR, [3, 2, 9, 11, 4]),
    notice('specimen-shared-sealed', 'noticed', now - 5 * HOUR),
  ];
}

/** Notices of numbers as the Home stores them: two that crossed need the person, one that is back is an update. `chartless` is one of a statement, which names its check and no chart. */
function numberNotices(now: number, scope: ServerAccountScope | null, chartless = false) {
  const today = Math.floor(now / DAY) * DAY;
  // The day the last point stands for, as its chart dates it.
  const day = new Intl.DateTimeFormat('en', { weekday: 'long', timeZone: 'UTC' }).format(today - DAY);
  const notice = (id: string, title: string, body: string, values: readonly number[], at: number, limit?: WorkflowMetricNoticeCurveV1['limit'], type: 'blocked' | 'update' = 'blocked') => {
    const source = { kind: 'host', topic: 'notify_me', actionRequestId: id, ...(chartless ? {} : { open: { kind: 'data_view', artifactId: `view-${id}`, revision: 1 } }),
      ...(id === 'specimen-baskets' ? { check: INBOX_SPECIMEN_BASKETS_CHECK } : {}) } as const;
    const artifact = createAccountNoticeArtifactFixture({ id, createdAt: at, sourceServerId: scope?.serverId ?? SERVER,
      ...(scope ? { ownerAccountId: scope.accountId } : {}), header: { title, body, source, page: undefined, type },
      body: JSON.stringify(AccountNoticeArtifactBodyV1Schema.parse({ v: 1, source, type, resolved: false, body, metricCurve: {
        points: values.map((value, index) => ({ value, periodStart: today - (values.length - index) * DAY, periodEnd: today - (values.length - 1 - index) * DAY })),
        pointIndex: values.length - 1, ...(limit ? { limit } : {}) } })) });
    return { artifact, header: artifact.header };
  };
  if (chartless) return [notice('specimen-baskets', 'Orders by customer takes long', `412 on ${day}. You wanted to know above 250.`, [180, 176, 190, 184, 201, 178, 188, 412], now - 4 * 60 * MINUTE, { value: 250, side: 'above' })];
  return [
    notice('specimen-baskets', 'Fewer baskets are bought', `41 on ${day}. You wanted to know below 50.`, FELL, now - 4 * 60 * MINUTE, { value: 50, side: 'below' }),
    notice('specimen-signups', 'Newsletter signups', `12 on ${day}, unlike the days before it.`, [31, 28, 34, 30, 37, 12], now - 5 * 60 * MINUTE),
    notice('specimen-refunds', 'Money paid back', `Back to 240 on ${day}. You wanted to know above 1,000.`, [120, 90, 1180, 1240, 240], now - 6 * 60 * MINUTE, { value: 1000, side: 'above' }, 'update'),
  ];
}

/** The person's own hourly check, in the words the Home stores: it went under its limit after an earlier dip on the day before (UTC). */
function hourlyNumberNotices(now: number, scope: ServerAccountScope | null) {
  const HOUR = 60 * MINUTE;
  const until = Math.floor(now / DAY) * DAY - DAY + 2 * HOUR;
  const source = { kind: 'host', topic: 'notify_me', actionRequestId: 'specimen-hourly', open: { kind: 'data_view', artifactId: 'view-specimen-hourly', revision: 1 } } as const;
  const points = [62, 61, 63, 60, 44, 61, 58, 41].map((value, index, all) => ({ value, periodStart: until - (all.length - index) * HOUR, periodEnd: until - (all.length - 1 - index) * HOUR }));
  const { title, body } = formatWorkflowMetricNotice({ name: 'Fewer baskets are bought', kind: 'threshold', latest: { ...points[7]!, value: '41' }, earlier: [{ ...points[4]!, value: '44' }],
    threshold: { side: 'below', limit: '50' }, clock: 'utc', now });
  const artifact = createAccountNoticeArtifactFixture({ id: 'specimen-hourly', createdAt: now - 4 * MINUTE, sourceServerId: scope?.serverId ?? SERVER,
    ...(scope ? { ownerAccountId: scope.accountId } : {}), header: { title, body, source, page: undefined, type: 'blocked' },
    body: JSON.stringify(AccountNoticeArtifactBodyV1Schema.parse({ v: 1, source, type: 'blocked', resolved: false, body,
      metricCurve: { points, pointIndex: 7, limit: { value: 50, side: 'below' } } })) });
  return [{ artifact, header: artifact.header }];
}

function buildModel(scene: InboxStatesSpecimenScene, scope: ServerAccountScope | null = null): InboxModel {
  const now = Date.now();
  const items: InboxItem[] = [
    mention({
      id: 'm-ben',
      title: 'Retry cap during deploys',
      source: 'payments',
      at: now - 14 * MINUTE,
      author: {
        name: 'Ben Ortiz',
        avatar: { id: `${SERVER}:account-ben`, imageUrl: null },
      },
      excerpt: '“@you ok to ship 5 with jitter?”',
    }),
    mention({
      id: 'm-mei',
      title: 'Support runbook',
      source: 'doc passage',
      at: now - 26 * 60 * MINUTE,
      author: {
        name: 'Mei Kato',
        avatar: { id: `${SERVER}:account-mei`, imageUrl: null },
      },
      excerpt: '“Legal wants the exact wording.”',
    }),
    mention({
      id: 'm-agent',
      title: 'Checkout UI retry states',
      source: 'checkout',
      at: now - 50 * 60 * MINUTE,
      author: { name: 'Daily coordinator' },
      excerpt: '“Can you confirm the webkit e2e run before I merge?”',
    }),
  ];
  const attention = createInboxAttentionFixture(SERVER);
  const signIn = SIGN_IN_SCENES.includes(scene);
  const machineCause = scene === 'machineCause' || scene === 'machineCauseRepaired';
  const accountCause = scene === 'accountCause' || scene === 'accountCauseSignedIn';
  const helpers = scene === 'helperQuestions' || scene === 'helperQuestionsOverview';
  const questions = helpers || scene === 'questions' || scene === 'questionsOldest' || machineCause || accountCause;
  const order = scene === 'questionsOldest' ? 'oldest' : undefined;
  const source = questions ? createQuestionAttentionFixture(now, helpers) : undefined;
  const overview = source ? buildActivityOverviewFromSource({ source, nowMs: now }) : undefined;
  const sessionPresentation = overview ? buildInboxSessionPresentation({ overview, order }) : {
    sessionsNeedingAttention: [], readySessions: [], markAllReadTargets: [], pendingRequestHydrationTargets: [],
  };
  const workGroups = source ? buildInboxWorkGroups({
    order, sessionEntries: sessionPresentation.sessionsNeedingAttention, workflowRuns: [], automationRuns: [],
    automationServerId: null, openApprovals: [], stalledSessions: [], landings: [], snoozed: [],
    resolveSession: id => source.sessionsById[id], resolveOriginRunId: () => null,
  }) : [];
  if (source) {
    items.splice(0, items.length, ...buildInboxItems({
      order, workGroups, sessionPresentation, workflowServerId: null,
      accountServerId: SERVER, notices: [], sessionsById: source.sessionsById,
    }));
  }
  const numbers = scene === 'number' || scene === 'numberBack' ? numberNotices(now, scope) : scene === 'numberCheck' ? numberNotices(now, scope, true) : scene === 'numberSealed' ? [sealedNumberNotice(now, scope)] : scene === 'numberHourly' ? hourlyNumberNotices(now, scope) : scene === 'numberShared' ? sharedNumberNotices(now, scope) : scene === 'way' ? [createWayNoticeFixture(now, scope)] : [];
  if (numbers.length > 0) {
    items.splice(0, items.length, ...buildInboxItems({ sessionPresentation, workGroups: [], workflowServerId: null,
      accountServerId: scope?.serverId ?? SERVER, notices: numbers }));
  }
  if (scene === 'managedComputer') {
    const artifact = createAccountNoticeArtifactFixture({ sourceServerId: SERVER, createdAt: now - 14 * MINUTE, header: {
      title: 'A computer didn’t come back after a restart', page: undefined,
      source: { kind: 'host', topic: 'managed_computer', cause: 'missed_restart', target: { kind: 'machine', id: 'specimen-computer' } },
    } });
    const notice = { artifact, header: artifact.header };
    const repeated = createAccountNoticeArtifactFixture({ id: 'specimen-repeated-notice', sourceServerId: SERVER, createdAt: now - 20 * MINUTE, header: {
      title: 'A computer restarted too often', page: undefined,
      source: { kind: 'host', topic: 'managed_computer', cause: 'repeated_restarts', target: { kind: 'machine', id: 'specimen-second-computer' } },
    } });
    const repeatedNotice = { artifact: repeated, header: repeated.header };
    const repaired = createAccountNoticeArtifactFixture({ id: 'specimen-repaired-notice', sourceServerId: SERVER, createdAt: now - 25 * MINUTE, header: {
      title: 'A computer came back after automatic repair', type: 'update', page: undefined,
      source: { kind: 'host', topic: 'managed_computer', cause: 'automatic_repair_completed', target: { kind: 'machine', id: 'specimen-repaired-computer' } },
    } });
    const repairedNotice = { artifact: repaired, header: repaired.header };
    const monthly = createAccountNoticeArtifactFixture({ id: 'specimen-monthly-limit', sourceServerId: SERVER,
      createdAt: now - 40 * MINUTE, header: {
        title: 'Monthly provider limit reached', page: undefined,
        source: { kind: 'host', topic: 'managed_computer', cause: 'spending_limit',
          target: { period: 'month', serverId: SERVER, providerId: 'specimen-provider' } },
      },
    });
    const limit = createAccountNoticeArtifactFixture({ id: 'specimen-limit-notice', sourceServerId: SERVER, createdAt: now - 30 * MINUTE, header: {
      title: 'Daily cloud limit reached', page: undefined,
      source: { kind: 'host', topic: 'managed_computer', cause: 'spending_limit', target: { period: 'day', serverId: SERVER } },
    } });
    items.splice(0, items.length, ...buildInboxItems({
      sessionPresentation, workGroups: [], workflowServerId: null, accountServerId: SERVER,
      notices: [notice, repeatedNotice, repairedNotice, { artifact: limit, header: limit.header }, { artifact: monthly, header: monthly.header }],
      managedComputerNoticeNames: new Map([[notice, 'Workshop'], [repeatedNotice, 'Studio'], [repairedNotice, 'hetzner-vps']]),
    }));
  }
  if (scene === 'failedStep') {
    const refused = (at: number, errorCode: string, error: string) => ({ executedAtMs: at, ok: false, errorCode, error });
    const friendAt = now - 3 * MINUTE;
    const fileAt = now - 48 * MINUTE;
    const messageAt = now - 27 * 60 * MINUTE;
    items.splice(0, items.length, ...buildInboxItems({
      sessionPresentation, workGroups: [], workflowServerId: null, accountServerId: SERVER, notices: [],
      failedReceipts: [
        failedStep('failed-friend', friendAt, 'specimen-session', { actionId: 'friends.add', actionArgs: { uid: 'account-ben' },
          summary: 'Send Ben Ortiz a friend request', execution: refused(friendAt, 'provider-required', 'provider-required') }),
        failedStep('failed-target', fileAt, 'specimen-session', { actionId: 'session.message.send',
          actionArgs: { sessionId: 'specimen-worker', message: 'Ship it' },
          summary: 'Tell the checkout Session to ship version 5 with the new retry cap',
          execution: { ...refused(fileAt, 'approval_stale', 'approval_stale'), effectAttempted: false } }),
        failedStep('failed-unworded', messageAt, 'specimen-session', { actionId: 'friends.add', actionArgs: { uid: 'account-mei' },
          summary: 'Send Mei Kato a friend request', execution: refused(messageAt, 'action_failed', 'action_failed') }),
      ],
    }));
  }
  // A dev specimen: the screen reads only these fields for the Mentions view, so the rest of the model is omitted.
  return {
    ...attention,
    ...(source ? { source, sessionCandidates: overview?.candidates, order } : {}),
    ...(machineCause ? { sharedCauses: createMachineCauseFixture(now, scene === 'machineCauseRepaired') } : {}),
    items: signIn ? signInItems(now) : machineCause || accountCause ? items.filter(item => item.focus.id === 'builder-two') : items,
    confirmMachineSignIn: confirmFor(scene),
    executionRunAttention: {
      loading: false,
      failed: scene === 'failed',
      retry: () => {},
    },
    openApprovals: [],
    dismissFailedReceipt: () => {},
    openUsageNotices: [],
    ...(numbers.length > 0 ? { accountNotices: numbers } : {}),
    friendRequests: [],
    actionOperationEntries: [],
    sessionPresentation,
    targetBySessionAddress: new Map(),
    pendingReadKeys: new Set(),
    readUnavailableReasonBySessionAddress: new Map(),
    markAllReadUnavailableReason: null,
    markAllPending: false,
    isLoading: false,
    hasPrimaryAttention: questions && items.length > 0,
    showCaughtUp: false,
    workGroups,
    spansHomes: false,
    markRead: async () => new Map(),
    resolveActionOperation: () => {},
    settle: async () => {},
    setReminder: async () => {},
  } as unknown as InboxModel;
}

/** The Run list of the specimen's Sessions, which names the helpers that ask. The rows read it once it is served. */
function useHelperQuestionRuns(enabled: boolean): boolean {
  const [served, setServed] = React.useState(false);
  React.useEffect(() => {
    if (!enabled) return;
    const stops = [...new Set(HELPER_QUESTION_RUNS.map(({ sessionId }) => sessionId))].map(sessionId => subscribeRunningExecutionRunRoster(
      { serverId: SERVER, sessionId }, () => {}, async () => HELPER_QUESTION_RUNS.filter(row => row.sessionId === sessionId).map(row => row.run)));
    setServed(true);
    return () => { for (const stop of stops) stop(); };
  }, [enabled]);
  return served;
}

export function InboxStatesSpecimen(
  props: Readonly<{
    scene: InboxStatesSpecimenScene;
    /** A shared cause's own detail instead of the list it stands in. */
    detail?: boolean;
    focusedItem?: InboxItemFocus;
  }>,
) {
  const accountCause = props.scene === 'accountCause' || props.scene === 'accountCauseSignedIn';
  const accountCauses = useAccountCauseFixture(accountCause ? props.scene === 'accountCause' ? 'signedOut' : 'signedIn' : null);
  const scope = useActiveServerAccountScope();
  const built = React.useMemo(() => buildModel(props.scene, scope), [props.scene, scope]);
  const model = React.useMemo(() => accountCause ? { ...built, sharedCauses: accountCauses } : built, [accountCause, accountCauses, built]);
  const machineCause = props.scene === 'machineCause' || props.scene === 'machineCauseRepaired';
  useMachineCauseNames(machineCause);
  const helpers = props.scene === 'helperQuestions' || props.scene === 'helperQuestionsOverview';
  const helpersNamed = useHelperQuestionRuns(helpers);
  const needsYou = props.scene === 'number' || props.scene === 'numberHourly' || props.scene === 'numberCheck' || props.scene === 'numberSealed' || props.scene === 'way' || props.scene === 'questions' || props.scene === 'questionsOldest' || SIGN_IN_SCENES.includes(props.scene);
  if (props.detail && model.sharedCauses[0]) return <InboxCauseDetail cause={model.sharedCauses[0]} />;
  if (helpers && !helpersNamed) return null;
  // The same rows as a Project's Overview draws them, each on its own card.
  if (props.scene === 'helperQuestionsOverview') {
    return <ItemList>{model.workGroups.flatMap(group => group.items).map(item => <ResultSheet key={item.key}><InboxWorkItemRow item={item} spansHomes={false}
      workflowServerId={null} identityDisplay="agentLogo" presentation="popover" placeInHeader navigate={() => {}} settle={async () => {}} setReminder={async () => {}} /></ResultSheet>)}</ItemList>;
  }
  // The question scenes are read as the Inbox page draws them: its rows in the page's own sheets.
  if (machineCause || accountCause || helpers || props.scene === 'questions' || props.scene === 'questionsOldest') {
    return <InboxContentList testID="inbox-states.list" pageColumn="wide" model={model} presentation="screen" view="needs_you" header={null} focusedItem={props.focusedItem} />;
  }
  return <InboxContentList testID="inbox-states.list" pageColumn="wide" model={model} presentation="screen" view={props.scene === 'managedComputer' || props.scene === 'failedStep' || props.scene === 'numberBack' || props.scene === 'numberShared' ? 'updates' : needsYou ? 'needs_you' : 'mentions'} header={null} focusedItem={props.focusedItem} />;
}
