import * as React from 'react';
import type { WorkflowFailurePolicy } from '@happier-dev/protocol/workflows/workflowV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { ActionConfirmationReviewFacts } from '@/components/approvals/ActionConfirmationReview';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { openActionOperationDetail } from '@/components/inbox/actionOperations/openActionOperationDetail';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { MainScreenHeader } from '@/components/navigation/shell/MainScreenHeader';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { resolveTriggerEditorHref } from '@/components/workflows/triggers/triggerEditorDestination';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { resolveMachineAvailabilityReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import type { MachineUpdatesScope } from '../security/machineUpdatesActions';
import {
  fleetRolloutCandidates,
  type FleetUpdatesRow,
} from './machineFleetUpdates';
import { MachineFleetUpdatesTable } from './MachineFleetUpdatesTable';
import { useFleetUpdates } from './useFleetUpdates';
import { useMachineFleetRollout } from './useMachineFleetRollout';

const s = 'machineFleetUpdates' as const;

/**
 * A few machines are named, in the reader's language; a fleet's many are counted (their rows name them). One rule
 * for the page's count line and every machine list in the rollout.
 */
function nameOrCount(
  names: readonly string[],
  named: (names: string) => string,
  counted: (count: number) => string,
): string {
  return names.length > 2 ? counted(names.length) : named(joinList(names));
}

const countMachines = (count: number) => t('allMachines.machinesCount', { count });

/** The count line's offline part (lab fUpd "build-01 offline since 14:02"): one Machine with when it was last seen. */
function describeOffline(rows: readonly FleetUpdatesRow[], offline: readonly string[]): string {
  const since = offline.length === 1 ? rows.find((row) => row.online === false)?.offlineSince ?? null : null;
  if (since !== null) return t(`${s}.offlineSince`, { name: offline[0]!, time: formatAsOfTime(since) });
  return nameOrCount(offline, (names) => t(`${s}.offlineNamed`, { names }), (count) => t(`${s}.offlineCount`, { count }));
}

/**
 * Machines → Updates (pfc-redesign fUpd, flow 10): operating-system packages waiting on each Machine of this Home,
 * from the facts each Machine pushes, and one reviewed rollout to the ones that have them, now or as a Workflow later.
 */
export function MachineFleetUpdatesView() {
  const router = useRouter();
  const { serverId } = useActiveServerSnapshot();
  const { machines, rows, summary } = useFleetUpdates(serverId);

  const [reviewing, setReviewing] = React.useState(false);
  const [scope, setScope] = React.useState<MachineUpdatesScope>('security');
  const [failurePolicy, setFailurePolicy] =
    React.useState<WorkflowFailurePolicy>('fail_stop');
  const [restartIfNeeded, setRestartIfNeeded] = React.useState(true);
  const [when, setWhen] = React.useState<'now' | 'later'>('now');
  const onSettled = React.useCallback(() => {}, []);
  const { rollout, confirmation, prepare, start, cancel } =
    useMachineFleetRollout({ serverId, onSettled });
  const candidates = fleetRolloutCandidates(rows, scope);

  const close = React.useCallback(() => {
    cancel();
    setReviewing(false);
  }, [cancel]);
  const openApproval = (artifactId: string) =>
    router.push(buildApprovalHref(artifactId, serverId) as never);
  const openMachine = (machineId: string) =>
    router.push(
      machinePageHref({
        door: 'rail',
        target: { serverId, machineId },
        tab: { id: 'security' },
      }) as never,
    );

  const onStart = async () => {
    const targetIds = new Set(
      rollout.kind === 'review'
        ? rollout.targets.map((target) => target.machine.machineId)
        : [],
    );
    const definitionId = await start({
      others: machines.filter((machine) => !targetIds.has(machine.machineId)),
      failurePolicy,
      restartIfNeeded,
      later: when === 'later',
      title: t(
        scope === 'security'
          ? `${s}.workflowTitleSecurity`
          : `${s}.workflowTitleAll`,
      ),
    });
    if (definitionId) {
      setReviewing(false);
      router.push(
        resolveTriggerEditorHref({
          serverId,
          workflowDefinitionId: definitionId,
        }) as never,
      );
    }
  };

  // The count line under the page's purpose (lab fUpd): the fleet once, from the rows' own facts.
  const status =
    summary.machines === 0
      ? null
      : [
          summary.checked === 0
            ? t(`${s}.notChecked`)
            : summary.checked < summary.machines
              ? t(`${s}.statusPartial`, { count: summary.withUpdates, checked: summary.checked, total: summary.machines })
              : t(`${s}.statusWith`, { count: summary.withUpdates, total: summary.machines }),
          // A Machine checks only when asked: nothing checked yet says the one way to get a check (its row opens the
          // Machine's Security, which checks on open), while one of them is online to answer.
          summary.checked === 0 && rows.some((row) => row.online === true)
            ? t(`${s}.notCheckedHint`)
            : null,
          summary.security > 0
            ? t(`${s}.security`, { count: summary.security })
            : null,
          summary.restarts > 0
            ? t(`${s}.restarts`, { count: summary.restarts })
            : null,
          summary.offline.length > 0 ? describeOffline(rows, summary.offline) : null,
        ];

  const showReview = reviewing || rollout.kind !== 'idle';
  // The head, the review and the table share one page column (lab fUpd), as the Machines index does; the page's
  // ItemList is the scroller the table windows its rows in.
  return (
    <ItemList pageColumn="wide"><CoreCollectionScope renderPageScroller={passThroughPageScroller}>
    <PageContentColumn>
      <MainScreenHeader
        testID="machines.updates.header"
        title={t(`${s}.title`)}
        alwaysShowTitle
        description={t(`${s}.description`)}
        {...(status ? { count: status } : {})}
        actions={
          // Offered only while a Machine has something to roll out; the count line says when none does.
          showReview || fleetRolloutCandidates(rows, 'all').length === 0 ? undefined : (
            <RoundButton
              testID="machines.updates.review"
              size="small"
              title={t(`${s}.reviewRollout`)}
              onPress={() => setReviewing(true)}
            />
          )
        }
      />
      {showReview ? (
        <FleetRolloutReview
          rollout={rollout}
          scope={scope}
          onScope={setScope}
          candidates={candidates}
          offline={summary.offline}
          failurePolicy={failurePolicy}
          onFailurePolicy={setFailurePolicy}
          restartIfNeeded={restartIfNeeded}
          onRestartIfNeeded={setRestartIfNeeded}
          when={when}
          onWhen={setWhen}
          confirmation={confirmation}
          serverId={serverId}
          onPrepare={() => {
            void prepare(scope, candidates);
          }}
          onStart={() => {
            void onStart();
          }}
          onClose={close}
          onOpenApproval={openApproval}
          onOpenOperation={(operationId) =>
            openActionOperationDetail({ serverId, operationId })
          }
        />
      ) : null}
      {machines.length === 0 ? (
        <EmptyState
          testID="machines.updates.empty"
          layout="page"
          scene="noMachines"
          title={t(`${s}.emptyTitle`)}
          subtitle={t(`${s}.emptyBody`)}
        />
      ) : (
        <MachineFleetUpdatesTable
          testID="machines.updates.list"
          rows={rows}
          onOpen={openMachine}
        />
      )}
    </PageContentColumn>
    </CoreCollectionScope></ItemList>
  );
}

function passThroughPageScroller(children: React.ReactNode): React.ReactNode {
  return children;
}

function FleetRolloutReview(
  props: Readonly<{
    rollout: ReturnType<typeof useMachineFleetRollout>['rollout'];
    scope: MachineUpdatesScope;
    onScope: (scope: MachineUpdatesScope) => void;
    candidates: readonly FleetUpdatesRow[];
    offline: readonly string[];
    failurePolicy: WorkflowFailurePolicy;
    onFailurePolicy: (policy: WorkflowFailurePolicy) => void;
    restartIfNeeded: boolean;
    onRestartIfNeeded: (value: boolean) => void;
    when: 'now' | 'later';
    onWhen: (when: 'now' | 'later') => void;
    confirmation: ReturnType<typeof useMachineFleetRollout>['confirmation'];
    serverId: string;
    onPrepare: () => void;
    onStart: () => void;
    onClose: () => void;
    onOpenApproval: (artifactId: string) => void;
    onOpenOperation: (operationId: string) => void;
  }>,
) {
  const { rollout } = props;
  if (rollout.kind === 'rolling' || rollout.kind === 'settled') {
    const settled = rollout.kind === 'settled' ? rollout.state : null;
    const failure = rollout.kind === 'settled' ? rollout.failure : undefined;
    return (
      <ItemGroup surface="none">
        <SurfaceStateCard
          testID="machines.updates.progress"
          kind={
            settled === null
              ? 'loading'
              : settled === 'succeeded'
                ? 'success'
                : 'error'
          }
          layout="inline"
          size="line"
          title={
            settled === null
              ? t(`${s}.rollingOut`, { count: rollout.count })
              : settled === 'succeeded'
                ? t(`${s}.rolledOut`, { count: rollout.count })
                : resolveMachineAvailabilityReasonCopy(failure?.errorCode)
                  ?? resolveActionExecutionErrorMessage(failure, t(`${s}.rolloutFailed`), { closedCodesOnly: true })
          }
          diagnosticCode={failure?.errorCode}
          action={{
            label: t(`${s}.showDetails`),
            onPress: () => props.onOpenOperation(rollout.operationId),
          }}
          secondaryAction={
            settled === null
              ? undefined
              : { label: t('common.close'), onPress: props.onClose }
          }
        />
      </ItemGroup>
    );
  }
  if (rollout.kind === 'failed') {
    const { failure } = rollout;
    const workflowProblem = failure instanceof WorkflowActionError
      ? resolveWorkflowProblemPresentation(failure) : null;
    const diagnosticCode = failure instanceof WorkflowActionError ? failure.rawCode : failure.errorCode;
    return (
      <ItemGroup surface="none">
        <SurfaceStateCard
          testID="machines.updates.failed"
          kind="error"
          layout="inline"
          size="line"
          title={
            workflowProblem?.message ?? (rollout.machine
              ? t(`${s}.prepareFailed`, { machine: rollout.machine })
              : t(`${s}.rolloutFailed`))
          }
          diagnosticCode={diagnosticCode ?? undefined}
          action={{ label: t('common.close'), onPress: props.onClose }}
        />
      </ItemGroup>
    );
  }
  const reviewed =
    rollout.kind === 'review' || rollout.kind === 'starting'
      ? rollout.targets
      : null;
  const approval =
    rollout.kind === 'preparing' || rollout.kind === 'starting'
      ? rollout.approval
      : null;
  const busy = rollout.kind === 'preparing' || rollout.kind === 'starting';
  const reach =
    props.candidates.length === 0
      ? t(`${s}.noneToRollOut`)
      : [
          nameOrCount(props.candidates.map((row) => row.name), (names) => names, countMachines),
          props.offline.length > 0
            ? nameOrCount(
                props.offline,
                (names) => t(`${s}.skippedOffline`, { names }),
                (count) => t(`${s}.offlineCount`, { count }),
              )
            : null,
        ]
          .filter(Boolean)
          .join(' · ');
  return (
    <>
      <ItemGroup
        testID="machines.updates.rollout"
        title={t(`${s}.rolloutTitle`)}
        description={t(`${s}.rolloutDescription`)}
      >
        <SegmentedChoiceItem
          testID="machines.updates.scope"
          testIDPrefix="machines.updates.scope"
          title={t(`${s}.whichUpdates`)}
          subtitle={reviewed ? undefined : reach}
          disabled={reviewed !== null || busy}
          value={props.scope}
          onChange={props.onScope}
          options={[
            { id: 'security', label: t(`${s}.securityOnly`) },
            { id: 'all', label: t(`${s}.allUpdates`) },
          ]}
        />
        {rollout.kind === 'preparing' ? (
          <Item
            testID="machines.updates.preparing"
            title={t(`${s}.preparing`, { machine: rollout.machine })}
            loading
            showChevron={false}
          />
        ) : null}
        {reviewed?.map((target) => (
          <Item
            key={target.machine.machineId}
            testID={`machines.updates.planned.${target.machine.machineId}`}
            title={target.machine.name}
            subtitle={joinList(target.packages.map((item) => item.name))}
            detail={t(`${s}.packages`, { count: target.packages.length })}
            showChevron={false}
          />
        ))}
        {rollout.kind === 'review' && rollout.nothing.length > 0 ? (
          <Item
            testID="machines.updates.nothing"
            title={t(`${s}.nothingOn`, { names: nameOrCount(rollout.nothing, (names) => names, countMachines) })}
            showChevron={false}
            mode="info"
          />
        ) : null}
        {approval ? (
          <ActionApprovalPendingNotice
            testID="machines.updates.approval"
            message={t(`${s}.approvalWaiting`)}
            onOpenApproval={() => props.onOpenApproval(approval.artifactId)}
          />
        ) : null}
      </ItemGroup>
      {reviewed ? (
        <ItemGroup testID="machines.updates.order" title={t(`${s}.orderTitle`)}>
          <SegmentedChoiceItem
            testID="machines.updates.how"
            testIDPrefix="machines.updates.how"
            title={t(`${s}.how`)}
            subtitle={t(`${s}.oneAtATime`)}
            disabled={busy}
            value={props.failurePolicy}
            onChange={props.onFailurePolicy}
            options={[
              { id: 'fail_stop', label: t(`${s}.stopOnFailure`) },
              { id: 'collect_outcomes', label: t(`${s}.keepGoing`) },
            ]}
          />
          <Item
            testID="machines.updates.restart"
            title={t(`${s}.restartsTitle`)}
            subtitle={t(`${s}.restartIfNeeded`)}
            showChevron={false}
            rightElement={
              <Switch
                value={props.restartIfNeeded}
                disabled={busy}
                onValueChange={props.onRestartIfNeeded}
              />
            }
          />
          <SegmentedChoiceItem
            testID="machines.updates.when"
            testIDPrefix="machines.updates.when"
            title={t(`${s}.when`)}
            subtitle={props.when === 'later' ? t(`${s}.laterNote`) : undefined}
            disabled={busy}
            value={props.when}
            onChange={props.onWhen}
            options={[
              { id: 'now', label: t(`${s}.now`) },
              { id: 'later', label: t(`${s}.later`) },
            ]}
          />
        </ItemGroup>
      ) : null}
      {props.confirmation ? (
        <ActionConfirmationReviewFacts
          actionId={props.confirmation.actionId}
          actionArgs={props.confirmation.actionArgs}
          summaryPlacement="host"
          preview={props.confirmation.preview}
          serverId={props.serverId}
          testID="machines.updates.confirmation"
        />
      ) : null}
      <ItemGroup surface="none">
        <SectionButtonRow>
          {reviewed ? (
            <RoundButton
              testID="machines.updates.start"
              size="small"
              title={
                props.when === 'later'
                  ? t(`${s}.saveForLater`)
                  : t(`${s}.rollOutTo`, { count: reviewed.length })
              }
              disabled={
                reviewed.length === 0 ||
                (rollout.kind === 'starting' && !props.confirmation)
              }
              loading={
                rollout.kind === 'starting' &&
                approval === null &&
                !props.confirmation
              }
              onPress={props.onStart}
            />
          ) : (
            <RoundButton
              testID="machines.updates.prepare"
              size="small"
              title={t(`${s}.prepare`, { count: props.candidates.length })}
              disabled={props.candidates.length === 0 || busy}
              loading={busy && approval === null}
              onPress={props.onPrepare}
            />
          )}
          <RoundButton
            testID="machines.updates.cancel"
            size="small"
            display="secondary"
            title={t('common.cancel')}
            onPress={props.onClose}
          />
        </SectionButtonRow>
      </ItemGroup>
    </>
  );
}
