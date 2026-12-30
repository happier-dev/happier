import { CommunityListingVerificationControls } from './CommunityListingVerificationControls';
import * as React from 'react';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';

import {
  DetailsPaneHost,
  type DetailsPaneContent,
} from '@/components/appShell/panes/details/DetailsPaneHost';
import { confirmForCapturedAccount } from '@/components/settings/apiTokens/confirmForCapturedAccount';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { VirtualizedItemList } from '@/components/ui/lists/VirtualizedItemList';
import { CollectionRows } from '@/components/ui/lists/collection/CollectionList';
import { segmentVirtualizedRows } from '@/components/ui/lists/virtualizedRowSegments';
import { SelectionListFilterChips } from '@/components/ui/selectionList/SelectionListFilterChips';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useHomeAdministrationRead } from '@/hooks/home/useHomeAdministrationRead';
import { Modal } from '@/modal';
import { homeCommunityReportsRead } from '@/sync/engine/home/governance/homeCommunityReportsRead';
import {
  moderateCommunityIndex,
  type CommunityIndexModerationDecision,
  type CommunityIndexReportV1,
} from '@/sync/ops/home/communityIndexModerationOperations';
import { t } from '@/text';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';

import { HomeAdministrationSection } from './HomeAdministrationSection';
import { useHomeConsoleFeatures } from './HomeConsoleNavigation';
import { isHomeConsoleDestinationAvailable } from './homeConsoleDestinations';
import type { HomeAdministrationContext } from './homeAdministrationContext';
import { CommunityReportListing, useCommunityReportListing } from './CommunityReportListing';
import { homeGovernanceFailureNotice } from './homeGovernanceLabels';
import {
  communityReportKindLabel,
  openCommunityReportTriage,
} from './communityReportTriage';
import { requestCommunityRestrictionReason } from './requestCommunityRestrictionReason';

type ReportKind = CommunityIndexReportV1['kind'];
type DecisionOperation = Extract<CommunityIndexModerationDecision['operation'], 'restrict' | 'restore' | 'dismiss' | 'purge'>;

type ReportsRow = Readonly<{ key: string; render: () => React.ReactElement }>;

const REPORTS_CHUNK_SIZE = 12;

/** Show copyright notices and publisher appeals first in the queue. */
function isNotice(kind: ReportKind): boolean {
  return kind === 'copyright_dmca' || kind === 'appeal_counter_notice';
}

function decisionLabel(operation: DecisionOperation): string {
  switch (operation) {
    case 'restrict':
      return t('homeGovernance.communityReports.restrictAction');
    case 'restore':
      return t('homeGovernance.communityReports.restoreAction');
    case 'purge':
      return t('homeGovernance.communityReports.purgeAction');
    case 'dismiss':
      return t('homeGovernance.communityReports.dismissAction');
  }
}

const CommunityReportRow = React.memo(function CommunityReportRow(
  props: Readonly<{
    report: CommunityIndexReportV1;
    now: number;
    selected: boolean;
    onOpen: (reportId: string) => void;
  }>,
) {
  const { report, onOpen } = props;
  const open = React.useCallback(() => onOpen(report.id), [onOpen, report.id]);
  return (
    <Item
      testID={`home-community-reports-row:${report.id}`}
      title={report.title || report.slug}
      subtitle={[
        report.title ? report.slug : null,
        communityReportKindLabel(report.kind),
        report.status === 'triaged'
          ? t('homeGovernance.communityReports.triaged')
          : null,
        report.details,
      ]
        .filter((part): part is string => part !== null)
        .join(' · ')}
      detail={formatRelativeTimeShort(report.createdAt, props.now)}
      selected={props.selected}
      onPress={open}
    />
  );
});

/**
 * One report as the operator decides it: what was reported, the decisions this Home allows, and an
 * agent session to look into it. The report text is a stranger's words, so it is shown as text and
 * handed to an agent only fenced as untrusted input.
 */
function CommunityReportPane(
  props: Readonly<{
    report: CommunityIndexReportV1;
    context: HomeAdministrationContext;
    onChanged: () => void;
    readAt: number | null;
  }>,
) {
  const { report, context, onChanged } = props;
  const [listingOpen, setListingOpen] = React.useState(false);
  const lifetime = context.credentialLifetime;
  const [pending, setPending] = React.useState<DecisionOperation | null>(null);
  const inFlightRef = React.useRef(false);
  const canRequestDecision = context.mutationsAvailable && context.projection.capabilities.manageAccounts;
  const { result: reportedListing, retry: retryReportedListing, refreshIfVersionChanged } = useCommunityReportListing(
    listingOpen || canRequestDecision ? lifetime : null, report.id, props.readAt,
  );
  // The exact report read admits the actor against this publisher through Home's moderation policy.
  const canDecide = canRequestDecision && reportedListing?.kind === 'succeeded';
  const decisionFailure = canRequestDecision && reportedListing?.kind === 'failed' ? reportedListing.failure : null;
  const listingOperation = report.listingOperation;

  /** Asks for the audited reason first; a cancelled or blank reason sends nothing. */
  const decide = React.useCallback(
    async (operation: DecisionOperation) => {
      if (inFlightRef.current) return;
      const listing = report.title || report.slug;
      let reason: string | null | undefined;
      if (operation === 'restrict') {
        reason = await requestCommunityRestrictionReason(listing);
      } else {
        const prompt =
          operation === 'restore'
            ? {
                title: t('homeGovernance.communityReports.restoreTitle', { listing }),
                body: t('homeGovernance.communityReports.restoreBody'),
              }
            : operation === 'purge'
              ? {
                  title: t('homeGovernance.communityReports.purgeTitle', { listing }),
                  body: t('homeGovernance.communityReports.purgeBody'),
                }
              : {
                  title: t('homeGovernance.communityReports.dismissTitle'),
                  body: t('homeGovernance.communityReports.dismissBody'),
                };
        reason = (await Modal.prompt(prompt.title, prompt.body, {
          placeholder: t('homeGovernance.person.publicProfileReason'),
          confirmText: decisionLabel(operation),
        }))?.trim();
      }
      if (!reason) return;
      // Bind the decision to the credential current when the reason was given.
      const target = await confirmForCapturedAccount(
        {
          captureDestructiveTarget: () =>
            context.captureDestructiveTarget?.() ?? null,
        },
        async () => true,
      );
      if (!target) return;
      const decision: CommunityIndexModerationDecision =
        operation === 'dismiss'
          ? { operation, reportId: report.id, reason }
          : { operation, slug: report.slug, reason };
      inFlightRef.current = true;
      setPending(operation);
      try {
        const outcome = await moderateCommunityIndex({
          scope: target.scope,
          decision,
          ...(operation === 'purge' ? { approval: 'surface_confirmed' } : {}),
        });
        if (outcome.kind === 'succeeded') {
          announceAccessibilityMessage(
            `${decisionLabel(operation)}. ${t('common.success')}`,
          );
          onChanged();
          return;
        }
        if (outcome.kind === 'approval_pending') {
          context.requestApproval?.(outcome.artifactId);
          return;
        }
        if (isActionApprovalDeclinedErrorCode(outcome.failure.code)) return;
        const notice = homeGovernanceFailureNotice(outcome.failure, {
          effect: 'write',
        });
        await Modal.alertAsync(notice.title, notice.body);
        // The refusal is itself evidence the queue moved under us.
        onChanged();
      } finally {
        inFlightRef.current = false;
        setPending(null);
      }
    },
    [context, onChanged, report.id, report.slug, report.title],
  );

  const triage = React.useCallback(() => {
    const lifetime = context.credentialLifetime;
    if (!lifetime) return;
    void openCommunityReportTriage(report, lifetime);
  }, [context.credentialLifetime, report]);

  const busy = pending !== null;
  return (
    <ItemList>
      <ItemGroup testID="home-community-report-pane">
        <Item
          title={communityReportKindLabel(report.kind)}
          subtitle={report.details}
          subtitleLines={0}
          showChevron={false}
          mode="info"
        />
      </ItemGroup>
      {lifetime ? (
        <>
          <ItemGroup>
            <Item
              testID="home-community-report-listing"
              title={t('capabilities.store.listingLabel')}
              subtitle={report.slug}
              selected={listingOpen}
              onPress={() => setListingOpen(open => !open)}
            />
          </ItemGroup>
          {listingOpen ? <CommunityReportListing lifetime={lifetime} reportId={report.id}
            result={reportedListing} retry={retryReportedListing} refreshIfVersionChanged={refreshIfVersionChanged} /> : null}
        </>
      ) : null}
      <ItemGroup>
        <Item
          testID="home-community-report-triage"
          icon={<Icon name="sparkle" />}
          title={t('homeGovernance.communityReports.triage')}
          subtitle={t('homeGovernance.communityReports.triageDescription')}
          subtitleLines={0}
          onPress={() => {
            void triage();
          }}
        />
      </ItemGroup>
      <ItemGroup
        title={t('homeGovernance.communityReports.decision')}
        surface="none"
      >
        {canRequestDecision && !reportedListing ? (
          <ItemLoadStateRows accessibilityLabel={t('homeGovernance.loading')} state={{ kind: 'loading' }} rows={1} />
        ) : canDecide ? (
          <SectionButtonRow
            footnote={
              listingOperation === 'restore'
                ? t('homeGovernance.communityReports.restoreConsequence')
                : listingOperation === 'restrict'
                  ? t('homeGovernance.communityReports.restrictConsequence')
                  : undefined
            }
          >
            {listingOperation === 'restore' ? (
              <RoundButton
                testID="home-community-report-restore"
                size="small"
                display="default"
                title={t('homeGovernance.communityReports.restore')}
                disabled={busy}
                loading={pending === 'restore'}
                onPress={
                  busy
                    ? undefined
                    : () => {
                        void decide('restore');
                      }
                }
              />
            ) : listingOperation === 'restrict' ? (
              <RoundButton
                testID="home-community-report-restrict"
                size="small"
                display="default"
                title={t('homeGovernance.communityReports.restrict')}
                disabled={busy}
                loading={pending === 'restrict'}
                onPress={
                  busy
                    ? undefined
                    : () => {
                        void decide('restrict');
                      }
                }
              />
            ) : null}
            <RoundButton
              testID="home-community-report-dismiss"
              size="small"
              display="secondary"
              title={t('homeGovernance.communityReports.dismiss')}
              disabled={busy}
              loading={pending === 'dismiss'}
              onPress={
                busy
                  ? undefined
                  : () => {
                      void decide('dismiss');
                    }
              }
            />
            <ItemRowActions
              title={report.title || report.slug}
              overflowOnly
              overflowTriggerTestID="home-community-report-more"
              actions={[{
                id: 'home-community-report-purge',
                title: t('homeGovernance.communityReports.purge'),
                icon: 'trash',
                destructive: true,
                disabled: busy,
                onPress: () => { void decide('purge'); },
              }]}
            />
          </SectionButtonRow>
        ) : (
          <SurfaceStateCard
            testID="home-community-report-decision-unavailable"
            kind="denied"
            size="line"
            title={t('homeGovernance.communityReports.decisionUnavailable')}
            reason={decisionFailure && !listingOpen ? homeGovernanceFailureNotice(decisionFailure, { effect: 'read' }).body : undefined}
            action={decisionFailure?.retryable && !listingOpen ? { label: t('common.retry'), onPress: retryReportedListing } : undefined}
          />
        )}
      </ItemGroup>
    </ItemList>
  );
}

function CommunityReportsQueue(
  props: Readonly<{
    context: HomeAdministrationContext;
    header?: React.ReactNode;
    reportId?: string;
  }>,
) {
  const { context } = props;
  const { snapshot: readSnapshot, refresh } = useHomeAdministrationRead(
    homeCommunityReportsRead,
    context.scope,
  );
  const snapshot = readSnapshot ?? homeCommunityReportsRead.initial;
  const [openId, setOpenId] = React.useState<string | null>(
    props.reportId ?? null,
  );
  React.useEffect(() => {
    setOpenId(props.reportId ?? null);
  }, [props.reportId]);
  const closeReport = React.useCallback(() => setOpenId(null), []);
  const reports = snapshot.data?.reports ?? null;
  const openReport =
    openId === null
      ? null
      : (reports?.find((report) => report.id === openId) ?? null);
  const addressedReportMissing = openId !== null && openId === props.reportId
    && reports !== null && !snapshot.failure && openReport === null;
  // The one decision a restricted listing still offers is Restore; the queue holds open work only.
  const restricted = React.useMemo(
    () => reports?.filter((report) => report.listingOperation === 'restore') ?? [],
    [reports],
  );
  const [restrictedChosen, setRestrictedChosen] = React.useState(false);
  // The last one restored takes the filter with it, so the queue never stays empty behind a chip.
  const restrictedOnly = restrictedChosen && restricted.length > 0;

  const rows = React.useMemo<readonly ReportsRow[]>(() => {
    // Ages are read when the queue is read; the next read moves them on.
    const now = Date.now();
    if (reports === null) {
      if (snapshot.failure) {
        const notice = homeGovernanceFailureNotice(snapshot.failure, {
          effect: 'read',
        });
        return [
          {
            key: 'failed',
            render: () => (
              <ItemGroup surface="none">
                <ItemLoadStateRows
                  testID="home-community-reports-failed"
                  state={{
                    kind: 'failed',
                    reason: notice.body,
                    onRetry: snapshot.failure?.retryable ? refresh : undefined,
                  }}
                />
              </ItemGroup>
            ),
          },
        ];
      }
      return [
        {
          key: 'loading',
          render: () => (
            <ItemGroup surface="none">
              <ItemLoadStateRows
                testID="home-community-reports-loading"
                state={{ kind: 'loading' }}
                rows={4}
                accessibilityLabel={t('homeGovernance.loading')}
              />
            </ItemGroup>
          ),
        },
      ];
    }
    if (reports.length === 0) {
      return [
        {
          key: 'empty',
          render: () => (
            <ItemGroup surface="none">
              <SurfaceStateCard
                testID="home-community-reports-empty"
                kind="empty"
                size="line"
                title={t('homeGovernance.communityReports.emptyTitle')}
                reason={t('homeGovernance.communityReports.emptyBody')}
              />
            </ItemGroup>
          ),
        },
      ];
    }
    const shown = restrictedOnly ? restricted : reports;
    const groups = [
      {
        id: 'notices',
        title: t('homeGovernance.communityReports.noticesTitle'),
        description: t('homeGovernance.communityReports.noticesDescription'),
        items: shown.filter((report) => isNotice(report.kind)),
      },
      {
        id: 'reports',
        title: t('homeGovernance.communityReports.reportsTitle'),
        description: t('homeGovernance.communityReports.reportsDescription'),
        items: shown.filter((report) => !isNotice(report.kind)),
      },
    ];
    const result: ReportsRow[] = [];
    for (const group of groups) {
      if (group.items.length === 0) continue;
      for (const segment of segmentVirtualizedRows(
        group.items,
        REPORTS_CHUNK_SIZE,
      )) {
        const { items, first, last } = segment;
        result.push({
          key: `${group.id}:${items[0]!.id}`,
          render: () => (
            <ItemGroup
              testID={first ? `home-community-reports-${group.id}` : undefined}
              title={first ? group.title : undefined}
              description={first ? group.description : undefined}
              surface="none"
              virtualizedSegment={{ first, last }}
            >
              <CollectionRows continued={!last}>
                {items.map((report) => (
                  <CommunityReportRow
                    key={report.id}
                    report={report}
                    now={now}
                    selected={report.id === openId}
                    onOpen={setOpenId}
                  />
                ))}
              </CollectionRows>
            </ItemGroup>
          ),
        });
      }
    }
    return result;
  }, [reports, restricted, restrictedOnly, snapshot.failure, refresh, openId]);

  const renderRow = React.useCallback(
    ({ item }: Readonly<{ item: ReportsRow }>) => item.render(),
    [],
  );

  const details = React.useMemo<DetailsPaneContent | null>(
    () =>
      openReport
        ? {
            header: {
              title: openReport.title || openReport.slug,
              subtitle: [
                ...(openReport.title ? [openReport.slug] : []),
                communityReportKindLabel(openReport.kind),
                formatRelativeTimeShort(openReport.createdAt, Date.now()),
              ].join(' · '),
            },
            content: (
              <CommunityReportPane
                key={openReport.id}
                report={openReport}
                context={context}
                onChanged={refresh}
                readAt={snapshot.readAt}
              />
            ),
          }
        : addressedReportMissing
          ? {
              header: { title: t('homeGovernance.communityReports.title') },
              content: (
                <ItemList>
                  <SurfaceStateCard
                    testID="home-community-report-closed"
                    kind="empty"
                    size="line"
                    title={t('homeGovernance.communityReports.changedElsewhere')}
                  />
                </ItemList>
              ),
            }
          : null,
    [addressedReportMissing, context, openReport, refresh, snapshot.readAt],
  );

  return (
    <DetailsPaneHost
      testID="home-community-reports-pane-host"
      details={details}
      onCloseDetails={closeReport}
      main={
        <VirtualizedItemList
          testID="home-community-reports-list"
          data={rows}
          keyExtractor={(item) => item.key}
          renderItem={renderRow}
          ListHeaderComponent={(
            <>
              {props.header}
              {reports !== null && snapshot.failure ? (
                <SurfaceFreshnessLine
                  testID="home-community-reports-stale"
                  tone="warning"
                  busy={snapshot.loading}
                  reason={homeGovernanceFailureNotice(snapshot.failure, { effect: 'read' }).body}
                  action={snapshot.failure.retryable ? { testID: 'home-community-reports-retry', label: t('homeGovernance.retry'), onPress: refresh } : undefined}
                />
              ) : null}
              {reports !== null && restricted.length > 0 ? (
                <ItemGroup surface="none">
                  <BareSectionContent>
                    <SelectionListFilterChips
                      placement="inline"
                      filters={[
                        {
                          id: 'open',
                          testID: 'home-community-reports-filter:open',
                          label: t('homeGovernance.communityReports.filterOpen'),
                          count: String(reports.length),
                          selected: !restrictedOnly,
                          onToggle: () => setRestrictedChosen(false),
                        },
                        {
                          id: 'restricted',
                          testID: 'home-community-reports-filter:restricted',
                          label: t('capabilities.store.community.mine.status.restricted'),
                          selected: restrictedOnly,
                          onToggle: () => setRestrictedChosen(!restrictedOnly),
                        },
                      ]}
                    />
                  </BareSectionContent>
                </ItemGroup>
              ) : null}
            </>
          )}
          ListFooterComponent={<CommunityListingVerificationControls context={context} onRestored={refresh} />}
          initialNumToRender={6}
          maxToRenderPerBatch={4}
          windowSize={7}
          estimatedItemSize={120}
          extraData={openId}
        />
      }
    />
  );
}

/** The Home's open Community Index reports, where its operators decide each one with an audited reason. */
export const HomeAdministrationCommunityReportsScreen = React.memo(
  function HomeAdministrationCommunityReportsScreen(
    props: Readonly<{ serverId: string; reportId?: string }>,
  ) {
    const features = useHomeConsoleFeatures(props.serverId);
    return (
      <HomeAdministrationSection
        serverId={props.serverId}
        title={t('homeGovernance.communityReports.title')}
        description={t('homeGovernance.communityReports.description')}
        presentation="virtualized-list"
      >
        {(context, header) => {
          if (isHomeConsoleDestinationAvailable('community-reports', context.projection, features)) {
            return <CommunityReportsQueue context={context} header={header} reportId={props.reportId} />;
          }
          const denied = !context.projection.capabilities.viewAdministration;
          return (
            <ItemList>
              {header}
              <ItemGroup surface="none">
                <SurfaceStateCard
                  testID="home-community-reports-unavailable"
                  kind={denied ? 'denied' : 'unavailable'}
                  size="line"
                  title={t(denied ? 'homeGovernance.forbiddenTitle' : 'homeGovernance.communityReports.unavailableTitle')}
                />
              </ItemGroup>
            </ItemList>
          );
        }}
      </HomeAdministrationSection>
    );
  },
);
