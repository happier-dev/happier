import * as React from 'react';
import { CatalogueReadFailure } from '../CatalogueReadFailure.js';
import type { DatabaseStatsObservationV1, DatabaseStatsReadV1, DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import { DATABASE_ACTIVITY_CANCEL_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import {
  displayDatabaseStatementShape,
  Collection,
  useHappierCollection,
  type CollectionAnatomy,
  type CollectionField,
  type CollectionRowActions,
} from '@happier-dev/plugin-ui/components';
import { isPluginActionConfirmationDeclined, type PluginActionExecution } from '@happier-dev/plugin-ui/hostApi';
import {
  Action,
  ErrorState,
  FreshnessLine,
  ContentInset,
  Metric,
  Row,
  Stack,
  Text,
  usePluginTranslation,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import { useDatabaseAccess, type useDatabaseActivity, useWorkbenchInstance } from '../../hooks.js';
import { databaseActionSettlement } from '../../actionSettlement.js';
import { WORKBENCH_DISPLAY_PAGE_ROWS } from '../mount.js';
import { formatElapsed } from './format.js';

type ActivityObservation = Extract<
  DatabaseStatsObservationV1,
  { status: 'available'; group: 'activity' }
>;
type Session = ActivityObservation['data'][number];
type SessionView = Readonly<{
  session: Session;
  runningMs: number | null;
  blocking: number;
  waiting: boolean;
}>;
const sessionViewKey = (view: SessionView) => view.session.key;

export const ACTIVITY_READ: Extract<
  DatabaseStatsReadV1,
  { group: 'activity' }
> = {
  kind: 'stats.read',
  group: 'activity',
  selection: { page: { rows: WORKBENCH_DISPLAY_PAGE_ROWS, offset: 0 } },
};
const EMPTY_SET: ReadonlySet<string> = new Set();

/** A session held up by another session's lock. Rows, captions and the Connections split read this one fact. */
function isWaiting(session: Session): boolean {
  return session.blockingKeys.length > 0;
}

/** How long each session has run at the sample's own time, and who it holds up. */
export function projectActivity(
  observation: ActivityObservation,
): readonly SessionView[] {
  const blockedBy = new Map<string, number>();
  for (const session of observation.data) {
    for (const key of session.blockingKeys)
      blockedBy.set(key, (blockedBy.get(key) ?? 0) + 1);
  }
  const views = observation.data.map((session) => {
    const started = session.state === 'idle' ? undefined
      : session.state === 'idle in transaction' || session.state === 'idle in transaction (aborted)'
        ? session.transactionStartedAt
        : session.queryStartedAt ?? session.transactionStartedAt;
    const at = started ? Date.parse(started) : Number.NaN;
    return {
      session,
      runningMs: Number.isFinite(at)
        ? Math.max(0, observation.observedAtMs - at)
        : null,
      blocking: blockedBy.get(session.key) ?? 0,
      waiting: isWaiting(session),
    };
  });
  // Who holds others up leads; then the longest running.
  return views.sort(
    (a, b) =>
      b.blocking - a.blocking || (b.runningMs ?? -1) - (a.runningMs ?? -1),
  );
}

function stateWord({ session, waiting }: SessionView, translate: PluginTranslate): string {
  if (waiting) return translate('plugins.database.activity.waiting', 'Waiting');
  switch (session.state) {
    case 'active':
      return translate('plugins.database.activity.working', 'Working');
    case 'idle':
      return translate('plugins.database.activity.idle', 'Idle');
    case 'idle in transaction':
      return translate(
        'plugins.database.activity.idleInTransaction',
        'Idle in a transaction',
      );
    case 'idle in transaction (aborted)':
      return translate(
        'plugins.database.activity.aborted',
        'Idle in a failed transaction',
      );
    default:
      return (
        session.state ??
        translate('plugins.database.activity.unknown', 'Unknown')
      );
  }
}

/** What a session is waiting on, in words: PostgreSQL's wait class says it; the raw event name stays in the database. */
function waitText(view: SessionView, translate: PluginTranslate): string {
  const lock = view.session.locks?.find((item) => !item.granted);
  if (lock)
    return lock.relation
      ? translate('plugins.database.activity.lockOn', 'lock · {relation}', { relation: lock.relation })
      : translate('plugins.database.activity.waitRowLock', 'another session');
  switch (view.session.waitClass) {
    case undefined:
    case '':
    case 'Activity':
      return view.waiting ? translate('plugins.database.activity.waitRowLock', 'another session') : '—';
    case 'Lock':
      return translate('plugins.database.activity.waitLock', 'a lock');
    case 'LWLock':
      return translate('plugins.database.activity.waitInternalLock', 'the database’s internal locks');
    case 'IO':
      return translate('plugins.database.activity.waitDisk', 'disk');
    case 'Client':
      return translate('plugins.database.activity.waitClient', 'the app');
    case 'Timeout':
      return translate('plugins.database.activity.waitTimer', 'a timer');
    case 'IPC':
      return translate('plugins.database.activity.waitProcess', 'another database process');
    case 'BufferPin':
      return translate('plugins.database.activity.waitBuffer', 'a shared buffer');
    case 'Extension':
      return translate('plugins.database.activity.waitExtension', 'an extension');
    default:
      return view.session.waitClass;
  }
}

/**
 * The connections metric: how many sessions besides Happier's own, and how they split (working, waiting, idle, idle in a transaction). Activity and
 * the database Overview draw this one metric.
 */
export function ConnectionsMetric({ observation }: Readonly<{ observation: ActivityObservation }>) {
  const translate = usePluginTranslation();
  const sessions = observation.data;
  const counts = { working: 0, waiting: 0, idle: 0, transaction: 0 };
  for (const session of sessions) {
    if (isWaiting(session)) counts.waiting += 1;
    else if (session.state === 'active') counts.working += 1;
    else if (session.state?.startsWith('idle in transaction'))
      counts.transaction += 1;
    else if (session.state === 'idle') counts.idle += 1;
  }
  const breakdown = [
    counts.working
      ? translate('plugins.database.activity.nWorking', '{n} working', {
          n: String(counts.working),
        })
      : null,
    counts.waiting
      ? translate('plugins.database.activity.nWaiting', '{n} waiting', {
          n: String(counts.waiting),
        })
      : null,
    counts.idle
      ? translate('plugins.database.activity.nIdle', '{n} idle', {
          n: String(counts.idle),
        })
      : null,
    counts.transaction
      ? translate(
          'plugins.database.activity.nTransaction',
          '{n} idle in a transaction',
          { n: String(counts.transaction) },
        )
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Metric
      size="stat"
      showLabel
      label={observation.completeness.complete
        ? translate('plugins.database.activity.connections', 'Other connections')
        : translate('plugins.database.activity.connectionsSampled', 'Other connections sampled')}
      value={String(sessions.length)}
      {...(breakdown ? { caption: breakdown } : {})}
    />
  );
}

function Summary(props: Readonly<{ views: readonly SessionView[]; observation: ActivityObservation }>) {
  const translate = usePluginTranslation();
  const { complete } = props.observation.completeness;
  const longest = props.views.reduce<SessionView | null>(
    (held, view) =>
      view.runningMs !== null && view.runningMs > (held?.runningMs ?? -1)
        ? view
        : held,
    null,
  );
  const waiting = props.views.filter((view) => view.waiting).length;
  return (
    <Row gap="large" wrap>
      <ConnectionsMetric observation={props.observation} />
      {longest && longest.runningMs !== null ? (
        <Metric
          size="stat"
          showLabel
          label={complete
            ? translate('plugins.database.activity.longest', 'Longest running')
            : translate('plugins.database.activity.longestSampled', 'Longest running in this sample')}
          value={formatElapsed(longest.runningMs)}
          caption={stateWord(longest, translate)}
        />
      ) : null}
      <Metric
        size="stat"
        showLabel
        label={complete
          ? translate('plugins.database.activity.waitingOnLocks', 'Waiting on others')
          : translate('plugins.database.activity.waitingOnLocksSampled', 'Waiting on others in this sample')}
        value={String(waiting)}
      />
    </Row>
  );
}

function CancelActivity({ target, activityKey, queryStartedAt, refresh }: Readonly<{
  target: DatabaseTargetV1;
  activityKey: string;
  queryStartedAt: string;
  refresh: ReturnType<typeof useDatabaseActivity>['refresh'];
}>) {
  const t = usePluginTranslation();
  const [notice, setNotice] = React.useState<Readonly<{ text: string; disable?: boolean; execution?: never }>
    | Readonly<{ execution: PluginActionExecution; disable?: never }>
    | null>(null);
  const input = projectNativeJsonValueForTransport({
    target, operation: 'activity.cancel', activityKey, queryStartedAt,
  });
  return <Stack gap="small">
    <Action.Control
      action={databaseActionLocalIdV1(DATABASE_ACTIVITY_CANCEL_ACTION_ID_V1)}
      title={t('plugins.database.activity.cancel', 'Cancel activity')}
      // Quiet at rest on every working row; the Action's review says what cancelling does.
      variant="secondary"
      disabled={notice?.disable === true}
      reviewedInput={input}
      controller={{
        prepare: async () => ({ input }),
        onSettled(execution) {
          const settled = databaseActionSettlement(execution, 'activity.cancel');
          if (isPluginActionConfirmationDeclined(settled)) return;
          if (settled.status === 'pending') {
            setNotice({ text: t('plugins.database.activity.cancelPending', 'Waiting for approval.'), disable: true });
          } else if (settled.status === 'success' && settled.result.ok && settled.result.operation === 'activity.cancel') {
            const { status } = settled.result;
            setNotice({
              text: status === 'signal_sent' ? t('plugins.database.activity.cancelSent', 'Cancellation requested.')
                : status === 'activity_ended' ? t('plugins.database.activity.cancelEnded', 'This query has already ended.')
                : t('plugins.database.activity.cancelFailed', 'The database could not cancel this query.'),
              disable: status !== 'signal_failed',
            });
            if (status === 'signal_sent') void refresh();
          } else if ('code' in settled) {
            setNotice({ execution: settled });
          } else {
            setNotice({ text: t('plugins.database.activity.cancelUnconfirmed', 'Cancellation could not be confirmed.') });
          }
        },
      }}
    />
    {notice?.execution ? <Action.Failure execution={notice.execution} />
      : notice ? <Text tone="secondary" value={notice.text} /> : null}
  </Stack>;
}

export function ActivityView(props: Readonly<{
  targetKey: string;
  activity: ReturnType<typeof useDatabaseActivity>;
}>) {
  const translate = usePluginTranslation();
  const descriptor = useWorkbenchInstance().target(props.targetKey);
  const canCancel = useDatabaseAccess(props.targetKey, false).canWrite
    && descriptor.capabilities.some(capability => capability.operation === 'activity.cancel' && capability.available);
  const { activity } = props;
  const rowActions = React.useCallback(({ session }: SessionView): CollectionRowActions => {
    if (session.state !== 'active' || !session.queryStartedAt) return {};
    // On a narrow row the operation moves below the statement instead of squeezing it.
    return { accessoryWraps: true, accessory: <CancelActivity key={session.queryStartedAt}
      target={descriptor.target} activityKey={session.key} queryStartedAt={session.queryStartedAt} refresh={activity.refresh} /> };
  }, [activity.refresh, descriptor.target]);
  const observation = activity.observation;
  const available =
    observation?.status === 'available' && observation.group === 'activity'
      ? observation
      : null;
  const views = React.useMemo(
    () => (available ? projectActivity(available) : []),
    [available],
  );
  const model = useHappierCollection({
    items: views,
    keyOf: sessionViewKey,
    // Nothing opens from a row here; the record is the whole answer.
    openKey: null,
    onOpenChange: () => {},
  });
  const anatomy = React.useMemo<CollectionAnatomy<SessionView>>(() => {
    // How long it has run: the table's Running for column, and the list row's one trailing fact (lab activityp).
    const runningFor = (view: SessionView) => (
      <Text
        variant="body"
        tone={view.blocking > 0 ? 'warning' : 'neutral'}
        value={view.runningMs === null ? '—' : formatElapsed(view.runningMs)}
      />
    );
    const fields: CollectionField<SessionView>[] = [
      {
        key: 'running',
        title: translate('plugins.database.activity.runningFor', 'Running for'),
        minWidth: 100,
        priority: 2,
        align: 'end',
        render: runningFor,
      },
      {
        key: 'waiting',
        title: translate('plugins.database.activity.waitingOn', 'Waiting on'),
        minWidth: 120,
        priority: 1,
        align: 'end',
        render: (view) => (
          <Text
            variant="body"
            tone="secondary"
            value={waitText(view, translate)}
          />
        ),
      },
    ];
    // Who the session holds up, then what it runs: the list row's second line, and the rest of the table row's
    // title line, where a table draws no second line (a blocker never reads as a bare "Idle in a transaction").
    // The hold leads so a truncated statement never hides it.
    const holds = (view: SessionView): string | null =>
      view.blocking === 1
        ? translate('plugins.database.activity.blockingOne', 'Blocking 1 other')
        : view.blocking > 1
          ? translate(
              'plugins.database.activity.blocking',
              'Blocking {n} others',
              { n: String(view.blocking) },
            )
          : null;
    const statement = (view: SessionView) =>
      view.session.shape === undefined ? undefined : displayDatabaseStatementShape(view.session.shape);
    const hidden = (view: SessionView) => view.session.omittedTextReason === undefined ? null
      : translate('plugins.database.insights.shapeHiddenTitle', 'Statement text hidden');
    // The statement is code; what the session holds or waits on is words.
    const line = (view: SessionView, words: string | null) => {
      const shape = statement(view);
      const lead = [words, shape === undefined ? hidden(view) : null].filter(Boolean).join(' · ');
      if (shape === undefined) return lead || null;
      return <Text variant="meta" tone="secondary" numberOfLines={1}>
        {lead ? `${lead} · ` : null}<Text variant="code" tone="secondary">{shape}</Text>
      </Text>;
    };
    // The compact Collection row has no Waiting on column. Lead its byline
    // with the same wait reason before the statement can be truncated.
    const waits = (view: SessionView) =>
      [view.waiting ? waitText(view, translate) : null, holds(view)].filter(Boolean).join(' · ') || null;
    return {
      glyph: () => null,
      loadingGlyph: false,
      title: (view) => stateWord(view, translate),
      titleSuffix: (view) => line(view, holds(view)),
      byline: (view) => line(view, waits(view)),
      listFact: runningFor,
      fields,
      accessibilityLabel: (view) => [stateWord(view, translate),
        [waits(view), statement(view) ?? hidden(view)].filter(Boolean).join(' · ')].filter(Boolean).join(', '),
      columnTitles: {
        title: translate('plugins.database.activity.session', 'Session'),
      },
    };
  }, [translate]);
  if (observation?.status === 'unavailable') {
    if (observation.reason === 'unsupported_group') {
      return <ErrorState kind="unavailable" layout="line"
        title={translate('plugins.database.activity.unsupportedDatabase', 'Live activity isn’t available for this database.')} />;
    }
    if (observation.reason === 'visibility_restricted') {
      return <ErrorState kind="unavailable" layout="line"
        title={translate('plugins.database.activity.visibilityRestricted', 'This connection cannot read live activity.')} />;
    }
    if (observation.engineId === 'mysql' && observation.reason === 'instrumentation_disabled') {
      return <ErrorState kind="unavailable"
        title={translate('plugins.database.activity.instrumentationDisabled', 'Activity is unavailable')}
        details={translate('plugins.database.activity.performanceSchemaDisabled', 'MySQL Performance Schema is turned off.')} />;
    }
    return <ErrorState kind="unavailable" layout="line"
      title={translate('plugins.database.activity.unavailable', 'Live activity is unavailable right now.')} />;
  }
  const coverageReasons = available?.coverage.status === 'partial' ? available.coverage.reasons : [];
  const visibilityRestricted = coverageReasons.includes('visibility_restricted');
  const metadataUnavailable = available?.engineId === 'mysql' && coverageReasons.includes('instrumentation_disabled');
  if (!activity.supported) {
    return (
      <ContentInset>
        <Text
          tone="secondary"
          value={translate(
            'plugins.database.activity.unsupported',
            'Live activity isn’t available in this window.',
          )}
        />
      </ContentInset>
    );
  }
  const offlineReason = activity.offline
    ? translate('plugins.database.activity.machineOffline', 'The database’s machine is offline.')
    : undefined;
  if (!available && offlineReason) return <ErrorState kind="unavailable" title={offlineReason} />;
  if (!available && activity.error) {
    return (
      <CatalogueReadFailure layout="centered" error={activity.error} refresh={activity.refresh}
          title={translate('plugins.database.activity.failed', 'Activity could not be read')} />
    );
  }
  return (
    <Stack gap="large" grow>
      {available && (offlineReason || activity.error) ? (
        <FreshnessLine
          asOf={available.observedAtMs}
          tone="warning"
          reason={offlineReason ?? translate(
            'plugins.database.activity.stale',
            'These are the last numbers Happier saw',
          )}
          action={offlineReason ? undefined : {
            label: translate('plugins.database.retry', 'Try again'),
            onPress: activity.refresh,
          }}
        />
      ) : null}
      {visibilityRestricted ? <ErrorState kind="unavailable" layout="line"
        title={translate('plugins.database.activity.partialVisibility', 'Activity visibility is limited')} /> : null}
      {metadataUnavailable ? <ErrorState kind="unavailable"
        title={translate('plugins.database.activity.metadataUnavailable', 'Metadata lock activity is unavailable')}
        details={translate('plugins.database.activity.metadataInstrumentationDisabled', 'MySQL metadata lock instrumentation is turned off.')} /> : null}
      {available ? <ContentInset><Summary views={views} observation={available} /></ContentInset> : null}
      <Collection
        accessibilityLabel={translate(
          'plugins.database.activity.runningNow',
          'Running now',
        )}
        title={translate('plugins.database.activity.runningNow', 'Running now')}
        titleKind="section"
        // The sessions stand under their section's name, as Tables does (lab dbInsights-activity "Running now").
        header={(slots) => <ContentInset>{slots.title}</ContentInset>}
        model={model}
        anatomy={anatomy}
        presentation="table"
        {...(canCancel ? { useRowActions: rowActions } : {})}
        collapsedGroups={EMPTY_SET}
        loading={!available}
        empty={
          <ContentInset>
            <Text
              tone="secondary"
              value={visibilityRestricted
                ? translate('plugins.database.activity.noneVisible', 'No activity is visible to this connection.')
                : translate('plugins.database.activity.none', 'Nothing is running right now')}
            />
          </ContentInset>
        }
        minListWidth={420}
        minDetailWidth={320}
        preferredListRatio={1}
      />
    </Stack>
  );
}
