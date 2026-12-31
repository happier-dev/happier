import * as React from 'react';
import { presentProjectSourceIssue, presentProjectSourceReadIssue } from './projectSourceIssue';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type {
  ProjectSourceV1,
  SourceAttachmentV1,
} from '@happier-dev/protocol/projects/sources/projectSourceV1';
import type { PromptArtifactRefV1 } from '@happier-dev/protocol/prompts/library/promptArtifactRefsV1';
import { isManagedWorkspaceRefV2, type WorkspaceAddressV2, type WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { resolveWorkspaceSyncExecutionMachineIdV1 } from '@happier-dev/protocol/workspaces/workspaceSyncTopology';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { showProjectSourceShareSheet } from '@/components/sharing/projects/showProjectSourceShareSheet';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { Icon } from '@/components/ui/icons/Icon';
import { KeyboardStickyFooter } from '@/components/ui/keyboardAvoidance/KeyboardStickyFooter';
import { NavigationBackChromeProvider, useNavigationBackControl } from '@/components/ui/layout/NavigationBackChrome';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { ProjectSourcesBackHeader } from './ProjectSourcesBackHeader';
import { useHappierCollectionLayout } from '@happier-dev/plugin-ui/presentation';
import {
  PageHeader,
  type PageHeaderMetaFact,
} from '@/components/ui/layout/PageHeader';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { PageHeaderMarkIcon } from '@/components/ui/layout/PageHeaderMarkSlot';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item, type ItemProps } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { TeamSignInRequiredCard } from '@/components/teams/entry/TeamSignInRequiredCard';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import {
  useActiveMachineFacts,
  useMachineListForServer,
} from '@/sync/domains/state/storage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { EMPTY_WORKSPACE_REFS } from '@/sync/store/domains/projectAccountRows';
import { getMachineDisplayName, resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { t } from '@/text';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { resolveWorkspaceRefByAddress, selectSourceCheckoutWorkspaceRefs } from '@/sync/domains/workspaces/workspaceRefs';
import { useViewportClass } from '@/utils/platform/useViewportClass';

import { ProjectRefSelect } from '../ProjectRefSelect';
import { useProjectCheckoutCensus } from '@/sync/domains/workspaces/useAddressedProjectCheckoutCensus';
import { useProjectDashboardDocument } from '@/components/widgets/area/useProjectDashboardDocument';
import { projectDashboardDisplayName } from '@/components/projects/navigation/projectPageDisplay';
import { useProjectDashboardOwner } from '@/components/projects/overview/useProjectDashboardOwner';
import { documentShareAccessLabel } from '@/components/sharing/documents/documentShareLevels';
import { presentShareAudience, presentSharePrincipal } from '@/components/sharing/sharePrincipalPresentation';

import type {
  ProjectSourceDraft,
  ProjectSourcesController,
  ProjectSourcesState,
} from './projectSourcesController';
import { getProjectSourceSharingAudience } from './projectSourcesController';
import { SubjectTriggersSection } from '@/components/workflows/triggers/SubjectTriggersSection';
import { formatProjectSourceAddress, formatProjectSourceLocation } from './projectSourceAddress';
import { presentProjectSourceAddressReading, type ProjectSourceAddressResolution, type ProjectSourceSaveDisabledReason } from './resolveProjectSourceAddress';
import { ProjectSourceAddressRefusalRow } from './ProjectSourceAddressRefusalRow';
import {
  readSourceTeamId,
} from './ProjectSourcesRail';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { SourceFinishSharingRow } from './SourceFinishSharingRow';
import { SourceTeamSetupRow } from './SourceTeamSetupRow';
import { ReviewRequiredPeopleSection } from '@/components/reviews/rules/ReviewRequiredPeopleSection';
import { SourceSetupSection, readSourceSetupAttachment } from './SourceSetupSection';

function lastSegment(nameWithOwner: string): string {
  return nameWithOwner.split('/').filter(Boolean).pop() ?? nameWithOwner;
}

function sourceAudienceDescription(creating: boolean): string {
  return creating ? t('projects.sources.shareAfterSave') : t('projects.sources.ownCredential');
}

/**
 * "Who can see it" (lab `p-sources`): who can use this Source, opening the one Source share sheet
 * (Account, Team or group; view grants only). The disclosure above says exactly what they can read.
 */
const SourceAudienceRow = React.memo(function SourceAudienceRow(
  props: Readonly<{
    summary: string;
    /** The share sheet opens only on a saved Source this person may manage. */
    onShare: NonNullable<ItemProps['onPress']> | null;
    creating: boolean;
    /** On a phone the row is label + value only; its sentence moves to the section description. */
    compact: boolean;
    testID: string;
  }>,
) {
  return (
    <Item
      testID={props.testID}
      title={t('projects.sources.sharedWith')}
      subtitle={props.compact ? undefined : sourceAudienceDescription(props.creating)}
      detail={props.summary}
      showChevron={props.onShare !== null}
      {...(props.onShare ? { onPress: props.onShare } : {})}
    />
  );
});

/** One attached dashboard: its name and access come from the admitted document, never the Source. */
const DashboardAttachmentRow = React.memo(function DashboardAttachmentRow(
  props: Readonly<{
    reference: PromptArtifactRefV1;
    /** The Home this page reads; a reference qualified to another Home is never read from this one's cache. */
    serverId: string;
    checkouts: readonly WorkspaceRefV1[];
    canChooseCheckout: boolean;
    canDetach: boolean;
    onDetach: (reference: PromptArtifactRefV1) => void;
    onOpen?: (reference: PromptArtifactRefV1, workspace?: WorkspaceAddressV2) => void;
  }>,
) {
  const { theme } = useUnistyles();
  const [open, setOpen] = React.useState(false);
  const { checkouts } = props;
  const elsewhere =
    props.reference.serverId !== undefined &&
    !areServerProfileIdentifiersEquivalent(
      props.reference.serverId,
      props.serverId,
    );
  const { document, loaded, grants } = useProjectDashboardDocument(props.reference, props.serverId, true);
  const readable = document !== null;
  const canOpen = readable && (checkouts.length > 0 || props.canChooseCheckout) && props.onOpen !== undefined;
  // Roster visibility comes from the same admitted grants reader as the Share sheet.
  const owner = useProjectDashboardOwner(props.reference.serverId ?? props.serverId, document?.surface.accountId ?? null);
  const access =
    document?.access === 'edit'
      ? t('shareSheet.documents.levels.canEdit')
      : document?.access === 'view'
        ? t('shareSheet.levels.canView')
        : null;
  const grantSummary = grants?.map(grant => {
    const principal = presentSharePrincipal({ ref: grant.principal, name: grant.display.name,
      username: grant.display.username, viewerAccountId: document?.viewerScope.accountId });
    // The lab reads a grant as a sentence ("Acme can read"): the recipient, then the level word in running case.
    const level = documentShareAccessLabel(props.reference.artifactId, 'widget-area-layout.v1', grant.accessLevel);
    return `${principal.displayName} ${level.charAt(0).toLocaleLowerCase()}${level.slice(1)}`;
  }).join(' · ');
  const row = (showPicker?: () => void) => (
    <Item
      testID={`projects.sources.dashboard.${props.reference.serverId ?? props.serverId}:${props.reference.artifactId}`}
      icon={
        <Icon
          name={readable || !loaded ? 'squares-four' : 'lock'}
          size={18}
          color={theme.colors.text.secondary}
        />
      }
      title={
        readable
          ? projectDashboardDisplayName(document)
          : loaded
            ? t('projects.sources.dashboardUnavailableTitle')
            : ' '
      }
      subtitle={
        readable
          ? ([owner?.displayName, grantSummary || access].filter(Boolean).join(' · ') || undefined)
          : elsewhere
            ? t('projects.sources.dashboardOtherHome')
            : loaded
              ? t('projects.dashboard.unavailable')
              : undefined
      }
      showChevron={canOpen}
      {...(canOpen ? { onPress: () => {
        if (checkouts.length === 0) props.onOpen?.(props.reference);
        else if (checkouts.length === 1) props.onOpen?.(props.reference, workspaceAddressFromRefV2(checkouts[0]!));
        else showPicker?.();
      } } : {})}
      rightElementOutsidePressable={props.canDetach}
      rightElement={
        props.canDetach ? (
          <RoundButton
            testID={`projects.sources.dashboard.${props.reference.serverId ?? props.serverId}:${props.reference.artifactId}.detach`}
            size="small"
            display="secondary"
            title={t('projects.sources.detach')}
            onPress={() => props.onDetach(props.reference)}
          />
        ) : undefined
      }
    />
  );
  return checkouts.length > 1 && canOpen ? <DropdownMenu
    testID={`projects.sources.dashboard.${props.reference.serverId ?? props.serverId}:${props.reference.artifactId}.checkouts`}
    open={open} onOpenChange={setOpen} selectedId="" header={t('projects.sources.checkoutsTitle')}
    trigger={({ openMenu }) => row(openMenu)}
    items={checkouts.map((ref, index) => ({ id: String(index), title: ref.label ?? ref.rootPath,
      subtitle: formatPathRelativeToHome(ref.rootPath) }))}
    onSelect={id => {
      setOpen(false);
      const checkout = checkouts[Number(id)];
      if (checkout) props.onOpen?.(props.reference, workspaceAddressFromRefV2(checkout));
    }} /> : row();
});

/** "Your checkouts": the exact Project checkouts this Source was opened into, per machine. */
const SourceCheckouts = React.memo(function SourceCheckouts(
  props: Readonly<{
    checkouts: readonly WorkspaceRefV1[];
    serverId: string;
    onOpenCheckout: (address: WorkspaceAddressV2) => void;
  }>,
) {
  const { theme } = useUnistyles();
  const machines = useMachineListForServer(props.serverId);
  const { checkouts } = props;
  const rows = React.useMemo(() => {
    // The machine-name owner names each checkout's Machine, telling same-named ones apart and saying
    // when this Home no longer lists one; never its raw id.
    const names = resolveMachineDisplayNames([
      ...(machines ?? []),
      ...[...new Set(checkouts.map(resolveWorkspaceSyncExecutionMachineIdV1))]
        .filter((id) => !machines?.some((machine) => machine.id === id))
        .map((id) => ({ id, absence: 'unlisted' as const })),
    ]);
    return checkouts.map((primary) => {
      const machineId = resolveWorkspaceSyncExecutionMachineIdV1(primary);
      const machine =
        machines?.find((candidate) => candidate.id === machineId) ?? null;
      return {
        machineId,
        name: names.get(machineId) ?? getMachineDisplayName({ id: machineId, absence: 'unlisted' }),
        homeDir: isManagedWorkspaceRefV2(primary) ? undefined : machine?.metadata?.homeDir ?? undefined,
        primary,
      };
    });
  }, [checkouts, machines]);
  if (rows.length === 0) return null;
  return (
    <ItemGroup title={t('projects.sources.checkoutsTitle')}>
      {rows.map((row) => (
        <Item
          key={`${row.primary.serverId}:${row.machineId}:${row.primary.id}:${row.primary.rootPath}`}
          testID={`projects.sources.checkout.${row.machineId}`}
          icon={
            <Icon
              name="desktop"
              size={18}
              color={theme.colors.text.secondary}
            />
          }
          title={row.name}
          subtitle={formatPathRelativeToHome(row.primary.rootPath, row.homeDir)}
          onPress={() => props.onOpenCheckout(workspaceAddressFromRefV2(row.primary))}
        />
      ))}
    </ItemGroup>
  );
});

export type ProjectSourceDetailProps = Readonly<{
  state: ProjectSourcesState;
  controller: ProjectSourcesController;
  lifetime?: ServerAccountScopeLifetime;
  accountId: string;
  homeName: string;
  teamName: (teamId: string) => string | null;
  /** Teams on this Home that a personal Source may move to (or re-run Move for when already Team-owned). */
  teams?: readonly Readonly<{ id: string; name: string }>[];
  /** The new-source editor rather than a saved Source. */
  creating: boolean;
  onCreated: (sourceId: string) => void;
  onDiscardCreate: () => void;
  onDraftResolved?: () => void;
  onOpen: (source: ProjectSourceV1) => void;
  onOpenCheckout: (address: WorkspaceAddressV2) => void;
  onOpenDashboard?: (source: ProjectSourceV1, reference: PromptArtifactRefV1, workspace?: WorkspaceAddressV2) => void;
  /** "Use for this project": its one checkout's Scripts review, or Open to choose the checkout first. */
  onUseSetup?: (source: ProjectSourceV1, workspace?: WorkspaceAddressV2) => void;
  onDeleted: () => void;
  /** Leaves the page for the list where the detail stands alone (a phone); the hosted web page has no native header to do it. */
  onBack?: () => void;
}>;

/**
 * What the new Source's address check says under the field. Save stays disabled until the address
 * resolves; the controller names the reason (A3b), and this only words it.
 */
function describeAddressResolution(
  state: ProjectSourcesState,
  address: string,
  machineName: (machineId: string) => string,
): Readonly<{ tone: 'info'; text: string }>
  | Readonly<{ tone: 'error'; resolution: ProjectSourceAddressResolution; reason: ProjectSourceSaveDisabledReason }>
  | null {
  const resolution = state.addressResolution;
  if (!address || resolution.kind === 'idle') return null;
  const reading = presentProjectSourceAddressReading(resolution, machineName);
  if (reading !== null) return { tone: 'info', text: reading };
  if (resolution.kind === 'resolved')
    return {
      tone: 'info',
      text: formatProjectSourceAddress(resolution.selector),
    };
  return state.addressSaveDisabledReason
    ? { tone: 'error', resolution, reason: state.addressSaveDisabledReason }
    : null;
}

/**
 * One Source's page (lab `p-sources` LIST): identity, then Repository, Who can see it, Dashboards
 * and Your checkouts, and Delete last. Edits stay a draft until Save; a revision that moved under
 * the draft says so and keeps the edits (expected revision, never last-write-wins).
 */
export const ProjectSourceDetail = React.memo(function ProjectSourceDetail(
  props: ProjectSourceDetailProps,
) {
  const { theme } = useUnistyles();
  const { state, controller } = props;
  const current = props.creating ? null : state.current;
  const newDraft = state.creationDraft;
  // The App's Automations read its accepted source identity, distinct from any Environment it deploys to.
  const appSubject = React.useMemo(() => current
    ? { kind: 'app' as const, serverId: controller.scope.serverId, projectSourceId: current.id } : null,
  [current?.id, controller.scope.serverId]); // eslint-disable-line react-hooks/exhaustive-deps
  const sourceAudience = React.useMemo(() => getProjectSourceSharingAudience(state),
    [state.current, state.canManage, state.detailStatus]); // eslint-disable-line react-hooks/exhaustive-deps
  const machines = useActiveMachineFacts();
  // A phone reads the page as summaries that push their editor (lab `SOURCESp`), with Open pinned below.
  const compact = useViewportClass() === 'compact';
  // Beside the rail the list is the way out; only a detail that stands alone needs its own Back.
  const standsAlone = useHappierCollectionLayout()?.mode === 'stacked';
  const inheritedBack = useNavigationBackControl();
  const pageBack = usePageBackControl('projects.sources.detail.back', () => props.onBack?.());
  const backControl = standsAlone && props.onBack ? pageBack : inheritedBack;
  const [titleDraft, setTitleDraft] = React.useState<string | null>(null);
  const [addressError, setAddressError] = React.useState<string | null>(null);
  // Unconfirmed create (outcome unknown): a complete inspection of every Source decides whether Save may run again.
  const [inspection, setInspection] = React.useState<
    'idle' | 'checking' | 'absent' | 'found'
  >('idle');
  const retryReady = inspection === 'absent';
  const inspect = React.useCallback(async () => {
    setInspection('checking');
    await controller.load('', undefined, undefined);
    if (controller.confirmCreateRetryAfterInspection()) setInspection('absent');
    else
      setInspection(
        controller.getSnapshot().coverage.complete ? 'found' : 'idle',
      );
  }, [controller]);

  const projectSourceDraftTitle = useCollectionDraftTitle();
  React.useEffect(() => {
    if (!props.creating) return undefined;
    if (!controller.getSnapshot().creationDraft) controller.beginCreate();
    projectSourceDraftTitle.publish('');
    return () => projectSourceDraftTitle.publish('');
  }, [controller, props.creating, projectSourceDraftTitle]);

  // A saved Source's editable fields read through the controller's draft once edited.
  const draft: ProjectSourceDraft | null = props.creating ? null : state.draft;
  const view = draft ?? current;
  // The Home decides who may change a Source (its author, a Team admin); the page follows its answer.
  const canEdit = props.creating || (current !== null && state.canManage);
  const saving = state.mutation === 'saving';
  const addressText = props.creating
    ? (newDraft?.address ?? '')
    : state.addressResolution.kind !== 'idle'
      ? state.addressResolution.address
      : view?.repository
        ? formatProjectSourceAddress(view.repository)
        : '';
  // A new Source's address names its Git host only once a Machine on this Home has resolved it (A3b).
  const resolution = state.addressResolution;
  const parsedNew =
    props.creating &&
    resolution.kind === 'resolved' &&
    resolution.address === newDraft?.address.trim()
      ? resolution.selector
      : null;
  const newName = props.creating
    ? newDraft?.name ||
      (parsedNew ? lastSegment(parsedNew.repository.nameWithOwner) : '')
    : '';

  React.useEffect(() => {
    if (props.creating) projectSourceDraftTitle.publish(newName);
  }, [newName, props.creating, projectSourceDraftTitle]);

  const commitAddress = React.useCallback(
    (text: string) => {
      if (props.creating) {
        controller.editCreation({ address: text });
        setAddressError(null);
        void controller.resolveAddress(text);
        return text;
      }
      setAddressError(null);
      void controller.resolveAddress(text);
      return text;
    },
    [controller, props.creating],
  );

  const save = React.useCallback(async () => {
    if (props.creating) {
      // An unconfirmed create retries only its sealed intent, after the explicit inspection below.
      if (!retryReady && !parsedNew) return;
      const created = await controller.save();
      if (retryReady && !controller.getSnapshot().uncertainCreate) setInspection('idle');
      if (created) props.onCreated(created.id);
      return;
    }
    const updated = await controller.save();
    if (updated && !controller.getSnapshot().draft) props.onDraftResolved?.();
  }, [controller, parsedNew, props, retryReady]);

  const remove = React.useCallback(async () => {
    if (!current) return;
    await controller.remove();
    if (!controller.getSnapshot().current) props.onDeleted();
  }, [controller, current, props]);

  const detach = React.useCallback(
    (reference: PromptArtifactRefV1) => {
      if (!current) return;
      void controller.updateSource({
        attachment: { kind: 'detach', purpose: 'dashboard', ref: reference },
      }, current);
    },
    [controller, current],
  );

  const detachSetup = React.useCallback((attachment: Extract<SourceAttachmentV1, { purpose: 'setup' }>) => {
    if (!current) return;
    void controller.updateSource({ attachment: { kind: 'detach', purpose: 'setup', ref: attachment.ref } }, current);
  }, [controller, current]);
  const saveReviewPeople = React.useCallback(async (requiredReviewerAccountIds: readonly string[]) => {
    const result = await controller.updateSource({ requiredReviewerAccountIds: [...requiredReviewerAccountIds] });
    if (result?.ok) return { ok: true as const };
    return { ok: false as const, message: result?.error === 'source_invalid' ? t('reviewWalkthrough.requiredPeople.notSaved')
      : result?.error === 'source_conflict' ? t('projects.sources.changed')
        : presentProjectSourceIssue(result?.error ?? 'source_save_failed', props.homeName)?.title ?? t('projects.sources.saveFailed') };
  }, [controller, props.homeName]);
  const setupAttachment = readSourceSetupAttachment(current);
  const sourceId = current?.id;
  const { serverId } = controller.scope;
  const refs = useProjectCheckoutCensus(sourceId ? controller.scope : null, sourceId ? props.lifetime ?? null : null,
    ({ snapshot }) => snapshot?.workspaceRefs ?? EMPTY_WORKSPACE_REFS);
  const checkouts = React.useMemo(() => sourceId ? selectSourceCheckoutWorkspaceRefs(refs, sourceId, serverId)
    .filter(ref => resolveWorkspaceRefByAddress(refs, workspaceAddressFromRefV2(ref)).kind === 'resolved')
    : EMPTY_WORKSPACE_REFS, [refs, serverId, sourceId]);
  const onUseSetup = props.onUseSetup;
  const useSetup = React.useCallback(() => {
    if (!current || !onUseSetup) return;
    // Exactly one checkout of this Source goes straight to its review; several or none choose in Open.
    onUseSetup(current, checkouts.length === 1 ? workspaceAddressFromRefV2(checkouts[0]!) : undefined);
  }, [checkouts, current, onUseSetup]);

  if (!props.creating && !current) {
    const banner = presentProjectSourceReadIssue(state.issue, props.homeName);
    // The loading and unavailable states have no page identity of their own, but a detail that stands alone
    // (a phone) still needs its Back: the header draws it, titled as the page it leaves.
    const stateBack = standsAlone && props.onBack
      ? <ProjectSourcesBackHeader testID="projects.sources.detail.header" control={pageBack} />
      : null;
    if (!banner) {
      return (
        <ItemList testID="projects.sources.detail.loading">
          {stateBack}
          <SurfaceStateCard
            kind="loading"
            title={t('projects.sources.loading')}
          />
        </ItemList>
      );
    }
    return (
      <ItemList testID="projects.sources.detail.unavailable">
        {stateBack}
        {state.signInTeamId ? (
          <TeamSignInRequiredCard testID="projects.sources.detail.teamSignIn"
            teamId={state.signInTeamId} serverId={serverId} />
        ) : (
          <AttentionBanner
            testID="projects.sources.detail.issue"
            title={banner.title}
            description={banner.description}
            tone={banner.tone}
          />
        )}
      </ItemList>
    );
  }

  const audience = (props.creating ? newDraft?.audience : current?.audience) ?? [];
  const audienceSummary = presentShareAudience({ owner: current?.owner, grants: audience, teamName: props.teamName });
  const teamId = current ? readSourceTeamId({ owner: current.owner, audience }) : null;
  const team = teamId ? props.teamName(teamId) : null;
  const meta: PageHeaderMetaFact[] = current
    ? [
        {
          key: 'address',
          text: formatProjectSourceLocation(current),
          mono: Boolean(current.repository),
        },
        ...(team
          ? [
              {
                key: 'audience',
                text: t('projects.sources.sharedWithTeam', { team }),
                icon: 'users' as const,
              },
            ]
          : []),
        ...(current.createdByAccountId === props.accountId
          ? [{ key: 'author', text: t('projects.sources.addedByYou') }]
          : []),
      ]
    : [];
  const banner = presentProjectSourceIssue(state.issue, props.homeName, state.moveFailure, state.moveDocumentRecipients);
  const dashboards = (current?.attachments ?? []).filter(
    (
      attachment,
    ): attachment is Extract<SourceAttachmentV1, { purpose: 'dashboard' }> =>
      attachment.purpose === 'dashboard',
  );
  // Confirming the inspection clears the controller's flag; the banner stays until the retry is sent.
  const retryingCreate =
    props.creating && (state.uncertainCreate || retryReady);
  const dirty = props.creating
    ? parsedNew !== null || (retryingCreate && retryReady)
    : draft !== null;
  const moveTargets = (() => {
    if (props.creating || !current || !canEdit || state.conflict || dirty) return [];
    const owner = current.owner;
    if (owner?.kind === 'account' && owner.accountId === props.accountId) {
      return props.teams ?? [];
    }
    if (owner?.kind === 'team') {
      const matched = (props.teams ?? []).filter((entry) => entry.id === owner.teamId);
      if (matched.length > 0) return matched;
      const resolvedName = props.teamName(owner.teamId);
      return resolvedName ? [{ id: owner.teamId, name: resolvedName }] : [];
    }
    return [];
  })();
  // Its Team has it already: running the move again only finishes what was left behind.
  const moveTitle = t(current?.owner?.kind === 'team' ? 'projects.sources.finishMove' : 'projects.deployments.move.run');
  const menuActions: readonly PageHeaderMenuAction[] = (() => {
    if (moveTargets.length === 0) return [];
    if (moveTargets.length === 1) {
      const target = moveTargets[0]!;
      return [{
        id: 'moveToTeam',
        testID: 'projects.sources.detail.moveToTeam',
        title: moveTitle,
        subtitle: target.name,
        disabled: saving,
        loading: saving,
        onSelect: () => { void controller.moveToTeam(target.id); },
      }];
    }
    return [{
      id: 'moveToTeam',
      testID: 'projects.sources.detail.moveToTeam',
      title: moveTitle,
      disabled: saving,
      loading: saving,
      onSelect: () => {},
      children: moveTargets.map((target) => ({
        id: `moveToTeam:${target.id}`,
        testID: `projects.sources.detail.moveToTeam.${target.id}`,
        title: target.name,
        disabled: saving,
        onSelect: () => { void controller.moveToTeam(target.id); },
      })),
    }];
  })();
  const addressMachineName = (machineId: string) =>
    getMachineDisplayName(
      machines.find((machine) => machine.id === machineId) ?? { id: machineId, absence: 'unlisted' },
      machines,
    );
  const addressStatus =
    props.creating || resolution.kind !== 'idle'
      ? describeAddressResolution(state, addressText.trim(), addressMachineName)
      : null;
  // The refusal's Try again asks the same address again: a field commits changed text only, so typing it again is no request.
  const addressRefusal = addressStatus?.tone === 'error' ? (
    <ProjectSourceAddressRefusalRow
      testID="projects.sources.detail.address.refusal"
      scope={controller.scope}
      resolution={addressStatus.resolution}
      reason={addressStatus.reason}
      machineName={addressMachineName}
      onRetry={addressText.trim() ? () => { void controller.resolveAddress(addressText.trim()); } : undefined}
      inGroup
    />
  ) : null;

  return (
    <View style={styles.page}>
    <ItemList testID="projects.sources.detail">
      <NavigationBackChromeProvider control={backControl}>
        <PageHeader
          testID="projects.sources.detail.header"
          title={
            props.creating
              ? newName || t('projects.sources.new')
              : (view?.name ?? '')
          }
          alwaysShowTitle
          leading={
            <PageHeaderMarkIcon name="git-branch" />
          }
          {...(canEdit && (props.creating || view)
            ? {
                titleEditor: {
                  value: props.creating
                    ? (newDraft?.name ?? '')
                    : (titleDraft ?? view!.name),
                  placeholder: t('projects.sources.name'),
                  accessibilityLabel: t('projects.sources.name'),
                  onChangeText: props.creating
                    ? (name: string) => controller.editCreation({ name })
                    : setTitleDraft,
                  onCommit: (value: string) => {
                    if (props.creating) return;
                    const name = value.trim();
                    setTitleDraft(null);
                    if (name && name !== view!.name) controller.edit({ name });
                  },
                },
              }
            : {})}
          meta={meta}
          primaryAction={
            dirty || props.creating
              ? {
                  title: t('common.save'),
                  onPress: save,
                  disabled:
                    !dirty ||
                    saving ||
                    state.addressSaveDisabledReason !== null ||
                    (retryingCreate && !retryReady),
                  loading: saving,
                  testID: 'projects.sources.detail.save',
                }
              : setupAttachment && props.onUseSetup && !compact
                ? {
                    title: t('projects.sources.useForProject'),
                    onPress: useSetup,
                    testID: 'projects.sources.detail.useSetup',
                  }
              : current?.repository && !compact
                ? {
                    title: t('projects.sources.open'),
                    onPress: () => props.onOpen(current),
                    testID: 'projects.sources.detail.open',
                  }
                : undefined
          }
          {...(menuActions.length > 0
            ? { menu: <PageHeaderMenu testID="projects.sources.detail.menu" actions={menuActions} /> }
            : {})}
          {...(dirty || props.creating
            ? {
                cancelAction: {
                  title: t('common.discard'),
                  onPress: () => {
                    controller.discard();
                    if (props.creating) props.onDiscardCreate();
                    else props.onDraftResolved?.();
                    setAddressError(null);
                  },
                  testID: 'projects.sources.detail.discard',
                },
              }
            : {})}
        />
      </NavigationBackChromeProvider>
      {retryingCreate ? (
        <AttentionBanner
          testID="projects.sources.detail.outcomeUnknown"
          tone="warning"
          title={t('projects.sources.outcomeUnknown')}
          description={
            inspection === 'absent'
              ? t('projects.sources.outcomeNotSaved')
              : inspection === 'found'
                ? t('projects.sources.outcomeFound')
                : t('projects.sources.outcomeUnknownBody')
          }
          action={
            inspection === 'absent'
              ? {
                  label: t('projects.sources.saveAgain'),
                  onPress: () => {
                    void save();
                  },
                }
              : inspection === 'checking'
                ? undefined
                : {
                    label: t('projects.sources.checkSources'),
                    onPress: () => {
                      void inspect();
                    },
                  }
          }
        />
      ) : state.conflict && !props.creating ? (
        <AttentionBanner
          testID="projects.sources.detail.conflict"
          title={t('projects.sources.changed')}
          description={t('projects.sources.changedBody')}
          action={{
            label: t('projects.sources.reload'),
            onPress: () => controller.acceptCurrentRevision(),
          }}
        />
      ) : banner ? (
        <AttentionBanner
          testID="projects.sources.detail.issue"
          title={banner.title}
          description={banner.description}
          details={banner.details}
          tone={banner.tone}
          // An unconfirmed update or delete is decided by re-reading this exact Source, never by repeating it.
          {...(state.issue === 'outcome_unknown' && current
            ? {
                action: {
                  label: t('projects.dashboard.check'),
                  onPress: () => {
                    void controller.select(current.id);
                  },
                },
              }
            : {})}
        />
      ) : null}
      <ItemGroup
        title={t('projects.sources.repositoryTitle')}
        description={
          props.creating
            ? undefined
            : t('projects.sources.repositoryDescription')
        }
      >
        {compact && !props.creating ? (
          // The address changes rarely, so a phone keeps it one step deeper (lab `SOURCESp`).
          <Item
            testID="projects.sources.detail.address"
            title={t('projects.sources.address')}
            subtitle={addressStatus?.tone === 'info' ? addressStatus.text : addressError ?? addressText}
            disabled={!canEdit}
            onPress={() => {
              void (async () => {
                const typed = await Modal.prompt(t('projects.sources.address'), undefined, {
                  defaultValue: addressText,
                  placeholder: t('projects.sources.addressPlaceholder'),
                  confirmText: t('common.done'),
                });
                if (typed !== null && typed.trim() !== addressText.trim()) commitAddress(typed.trim());
              })();
            }}
          />
        ) : (
          <FieldValueItem
            testID="projects.sources.detail.address"
            fieldTestID="projects.sources.detail.address.field"
            title={t('projects.sources.address')}
            value={addressText}
            placeholder={t('projects.sources.addressPlaceholder')}
            // A repository address is a long mono link: the field spans the row, and a refusal reads under it at the
            // row's width (Open's Repository field is mono too).
            monospace
            accessoryLayout="stacked"
            autoCapitalize="none"
            autoComplete="off"
            autoFocus={props.creating}
            error={addressError}
            {...(addressStatus?.tone === 'info'
              ? { subtitle: addressStatus.text }
              : {})}
            // The creation draft takes the address on commit, so `value` stays the last committed text and
            // the field's commit-if-changed rule resolves every newly typed address.
            onCommit={commitAddress}
            disabled={!canEdit}
          />
        )}
        {addressRefusal}
        <ProjectRefSelect
          testID="projects.sources.detail.defaultRef"
          title={t('projects.sources.defaultRef')}
          value={(props.creating ? newDraft?.defaultRef : view?.defaultRef) || null}
          defaultLabel={t('projects.sources.repositoryDefault')}
          disabled={!canEdit}
          compact={compact}
          onChange={(value) => {
            if (props.creating) controller.editCreation({ defaultRef: value ?? '' });
            else controller.edit({ defaultRef: value ?? undefined });
          }}
        />
        {compact && !props.creating ? (
          <Item
            testID="projects.sources.detail.folder"
            title={t('projects.sources.folder')}
            subtitle={view?.subdir || t('projects.sources.wholeRepository')}
            disabled={!canEdit}
            onPress={() => {
              void (async () => {
                const typed = await Modal.prompt(t('projects.sources.folder'), t('projects.sources.folderDescription'), {
                  defaultValue: view?.subdir ?? '',
                  placeholder: t('projects.sources.wholeRepository'),
                  confirmText: t('common.done'),
                });
                if (typed !== null) controller.edit({ subdir: typed.trim() || undefined });
              })();
            }}
          />
        ) : (
          <FieldValueItem
            testID="projects.sources.detail.folder"
            title={t('projects.sources.folder')}
            subtitle={t('projects.sources.folderDescription')}
            value={
              props.creating ? (newDraft?.subdir ?? '') : (view?.subdir ?? '')
            }
            placeholder={t('projects.sources.wholeRepository')}
            allowEmpty
            autoCapitalize="none"
            disabled={!canEdit}
            onCommit={(text) => {
              const value = text.trim();
              if (props.creating) controller.editCreation({ subdir: value });
              else controller.edit({ subdir: value || undefined });
            }}
          />
        )}
      </ItemGroup>
      <ItemGroup
        title={t('projects.sources.audience')}
        description={compact
          ? `${t('projects.sources.disclosure')} ${sourceAudienceDescription(props.creating)}`
          : t('projects.sources.disclosure')}
      >
        <SourceAudienceRow
          testID="projects.sources.detail.audience"
          creating={props.creating}
          compact={compact}
          summary={audienceSummary}
          onShare={
            current && canEdit && !state.conflict
              ? (event) =>
                  showProjectSourceShareSheet({
                    controller,
                    name: current.name,
                    anchor: resolvePressTriggerAnchor(event),
                  })
              : null
          }
        />
        {current && canEdit && !state.conflict ? (
          <SourceFinishSharingRow controller={controller} source={current} teamName={props.teamName} busy={saving} />
        ) : null}
        {current ? <SourceTeamSetupRow serverId={props.controller.scope.serverId} source={current} /> : null}
      </ItemGroup>
      {current ? (
        <SourceSetupSection
          source={current}
          serverId={props.controller.scope.serverId}
          checkouts={checkouts}
          canEdit={canEdit && !state.conflict}
          setupLink={state.setupLink}
          onOpenSourceSharing={() => showProjectSourceShareSheet({ controller, name: current.name })}
          onDetach={detachSetup}
        />
      ) : null}
      {current && canEdit && state.reviewRule ? (
        <ReviewRequiredPeopleSection
          key={`review-people:${current.id}`}
          testID="projects.sources.detail.reviewPeople"
          description={t('reviewWalkthrough.requiredPeople.projectDescription')}
          scope={controller.scope}
          accountIds={state.reviewRule.accountIds}
          editable={state.reviewRule.canEdit}
          disabled={saving || state.conflict !== null}
          onSave={saveReviewPeople}
        />
      ) : null}
      {current && dashboards.length > 0 ? (
        <ItemGroup
          title={t('projects.sources.dashboardsTitle')}
          titleAccessory={
            <Text style={[styles.count, { color: theme.colors.text.tertiary }]}>
              {String(dashboards.length)}
            </Text>
          }
          description={
            team
              ? t('projects.sources.dashboardsDescription', {
                  team,
                  project: current.name,
                })
              : t('projects.sources.dashboardsDescriptionPersonal')
          }
        >
          {dashboards.map((attachment) => (
            <DashboardAttachmentRow
              key={`${attachment.ref.serverId ?? props.controller.scope.serverId}:${attachment.ref.artifactId}`}
              reference={attachment.ref}
              checkouts={checkouts}
              canChooseCheckout={current.repository !== undefined}
              serverId={props.controller.scope.serverId}
              canDetach={canEdit}
              onDetach={detach}
              onOpen={props.onOpenDashboard ? (reference, workspace) => props.onOpenDashboard?.(current, reference, workspace) : undefined}
            />
          ))}
        </ItemGroup>
      ) : null}
      {checkouts.length > 0 ? (
        <SourceCheckouts
          checkouts={checkouts}
          serverId={props.controller.scope.serverId}
          onOpenCheckout={props.onOpenCheckout}
        />
      ) : null}
      {current && appSubject ? (
        <SubjectTriggersSection subject={appSubject} subjectName={current.name} sourceAudience={sourceAudience} />
      ) : null}
      {current && canEdit ? (
        // Delete closes the page as the shared quiet button row, its consequence the one footnote beneath.
        <ItemGroup surface="none">
          <SectionButtonRow
            testID="projects.sources.detail.closing"
            footnote={t('projects.sources.deleteConsequence')}
          >
            <RoundButton
              testID="projects.sources.detail.delete"
              size="small"
              display="destructive"
              title={t('projects.sources.delete')}
              loading={state.mutation === 'deleting'}
              onPress={remove}
            />
          </SectionButtonRow>
        </ItemGroup>
      ) : null}
    </ItemList>
    {compact && (current?.repository || (setupAttachment && props.onUseSetup)) && !dirty ? (
      <KeyboardStickyFooter>
        <PagePinnedBar>
          <RoundButton
            testID={setupAttachment && props.onUseSetup ? 'projects.sources.detail.useSetup' : 'projects.sources.detail.open'}
            title={setupAttachment && props.onUseSetup ? t('projects.sources.useForProject') : t('projects.sources.open')}
            onPress={() => { if (setupAttachment && props.onUseSetup) useSetup(); else if (current) props.onOpen(current); }}
          />
        </PagePinnedBar>
      </KeyboardStickyFooter>
    ) : null}
    </View>
  );
});

const styles = StyleSheet.create(() => ({
  page: { flex: 1, minHeight: 0 },
  count: { ...Typography.variant('meta'), fontVariant: ['tabular-nums'] },
}));
