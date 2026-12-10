import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HAPPIER_PRESS_FEEDBACK_V1,
  HappierPressable,
} from '@happier-dev/plugin-ui/presentation';
import { ConnectedServicePoolSelectionGetResponseV1Schema, type ConnectedServicePoolSelectionV1 } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import { ConnectedServiceAuthGroupStrategyV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import type { PluginUiResourceSnapshot } from '@happier-dev/plugin-ui/hostApi';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { useAuth } from '@/auth/context/AuthContext';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { captureUiUsageQueryAccountContext, getUsageQueryResourceStore, isUsageQueryResourceAuthorityLost } from '@/sync/api/account/usageQueryResource';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { MeterBar } from '@/components/ui/lists/MeterBar';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Typography } from '@/constants/Typography';
import { getPoolStrategyPresentation } from '@/sync/domains/connectedServices/connectedServicePoolPolicy';
import { t } from '@/text';
import type { UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { useUsageDrill } from '../../usageDrill';
import type { UsagePlanAccount, UsagePlanPool } from './usagePlansModel';
import {
  useUsagePoolMachineChoices,
  type UsagePlanAccountName,
  type UsagePoolMemberStatus,
  type UsagePoolSelectionState,
} from './useUsagePlans';
import {
  formatPlanPercent,
  planExclusionText,
  UsagePlanIdentity,
  UsagePlanRank,
  UsagePlanSectionHead,
  usePlanText,
} from './UsagePlanParts';
import { formatMoment } from '@/utils/datetime/formatMoment';

type Selection = ConnectedServicePoolSelectionV1;
type Trace = Selection['decisionTrace'];
type NameOf = (account: UsagePlanAccount) => UsagePlanAccountName;

/** The popover's reading width; it narrows to the window on a phone. */
const WHY_POPOVER_WIDTH_PX = 380;
/** Below this a pool's order takes the row alone; two pools sit side by side from about twice it (lab p2sheet-D). */
const QUEUE_MIN_WIDTH_PX = 320;

/** One pool member as the selector's read lists it. The order is the read's; nothing is ranked here. */
export type UsagePoolMember = Readonly<{
  accountId: string;
  account: UsagePlanAccount | null;
  /** Place in the selector's eligible order, or null when it is not eligible. */
  rank: number | null;
  /** The persisted active account when the selector still admits it. */
  selected: boolean;
  candidate: Trace['orderedEligibleCandidates'][number] | null;
  evidence: Trace['candidates'][number] | null;
  /** The selector's account-level quota verdict, when the trace establishes one. */
  quotaExhausted: boolean | undefined;
  exclusion: Selection['excluded'][number] | null;
}>;

export function readUsagePoolAccount(
  pool: UsagePlanPool,
  accounts: readonly UsagePlanAccount[],
  accountId: string,
): UsagePlanAccount | null {
  return accounts.find(account => pool.accountKeys.includes(account.key) && account.accountId === accountId) ?? null;
}

/**
 * The selector's own answer, row by row: its eligible order first, then the members it left out in the
 * order its trace lists them. This reads the trace; it never compares two members.
 */
export function readUsagePoolMembers(
  pool: UsagePlanPool,
  accounts: readonly UsagePlanAccount[],
  selection: Selection,
  activeAccountRef: Extract<UsagePoolSelectionState, { selection: Selection }>['activeAccountRef'],
): UsagePoolMember[] {
  const trace = selection.decisionTrace;
  const selectedId = activeAccountRef?.accountId ?? null;
  const ordered = trace.orderedEligibleCandidates.map(
    (candidate) => candidate.profileId,
  );
  const rest = [
    ...trace.candidates.map((entry) => entry.profileId),
    ...selection.excluded.map((entry) => entry.profileId),
  ].filter(
    (id, index, all) => !ordered.includes(id) && all.indexOf(id) === index,
  );
  return [...ordered, ...rest].map((accountId, index) => {
    const exclusion = selection.excluded.find((entry) => entry.profileId === accountId) ?? null;
    const rank = index < ordered.length ? index + 1 : null;
    const evidence = trace.candidates.find((entry) => entry.profileId === accountId) ?? null;
    const quotaExhausted = rank !== null ? false : exclusion?.reason === 'quota_exhausted' ? true
      : evidence?.quotaEvidence.status === 'fresh' ? evidence.quotaEvidence.exhausted : undefined;
    return { accountId, account: readUsagePoolAccount(pool, accounts, accountId), rank,
      selected: accountId === selectedId && exclusion === null,
      candidate: trace.orderedEligibleCandidates[index] ?? null, evidence, quotaExhausted, exclusion };
  });
}

type PoolQuotaRead = readonly Pick<UsagePlanAccount, 'key' | 'accountId' | 'observedAtMs'>[];

export type UsagePoolExhaustion = Readonly<{ nextQuotaRetry: Selection['nextQuotaRetry'] }>;

/** An unread member leaves pool capacity unknown. A selector can prove exhaustion even without a known return. */
export function readUsagePoolExhaustion(
  pool: Pick<UsagePlanPool, 'accountKeys'>,
  accounts: PoolQuotaRead,
  selection: Selection,
  nowMs: number,
): UsagePoolExhaustion | null {
  const members = accounts.filter(account => pool.accountKeys.includes(account.key));
  if (!members.length || members.length !== pool.accountKeys.length || members.some(account => account.observedAtMs === null)) return null;
  const retry = selection.nextQuotaRetry;
  if (!retry && (selection.selected || !members.every(account => selection.excluded.some(exclusion =>
    exclusion.profileId === account.accountId && exclusion.reason === 'quota_exhausted')))) return null;
  return { nextQuotaRetry: retry && retry.retryAtMs > nowMs ? retry : undefined };
}

export function readUsagePoolNextQuotaRetry(
  pool: Pick<UsagePlanPool, 'accountKeys'>,
  accounts: PoolQuotaRead,
  selection: Selection,
  nowMs: number,
): Selection['nextQuotaRetry'] {
  return selection.nextQuotaRetry ? readUsagePoolExhaustion(pool, accounts, selection, nowMs)?.nextQuotaRetry : undefined;
}

const BASIS_KEYS = {
  preference: 'usage.board.plans.basisPreference',
  primary_restore: 'usage.board.plans.basisPrimaryRestore',
  active_stickiness: 'usage.board.plans.usedFirstSticky',
  soft_switch: 'usage.board.plans.basisSoftSwitch',
  manual_strategy: 'usage.board.plans.basisManual',
  no_eligible_members: 'usage.board.plans.basisNoneEligible',
} as const satisfies Record<Trace['selectionBasis'], Parameters<typeof t>[0]>;

/** Why a member holds its place, in the selector's own terms. */
/** The one account the queue calls "next": the first ranked one the selector did not pick, wherever the picked one sits. */
export function readUsagePoolQueueNextRank(members: readonly Pick<UsagePoolMember, 'rank' | 'selected'>[]): number | null {
  const ranks = members.filter(member => !member.selected && member.rank !== null).map(member => member.rank!);
  return ranks.length ? Math.min(...ranks) : null;
}

function memberReason(
  member: UsagePoolMember,
  trace: Trace,
  nowMs: number,
  nextRank: number | null,
): string {
  if (member.exclusion) {
    return [
      planExclusionText(
        member.exclusion.reason,
        member.exclusion.retryAtMs ?? null,
        nowMs,
      ),
      t('usage.board.plans.queueSkipped'),
    ].join(' · ');
  }
  const deadline = member.candidate?.preferenceDeadlineMs ?? null;
  return [
    member.evidence?.decision === 'selected'
      ? t(BASIS_KEYS[trace.selectionBasis])
      // The row's number already says its place: only the next one is named, never "after that" on each (82B Plans #2).
      : member.rank !== null && member.rank === nextRank
        ? t('usage.board.plans.usedFirstNext')
        : null,
    deadline !== null && deadline > nowMs
      ? t('usage.board.plans.queueDeadline', {
          time: formatMoment(deadline, nowMs),
        })
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** A pool whose order could not be read says so in one held line; it never falls back to a guess. */
function unreadText(
  state: Exclude<UsagePoolSelectionState, Readonly<{ selection: Selection }>>,
): string {
  if (state === 'loading') return t('usage.board.plans.hintLoading');
  if (state === 'not_loaded') return t('usage.board.page.notReadTitle');
  if (state === 'no_machine') return t('usage.board.plans.usedFirstNoMachine');
  if (state === 'choose_machine') return t('usage.board.plans.usedFirstPerMachine');
  if (state === 'unsupported' || (typeof state === 'object' && state.code === 'unsupported'))
    return t('usage.board.plans.usedFirstUnsupported');
  return t('usage.board.plans.usedFirstReadFailed');
}

/**
 * One cause stated once: when two or more pools could not be read for the same reason (the machine is
 * offline for every pool), each pool keeps its heading and the cause is said once beneath them all.
 */
function readSharedUnreadCause(
  pools: readonly UsagePlanPool[],
  selections: ReadonlyMap<string, UsagePoolSelectionState>,
): string | null {
  const causes = pools.flatMap((pool) => {
    const state = selections.get(pool.key) ?? 'not_loaded';
    return typeof state === 'string' || 'status' in state ? [unreadText(state)]
      : state.refreshError ? [unreadText(state.refreshError)] : [];
  });
  return causes.length > 1 && causes.every((cause) => cause === causes[0]) ? causes[0]! : null;
}

type PoolOrderProps = Readonly<{
  serverId: string;
  /** The query these pools were read for: its Machines filter is what a chosen Machine narrows. */
  query: UsageQuery;
  pools: readonly UsagePlanPool[];
  accounts: readonly UsagePlanAccount[];
  selections: ReadonlyMap<string, UsagePoolSelectionState>;
  nameOf: NameOf;
  nowMs: number;
  testID: string;
}>;

/**
 * A pool's head over its members' meters (82C B5): its name, the rule it picks by ("Uses the account that resets or
 * ends soonest first") or why its order is not read, and "Why this account?". The meters under it carry each member's
 * place and the one in use, so the order is never listed again; every member's reason is in Why.
 */
export function UsagePoolHead(props: PoolOrderProps & Readonly<{ pool: UsagePlanPool; title: string; routingSummary?: string; loadingInHeadline?: boolean }>) {
  const text = usePlanText();
  const state = props.selections.get(props.pool.key) ?? 'not_loaded';
  const ordered = readOrderedQueue(state);
  // A cause every pool shares is said once under them all (H30), never in each head.
  const causeBelow = readSharedUnreadCause(props.pools, props.selections) !== null;
  const cause = causeBelow || (state === 'loading' && props.loadingInHeadline) ? null : bareQueueCause(state);
  const members = ordered ? readUsagePoolMembers(props.pool, props.accounts, ordered.selection, ordered.activeAccountRef) : [];
  // A pool of one has no order to explain: its head is its name (and a cause, if any).
  const explained = members.length > 1;
  const strategy = ordered ? getPoolStrategyPresentation(ordered.selection.decisionTrace.strategy) : null;
  const rule = ordered === null || !explained ? null
    : readUsagePoolNextQuotaRetry(props.pool, props.accounts, ordered.selection, props.nowMs) ? t('usage.board.plans.queueAllUsedUp')
      : strategy!.description;
  return (
    <View testID={props.testID} style={styles.head}>
      <Text accessibilityRole="header" style={[styles.headTitle, text.detail]} numberOfLines={1}>{props.title}</Text>
      {[rule, cause].some(Boolean) ? (
        <Text testID={rule === t('usage.board.plans.queueAllUsedUp') ? `${props.testID}.allUsedUp` : undefined}
          style={[styles.headMeta, text.detail]}>{[rule, cause].filter(Boolean).join(' · ')}</Text>
      ) : null}
      {props.routingSummary ? <Text style={[styles.headMeta, text.detail]}>{props.routingSummary}</Text> : null}
      {cause && state === 'choose_machine' ? <PoolMachineChooser query={props.query} testID={`${props.testID}.chooseMachine`} /> : null}
      {ordered && explained ? (
        <View style={styles.headAction}>
          <PoolWhy serverId={props.serverId} accounts={props.accounts} pool={props.pool} label={props.title}
            members={members}
            selection={ordered.selection} memberStatus={ordered.memberStatus} observedAtMs={ordered.observedAtMs}
            nameOf={props.nameOf} nowMs={props.nowMs} testID={`${props.testID}.why`} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * "Used first" (lab `p2pool` U1) for pools Limits draws without a head of their own (`headed`): each pool's members in
 * the selector's order with its reason, the strategy named in words, and the "Why this account?" detail one press
 * away. A cause every pool shares is said once here, headed pools included.
 */
export function UsagePoolQueue(props: PoolOrderProps & Readonly<{ headed?: ReadonlySet<string> }>) {
  const text = usePlanText();
  if (props.pools.length === 0) return null;
  const sharedCause = readSharedUnreadCause(props.pools, props.selections);
  const named = props.pools.filter((pool) => pool.name && !props.headed?.has(pool.key));
  if (named.length === 0 && sharedCause === null) return null;
  // A pool with no order to show (unread, or the selector lists no member) is a name and at most a cause; those share
  // one quiet "Used first" label instead of each repeating it as a heading with nothing under it.
  const stateOf = (pool: UsagePlanPool) => props.selections.get(pool.key) ?? 'not_loaded';
  const bare = named.filter((pool) => readOrderedQueue(stateOf(pool)) === null);
  // Beside pools that show an order (each titled "Used first · name"), the others are simply "Other pools".
  const bareTitle = t(bare.length < named.length ? 'usage.board.plans.queueOtherTitle' : 'usage.board.plans.queueTitle');
  return (
    <View testID={props.testID} style={styles.pools}>
      {/* Each pool's order is a reading column (lab p2sheet-D: two pools side by side), so a row's value sits beside its
          name instead of a page width away (acceptance 11-21 #3). */}
      <View style={styles.queues}>
        {named.filter((pool) => !bare.includes(pool)).map((pool) => (
          <PoolQueue
            key={pool.key}
            {...props}
            pool={pool}
            causeBelow={sharedCause !== null}
            testID={`${props.testID}.${pool.groupId}`}
          />
        ))}
      </View>
      {bare.length > 0 ? (
        <View style={styles.bareQueue}>
          {/* One unordered pool is one quiet line; the label stands over the names only for two or more, so the
              line's room is the same one the Capacity reading reserves. */}
          {bare.length > 1 ? (
            <Text accessibilityRole="header" style={[styles.quiet, text.detail]}>
              {bareTitle}
            </Text>
          ) : null}
          {bare.map((pool) => {
            const state = stateOf(pool);
            const cause = sharedCause ? null : bareQueueCause(state);
            return (
              <View key={pool.key} testID={`${props.testID}.${pool.groupId}`} style={styles.bareRow}>
                <Text style={[styles.body, text.detail]}>
                  {bare.length === 1 ? <Text accessibilityRole="header" style={[styles.quiet, text.detail]}>{`${bareTitle} · `}</Text> : null}
                  {pool.name}
                </Text>
                {cause ? <Text style={[styles.quiet, text.detail]}>{cause}</Text> : null}
                {cause && state === 'choose_machine' ? <PoolMachineChooser query={props.query} testID={`${props.testID}.chooseMachine`} /> : null}
              </View>
            );
          })}
        </View>
      ) : null}
      {sharedCause ? (
        <View style={styles.bareRow}>
          <Text testID={`${props.testID}.cause`} style={[styles.quiet, text.detail]}>
            {sharedCause}
          </Text>
          {props.pools.some((pool) => stateOf(pool) === 'choose_machine')
            ? <PoolMachineChooser query={props.query} testID={`${props.testID}.chooseMachine`} /> : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * Each Machine keeps its own switching order, so with several in scope the person picks whose order to
 * see. The choice narrows the one Machines filter (the page's, or the Usage page opened from elsewhere);
 * nothing here picks a Machine or merges their orders.
 */
function PoolMachineChooser(props: Readonly<{ query: UsageQuery; testID: string }>) {
  const { theme } = useUnistyles();
  const text = usePlanText();
  const drill = useUsageDrill(props.query);
  const choices = useUsagePoolMachineChoices(props.query.machines);
  const [open, setOpen] = React.useState(false);
  const available = drill.available('machines') && choices.length > 0;
  const menu = useCurrentUiContextLocalCommands(available ? [{ key: 'open',
    title: t('usage.board.plans.usedFirstChooseMachine'), invoke: value => {
      setOpen(typeof value === 'boolean' ? value : !open);
    } }] : []);
  if (!available) return null;
  return (
    <DropdownMenu
      testID={props.testID}
      open={open}
      onOpenChange={value => { void menu.invoke('open', value); }}
      items={choices.map((choice) => ({ id: choice.id, title: choice.name }))}
      // A list of Machine names, not a field: it takes the names' width so each one reads whole.
      matchTriggerWidth={false}
      onSelect={(id) => { void drill.toggle('machines', id); }}
      trigger={({ open: shown }) => (
        <HappierPressable
          testID={`${props.testID}.trigger`}
          onPress={() => { void menu.invoke('open'); }}
          accessibilityRole="button"
          expanded={shown}
          style={(state) => [
            styles.whyTrigger,
            state.pressed ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle } : null,
            focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
          ]}
        >
          <Text style={[styles.whyTriggerText, text.detail]}>{t('usage.board.plans.usedFirstChooseMachine')}</Text>
          <Icon name="caret-down" size={12} color={theme.colors.text.secondary} />
        </HappierPressable>
      )}
    />
  );
}

/** The read of a pool that has an order to show; one whose order is unread, or lists no member, is just a name. */
function readOrderedQueue(state: UsagePoolSelectionState) {
  return typeof state === 'string' || 'status' in state || state.memberStatus === 'none_known' ? null : state;
}

function bareQueueCause(state: UsagePoolSelectionState): string | null {
  if (typeof state === 'string' || 'status' in state) return unreadText(state);
  return state.refreshError ? unreadText(state.refreshError) : null;
}

function PoolQueue(
  props: PoolOrderProps & Readonly<{ pool: UsagePlanPool; causeBelow: boolean }>,
) {
  const text = usePlanText();
  const label = props.pool.name ?? null;
  const state = readOrderedQueue(props.selections.get(props.pool.key) ?? 'not_loaded');
  if (!label || !state) return null;
  const title = `${t('usage.board.plans.queueTitle')} · ${label}`;
  const selection = state.selection;
  const trace = selection.decisionTrace;
  const strategy = getPoolStrategyPresentation(trace.strategy);
  const members = readUsagePoolMembers(props.pool, props.accounts, selection, state.activeAccountRef);
  const nextRank = readUsagePoolQueueNextRank(members);
  return (
    <View testID={props.testID} style={[styles.pool, styles.queuePool]}>
      <UsagePlanSectionHead
        title={title}
        meta={[strategy.label, !props.causeBelow && state.refreshError ? unreadText(state.refreshError) : null].filter(Boolean).join(' · ')}
        action={
          <PoolWhy
            serverId={props.serverId}
            accounts={props.accounts}
            pool={props.pool}
            label={label}
            members={members}
            selection={selection}
            memberStatus={state.memberStatus}
            observedAtMs={state.observedAtMs}
            nameOf={props.nameOf}
            nowMs={props.nowMs}
            testID={`${props.testID}.why`}
          />
        }
      />
      {/* Every member used up: there is no order to follow until one comes back, and the pool above already says when
          each returns, so the list is one line; Why keeps every member's reason (acceptance 11-18 #3, #7). */}
      {readUsagePoolNextQuotaRetry(props.pool, props.accounts, selection, props.nowMs) ? (
        <Text testID={`${props.testID}.allUsedUp`} style={[styles.quiet, text.detail]}>{t('usage.board.plans.queueAllUsedUp')}</Text>
      ) : <>
      <Text style={[styles.quiet, text.detail]}>{strategy.description}</Text>
      <View accessibilityRole="list">
        {members.map((member, index) => (
          <QueueRow
            key={member.accountId}
            member={member}
            trace={trace}
            first={index === 0}
            nextRank={nextRank}
            nameOf={props.nameOf}
            nowMs={props.nowMs}
            testID={`${props.testID}.${member.accountId}`}
          />
        ))}
      </View>
      </>}
    </View>
  );
}

function QueueRow(
  props: Readonly<{
    member: UsagePoolMember;
    trace: Trace;
    first: boolean;
    nextRank: number | null;
    nameOf: NameOf;
    nowMs: number;
    testID: string;
  }>,
) {
  const text = usePlanText();
  const { member } = props;
  const name = member.account ? props.nameOf(member.account) : null;
  const window = member.account?.headline ?? null;
  const remaining = window?.remainingFraction ?? null;
  const reason = memberReason(member, props.trace, props.nowMs, props.nextRank);
  const left =
    remaining === null
      ? null
      : t('usage.board.plans.cellLeft', {
          percent: formatPlanPercent(remaining),
        });
  return (
    <View
      testID={props.testID}
      style={[styles.row, props.first ? null : styles.rowDivider]}
      accessibilityLabel={[
        member.rank !== null
          ? t('usage.board.plans.queuePlace', { place: member.rank })
          : null,
        name?.title ?? member.accountId,
        member.selected ? t('usage.board.plans.usedFirstInUse') : null,
        reason,
        window
          ? `${window.label}: ${left ?? t('usage.board.plans.cellUnknown')}`
          : null,
      ]
        .filter(Boolean)
        .join(', ')}
    >
      <UsagePlanRank rank={member.rank} selected={member.selected} />
      <View style={styles.rowText}>
        <View style={styles.rowTitle}>
          {name ? (
            <UsagePlanIdentity name={name} />
          ) : (
            <Text style={[styles.quiet, text.title]} numberOfLines={1}>
              {t('usage.board.plans.queueUnreadMember')}
            </Text>
          )}
          {member.selected ? (
            <StatusPill
              variant="neutral"
              hideDot
              labelVariant="phrase"
              label={t('usage.board.plans.usedFirstInUse')}
            />
          ) : null}
        </View>
        {reason ? (
          <Text style={[styles.quiet, text.detail]} numberOfLines={2}>
            {reason}
          </Text>
        ) : null}
      </View>
      {window ? (
        // The value alone: the pool above draws every member's meter, so the order list says its place and
        // reason without drawing them again (acceptance 11-18 #7).
        <View style={styles.rowMeter}>
          <Text
            style={[
              styles.rowValue,
              text.detail,
              window.tone === 'danger' ? styles.danger : null,
            ]}
            numberOfLines={1}
          >
            {left ?? t('usage.board.plans.cellUnknown')}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/**
 * Now → Next → Then (lab `p2pool` U2): the same order as three steps, for a tile. Members the selector
 * left out are named on one quiet line beneath.
 */
export function UsagePoolSteps(props: PoolOrderProps) {
  const text = usePlanText();
  if (props.pools.length === 0) return null;
  const sharedCause = readSharedUnreadCause(props.pools, props.selections);
  return (
    <View testID={props.testID} style={styles.pools}>
      {props.pools.map((pool) => {
        const label = pool.name ?? null;
        const state = props.selections.get(pool.key) ?? 'not_loaded';
        if (!label) return null;
        if (typeof state === 'string' || 'status' in state) {
          return (
            <UsagePlanSectionHead
              key={pool.key}
              title={label}
              meta={sharedCause ? null : unreadText(state)}
            />
          );
        }
        const members = readUsagePoolMembers(
          pool,
          props.accounts,
          state.selection,
          state.activeAccountRef,
        );
        if (state.memberStatus === 'none_known') {
          return <UsagePlanSectionHead key={pool.key} title={label} meta={!sharedCause && state.refreshError ? unreadText(state.refreshError) : null} />;
        }
        if (readUsagePoolNextQuotaRetry(pool, props.accounts, state.selection, props.nowMs)) {
          // No step to take until one comes back; each member's return is in the rows above (acceptance 11-18 #7).
          return (
            <View key={pool.key} testID={`${props.testID}.${pool.groupId}`} style={styles.pool}>
              <UsagePlanSectionHead title={label} />
              <Text testID={`${props.testID}.${pool.groupId}.allUsedUp`} style={[styles.quiet, text.detail]}>
                {t('usage.board.plans.queueAllUsedUp')}
              </Text>
            </View>
          );
        }
        const steps = members
          .filter((member) => member.rank !== null)
          .slice(0, 3);
        const skipped = members.filter(
          (member) => member.rank === null && member.exclusion,
        );
        const stepKeys = [
          'usage.board.plans.stepNow',
          'usage.board.plans.usedFirstNext',
          'usage.board.plans.stepThen',
        ] as const;
        return (
          <View
            key={pool.key}
            testID={`${props.testID}.${pool.groupId}`}
            style={styles.pool}
          >
            <UsagePlanSectionHead
              title={label}
              action={<PoolWhy serverId={props.serverId} accounts={props.accounts} pool={pool} label={label}
                members={members} selection={state.selection} memberStatus={state.memberStatus} observedAtMs={state.observedAtMs}
                nameOf={props.nameOf} nowMs={props.nowMs} testID={`${props.testID}.${pool.groupId}.why`} />}
              meta={
                [getPoolStrategyPresentation(
                  state.selection.decisionTrace.strategy,
                ).label, !sharedCause && state.refreshError ? unreadText(state.refreshError) : null].filter(Boolean).join(' · ')
              }
            />
            <View style={styles.steps} accessibilityRole="list">
              {steps.map((member, index) => {
                const name = member.account
                  ? props.nameOf(member.account)
                  : null;
                const remaining =
                  member.account?.headline?.remainingFraction ?? null;
                return (
                  <View
                    key={member.accountId}
                    testID={`${props.testID}.${pool.groupId}.${member.accountId}`}
                    style={[styles.step, index > 0 ? styles.stepDivider : null]}
                    accessibilityLabel={[
                      t(stepKeys[index]!),
                      name?.title ?? member.accountId,
                      remaining === null
                        ? null
                        : t('usage.board.plans.cellLeft', {
                            percent: formatPlanPercent(remaining),
                          }),
                    ]
                      .filter(Boolean)
                      .join(', ')}
                  >
                    <Text style={[styles.quiet, text.detail]}>
                      {t(stepKeys[index]!)}
                    </Text>
                    {name ? <UsagePlanIdentity name={name} compact /> : null}
                    <MeterBar
                      height={4}
                      tone={
                        member.account?.headline &&
                        member.account.headline.tone !== 'success'
                          ? member.account.headline.tone
                          : 'neutral'
                      }
                      fillFraction={remaining ?? 0}
                    />
                  </View>
                );
              })}
            </View>
            {skipped.length > 0 ? (
              <Text style={[styles.quiet, text.detail]} numberOfLines={2}>
                {t('usage.board.plans.stepsSkipped', {
                  names: skipped
                    .map(
                      (member) =>
                        `${member.account ? props.nameOf(member.account).title : member.accountId} (${planExclusionText(member.exclusion!.reason, member.exclusion!.retryAtMs ?? null, props.nowMs)})`,
                    )
                    .join(', '),
                })}
              </Text>
            ) : null}
          </View>
        );
      })}
      {sharedCause ? (
        <Text testID={`${props.testID}.cause`} style={[styles.quiet, text.detail]}>
          {sharedCause}
        </Text>
      ) : null}
    </View>
  );
}

type WhyProps = Readonly<{
  serverId: string;
  accounts: readonly UsagePlanAccount[];
  pool: UsagePlanPool;
  label: string;
  members: readonly UsagePoolMember[];
  selection: Selection;
  memberStatus: UsagePoolMemberStatus;
  observedAtMs: number;
  nameOf: NameOf;
  nowMs: number;
  testID: string;
}>;

/** The trigger carries no detail: the trace is laid out only inside the open popover. */
function PoolWhy(props: WhyProps) {
  const { theme } = useUnistyles();
  const text = usePlanText();
  const anchorRef = React.useRef<View>(null);
  const [open, setOpen] = React.useState(false);
  const detail = useCurrentUiContextLocalCommands([
    { key: 'toggle', title: t('usage.board.plans.whyTitle'), invoke: () => setOpen(value => !value) },
    ...(open ? [{ key: 'close', title: `${t('usage.board.plans.whyTitle')}: ${t('common.close')}`,
      invoke: () => setOpen(false) }] : []),
  ]);
  const close = React.useCallback(() => { void detail.invoke('close'); }, [detail.invoke]);
  return (
    <View ref={anchorRef} collapsable={false}>
      <HappierPressable
        testID={props.testID}
        onPress={() => { void detail.invoke('toggle'); }}
        accessibilityRole="button"
        accessibilityLabel={t('usage.board.plans.whyTitle')}
        expanded={open}
        style={(state) => [
          styles.whyTrigger,
          state.pressed
            ? { opacity: HAPPIER_PRESS_FEEDBACK_V1.opacitySubtle }
            : null,
          focusRingStyle({
            focused: state.focused,
            color: theme.colors.border.focus,
          }),
        ]}
      >
        <Icon name="info" size={13} color={theme.colors.text.secondary} />
        <Text style={[styles.whyTriggerText, text.detail]}>
          {t('usage.board.plans.whyTitle')}
        </Text>
      </HappierPressable>
      {open ? (
        <PoolWhyPopover
          {...props}
          anchorRef={anchorRef}
          onRequestClose={close}
        />
      ) : null}
    </View>
  );
}

function PoolWhyPopover(
  props: WhyProps &
    Readonly<{
      anchorRef: React.RefObject<View | null>;
      onRequestClose: () => void;
    }>,
) {
  const text = usePlanText();
  const trace = props.selection.decisionTrace;
  const strategy = getPoolStrategyPresentation(trace.strategy);
  const selected = props.members.find((member) => member.accountId === props.selection.selected?.profileId) ?? null;
  const selectedName = selected?.account
    ? props.nameOf(selected.account).title
    : null;
  return (
    <Popover
      open
      autoFocusOnOpen
      anchorRef={props.anchorRef}
      focusReturnRef={props.anchorRef}
      placement="auto"
      maxWidthCap={WHY_POPOVER_WIDTH_PX}
      portal={{
        web: true,
        native: true,
        matchAnchorWidth: false,
        anchorAlign: 'end',
      }}
      onRequestClose={props.onRequestClose}
    >
      {({ maxHeight }) => (
        <FloatingOverlay maxHeight={maxHeight} scrollEnabled>
          <View testID={`${props.testID}.detail`} style={styles.why}>
            <View style={styles.whyHead}>
              <Text
                accessibilityRole="header"
                style={[styles.strong, text.title]}
              >
                {selectedName
                  ? t('usage.board.plans.whyAccount', { name: selectedName })
                  : props.memberStatus === 'all_excluded'
                    ? t('usage.board.plans.whyNone') : t('usage.board.plans.whyTitle')}
              </Text>
              <Text style={[styles.quiet, text.detail]}>
                {[
                  t('usage.board.plans.whyDecided', {
                    time: formatMoment(props.observedAtMs, props.nowMs),
                  }),
                  props.label,
                ].join(' · ')}
              </Text>
            </View>
            <Text style={[styles.body, text.detail]}>
              {t(BASIS_SENTENCE_KEYS[trace.selectionBasis])}
            </Text>
            <View accessibilityRole="list">
              {props.members.map((member, index) => (
                <WhyRow
                  key={member.accountId}
                  member={member}
                  first={index === 0}
                  nameOf={props.nameOf}
                  nowMs={props.nowMs}
                  testID={`${props.testID}.candidate.${member.accountId}`}
                />
              ))}
            </View>
            <Text style={[styles.quiet, text.detail]}>
              {`${t('usage.board.plans.whyRule')}: ${strategy.label}. ${strategy.description}`}
            </Text>
            <PoolComparison {...props} />
          </View>
        </FloatingOverlay>
      )}
    </Popover>
  );
}

const EMPTY_COMPARISON: PluginUiResourceSnapshot = Object.freeze({ freshness: 'unknown', pending: 'idle', subscription: 'ended' });
const COMPARISON_STRATEGIES = ConnectedServiceAuthGroupStrategyV1Schema.options;

function readComparisonResponse(snapshot: PluginUiResourceSnapshot) {
  if (isUsageQueryResourceAuthorityLost(snapshot) || !snapshot.value) return null;
  try {
    const parsed = ConnectedServicePoolSelectionGetResponseV1Schema.safeParse(JSON.parse(new TextDecoder().decode(snapshot.value.bytes)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The open detail owns only the question. The shared Resource and selector own its answer. */
function PoolComparison(props: WhyProps) {
  const text = usePlanText();
  const { credentials } = useAuth();
  const lifetime = captureActiveServerAccountScopeLifetime();
  const [strategy, setStrategy] = React.useState(props.selection.decisionTrace.strategy);
  const [question, setQuestion] = React.useState<Readonly<{ kind: 'now' | 'scheduled'; atMs: number }> | null>(null);
  const asked = question !== null;
  const [strategyOpen, setStrategyOpen] = React.useState(false);
  const [momentOpen, setMomentOpen] = React.useState(false);
  const context = React.useMemo(() => asked && credentials && lifetime?.isCurrent()
    && lifetime.scope.serverId === props.serverId ? captureUiUsageQueryAccountContext(credentials) : null,
  [asked, credentials, lifetime, props.serverId]);
  const moment = question?.atMs;
  const machineId = props.pool.selectorMachineId;
  const entry = React.useMemo(() => context && machineId && moment !== undefined ? getUsageQueryResourceStore(context).getEntry({
    hostRead: 'connectedServices.pools.selection.get', input: { machineId,
      group: { service: props.pool.service, groupId: props.pool.groupId }, hypothetical: { strategy, atMs: moment } },
  }) : null, [context, machineId, props.pool.service, props.pool.groupId, strategy, moment]);
  const subscribe = React.useCallback((listener: () => void) => entry?.subscribe(listener, true) ?? (() => {}), [entry]);
  const getSnapshot = React.useCallback(() => entry?.getSnapshot() ?? EMPTY_COMPARISON, [entry]);
  const snapshot = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const response = React.useMemo(() => lifetime?.isCurrent() ? readComparisonResponse(snapshot) : null, [lifetime, snapshot]);
  const retry = async (_input: unknown, callerContext: ActionExecutorContext) => {
    if (!entry || !lifetime?.isCurrent()) return { ok: false as const, code: 'usage_scope_unavailable', errorCode: 'usage_scope_unavailable' };
    const read = await entry.refresh({ callerContext });
    if (!lifetime.isCurrent()) return { ok: false as const, code: 'action_account_scope_changed', errorCode: 'action_account_scope_changed' };
    if (read.error) {
      const code = read.error.code ?? 'connected_account_daemon_runtime_unavailable';
      return { ok: false as const, code, errorCode: code };
    }
    const answer = readComparisonResponse(read);
    if (!answer) return { ok: false as const, code: 'connected_account_daemon_response_invalid', errorCode: 'connected_account_daemon_response_invalid' };
    if ('status' in answer) return { ok: false as const, code: answer.code, errorCode: answer.code };
    return { ok: true as const, result: { status: 'refreshed' } };
  };
  // Only witnessed future clocks are offered; selecting one does not assert that a vendor quota refills then.
  const moments = [...new Set([
    ...props.accounts.filter(account => props.pool.accountKeys.includes(account.key)).flatMap(account => account.windows.map(window => window.resetAtMs)),
    ...props.selection.decisionTrace.orderedEligibleCandidates.map(candidate => candidate.preferenceDeadlineMs),
    ...props.selection.excluded.map(excluded => excluded.retryAtMs),
  ].filter((time): time is number => time != null && time > props.nowMs))].sort((left, right) => left - right);
  const id = `${props.testID}.comparison`;
  const controls = useCurrentUiContextLocalCommands([
    { key: 'strategyMenu', title: t('usage.board.plans.whyRule'), invoke: value => {
      setStrategyOpen(typeof value === 'boolean' ? value : !strategyOpen);
    } },
    ...COMPARISON_STRATEGIES.map(value => ({ key: `strategy:${value}`, title: getPoolStrategyPresentation(value).label,
      invoke: () => {
        setStrategy(value);
        if (!question) setQuestion({ kind: 'now', atMs: Date.now() });
        setStrategyOpen(false);
      } })),
    { key: 'momentMenu', title: t('usage.board.plans.comparisonMoment'), invoke: value => {
      setMomentOpen(typeof value === 'boolean' ? value : !momentOpen);
    } },
    { key: 'moment:now', title: t('usage.board.plans.stepNow'), invoke: () => {
      setQuestion({ kind: 'now', atMs: Date.now() }); setMomentOpen(false);
    } },
    ...moments.map(time => ({ key: `moment:${time}`, title: formatMoment(time, props.nowMs),
      invoke: () => { setQuestion({ kind: 'scheduled', atMs: time }); setMomentOpen(false); } })),
    ...(asked && snapshot.error ? [{ key: 'retry', title: t('common.retry'), invoke: retry }] : []),
  ]);
  return <View style={styles.pool} testID={id}>
    <Text accessibilityRole="header" style={[styles.strong, text.title]}>{t('usage.board.plans.comparisonTitle')}</Text>
    <DropdownMenu testID={`${id}.strategy`} open={strategyOpen} onOpenChange={value => { void controls.invoke('strategyMenu', value); }}
      selectedId={strategy} items={COMPARISON_STRATEGIES.map(value => ({ id: value, title: getPoolStrategyPresentation(value).label }))}
      itemTrigger={{ title: t('usage.board.plans.whyRule') }}
      onSelect={value => { void controls.invoke(`strategy:${value}`); }} />
    <DropdownMenu testID={`${id}.moment`} open={momentOpen} onOpenChange={value => { void controls.invoke('momentMenu', value); }}
      selectedId={question?.kind === 'scheduled' ? String(question.atMs) : 'now'}
      items={[{ id: 'now', title: t('usage.board.plans.stepNow') }, ...moments.map(time => ({ id: String(time), title: formatMoment(time, props.nowMs) }))]}
      itemTrigger={{ title: t('usage.board.plans.comparisonMoment') }}
      onSelect={value => { void controls.invoke(`moment:${value}`); }} />
    <Text style={[styles.quiet, text.detail]}>{t('usage.board.plans.comparisonNote')}</Text>
    {asked && snapshot.error ? <SurfaceFreshnessLine testID={`${id}.failed`} tone="warning"
      reason={t('usage.board.plans.usedFirstReadFailed')}
      action={{ label: t('common.retry'), onPress: async () => { await controls.invoke('retry'); } }} /> : null}
    {asked ? !entry ? <Text style={[styles.quiet, text.detail]}>{t('usage.board.plans.usedFirstNoMachine')}</Text>
      : response && 'status' in response ? <Text style={[styles.quiet, text.detail]}>{t('usage.board.plans.usedFirstReadFailed')}</Text>
      : response && 'group' in response && moment !== undefined ? <View accessibilityRole="list">{readUsagePoolMembers(props.pool, props.accounts, response.selection, response.activeAccountRef).map((member, index) =>
        <WhyRow key={member.accountId} member={member} first={index === 0} nameOf={props.nameOf} nowMs={moment} testID={`${id}.candidate.${member.accountId}`} />)}</View>
      : snapshot.error ? null : <Text style={[styles.quiet, text.detail]}>{t('usage.board.plans.hintLoading')}</Text> : null}
  </View>;
}

const BASIS_SENTENCE_KEYS = {
  preference: 'usage.board.plans.whyBasisPreference',
  primary_restore: 'usage.board.plans.whyBasisPrimaryRestore',
  active_stickiness: 'usage.board.plans.whyBasisSticky',
  soft_switch: 'usage.board.plans.whyBasisSoftSwitch',
  manual_strategy: 'usage.board.plans.whyBasisManual',
  no_eligible_members: 'usage.board.plans.whyBasisNoneEligible',
} as const satisfies Record<Trace['selectionBasis'], Parameters<typeof t>[0]>;

/** One candidate: the quota evidence the selector used (its own number and age), then its decision. */
function WhyRow(
  props: Readonly<{
    member: UsagePoolMember;
    first: boolean;
    nameOf: NameOf;
    nowMs: number;
    testID: string;
  }>,
) {
  const text = usePlanText();
  const { member } = props;
  const name = member.account ? props.nameOf(member.account) : null;
  const quota = member.evidence?.quotaEvidence ?? null;
  const deadline = member.candidate?.preferenceDeadlineMs ?? null;
  const evidence = [
    quota === null
      ? null
      : quota.status === 'stale_or_missing'
        ? t('usage.board.plans.whyEvidenceMissing')
        : quota.remainingPercent != null
          ? t('usage.board.plans.cellLeft', {
              percent: `${Math.round(quota.remainingPercent)}%`,
            })
          : null,
    quota?.capturedAtMs !== undefined
      ? t('usage.board.plans.whyChecked', {
          time: formatMoment(quota.capturedAtMs, props.nowMs),
        })
      : null,
    deadline !== null
      ? t('usage.board.plans.queueDeadline', {
          time: formatMoment(deadline, props.nowMs),
        })
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const decision =
    member.evidence?.decision ??
    (member.selected
      ? 'selected'
      : member.rank !== null
        ? 'eligible'
        : 'excluded');
  const exclusionReason =
    member.evidence?.exclusionReason ?? member.exclusion?.reason ?? null;
  const retryAtMs =
    member.evidence?.retryAtMs ?? member.exclusion?.retryAtMs ?? null;
  const decisionText =
    decision === 'selected'
      ? t('usage.board.plans.whySelected')
      : decision === 'eligible'
        ? t('usage.board.plans.whyEligible')
        : exclusionReason
          ? planExclusionText(exclusionReason, retryAtMs, props.nowMs)
          : t('usage.board.plans.queueSkipped');
  return (
    <View
      testID={props.testID}
      style={[styles.row, props.first ? null : styles.rowDivider]}
      accessibilityLabel={[
        name?.title ?? member.accountId,
        evidence,
        decisionText,
      ]
        .filter(Boolean)
        .join(', ')}
    >
      <UsagePlanRank rank={member.rank} selected={member.selected} />
      <View style={styles.rowText}>
        {name ? (
          <UsagePlanIdentity name={name} compact />
        ) : (
          <Text style={[styles.quiet, text.title]}>
            {t('usage.board.plans.queueUnreadMember')}
          </Text>
        )}
        {evidence ? (
          <Text style={[styles.quiet, text.detail]} numberOfLines={3}>
            {evidence}
          </Text>
        ) : null}
      </View>
      <StatusPill
        variant={decision === 'excluded' ? 'warning' : 'neutral'}
        hideDot
        labelVariant="phrase"
        labelNumberOfLines={2}
        label={decisionText}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // A pool's head: name, then its rule (wrapping beneath on a phone), Why at the far end.
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s8, rowGap: theme.space.s2 },
  headTitle: { ...Typography.default('semiBold'), color: theme.colors.text.secondary },
  headMeta: { ...Typography.default(), color: theme.colors.text.tertiary, flexShrink: 1 },
  headAction: { marginLeft: 'auto' },
  pools: { gap: 18 },
  queues: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s24, rowGap: 18 },
  pool: { gap: theme.space.s6 },
  // A pool's order in the row of columns (only there: in a column, a basis would be a height). The pools share the
  // widget's width, so one pool's list runs as wide as the Limits above it (acceptance 11-22 #43).
  queuePool: { flexGrow: 1, flexBasis: QUEUE_MIN_WIDTH_PX, minWidth: 0 },
  bareQueue: { gap: theme.space.s4 },
  bareRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s8 },
  quiet: {
    ...Typography.default(),
    color: theme.colors.text.tertiary,
    fontVariant: ['tabular-nums'],
  },
  body: { ...Typography.default(), color: theme.colors.text.secondary },
  strong: {
    ...Typography.default('semiBold'),
    color: theme.colors.text.primary,
  },
  danger: { color: theme.colors.state.danger.textForeground },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s10,
    paddingVertical: theme.space.s8,
  },
  rowDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
  },
  rowText: { flex: 1, flexBasis: 0, minWidth: 0, gap: theme.space.s2 },
  rowTitle: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    columnGap: theme.space.s8,
    rowGap: theme.space.s2,
  },
  rowMeter: { flexShrink: 0, alignItems: 'flex-end' },
  rowValue: {
    ...Typography.default('semiBold'),
    color: theme.colors.text.primary,
    fontVariant: ['tabular-nums'],
    textAlign: 'right',
  },
  steps: { flexDirection: 'row', alignItems: 'stretch' },
  step: { flex: 1, minWidth: 0, gap: theme.space.s4, paddingRight: theme.space.s10 },
  stepDivider: {
    paddingLeft: theme.space.s10,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: theme.colors.border.default,
  },
  whyTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    borderRadius: theme.borderRadius.sm,
  },
  whyTriggerText: {
    ...Typography.default('medium'),
    color: theme.colors.text.secondary,
  },
  why: { paddingHorizontal: 14, paddingVertical: theme.space.s12, gap: theme.space.s10 },
  whyHead: { gap: theme.space.s2 },
}));
