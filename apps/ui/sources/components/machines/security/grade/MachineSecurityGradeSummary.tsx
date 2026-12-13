import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { MachineSecurityInspectResultV1 } from '@happier-dev/protocol/machines/security/machineSecurityInspectV1';
import type { MachineUpdatesObservation } from '../useMachineUpdates';
import { MACHINE_SECURITY_INSPECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { MACHINE_SETUP_PLAN_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { MACHINE_REBOOT_ACTION_IDS } from '@happier-dev/protocol/machines/rebootActionIdsV1';

import type { MachineSecurityRepairControls } from '@/components/machines/security/MachineSecuritySection';
import { describeMachineSetupReason, type MachineSetupObservationReason } from '@/components/machines/setup/machineSetupReasonText';
import { HappierSkeletonBlock } from '@happier-dev/plugin-ui/presentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { Item } from '@/components/ui/lists/Item';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SkeletonTitle } from '@/components/ui/lists/SkeletonRows';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

type Result = MachineSecurityInspectResultV1;
type Row = Result['rows'][number];
type UnreadRow = Extract<Row, { state: 'unread' }>;
/** Reasons only the Security projection gives; the rest are Setup's own typed reasons and keep Setup's words. */
type ProjectionReason = Exclude<UnreadRow['reason'], MachineSetupObservationReason>;
type Band = Extract<Result['grade'], { kind: 'graded' }>['band'];

/** What the Security read has settled to; every grade, state and repair comes from the Machine's projection. */
export type MachineSecurityGradeView =
  | Readonly<{ kind: 'reading' }>
  | Readonly<{ kind: 'offline' }>
  | Readonly<{ kind: 'failed'; message: string; onRetry: () => void }>
  | Readonly<{ kind: 'ready'; result: Result; gradeStale?: boolean }>;

/**
 * Check as administrator (P20-R05): the one control that reads the protected facts, in its own operation. Its
 * password question, when the Machine asks one, is that operation's existing System Task question.
 */
export type MachineSecurityAdministratorCheckControl = Readonly<{
  onCheck: () => void;
  checking: boolean;
  question: React.ReactNode;
  failure: string | null;
}>;

/** Fix controls come from the section that owns each repair's review (`MachineSecuritySection`). */
export type MachineSecurityFixControls = MachineSecurityRepairControls;

/** The view for the tab's one Security read (`useMachineSecurityObservation`). */
export function machineSecurityGradeView(
  security: Readonly<{
    status: 'reading' | 'offline' | 'failed' | 'ready' | 'unsupported';
    projection: Result | null;
    failure: unknown;
    refresh: () => Promise<void> | void;
    updates?: Readonly<{ observation: MachineUpdatesObservation | null }>;
  }>,
  options?: Readonly<{ machineId?: string; canManage?: boolean }>,
): MachineSecurityGradeView {
  if (security.status === 'ready' && security.projection) {
    if (security.updates === undefined) return { kind: 'ready', result: security.projection };
    const projectedRows = security.projection.rows.map((row) =>
      projectOsUpdatesRowWithLiveUpdates(row, security.updates!.observation, {
        machineId: options?.machineId,
        canManage: options?.canManage ?? false,
      }),
    );
    const gradeStale = projectedRows.some((row, index) => row.state !== security.projection!.rows[index]?.state);
    return {
      kind: 'ready',
      result: gradeStale ? { ...security.projection, rows: projectedRows } : security.projection,
      gradeStale,
    };
  }
  if (security.status === 'offline') return { kind: 'offline' };
  if (security.status === 'failed') {
    return { kind: 'failed', message: resolveActionExecutionErrorMessage(security.failure, t('common.requestFailed')),
      onRetry: () => { void security.refresh(); } };
  }
  return { kind: 'reading' };
}

/** Facts the grade card and its To fix rows already say, so the sections below them don't say them again. */
export type MachineSecurityGradeSays = Readonly<{ offline: boolean; updates: boolean; restart: boolean }>;

export function machineSecurityGradeSays(view: MachineSecurityGradeView): MachineSecurityGradeSays {
  if (view.kind === 'offline') return { offline: true, updates: false, restart: false };
  if (view.kind !== 'ready') return { offline: false, updates: false, restart: false };
  const fails = (check: Row['check']) => view.result.rows.some((row) => row.check === check && row.state === 'fail');
  return { offline: false, updates: fails('osUpdates'), restart: fails('rebootRequired') };
}

const SECTION_ORDER = ['fail', 'unread', 'pass', 'inapplicable'] as const;

function projectOsUpdatesRowWithLiveUpdates(
  row: Row,
  updates: MachineUpdatesObservation | null,
  options: Readonly<{ machineId?: string; canManage: boolean }>,
): Row {
  if (row.check !== 'osUpdates') return row;
  if (updates === null) {
    return row.state === 'unread' ? row : { check: 'osUpdates', state: 'unread', reason: 'updates_observation_unavailable' };
  }
  // Mirror apps/cli/src/machines/security/projectMachineSecurity.ts:95-128 classification semantics.
  const fresh = updates.status === 'satisfied' || updates.status === 'drifted';
  const pendingAll = fresh ? updates.pendingAll : undefined;
  const pendingSecurity = fresh ? updates.pendingSecurity : undefined;
  if (pendingSecurity !== undefined && pendingSecurity > 0) {
    if (row.state === 'fail') return row;
    return {
      check: 'osUpdates', state: 'fail', risk: 'gap',
      ...(options.canManage && options.machineId
        ? { repair: { actionId: MACHINE_SETUP_PLAN_ACTION_ID_V1, target: { machineId: options.machineId }, inputHints: { scope: 'security' } } }
        : {}),
    };
  }
  if (pendingSecurity === 0 || pendingAll === 0) {
    return row.state === 'pass' ? row : { check: 'osUpdates', state: 'pass' };
  }
  const reason: UnreadRow['reason'] = fresh
    ? 'security_updates_unclassified'
    : updates.status === 'unsupported'
      ? 'updates_unsupported'
      : updates.reason && updates.reason !== 'required_fact_unavailable'
        ? updates.reason
        : 'updates_observation_unavailable';
  return row.state === 'unread' && row.reason === reason ? row : { check: 'osUpdates', state: 'unread', reason };
}

/**
 * Machine → Security's lead (plan U1c, lab servers-ia round 3 Q10): the grade card, then To fix, Not checked and
 * Passed. Grade, row states and repairs are the daemon projection's (`machines.security.inspect`); this only words
 * and places them. A Fix opens the repair's existing review through the section that owns it.
 */
export function MachineSecurityGradeSummary(
  props: Readonly<{
    view: MachineSecurityGradeView;
    machineName: string;
    machineId?: string;
    fix: MachineSecurityFixControls;
    /** Live package counts belong to the pushed setup observation, not the grade's RPC snapshot. */
    updates: MachineUpdatesObservation | null;
    administratorCheck?: MachineSecurityAdministratorCheckControl;
  }>,
): React.ReactElement {
  const { view } = props;
  if (view.kind !== 'ready') {
    return (
      <GradeCard
        testID="machine-security-grade"
        state={view}
        machineName={props.machineName}
      />
    );
  }
  const projectedRows = view.gradeStale !== undefined
    ? view.result.rows
    : view.result.rows.map((row) => projectOsUpdatesRowWithLiveUpdates(row, props.updates, {
      machineId: props.machineId,
      canManage: props.fix.canFix,
    }));
  const gradeStale = view.gradeStale !== undefined
    ? view.gradeStale
    : projectedRows.some((row, index) => row.state !== view.result.rows[index]?.state);
  const visible = projectedRows.filter(
    (row) => row.state !== 'inapplicable',
  );
  // Offered only where a fact waits on administrator access and the person can manage the Machine.
  const adminCheck = props.administratorCheck && props.fix.canFix
    && projectedRows.some((row) => row.state === 'unread' && ADMIN_REASONS.has(row.reason))
    ? props.administratorCheck : null;
  // A gap several checks share (Happier hasn't read them yet) is said once by its section, with the read that settles
  // it; a section that already offers Check as administrator keeps each row's own words (review N7).
  const unobserved = adminCheck ? 0
    : projectedRows.filter((row) => row.state === 'unread' && UNOBSERVED_REASONS.has(row.reason)).length;
  const recheck = unobserved > 0 && props.fix.canRecheck;
  return (
    <>
      <GradeCard
        testID="machine-security-grade"
        state={view}
        machineName={props.machineName}
        rows={visible}
        updates={props.updates}
        gradeStale={gradeStale}
      />
      {SECTION_ORDER.map((state) => {
        const rows = projectedRows.filter((row) => row.state === state);
        if (rows.length === 0) return null;
        return (
          <ItemGroup
            key={state}
            testID={`machine-security-grade-${state}`}
            title={t(SECTION_TITLE[state])}
            titleAccessory={<SectionCount count={rows.length} />}
            {...(state === 'unread' && unobserved > 0
              ? { description: t('machineDetailPage.security.grade.notCheckedUnread', { count: unobserved }) } : {})}
            {...(state === 'unread' && recheck ? { action: (
              <RoundButton
                testID="machine-security-grade-check-again"
                size="small"
                display="secondary"
                title={t('machineDetailPage.security.checkAgain')}
                disabled={props.fix.busy}
                onPress={props.fix.onRecheck}
              />
            ) } : {})}
            {...(state === 'unread' && adminCheck ? { action: (
              <RoundButton
                testID="machine-security-grade-check-administrator"
                size="small"
                display="secondary"
                title={t('machineDetailPage.security.grade.checkAsAdministrator')}
                loading={adminCheck.checking}
                disabled={adminCheck.checking || props.fix.busy}
                onPress={adminCheck.onCheck}
              />
            ) } : {})}
          >
            {state === 'unread' && adminCheck?.question ? adminCheck.question : null}
            {/* A refused check says so inside its section, on the section's column; the section's own Check as
                administrator runs it again, so the line carries no second Retry. */}
            {state === 'unread' && adminCheck?.failure ? (
              <SurfaceStateCard
                testID="machine-security-grade-check-administrator-failed"
                kind="error"
                size="line"
                title={adminCheck.failure}
              />
            ) : null}
            {rows.map((row, index) => (
              <CheckRow key={row.repair ? JSON.stringify(row.repair.target) + row.check : `${row.check}:${index}`}
                row={row} updates={props.updates} fix={props.fix} saidBySection={unobserved > 0} suffix={row.check === 'privateExposure' && rows[index - 1]?.check === row.check
                  ? `-${index}` : ''} />
            ))}
          </ItemGroup>
        );
      })}
    </>
  );
}

const ADMIN_REASONS: ReadonlySet<string> = new Set(['needs_admin_to_check', 'admin_access_unavailable']);
/** Gaps that only mean Happier hasn't read the fact yet; reading the Machine again is what settles them. */
const UNOBSERVED_REASONS: ReadonlySet<string> = new Set([
  'ssh_reachability_unobserved', 'private_routes_unobserved', 'firewall_unobserved', 'isolation_unobserved',
]);

const SECTION_TITLE = {
  fail: 'machineDetailPage.security.grade.toFixTitle',
  unread: 'machineDetailPage.security.grade.notCheckedTitle',
  pass: 'machineDetailPage.security.grade.passedTitle',
  inapplicable: 'machineDetailPage.security.grade.inapplicableTitle',
} as const;

function SectionCount(props: Readonly<{ count: number }>) {
  const { theme } = useUnistyles();
  return (
    <Text
      variant="heading"
      style={[styles.tabular, { color: theme.colors.text.secondary }]}
    >
      {String(props.count)}
    </Text>
  );
}

function GradeCard(
  props: Readonly<{
    testID: string;
    machineName: string;
    state: MachineSecurityGradeView;
    rows?: readonly Row[];
    updates?: MachineUpdatesObservation | null;
    gradeStale?: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const reducedMotion = useReducedMotionPreference();
  const { state } = props;
  if (state.kind === 'reading') {
    // Reading (lab Q10): the card holds its place, its tile and lines as placeholders, so the grade that lands
    // replaces them in place and nothing below moves. Nothing pretends to a grade.
    const skeleton = theme.colors.surface.skeleton;
    const tilePx = theme.space.s48 + theme.space.s16;
    return (
      <ItemGroup testID={props.testID}>
        <BareSectionContent>
          <View style={styles.card} testID={`${props.testID}.reading`}>
            <View accessible accessibilityRole="image" accessibilityLabel={t('common.loading')}
              testID={`${props.testID}.tile`} style={styles.tileSlot}>
              <HappierSkeletonBlock width={tilePx} height={tilePx} radius={theme.borderRadius.lg} color={skeleton}
                reducedMotion={reducedMotion} />
            </View>
            <View style={styles.cardText}>
              <SkeletonTitle lineHeight={Typography.variant('heading').lineHeight as number} />
              <SkeletonTitle lineHeight={Typography.variant('body').lineHeight as number} line="whole" />
              <View style={styles.bar}>
                <HappierSkeletonBlock width={theme.space.s24 * 6 + theme.space.s4 * 5} height={theme.space.s6}
                  color={skeleton} reducedMotion={reducedMotion} />
              </View>
              <SkeletonTitle lineHeight={Typography.variant('meta').lineHeight as number} line="meta" />
            </View>
          </View>
        </BareSectionContent>
      </ItemGroup>
    );
  }
  if (state.kind === 'failed') {
    return (
      <SurfaceStateCard
        testID={`${props.testID}.failed`}
        kind="error"
        size="line"
        title={t('machineDetailPage.security.grade.failedTitle')}
        reason={state.message}
        action={{ label: t('common.retry'), onPress: state.onRetry }}
      />
    );
  }
  const rows = props.rows ?? [];
  const failing = rows.filter((row) => row.state === 'fail');
  const passed = rows.filter((row) => row.state === 'pass').length;
  const unread = rows.filter((row) => row.state === 'unread').length;
  const grade = state.kind === 'ready' && !props.gradeStale ? state.result.grade : null;
  const band: Band | null = grade?.kind === 'graded' ? grade.band : null;
  const tone =
    band === 'F'
      ? theme.colors.state.danger
      : band && band !== 'A'
        ? theme.colors.state.warning
        : null;
  const [title, body] =
    state.kind === 'offline'
      ? [
          t('machineDetailPage.security.grade.offline', {
            machine: props.machineName,
          }),
          t('machineDetailPage.security.grade.offlineBody'),
        ]
      : grade?.kind === 'incomplete'
        ? [
            t('machineDetailPage.security.grade.incomplete'),
            t('machineDetailPage.security.grade.incompleteBody', {
              lower: grade.lowerBand,
              upper: grade.upperBand,
            }),
          ]
        : grade?.kind === 'no_applicable_evidence'
          ? [
              t('machineDetailPage.security.grade.noEvidence'),
              t('machineDetailPage.security.grade.noEvidenceBody', {
                machine: props.machineName,
              }),
            ]
          : failing.length > 0
            ? [
                t('machineDetailPage.security.grade.toFix', {
                  count: failing.length,
                }),
                describeCheck(failing[0]!, props.updates ?? null).title,
              ]
            : [t('machineDetailPage.security.grade.nothingToFix'), null];
  const counts = [
    passed > 0
      ? t('machineDetailPage.security.grade.passed', { count: passed })
      : null,
    failing.length > 0
      ? t('machineDetailPage.security.grade.toFixCount', {
          count: failing.length,
        })
      : null,
    unread > 0
      ? t('machineDetailPage.security.grade.notChecked', { count: unread })
      : null,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
  const letter = band ?? '?';
  const label = band
    ? t('machineDetailPage.security.grade.gradeLabel', { band })
    : grade?.kind === 'incomplete'
      ? t('machineDetailPage.security.grade.gradeRangeLabel', {
          lower: grade.lowerBand,
          upper: grade.upperBand,
        })
      : t('machineDetailPage.security.grade.gradeUnknownLabel');
  return (
    // An untitled page block: it starts one section gap below the tab's sentence, as every block on a page does.
    <ItemGroup testID={props.testID}>
      <BareSectionContent>
        <View style={styles.card}>
          <View
            accessible
            accessibilityRole="image"
            accessibilityLabel={label}
            testID={`${props.testID}.tile`}
            style={[
              styles.tile,
              tone
                ? { backgroundColor: tone.background, borderColor: tone.border }
                : { borderColor: theme.colors.border.default },
            ]}
          >
            <Text
              variant="display"
              emphasis="semiBold"
              style={{
                color: tone
                  ? tone.textForeground
                  : band
                    ? theme.colors.text.primary
                    : theme.colors.text.tertiary,
              }}
            >
              {letter}
            </Text>
          </View>
          <View style={styles.cardText}>
            <Text
              variant="heading"
              emphasis="semiBold"
              style={{ color: theme.colors.text.primary }}
              testID={`${props.testID}.title`}
            >
              {title}
            </Text>
            {body ? (
              <Text
                variant="body"
                style={{ color: theme.colors.text.secondary }}
              >
                {body}
              </Text>
            ) : null}
            {rows.length > 0 ? <EvidenceBar rows={rows} /> : null}
            {counts ? (
              <Text
                variant="meta"
                style={[styles.tabular, { color: theme.colors.text.secondary }]}
              >
                {counts}
              </Text>
            ) : null}
          </View>
        </View>
      </BareSectionContent>
    </ItemGroup>
  );
}

function failureColor(risk: Exclude<Row, UnreadRow>['risk'], colors: ReturnType<typeof useUnistyles>['theme']['colors']): string {
  return risk === 'direct' ? colors.state.danger.foreground : colors.state.warning.foreground;
}

/** One segment per applicable check: rose for direct risk, amber for other failures, neutral for passed, and an outline for unread. */
function EvidenceBar(props: Readonly<{ rows: readonly Row[] }>) {
  const { theme } = useUnistyles();
  return (
    <View
      style={styles.bar}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {props.rows.map((row, index) => (
        <View
          key={`${row.check}:${index}`}
          style={[
            styles.segment,
            row.state === 'fail'
              ? { backgroundColor: failureColor(row.risk, theme.colors) }
              : row.state === 'pass'
                ? { backgroundColor: theme.colors.border.default }
                : {
                    // Not read: an outline in quiet ink, readable on both themes beside the filled segments (lab
                    // Q10 hatched unread); the hairline token all but vanished on dark.
                    borderWidth: 1,
                    borderStyle: 'dashed',
                    borderColor: theme.colors.text.tertiary,
                  },
          ]}
        />
      ))}
    </View>
  );
}

function CheckRow(
  props: Readonly<{ row: Row; updates: MachineUpdatesObservation | null; fix: MachineSecurityFixControls; suffix: string;
    /** The section says the not-yet-read gap once and offers the reread, so the row says neither again. */
    saidBySection: boolean }>,
) {
  const { theme } = useUnistyles();
  const { row, fix } = props;
  const described = describeCheck(row, props.updates);
  const copy = props.saidBySection && row.state === 'unread' && UNOBSERVED_REASONS.has(row.reason)
    ? { ...described, detail: null } : described;
  const repair = row.state === 'fail' ? row.repair : undefined;
  // A Not checked row's one action is the projection's recovery: the explicit reread or the Administrator power review.
  // When the section already offers the reread, the row doesn't offer it again.
  const recovery = row.state === 'unread'
    && !(props.saidBySection && row.recovery?.actionId === MACHINE_SECURITY_INSPECT_ACTION_ID_V1) ? row.recovery : undefined;
  const glyph =
    row.state === 'fail' ? (
      <StatusDot
        color={failureColor(row.risk, theme.colors)}
        accessibilityLabel={t('machineDetailPage.security.grade.toFixTitle')}
      />
    ) : row.state === 'pass' ? (
      <Icon
        name="check"
        size={ICON_SIZE.md}
        color={theme.colors.text.secondary}
      />
    ) : row.state === 'inapplicable' ? (
      // Does not apply is settled, not a gap: a quiet dash, never the Not checked "?".
      <Icon
        name="minus-circle"
        size={ICON_SIZE.md}
        color={theme.colors.text.tertiary}
      />
    ) : (
      <Icon
        name="question"
        size={ICON_SIZE.md}
        color={theme.colors.text.tertiary}
      />
    );
  return (
    <Item
      testID={`machine-security-grade-row-${row.check}${props.suffix}`}
      mode="info"
      icon={glyph}
      title={copy.title}
      {...(copy.detail ? { subtitle: copy.detail } : {})}
      accessoryLayout="adaptive"
      rightElement={
        repair && fix.canFix ? (
          <RoundButton
            testID={`machine-security-grade-fix-${row.check}${props.suffix}`}
            size="small"
            display="secondary"
            title={t(repair.actionId === MACHINE_SETUP_PLAN_ACTION_ID_V1 && 'scope' in repair.inputHints
              ? 'machineDetailPage.security.grade.reviewUpdates'
              : repair.actionId === MACHINE_REBOOT_ACTION_IDS[0] ? 'machineDetailPage.security.restart'
                : 'machineDetailPage.security.grade.reviewControl')}
            disabled={fix.busy}
            onPress={() => fix.onFix(repair)}
          />
        ) : recovery && (recovery.actionId === MACHINE_SECURITY_INSPECT_ACTION_ID_V1 ? fix.canRecheck : fix.canFix) ? (
          <RoundButton
            testID={`machine-security-grade-recover-${row.check}`}
            size="small"
            display="secondary"
            title={t(
              recovery.actionId === MACHINE_SECURITY_INSPECT_ACTION_ID_V1
                ? 'machineDetailPage.security.checkAgain'
                : 'machineDetailPage.security.grade.recoverAdminAccess',
            )}
            disabled={fix.busy}
            onPress={() => fix.onRecover(recovery)}
          />
        ) : undefined
      }
    />
  );
}

const CHECK_KEYS = {
  sshRootCredential:
    'machineDetailPage.security.grade.checks.sshRootCredential',
  sshPassword: 'machineDetailPage.security.grade.checks.sshPassword',
  privateExposure: 'machineDetailPage.security.grade.checks.privateExposure',
  firewall: 'machineDetailPage.security.grade.checks.firewall',
  isolation: 'machineDetailPage.security.grade.checks.isolation',
  osUpdates: 'machineDetailPage.security.grade.checks.osUpdates',
  rebootRequired: 'machineDetailPage.security.grade.checks.rebootRequired',
} as const;

/** The SSH read settles both SSH checks at once; each row says what it could not tell, in its own words. */
const SSH_REASON_KEYS = {
  ssh_reachability_unobserved: {
    root: 'machineDetailPage.security.grade.reasons.sshRootReachabilityUnobserved',
    password: 'machineDetailPage.security.grade.reasons.sshPasswordReachabilityUnobserved',
  },
  ssh_policy_unobserved: {
    root: 'machineDetailPage.security.grade.reasons.sshRootPolicyUnobserved',
    password: 'machineDetailPage.security.grade.reasons.sshPasswordPolicyUnobserved',
  },
} as const satisfies Partial<Record<ProjectionReason, Readonly<{ root: string; password: string }>>>;

const PROJECTION_REASON_KEYS = {
  private_routes_unobserved: 'machineDetailPage.security.grade.reasons.privateRoutesUnobserved',
  private_routes_restricted: 'machineDetailPage.security.grade.reasons.privateRoutesRestricted',
  firewall_unobserved: 'machineDetailPage.security.grade.reasons.firewallUnobserved',
  isolation_unobserved: 'machineDetailPage.security.grade.reasons.isolationUnobserved',
  updates_unsupported: 'machineDetailPage.security.grade.reasons.updatesUnsupported',
  updates_observation_unavailable: 'machineDetailPage.security.grade.reasons.updatesObservationUnavailable',
  security_updates_unclassified: 'machineDetailPage.security.grade.reasons.securityUpdatesUnclassified',
  reboot_status_unreported: 'machineDetailPage.security.grade.reasons.rebootStatusUnreported',
  local_admin_api_containment_unavailable: 'machineDetailPage.security.grade.reasons.tailscaleSocketUnverified',
} as const satisfies Record<Exclude<ProjectionReason, keyof typeof SSH_REASON_KEYS>, string>;

function describeUnreadReason(row: UnreadRow): string {
  const { reason } = row;
  if (Object.hasOwn(SSH_REASON_KEYS, reason)) {
    const keys = SSH_REASON_KEYS[reason as keyof typeof SSH_REASON_KEYS];
    return t(row.check === 'sshRootCredential' ? keys.root : keys.password);
  }
  return Object.hasOwn(PROJECTION_REASON_KEYS, reason)
    ? t(PROJECTION_REASON_KEYS[reason as ProjectionReason])
    : describeMachineSetupReason(reason as MachineSetupObservationReason);
}

const INAPPLICABLE_REASON_KEYS = {
  no_network_ingress: 'machineDetailPage.security.grade.reasons.noNetworkIngress',
  no_reachable_ssh_listener: 'machineDetailPage.security.grade.reasons.noReachableSshListener',
  no_agent_sessions: 'machineDetailPage.security.grade.reasons.noAgentSessions',
} as const;

/** Words for one row from its check, state and evidence. A Not checked row is named by its check (the section says
 * it was not checked) and says its own evidence gap from the projection's typed reason. */
export function describeCheck(
  row: Row,
  updates: MachineUpdatesObservation | null,
): Readonly<{ title: string; detail: string | null }> {
  const key = CHECK_KEYS[row.check];
  if (row.check === 'osUpdates' && updates === null) {
    return { title: t('machineDetailPage.security.notCheckedTitle'), detail: null };
  }
  if (row.state === 'unread')
    return { title: t(`${key}.unread`), detail: describeUnreadReason(row) };
  if (row.state === 'inapplicable') {
    const reason = row.reason;
    return { title: t(`${key}.unread`), detail: reason && Object.hasOwn(INAPPLICABLE_REASON_KEYS, reason)
      ? t(INAPPLICABLE_REASON_KEYS[reason as keyof typeof INAPPLICABLE_REASON_KEYS]) : null };
  }
  // The readiness owner names the open Tailscale administration socket; other isolation failures keep their words.
  if (row.check === 'isolation' && row.state === 'fail' && row.reason === 'local_admin_api_accessible') {
    return { title: t(`${key}.fail`), detail: t('machineDetailPage.security.grade.reasons.tailscaleSocketReachable') };
  }
  if (row.check === 'osUpdates') {
    const security = updates?.pendingSecurity ?? 0;
    const all = updates?.pendingAll ?? null;
    if (security > 0) {
      return {
        title: t('machineDetailPage.security.securityWaiting', {
          count: security,
        }),
        detail:
          all !== null && all > security
            ? t('machineDetailPage.security.inAll', { count: all })
            : null,
      };
    }
    if (all !== null && all > 0)
      return {
        title: t('machineDetailPage.security.updatesWaiting', { count: all }),
        detail: null,
      };
    if (updates?.pendingSecurity === 0 || all === 0) {
      return { title: t('machineDetailPage.security.noSecurityWaiting'), detail: null };
    }
    return { title: t('machineDetailPage.security.countsUnknownTitle'), detail: null };
  }
  return {
    title: t(row.state === 'fail' ? `${key}.fail` : `${key}.pass`),
    detail: null,
  };
}

const styles = StyleSheet.create((theme) => ({
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.space.s20,
    paddingVertical: theme.space.s20,
    paddingHorizontal: PAGE_LIST_METRICS.cardPaddingPx,
  },
  tile: {
    width: theme.space.s48 + theme.space.s16,
    height: theme.space.s48 + theme.space.s16,
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileSlot: { width: theme.space.s48 + theme.space.s16, height: theme.space.s48 + theme.space.s16 },
  cardText: { flex: 1, minWidth: 0, gap: theme.space.s4 },
  bar: {
    flexDirection: 'row',
    gap: theme.space.s4,
    paddingTop: theme.space.s8,
    paddingBottom: theme.space.s4,
  },
  segment: {
    width: theme.space.s24,
    height: theme.space.s6,
    borderRadius: theme.space.s6 / 2,
  },
  tabular: { fontVariant: ['tabular-nums'] },
}));
