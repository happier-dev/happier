import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { MachineAdminAccessV1 } from '@happier-dev/protocol/machines/adminAccessV1';

import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import {
  SegmentedChoiceItem,
  type SegmentedChoiceOption,
} from '@/components/ui/lists/SegmentedChoiceItem';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { InlineCode } from '@/components/ui/text/InlineCode';
import { Text } from '@/components/ui/text/Text';
import type { MachineAgentRunAs } from '@/hooks/machine/useMachineGuestExecution';
import { describeAgentIsolationUnavailable } from '@/sync/domains/machines/agentIsolationUnavailableCopy';
import { describeActionExecutionPrerequisite } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import {
  adminAccessEqual,
  describeAdminAccessPreauthorization,
  describeAdminPowerHeadline,
  draftAdminAccess,
  isAdministratorUsernameValid,
  isElevationPlatformUnsupported,
  needsAdminAccessPreauthorizationSteps,
  type AdminAccessMode,
  type AdminAccessPreauthorizationNotice,
} from './adminPower';
import {
  useMachineAdminAccessSave,
  type MachineAdminAccessSave,
} from './useMachineAdminAccessSave';
import { useMachineAdminAccessInspect } from './useMachineAdminAccessInspect';
import { agentsRunAsChoices, useMachineAgentsRunAs, type MachineAgentsRunAsControl } from './useMachineAgentsRunAs';
import { useMachineAuthority } from './useMachineAuthority';

export type MachineAuthorityModel = ReturnType<typeof useMachineAuthority>;

/**
 * How agents run on this Machine, one per-Machine policy: Happier's user, the shared agent user, or a user per
 * person. `value` is the choice under review, else the Machine's policy (`null`: not changeable here); choosing
 * opens the reviewed change, whose step (review, approval, result) sits under the section.
 */
export type MachineSeparateUsersControl = MachineAgentsRunAsControl;

export type MachineAdminPowerControls = Readonly<{
  draftMode: AdminAccessMode | null;
  draftUsername: string;
  onDraftMode: (mode: AdminAccessMode) => void;
  onDraftUsername: (name: string) => void;
  onSave: () => void;
  onRetry?: () => void;
  onAskCheck?: () => void;
  withdrawalPending?: boolean;
  withdrawalNeedsConsole?: boolean;
  onDiscard: () => void;
  save: MachineAdminAccessSave;
  onOpenApproval: (artifactId: string) => void;
}>;

/** Preauthorized the Machine's sudo still refuses: the Machine's own steps, and Check again to read it anew. */
export type MachineAdminAccessPreauthorization = Readonly<{
  notice: AdminAccessPreauthorizationNotice;
  onCheckAgain: () => void;
}>;

const s = 'machineDetailPage.security.admin' as const;

/**
 * Machine → Security → Administrator power (Plan 10/11): who holds administrator power, the saved administrator
 * access (None · Ask each time · Preauthorized) and whether agents run as a separate user. Facts come from the
 * pushed observation and metadata (`useMachineAuthority`); a change is one `machines.setup.adminAccess.set` and needs
 * Manage. Linking an administrator login (lab askSetup) has no producer: Ask names the administrator account only.
 */
export function MachineAdminPowerSection(
  props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    online: boolean | null;
    refreshKey?: number;
    metadataVersion: number;
    /** The machine's metadata is readable here, so a missing saved policy is the canonical default (None). */
    metadataReadable: boolean;
    /** Elevation needs Manage (10-31); a Use grantee reads the facts only. */
    canManage: boolean;
    shared: boolean;
    onOpenApproval: (artifactId: string) => void;
    /** Opens where "Agents run as" is chosen; Security shows its value as a link row rather than a second control. */
    onOpenRunAs?: () => void;
  }>,
) {
  const authority = useMachineAuthority({
    machineId: props.machineId,
    serverId: props.serverId,
    enabled: true,
    freshness: props.online === true ? 'current' : 'stale',
    sharedMachine: props.shared,
  });
  const { save, submit, reset } = useMachineAdminAccessSave({
    serverId: props.serverId,
    machineId: props.machineId,
  });
  const saved = readSavedAdminAccess(
    authority.desiredAdminAccess,
    props.metadataReadable,
  );
  const [draft, setDraft] = React.useState<Readonly<{
    mode: AdminAccessMode;
    username: string;
  }> | null>(null);
  // A saved or changed-elsewhere policy ends the draft; the pushed metadata is the truth from then on.
  React.useEffect(() => {
    if (save.kind === 'saved' || save.kind === 'conflict' || save.kind === 'withdrawalNeedsConsole' || save.kind === 'askNeedsConsole') setDraft(null);
  }, [save.kind]);
  // A save that kept the Machine's issue means Preauthorized is saved even before the pushed metadata says so.
  const savedIssue = save.kind === 'saved' ? save.preauthorizationIssue ?? null : null;
  const noticeInput = {
    mode: savedIssue && !draft ? 'preauthorized' as const : draft?.mode ?? saved?.mode ?? null,
    observation: authority.observation,
    canManage: props.canManage,
    online: props.online,
  };
  const inspect = useMachineAdminAccessInspect({
    serverId: props.serverId,
    machineId: props.machineId,
    enabled: needsAdminAccessPreauthorizationSteps(noticeInput),
  });
  const { adopt, check } = inspect;
  const presented = useLayoutPresentationActive();
  const lastRefreshKey = React.useRef(props.refreshKey);
  React.useEffect(() => {
    if (lastRefreshKey.current === props.refreshKey) return;
    lastRefreshKey.current = props.refreshKey;
    if (presented && props.online === true) void check();
  }, [check, presented, props.online, props.refreshKey]);
  React.useEffect(() => {
    if (savedIssue) adopt(savedIssue);
  }, [savedIssue, adopt]);
  const preauthorizationNotice = describeAdminAccessPreauthorization({ ...noticeInput, read: inspect.read });
  const separateUsers = useMachineAgentsRunAs({
    serverId: props.serverId,
    machineId: props.machineId,
    machineName: props.machineName,
    canManage: props.canManage,
    authority,
    testID: 'machine-security-separate-users',
    onOpenApproval: props.onOpenApproval,
  });
  const observation = authority.observation;
  const dropIn = observation?.managedDropIn;
  const withdrawing = !draft && saved?.mode === 'none';
  const withdrawalPending = withdrawing && (dropIn === 'valid' || dropIn === 'invalid');
  const withdrawalNeedsConsole = props.canManage && withdrawing && observation?.daemonUid !== 0
    && observation?.passwordlessSudoToRoot === 'denied'
    && (withdrawalPending || (dropIn === 'unknown' && observation.reasonCode === 'needs_admin_to_check'));
  const controls: MachineAdminPowerControls = {
    draftMode: draft?.mode ?? null,
    draftUsername:
      draft?.username ??
      (saved?.mode === 'ask' ? saved.administratorUsername : ''),
    onDraftMode: (mode) => {
      reset();
      setDraft((prev) => ({
        mode,
        username:
          prev?.username ??
          (saved?.mode === 'ask' ? saved.administratorUsername : ''),
      }));
    },
    onDraftUsername: (username) => {
      reset();
      setDraft((prev) => ({ mode: prev?.mode ?? 'ask', username }));
    },
    onSave: () => {
      const next = draft ? draftAdminAccess(draft.mode, draft.username) : null;
      if (saved && next && !adminAccessEqual(saved, next))
        void submit(saved, next, props.metadataVersion);
    },
    onRetry: (() => {
      if (!props.canManage || props.online !== true || !saved) return undefined;
      const next = withdrawalPending && !withdrawalNeedsConsole && (save.kind === 'idle' || save.kind === 'failed') ? saved
        : save.kind === 'failed' && draft ? draftAdminAccess(draft.mode, draft.username) : null;
      if (!next) return undefined;
      return () => { void submit(saved, next, props.metadataVersion); };
    })(),
    withdrawalPending,
    withdrawalNeedsConsole,
    onAskCheck: props.canManage && props.online === true && saved?.mode === 'ask'
      && !draft && save.kind !== 'saving' && !isElevationPlatformUnsupported(observation)
      ? () => { void submit(saved, saved, props.metadataVersion); }
      : undefined,
    onDiscard: () => {
      reset();
      setDraft(null);
    },
    save,
    onOpenApproval: props.onOpenApproval,
  };
  return (
    <MachineAdminPowerView
      authority={authority}
      saved={saved}
      machineName={props.machineName}
      online={props.online}
      canManage={props.canManage}
      controls={controls}
      preauthorization={preauthorizationNotice
        ? { notice: preauthorizationNotice, onCheckAgain: () => void check() }
        : null}
      separateUsers={separateUsers}
      {...(props.onOpenRunAs ? { onOpenRunAs: props.onOpenRunAs } : {})}
    />
  );
}

/** The canonical default applies only when the metadata is readable; otherwise the saved choice is unknown. */
export function readSavedAdminAccess(
  desired: MachineAdminAccessV1 | null,
  metadataReadable: boolean,
): MachineAdminAccessV1 | null {
  return desired ?? (metadataReadable ? { version: 1, mode: 'none' } : null);
}

export function MachineAdminPowerView(
  props: Readonly<{
    authority: MachineAuthorityModel;
    saved: MachineAdminAccessV1 | null;
    machineName: string;
    online: boolean | null;
    canManage: boolean;
    controls: MachineAdminPowerControls;
    separateUsers: MachineSeparateUsersControl | null;
    preauthorization: MachineAdminAccessPreauthorization | null;
    /** Opens where "Agents run as" is chosen (Settings); here its value is a link row, not a second control. */
    onOpenRunAs?: () => void;
  }>,
) {
  const { authority, saved, controls, separateUsers } = props;
  const machine = props.machineName;
  const headline = describeAdminPowerHeadline(authority, machine);
  const observation = authority.observation;
  const unsupported = isElevationPlatformUnsupported(observation);
  const editable =
    props.canManage &&
    props.online === true &&
    saved !== null &&
    controls.save.kind !== 'saving';
  const mode = controls.draftMode ?? saved?.mode ?? null;
  const options: SegmentedChoiceOption<AdminAccessMode>[] = [
    {
      id: 'none',
      label: t(`${s}.none`),
      description: t(`${s}.noneDescription`),
    },
    {
      id: 'ask',
      label: t(`${s}.ask`),
      description: t(`${s}.askDescription`),
      ...(unsupported
        ? { unavailableReason: t(`${s}.platformUnsupported`) }
        : {}),
    },
    {
      id: 'preauthorized',
      label: t(`${s}.preauthorized`),
      description: t(`${s}.preauthorizedDescription`),
      ...(unsupported
        ? { unavailableReason: t(`${s}.platformUnsupported`) }
        : {}),
    },
  ];
  const runAsOptions: SegmentedChoiceOption<MachineAgentRunAs>[] = agentsRunAsChoices();
  const next = controls.draftMode
    ? draftAdminAccess(controls.draftMode, controls.draftUsername)
    : null;
  const changed =
    controls.draftMode !== null &&
    saved !== null &&
    (next === null || !adminAccessEqual(saved, next));
  const usernameInvalid =
    mode === 'ask' &&
    controls.draftUsername !== '' &&
    !isAdministratorUsernameValid(controls.draftUsername);
  return (
    <View testID="machine-security-admin">
      <ItemGroup
        testID="machine-security-admin-group"
        title={t(`${s}.title`)}
        description={
          <Text>
            {headline.statement}
            {headline.rest ? ' ' : null}
            {headline.rest ? <HeadlineRest attention={headline.attention}>{headline.rest}</HeadlineRest> : null}
            {authority.tailscaledOperator.currentAuthorization === 'allowed' ? ` ${t(`${s}.tailscalePower`)}` : null}
            {authority.freshness === 'current' && authority.groupMembership.state === 'pendingRestart'
              ? ` ${t(`${s}.groupsPendingRestart`)}` : null}
          </Text>
        }
      >
        {observation?.daemonUsername ? (
          <Item
            testID="machine-security-admin-runs-as"
            title={t(`${s}.runsAs`)}
            subtitle={describeRunsAs(authority, observation.daemonIdentity === 'root')}
            showChevron={false}
            rightElement={<InlineCode>{observation.daemonUsername}</InlineCode>}
          />
        ) : null}
        {mode !== null && !props.canManage ? (
          <Item
            testID="machine-security-admin-access"
            title={t(`${s}.access`)}
            subtitle={options.find((option) => option.id === mode)?.label}
            showChevron={false}
          />
        ) : mode !== null ? (
          <SegmentedChoiceItem<AdminAccessMode>
            testID="machine-security-admin-access"
            testIDPrefix="machine-security-admin-access"
            title={t(`${s}.access`)}
            options={options}
            value={mode}
            disabled={!editable}
            onChange={controls.onDraftMode}
          />
        ) : (
          <Item
            testID="machine-security-admin-access"
            title={t(`${s}.access`)}
            subtitle={t(`${s}.accessUnknown`)}
            showChevron={false}
          />
        )}
        {mode === 'ask' ? (
          <Item
            testID="machine-security-admin-administrator"
            title={t(`${s}.administrator`)}
            subtitle={t(`${s}.administratorDisclosure`)}
            subtitleLines={0}
            showChevron={false}
            accessoryLayout="adaptive"
            rightElement={
              editable ? (
                <FieldTextInput
                  testID="machine-security-admin-administrator-input"
                  value={controls.draftUsername}
                  accessibilityLabel={t(`${s}.administrator`)}
                  placeholder={t(`${s}.administratorPlaceholder`)}
                  autoCapitalize="none"
                  autoComplete="off"
                  error={
                    usernameInvalid ? t(`${s}.administratorInvalid`) : undefined
                  }
                  onChangeText={controls.onDraftUsername}
                />
              ) : saved?.mode === 'ask' ? (
                <InlineCode>{saved.administratorUsername}</InlineCode>
              ) : undefined
            }
          />
        ) : null}
        {separateUsers?.value && props.canManage ? (
          // One control for one decision (owner, 12-04): it lives in Settings; here its value links there.
          <Item
            testID="machine-security-admin-isolation"
            title={t(`${s}.isolationTitle`)}
            subtitle={describeIsolation(authority)}
            subtitleLines={0}
            detail={runAsOptions.find((option) => option.id === separateUsers.value)?.label}
            showChevron={props.onOpenRunAs !== undefined}
            {...(props.onOpenRunAs ? { onPress: props.onOpenRunAs } : {})}
          />
        ) : (
          <Item
            testID="machine-security-admin-isolation"
            title={t(`${s}.isolationTitle`)}
            subtitle={describeIsolation(authority)}
            subtitleLines={0}
            showChevron={false}
          />
        )}
      </ItemGroup>
      {props.preauthorization ? (
        <AdminAccessPreauthorizationCard machineName={machine} preauthorization={props.preauthorization} />
      ) : null}
      {!props.canManage ? (
        <ItemGroup surface="none">
          <SurfaceFreshnessLine
            testID="machine-security-admin-read-only"
            glyph="lock"
            reason={t(`${s}.readOnly`, { machine })}
          />
        </ItemGroup>
      ) : null}
      {props.canManage && props.online === true && separateUsers?.onRepair ? (
        // The row already says it isn't running yet; the repair is its next action, beneath the sheet.
        <ItemGroup surface="none">
          <SectionButtonRow testID="machine-security-separate-users-repair">
            <RoundButton
              testID="machine-security-separate-users-repair-review"
              size="small"
              display="secondary"
              title={t('machines.sharing.fallback.reviewAgain')}
              onPress={separateUsers.onRepair}
            />
          </SectionButtonRow>
        </ItemGroup>
      ) : null}
      <AdminAccessSaveFoot
        machineName={machine}
        controls={controls}
        changed={changed}
        canSave={next !== null && changed}
        canManage={props.canManage}
        explained={props.preauthorization !== null}
      />
      {props.canManage && controls.onAskCheck && controls.save.kind !== 'askNeedsConsole' ? (
        <ItemGroup surface="none">
          <SectionButtonRow>
            <RoundButton
              testID="machine-security-admin-ask-check"
              size="small"
              display="secondary"
              title={t('machineDetailPage.security.checkAgain')}
              onPress={controls.onAskCheck}
            />
          </SectionButtonRow>
        </ItemGroup>
      ) : null}
    </View>
  );
}

/**
 * What the rest of the headline says about agents; amber when agents hold administrator power (lab `security/off`).
 * The statement before it reads in the description's own tone like every sibling section's (DESIGN-ACCEPT §3).
 */
function HeadlineRest(props: Readonly<{ attention: boolean; children: React.ReactNode }>) {
  const { theme } = useUnistyles();
  return props.attention
    ? <Text style={{ color: theme.colors.state.warning.textForeground }}>{props.children}</Text>
    : <>{props.children}</>;
}

/** How Happier's own service account runs, from the observed service and account facts; unknown facts say nothing. */
export function describeRunsAs(
  authority: Pick<MachineAuthorityModel, 'daemonService' | 'daemonAccount'>,
  root: boolean,
): string | undefined {
  if (root) return t(`${s}.runsAsRoot`);
  const { mode, startsAtBoot } = authority.daemonService;
  const { passwordLocked, loginShell } = authority.daemonAccount;
  const noLogin = loginShell != null && /(nologin|\/false)$/.test(loginShell);
  const facts = [
    mode === 'system' ? t(`${s}.runsAsSystemService`) : mode === 'user' ? t(`${s}.runsAsUserService`) : null,
    startsAtBoot === true ? t(`${s}.runsAsStartsAtBoot`) : null,
    passwordLocked === true ? t(`${s}.runsAsNoPassword`) : null,
    noLogin ? t(`${s}.runsAsNoSignIn`) : null,
  ].filter((fact): fact is string => fact !== null);
  return facts.length > 0 ? facts.join(' · ') : undefined;
}

function describeIsolation(
  authority: MachineAuthorityModel,
): string {
  const { availability, placement } = authority.separateUsers;
  if (availability.kind === 'unavailable') return t(availability.reason === 'metadata_unavailable'
    ? `${s}.isolationUnknown` : `${s}.isolationUnavailable`);
  // Turned on, but the machine refuses every Agent start: say why, never "Agents run as Happier's own user".
  if (placement !== 'daemon' && authority.isolation?.kind === 'unavailable')
    return `${t(`${s}.isolationPending`)} ${describeAgentIsolationUnavailable(authority.isolation)}`;
  if (availability.kind === 'can_turn_on'
    && (authority.isolation == null || authority.isolation.kind === 'unavailable')) return t(`${s}.isolationOff`);
  // Separate users asked for, not observed running: the presenter's repairable state (the review repairs it).
  if (availability.kind === 'repairable') return t(`${s}.isolationPending`);
  switch (authority.isolation?.kind) {
    case 'effective':
      return t(authority.separateUsers.placement === 'member' ? `${s}.isolationMember` : `${s}.isolationEffective`);
    case 'disabled':
      return t(`${s}.isolationOff`);
    case 'enable_required':
      return t(`${s}.isolationEnableRequired`);
    case 'applying':
      return t(`${s}.isolationApplying`);
    case 'unavailable':
      return t(`${s}.isolationUnavailable`);
    default:
      return t(`${s}.isolationUnknown`);
  }
}

/**
 * Preauthorized while the Machine's sudo still asks for a password: what to do there, in the Machine's own commands
 * (copyable), with the typed cause under Technical details and Check again as the one next step. The headline already
 * says Preauthorized isn't in effect, so this card only says why and what to run.
 */
function AdminAccessPreauthorizationCard(
  props: Readonly<{ machineName: string; preauthorization: MachineAdminAccessPreauthorization }>,
) {
  const { notice, onCheckAgain } = props.preauthorization;
  const machine = props.machineName;
  const { theme } = useUnistyles();
  const step = { color: theme.colors.text.secondary } as const;
  const steps = notice.kind === 'steps' || notice.kind === 'reading';
  return (
    <ItemGroup surface="none">
      <SurfaceStateCard
        testID="machine-security-admin-preauthorization"
        kind="warning"
        layout="inline"
        title={t(steps ? `${s}.preauthorizedStepsTitle` : `${s}.preauthorizedAllowTitle`, { machine })}
        reason={t(notice.kind === 'readFailed' ? `${s}.preauthorizedStepsUnread` : `${s}.preauthorizedSudoAsks`)}
        diagnosticCode={notice.kind === 'reading' || notice.kind === 'unread' ? null : notice.kind === 'readFailed' ? notice.code : notice.cause}
        body={notice.kind === 'steps' ? (
          <View style={{ gap: theme.space.s8, alignSelf: 'stretch' }}>
            <Text variant="body" style={step}>{t(`${s}.preauthorizedOpenSudoSettings`)}</Text>
            <View testID="machine-security-admin-preauthorization-command">
              <CodeBlockView code={notice.command} language="shell" showHeaderRow={false} wrap showCopyButton />
            </View>
            <Text variant="body" style={step}>{t(`${s}.preauthorizedAddLine`)}</Text>
            <View testID="machine-security-admin-preauthorization-rule">
              <CodeBlockView code={notice.sudoersRule} showHeaderRow={false} wrap showCopyButton />
            </View>
          </View>
        ) : notice.kind === 'noSteps' ? (
          <Text variant="body" style={step}>{t(`${s}.preauthorizedAdministratorAllows`)}</Text>
        ) : undefined}
        action={{
          label: t('machineDetailPage.security.checkAgain'),
          testID: 'machine-security-admin-preauthorization-check',
          busy: notice.kind === 'reading' || (notice.kind !== 'unread' && notice.checking),
          onPress: onCheckAgain,
        }}
      />
    </ItemGroup>
  );
}

/** Save sits after the section's sheet; the Action's own confirmation is the review. */
function AdminAccessSaveFoot(
  props: Readonly<{
    machineName: string;
    controls: MachineAdminPowerControls;
    changed: boolean;
    canSave: boolean;
    canManage: boolean;
    /** The Preauthorized card already says where a just-saved choice stands. */
    explained: boolean;
  }>,
) {
  const { save } = props.controls;
  const machine = props.machineName;
  const showPendingWithdrawal = save.kind === 'idle' && props.controls.withdrawalPending;
  const showWithdrawalConsole = save.kind === 'withdrawalNeedsConsole' || (save.kind === 'idle' && props.controls.withdrawalNeedsConsole);
  const withdrawalPath = save.kind === 'withdrawalNeedsConsole' ? save.path : undefined;
  if (save.kind === 'askNeedsConsole') {
    if (!props.canManage) return null;
    const { onAskCheck } = props.controls;
    const names = { machine, choice: t(`${s}.ask`) };
    return (
      <ItemGroup surface="none">
        <SurfaceStateCard
          testID="machine-security-admin-ask-setup"
          kind="warning"
          layout="inline"
          title={save.command ? t(`${s}.askSetupCommand`, names) : t(`${s}.askSetupFallback`, names)}
          reason={save.command ? t(`${s}.askSetupSudoScope`) : undefined}
          body={save.command ? (
            <View testID="machine-security-admin-ask-command">
              <CodeBlockView code={save.command} language="shell" showHeaderRow={false} wrap showCopyButton />
            </View>
          ) : undefined}
          action={onAskCheck ? {
            label: t('machineDetailPage.security.checkAgain'),
            testID: 'machine-security-admin-ask-check',
            onPress: onAskCheck,
          } : undefined}
        />
      </ItemGroup>
    );
  }
  if (save.kind === 'saved' && props.explained && save.preauthorizationIssue) return null;
  if (
    showPendingWithdrawal ||
    showWithdrawalConsole ||
    save.kind === 'saved' ||
    save.kind === 'conflict' ||
    save.kind === 'failed'
  ) {
    const needsConsole = save.kind === 'failed'
      && describeActionExecutionPrerequisite(save.code)?.recovery === 'machine_console';
    return (
      <ItemGroup surface="none">
        <SurfaceStateCard
          testID="machine-security-admin-result"
          kind={
            save.kind === 'saved'
              ? 'success'
              : save.kind === 'conflict' || showPendingWithdrawal || showWithdrawalConsole
                ? 'warning'
                : 'error'
          }
          layout="inline"
          size="line"
          title={showPendingWithdrawal ? t(`${s}.withdrawalPending`, { machine })
            : showWithdrawalConsole ? t(`${s}.withdrawalCheck`, { machine })
            : needsConsole ? t('machineDetailPage.security.reasons.adminAccessUnavailable') : t(
            save.kind === 'saved'
              ? `${s}.saved`
              : save.kind === 'conflict'
                ? `${s}.conflict`
                : `${s}.failed`,
            { machine },
          )}
          diagnosticCode={save.kind === 'failed' ? save.code : null}
          reason={showWithdrawalConsole
            ? withdrawalPath ? t(`${s}.withdrawalConsoleFile`, { path: withdrawalPath }) : t(`${s}.withdrawalConsole`)
            : save.kind === 'failed' ? save.message : undefined}
          action={!showWithdrawalConsole && (showPendingWithdrawal || save.kind === 'failed' && !needsConsole) && props.controls.onRetry ? {
            label: t('common.retry'),
            ...(props.controls.withdrawalPending ? { testID: 'machine-security-admin-withdrawal-retry' } : {}),
            onPress: props.controls.onRetry,
          } : undefined}
          secondaryAction={showPendingWithdrawal || save.kind === 'idle' ? undefined : {
            label: t('common.close'),
            onPress: props.controls.onDiscard,
          }}
        />
      </ItemGroup>
    );
  }
  if (!props.changed && save.kind === 'idle') return null;
  return (
    <ItemGroup surface="none">
      {save.kind === 'saving' && save.approval ? (
        <ActionApprovalPendingNotice
          testID="machine-security-admin-approval"
          message={t(`${s}.approvalWaiting`)}
          onOpenApproval={() =>
            props.controls.onOpenApproval(save.approval!.artifactId)
          }
        />
      ) : null}
      {save.kind === 'saving' && save.checkingAsk ? null : (
        <SectionButtonRow testID="machine-security-admin-save-row">
          <RoundButton
            testID="machine-security-admin-save"
            size="small"
            title={t(`${s}.save`)}
            disabled={!props.canSave || save.kind === 'saving'}
            loading={save.kind === 'saving' && save.approval === null}
            onPress={props.controls.onSave}
          />
          <RoundButton
            testID="machine-security-admin-discard"
            size="small"
            display="secondary"
            title={t(`${s}.discard`)}
            onPress={props.controls.onDiscard}
          />
        </SectionButtonRow>
      )}
    </ItemGroup>
  );
}
