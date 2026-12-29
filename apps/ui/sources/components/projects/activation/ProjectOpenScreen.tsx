import { presentActionExecutionFailure, resolveActionExecutionFailureTitle } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { OpenProjectResultV1 } from '@happier-dev/protocol/projects/openProjectV1';
import type { ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { SessionDraftAddressV2Schema } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { resolveWorkspacePathBasenameV1, workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { isManagedWorkspaceRefV2, type WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { randomUUID } from '@/platform/randomUUID';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { ensureSessionDraftAddressesHydrated, flushSessionDraftLocally, prepareLocalSessionDraftScope } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { consumeFreshlySeededProjectOpenDraft } from './projectOpenDraftSeed';

import {
  useLocalSearchParams,
  useRouter,
} from '@/components/appShell/workspace/destinationRoute';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { formatWorktreeIncludeSummary } from '@/components/workspaces/scm/worktrees/worktreeIncludePresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { resolveMachineKindGlyph } from '@/components/machines/machineKindGlyph';
import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { KeyboardStickyFooter } from '@/components/ui/keyboardAvoidance/KeyboardStickyFooter';
import { NavigationBackChromeProvider, useNavigationBackControl } from '@/components/ui/layout/NavigationBackChrome';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { PagePinnedBar } from '@/components/ui/layout/PagePinnedBar';
import { PopoverBoundaryProvider } from '@/components/ui/popover/PopoverBoundary';
import { usePopoverScrollSourceRef } from '@/components/ui/popover/PopoverScrollSource';
import { revealInScrollSource } from '@/components/ui/popover/revealInScrollSource';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { openMachinePathBrowserModal } from '@/components/ui/pathBrowser/openMachinePathBrowserModal';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import {
  useActiveServerAccountScope,
  useProjectAccountRows,
  useActiveMachineFacts,
  useMachineListForServer,
} from '@/sync/domains/state/storage';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { GITHUB_CONNECTED_SERVICE_ROUTE } from '@/sync/domains/connectedServices/githubConnectedServiceRoute';
import { t } from '@/text';
import { EMPTY_WORKSPACE_REFS, isProjectAccountRowsCensusComplete } from '@/sync/store/domains/projectAccountRows';
import { useAddressedProjectCheckoutCensus } from '@/sync/domains/workspaces/useAddressedProjectCheckoutCensus';
import { formatResetAtTime } from '@/utils/time/formatResetAtTime';
import {
  getMachineDisplayName,
} from '@/utils/sessions/machineUtils';
import { isMachineSelectableForFleet } from '@/sync/domains/machines/administration/fleetUnion';
import { resolveMachineActionCandidates } from '@/utils/sessions/resolveMachineActionCandidates';
import { getMachineSentenceName, resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { formatRelativeTime } from '@/utils/time/formatShortRelativeTime';
import { useProjectSourceAddress } from '../sources/useProjectSourceAddress';
import { formatOSPlatform } from '@/utils/sessions/sessionUtils';
import { useMachinePresenceSummary } from '@/components/sessions/model/useMachinePresenceSummary';
import { useMachinePresenceNowMs } from '@/hooks/machine/useMachinePresenceNowMs';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';
import { resolveMachineReachability } from '@/sync/domains/machines/reachability/machineReachability';
import { WorkspaceActivationSyncFields } from '@/components/workspaces/activation/WorkspaceActivationEditor';
import { resolveWorkspaceSyncErrorTranslationKey } from '@/sync/domains/sessionHandoff/workspaceSyncPresentation';
import { resolveWorkspaceSyncDestinationPlacement } from '@/sync/ops/workspaceSyncRelationshipCreate';

import { ProjectRefSelect } from '../ProjectRefSelect';
import { formatProjectSourceAddress } from '../sources/projectSourceAddress';
import { ProjectSourceAddressRefusalRow } from '../sources/ProjectSourceAddressRefusalRow';
import { presentProjectSourceAddressReading, type ProjectSourceAddressResolution, type ProjectSourceSaveDisabledReason } from '../sources/resolveProjectSourceAddress';
import { groupProjectSources } from '../sources/ProjectSourcesRail';
import { useProjectSources } from '../sources/useProjectSources';
import {
  ProjectOpenUseSection,
  ProjectOpenWhereRow,
  type ProjectOpenWhereStatus,
} from './ProjectOpenChoiceRows';
import {
  buildProjectOpenDraft,
  buildProjectOpenInput,
  projectOpenChoiceStateFromDraft,
  resolveProjectOpenUseOptions,
  resolveProjectOpenDefaults,
  suggestProjectOpenDestination,
  type ProjectOpenSubject,
  type ProjectOpenUse,
} from './projectOpenChoices';
import { readProjectOpenRouteDraft } from './projectOpenRoute.mjs';
import { useManagedMachineName } from '@/components/approvals/approvalReferenceReading';
import { describeManagedCheckoutPlace } from '../shell/projectCheckoutPlace';
import { describeProjectOpenChosenRow, ProjectOpenSourceChooser, ProjectOpenSourceSheet, useProjectSourceTeamName } from './ProjectOpenSourceChooser';
import { useProjectOpen } from './useProjectOpen';
import { readProjectAttachedDashboardSelection } from '../detail/projectRouteState';
import { readProjectOpenSharedSetupSourceId } from '../projectSetup/sharedSetupRoute';
import { projectOpenRefusalPresentation, readProjectOpenPrivateDestinationReview } from './projectOpenRefusalPresentation';

/** The source list's width beside the choices (lab `p-open` OPEN), and the narrowest choices column. */
const SOURCE_LIST_WIDTH_PX = 300;
const CHOICES_MIN_WIDTH_PX = 420;

function readParam(value: string | string[] | undefined): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' && first.trim() ? first : null;
}

type ProjectOpenHostProps = Readonly<{
  onClose?: () => void;
  /** A containing chooser takes the admitted checkout while keeping its current page. */
  onSelected?: (result: Extract<OpenProjectResultV1, { kind: 'opened' }>) => void;
  /** The dialog host (`showProjectOpenDialog`): its address, instead of the page route's own params. */
  routeParams?: Readonly<Record<string, string>>;
  /** The dialog host's card chrome: the footer goes in its footer slot. */
  setChrome?: CustomModalInjectedProps['setChrome'];
}>;

/**
 * Open a Project without starting an Agent (plan 11, lab `p-open`): pick a Source (or a folder) on
 * the left, then where and how to open it on the right; one primary Open project. Choosing never
 * materializes anything — only the confirmation runs the canonical `projects.open` Action. One
 * component for every host: the desktop dialog (`showProjectOpenDialog`), the page, and the phone's
 * pushed page with choice sheets.
 */
export const ProjectOpenScreen = React.memo(function ProjectOpenScreen(
  props: ProjectOpenHostProps,
) {
  const activeScope = useActiveServerAccountScope();
  const routeParams = useLocalSearchParams<Record<string, string | string[]>>();
  const params = props.routeParams ?? routeParams;
  const requestedHome = readParam(params.serverId);
  const usesActiveScope = !requestedHome || Boolean(activeScope
    && areServerProfileIdentifiersEquivalent(requestedHome, activeScope.serverId));
  const { binding, resolution } = useServerCredentialAccountScopeBinding(usesActiveScope ? null : requestedHome);
  const scope = usesActiveScope ? activeScope : binding?.scope ?? null;
  const captureSelectedHomeLifetime = React.useCallback(() => binding, [binding]);
  const captureLifetime = usesActiveScope ? captureActiveServerAccountScopeLifetime : captureSelectedHomeLifetime;
  const requestedDraftId = readParam(params.draftId);
  const address = requestedDraftId ? SessionDraftAddressV2Schema.safeParse({ kind: 'projectOpen', draftId: requestedDraftId }) : null;
  const [newDraftId] = React.useState(randomUUID);
  const draftId = address?.success && address.data.kind === 'projectOpen' ? address.data.draftId : newDraftId;
  const draftKey = scope ? `${scope.serverId}:${scope.accountId}:${draftId}` : null;
  const [hydration, setHydration] = React.useState<{ draftKey: string; ready: boolean } | null>(() => {
    if (!scope || !draftKey || !requestedDraftId) return null;
    return consumeFreshlySeededProjectOpenDraft(scope, draftId) ? { draftKey, ready: true } : null;
  });
  React.useEffect(() => {
    if (!scope || !draftKey) return;
    if (hydration?.draftKey === draftKey && hydration.ready) return;
    if (requestedDraftId && consumeFreshlySeededProjectOpenDraft(scope, draftId)) {
      setHydration({ draftKey, ready: true });
      return;
    }
    let mounted = true;
    void (async () => {
      if (!requestedDraftId) {
        // Brand-new local draft id cannot exist remotely; prepare local storage only.
        await prepareLocalSessionDraftScope(scope);
        return;
      }
      await flushSessionDraftLocally({ scope, address: { kind: 'projectOpen', draftId } });
      // Only this chooser's draft is required, never the Account's unrelated Session contexts.
      // Remote unavailability does not discard or hide locally retained chooser state.
      await ensureSessionDraftAddressesHydrated(scope, [{ kind: 'projectOpen', draftId }]).catch(() => {});
    })().then(() => {
      if (mounted) setHydration({ draftKey, ready: true });
    }, () => { if (mounted) setHydration({ draftKey, ready: false }); });
    return () => { mounted = false; };
  }, [scope?.serverId, scope?.accountId, draftKey, draftId, requestedDraftId]);
  if (!usesActiveScope && resolution.kind === 'resolving') {
    return <AttentionBanner testID="projects.open.resolving" tone="neutral" title={t('projects.open.resolving')} />;
  }
  if (!scope) return <ItemList testID="projects.open.signedOut">{null}</ItemList>;
  if (address && !address.success) return <AttentionBanner testID="projects.open.invalidDraftAddress" title={t('projects.open.unsupported')} details={['invalid_draft_address']} />;
  if (!hydration || hydration.draftKey !== draftKey) return <AttentionBanner testID="projects.open.resolving" tone="neutral" title={t('projects.open.resolving')} />;
  if (!hydration.ready) return <AttentionBanner testID="projects.open.draftUnavailable" title={t('projects.open.unsupported')} details={['project_open_draft_unavailable']} />;
  return <ProjectOpenForm key={`${scope.serverId}:${scope.accountId}:${draftId}`} scope={scope} usesActiveScope={usesActiveScope} captureLifetime={captureLifetime} draftId={draftId}
    seedIfMissing={!requestedDraftId} onClose={props.onClose} onSelected={props.onSelected} routeParams={props.routeParams} setChrome={props.setChrome} />;
});

const EMPTY_PROJECT_OPEN_MACHINES = Object.freeze([]);

function readMachineHomeDir(machine: Readonly<{ metadata?: unknown }> | null | undefined): string | null {
  const homeDir = (machine?.metadata as { homeDir?: unknown } | null | undefined)?.homeDir;
  return typeof homeDir === 'string' && homeDir ? homeDir : null;
}

const ProjectOpenForm = React.memo(function ProjectOpenForm(
  props: ProjectOpenHostProps & Readonly<{
    scope: ServerAccountScope;
    usesActiveScope: boolean;
    captureLifetime: () => ServerAccountScopeLifetime | null;
    draftId: string;
    seedIfMissing: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const router = useRouter();
  const routeParams = useLocalSearchParams<Record<string, string | string[]>>();
  const params = props.routeParams ?? routeParams;
  const dialog = props.setChrome !== undefined;
  const seed = React.useMemo(() => readProjectOpenRouteDraft(params), [params]);
  const activeMachines = useActiveMachineFacts(props.usesActiveScope);
  const selectedHomeMachines = useMachineListForServer(props.scope.serverId, !props.usesActiveScope);
  const machines = props.usesActiveScope ? activeMachines : selectedHomeMachines ?? EMPTY_PROJECT_OPEN_MACHINES;
  const thisComputerMachineId = useThisComputerMachineId();
  const presenceNowMs = useMachinePresenceNowMs(machines);
  const reachabilityRevision = useMachineReachabilityRevision(true, props.scope);
  const activeCensus = useProjectAccountRows();
  const addressedCensus = useAddressedProjectCheckoutCensus(props.usesActiveScope ? null : props.captureLifetime());
  const checkoutCensus = props.usesActiveScope ? activeCensus : addressedCensus.result?.snapshot;
  const checkouts = checkoutCensus?.workspaceRefs ?? EMPTY_WORKSPACE_REFS;
  const { state: catalog, controller: catalogController } = useProjectSources(
    props.scope,
    props.usesActiveScope ? undefined : { lifetime: props.captureLifetime() },
  );
  const teamName = useProjectSourceTeamName(props.scope.serverId);

  const candidates = React.useMemo(
    () => resolveMachineActionCandidates(props.scope, machines, { onlineOnly: false, nowMs: presenceNowMs }),
    [machines, props.scope, presenceNowMs, reachabilityRevision],
  );
  const machineNames = React.useMemo(() => resolveMachineDisplayNames(candidates), [candidates]);
  const [query, setQuery] = React.useState('');
  const requestedDraftId = readParam(params.draftId);
  const draftId = props.draftId;
  const open = useProjectOpen({ scope: props.scope, captureLifetime: props.captureLifetime, checkouts, draftId, seedIfMissing: props.seedIfMissing, initialDraft: seed ?? undefined,
    attachedDashboard: readProjectAttachedDashboardSelection(params), sharedSetupSourceId: readProjectOpenSharedSetupSourceId(params), onOpened: opened,
    ...(props.onSelected ? { onSelected: (result: Extract<OpenProjectResultV1, { kind: 'opened' }>) => {
      props.onSelected?.(result);
      if (result.copyCleanupFailure || result.worktreeInclude) opened(result);
      else props.onClose?.();
    } } : {}) });
  const draftRef = React.useRef(open.draft);
  draftRef.current = open.draft;
  React.useEffect(() => {
    // The page carries its draft in its own address; a dialog's draft is addressed by its id alone.
    if (!requestedDraftId && !dialog) router.replace({ pathname: '/projects/open', params: { draftId, serverId: props.scope.serverId } } as never);
  }, [dialog, draftId, requestedDraftId, props.scope.serverId, router]);
  const [width, setWidth] = React.useState<number | null>(null);
  const choicesBoundaryRef = React.useRef<View>(null);

  const machineId = open.draft?.machineId ?? null;
  const machinePresence = useMachinePresenceSummary(props.scope.serverId, machineId);
  const machine =
    machines.find((candidate) => candidate.id === machineId) ?? null;
  const machineHomeDir = readMachineHomeDir(machine);
  const storedChoice = projectOpenChoiceStateFromDraft(open.draft ?? { serverId: props.scope.serverId },
    checkouts, machineHomeDir);
  // The form stands on the choices owner's default until the person chooses: shown, and written with the
  // next edit or the Open itself. It is only written once the census is complete, so a way chosen while
  // the checkouts were still loading (a clone, say) never sticks as if the person had picked it.
  const rowsCensusComplete = isProjectAccountRowsCensusComplete(checkoutCensus ?? null);
  const storedDefaults = resolveProjectOpenDefaults(storedChoice);
  const choiceBase = { ...storedChoice, ...storedDefaults };
  const defaultsPending = Object.keys(storedDefaults).length > 0;
  const { subject, ref, branch } = choiceBase;
  const options = resolveProjectOpenUseOptions(choiceBase);
  const effectiveUse = choiceBase.use;
  const effectiveDestination = choiceBase.destination;
  const draft = open.draft;
  const edit = (patch: Partial<typeof choiceBase>) => {
    let next = { ...choiceBase, ...patch };
    if (patch.machineId !== undefined) {
      next = { ...next, machineHomeDir: readMachineHomeDir(machines.find((candidate) => candidate.id === patch.machineId)) };
    }
    // Each choice leaves the form on a valid way to open (kept when the person chose it), and a clone or
    // copy starts at the suggested folder (or follows it to a new machine). Both answer the person's own
    // choice; typing a folder or a branch never re-suggests over it.
    if (patch.destination === undefined && patch.branch === undefined) {
      // The form always stands on a valid way to open (the choices owner names it), never on nothing.
      if (rowsCensusComplete) next = { ...next, ...resolveProjectOpenDefaults(next) };
      const suggested = suggestProjectOpenDestination(choiceBase);
      if ((next.use === 'clone' || next.use === 'copy')
        && (!next.destination.trim() || next.destination === suggested)) {
        next = { ...next, destination: suggestProjectOpenDestination(next) };
      }
    }
    open.setDraft(buildProjectOpenDraft(next));
  };
  const setSubject = (next: ProjectOpenSubject) => edit({ subject: next, checkoutId: null, checkoutAddress: null });
  const setMachineId = (next: string) => {
    edit({ machineId: next });
    // A clone's address that did not resolve yet is read again by the Machine the person chose.
    const pending = repositoryAddress.resolution;
    if (!subject && pending.kind !== 'idle' && pending.kind !== 'resolved' && pending.address) void repositoryAddress.resolve(pending.address, next);
  };
  const setRef = (next: string | null) => edit({ ref: next });
  const setSubdir = (next: string) => edit({ subdir: next });
  const setUse = (next: ProjectOpenUse) => edit({ use: next });
  const setBranch = (next: string) => edit({ branch: next });
  const setDestination = (next: string) => edit({ destination: next });
  // "Clone a repository…": with only the clone intent and no Source yet, the address is the first field;
  // the Machine's hosting owner reads it (the same reading as a new Source) and the repository becomes the subject.
  const repositoryAddress = useProjectSourceAddress(props.scope,
    (selector) => setSubjectRef.current({ kind: 'repository', selector }), props.captureLifetime);
  const setSubjectRef = React.useRef(setSubject);
  setSubjectRef.current = setSubject;
  const linkedAddress = readParam(params.repositoryAddress);
  const startedLinkedAddress = React.useRef(false);
  React.useEffect(() => {
    if (startedLinkedAddress.current || !open.draft || subject || effectiveUse !== 'clone' || !linkedAddress) return;
    startedLinkedAddress.current = true;
    void repositoryAddress.resolve(linkedAddress, machineId);
  }, [effectiveUse, linkedAddress, machineId, open.draft, repositoryAddress.resolve, subject]);

  // The Machine in a sentence: its resolved name, "this machine" while it loads or is locked, else the id.
  function sentenceMachineName(machineId: string): string {
    const known = machines.find((candidate) => candidate.id === machineId);
    return known ? getMachineSentenceName(known, machineNames.get(machineId)) : machineId;
  }

  function opened(result: Extract<OpenProjectResultV1, { kind: 'opened' }>) {
      const workspace = result.workspace;
      const machineName = sentenceMachineName('controller' in workspace ? workspace.controller.machineId : workspace.machineId);
      const projectName = resolveWorkspacePathBasenameV1(result.directory) ?? result.directory;
      // One notice says what is true where the person lands: no agent runs, and setup's own state.
      const message = result.setup === 'failed'
        ? `${t('projects.open.setupFailed', { project: projectName })} ${t('projects.open.filesKept')}`
        : result.setup === 'approvalRequired'
          ? t('projects.open.setupPending')
          : t('projects.open.opened', { machine: machineName });
      const worktreeSummary = formatWorktreeIncludeSummary(result.worktreeInclude);
      publishPresentationNotice({
        key: `project-opened:${result.workspace.workspaceId}`,
        message: [message, result.copyCleanupFailure ? t('projects.open.copyCleanupFailed') : null, worktreeSummary]
          .filter(Boolean).join(' '),
        severity: result.setup === 'failed' || result.copyCleanupFailure || result.worktreeInclude?.refusedPaths.length ? 'warning' : 'info',
      });
      props.onClose?.();
  }

  const groups = groupProjectSources({
    sources: catalog.rows,
    accountId: props.scope.accountId,
    teamName,
  });
  const twoPanes =
    width === null || width >= SOURCE_LIST_WIDTH_PX + CHOICES_MIN_WIDTH_PX;
  const pickFolder = React.useCallback(async () => {
    if (!machineId) return;
    const lifetime = props.captureLifetime();
    const capturedDraft = open.draft;
    if (!lifetime?.isCurrent() || lifetime.scope.serverId !== props.scope.serverId) return;
    const targetManaged = capturedDraft?.materialization?.kind === 'attach'
      ? capturedDraft.materialization.targetManaged : undefined;
    const title = targetManaged
      ? t('files.pane.serverFolderTitle')
      : t('projects.open.aFolder');
    let path: string | null;
    if (targetManaged) {
      const initialPath = capturedDraft?.source?.kind === 'folder' ? capturedDraft.source.path : null;
      if (!initialPath) return;
      const picked = await openMachinePathBrowserModal({
        workspace: { ...targetManaged, serverId: props.scope.serverId },
        title,
        initialPath,
      });
      path = picked?.path ?? null;
    } else {
      path = await openMachinePathBrowserModal({ machineId, serverId: props.scope.serverId, title, initialPath: machineHomeDir });
    }
    if (path && lifetime.isCurrent() && draftRef.current === capturedDraft) {
      setSubjectRef.current({ kind: 'folder', path });
    }
  }, [machineId, machineHomeDir, props.captureLifetime, props.scope.serverId, open.draft]);
  const pickFolderRef = React.useRef(pickFolder);
  pickFolderRef.current = pickFolder;
  // The Open draft stays; the person returns to it from the connected service.
  const connectGitHub = () => {
    props.onClose?.();
    router.push(GITHUB_CONNECTED_SERVICE_ROUTE as never);
  };
  const cancel = () => {
    open.cancel();
    if (props.onClose) props.onClose();
    else safeRouterBack({ router, fallbackHref: '/projects' });
  };
  const inheritedBack = useNavigationBackControl();
  const pageBack = usePageBackControl('projects.open.back', cancel);
  // What Open would send: the stored draft, or the draft with the shown default once the rows are complete.
  const effectiveDraft = draft && defaultsPending && rowsCensusComplete ? buildProjectOpenDraft(choiceBase) : draft;
  const [settledPress, setSettledPress] = React.useState<object | null>(null);
  const submit = async () => {
    if (effectiveDraft && effectiveDraft !== draft) open.setDraft(effectiveDraft);
    await open.submit();
    setSettledPress({});
  };
  const result = open.result;
  const copyMaterialization = choiceBase.materialization?.kind === 'sync' ? choiceBase.materialization : null;
  const destinationOccupied = effectiveUse === 'copy' && copyMaterialization
    && copyMaterialization.workspaceAction.kind === 'copy_once'
    && result && 'kind' in result && result.kind === 'refused' && result.effectAttempted === false
    && result.code === 'approval_stale' && result.failureCause?.phase === 'workspace_sync.target_bootstrap.approval'
    && result.failureCause.nativeErrorReason === 'approval_absent';
  // Add a machine can take the occupied folder after its own review: between computers' folders (Sync's rule), and
  // where its placement owner lets the link be made from the source. A Can use destination can only open there.
  const copySource = options.find((option) => option.use === 'copy')?.from ?? null;
  const addMachineSource = destinationOccupied && machine && copySource && !isManagedWorkspaceRefV2(copySource)
    && !copyMaterialization?.targetManaged
    && resolveWorkspaceSyncDestinationPlacement(machine) === 'source_relationship' ? copySource : null;
  const destinationError = !destinationOccupied ? undefined : addMachineSource
    ? `${t('projects.open.copyDestinationOccupied')} ${t('projects.open.copyDestinationAddMachine', { addMachine: t('settings.addMachine') })}`
    : t('projects.open.copyDestinationOccupied');
  const openAddMachine = async (source: WorkspaceRefV1, targetMachineId: string) => {
    const [{ openWorkspaceSyncAddMachine }, { openWorkspaceSyncRelationshipDetails }] = await Promise.all([
      import('@/components/workspaces/sync/openWorkspaceSyncAddMachine'),
      import('@/components/workspaces/sync/openWorkspaceSyncRelationshipDetails'),
    ]);
    openWorkspaceSyncAddMachine({ id: source.id, serverId: props.scope.serverId, machineId: source.machineId, rootPath: source.rootPath },
      (summary) => openWorkspaceSyncRelationshipDetails(summary, source.id),
      { targetMachineId, prepareFolder: effectiveDestination });
  };
  const submitDisabled = !effectiveDraft || (!(result && 'kind' in result && result.kind === 'opened')
      && !buildProjectOpenInput(effectiveDraft, checkouts, machineHomeDir)) || open.pending
    || (open.result && 'kind' in open.result && open.result.kind === 'outcomeUnknown') === true;
  const actionsRef = React.useRef({ cancel, submit });
  actionsRef.current = { cancel, submit };
  // The dialog's footer is the card's own slot; the callbacks read through a ref, so only the
  // button states re-publish the chrome.
  const dialogChrome = React.useMemo(() => (dialog ? {
    kind: 'card' as const,
    footer: (
      <ProjectOpenFooter
        // A narrow card takes the phone composition: the note on its own line, then one full-width Open project.
        layout={twoPanes ? 'row' : 'stacked'}
        disabled={submitDisabled}
        loading={open.pending}
        onCancel={() => actionsRef.current.cancel()}
        onSubmit={() => { void actionsRef.current.submit(); }}
      />
    ),
  } : null), [dialog, open.pending, submitDisabled, twoPanes]);
  useModalCardChrome(props.setChrome, dialogChrome);

  const selectedSourceId = subject?.kind === 'source' ? subject.source.id : null;
  const refusalRepositorySelector = subject?.kind === 'source' ? subject.source.repository ?? null
    : subject?.kind === 'repository' ? subject.selector : null;
  const refusalRepository = refusalRepositorySelector ? formatProjectSourceAddress(refusalRepositorySelector) : null;
  const sourceName = subject?.kind === 'source'
    ? catalog.rows.find((row) => row.id === subject.source.id)?.name
      ?? subject.source.name
      ?? subject.source.repository?.repository.nameWithOwner.split('/').pop()
      ?? subject.source.repository?.repository.nameWithOwner
      ?? null
    : null;
  const chosenRow = describeProjectOpenChosenRow(subject, sourceName);
  const openSourceSheet = () => {
    Modal.show({
      component: ProjectOpenSourceSheet,
      props: {
        scope: props.scope,
        selectedSourceId,
        chosen: chosenRow,
        folderSelected: subject?.kind === 'folder',
        folderDisabled: !machineId,
        onSelectSource: (source: ProjectSourceV1) => setSubjectRef.current({ kind: 'source', source }),
        onPickFolder: () => { void pickFolderRef.current(); },
      },
      closeOnBackdrop: true,
      chrome: {
        kind: 'card',
        title: t('projects.open.source'),
        phonePresentation: 'sheet',
        scrollHost: 'body',
        bodyScroll: 'none',
        dimensions: { maxHeightRatio: 0.85 },
      },
    });
  };

  const machineName = machine ? (machineNames.get(machine.id) ?? getMachineDisplayName(machine)) : null;
  // A folder in an attached workspace lives in the workspace, reached through its controller (the header chip's words).
  const draftManaged = open.draft?.materialization?.kind === 'attach' ? open.draft.materialization.targetManaged : undefined;
  const managedName = useManagedMachineName(draftManaged ? props.scope.serverId : null, draftManaged?.managedId ?? null);
  const managedPlace = draftManaged ? describeManagedCheckoutPlace({ controllerMachineId: draftManaged.controller.machineId,
    machineNameParts: (id) => { const name = machineNames.get(id); return name ? { name, hint: null } : null; }, managedName,
  }).machineNameParts : null;
  const checkoutsHere = options.find((option) => option.use === 'existing')?.candidates.length ?? 0;
  const whereStatus: ProjectOpenWhereStatus = !machine || !machineName
    ? { kind: 'none' }
    : machinePresence.reachability === 'unreachable'
      ? { kind: 'offline' }
      : machinePresence.reachability === 'reachable'
        ? {
            kind: 'online',
            platform: formatOSPlatform(machine.metadata?.platform ?? undefined),
            checkoutsHere: checkoutsHere > 0 && sourceName
              ? t('projects.open.checkoutsHere', { count: checkoutsHere, source: sourceName })
              : null,
          }
        : { kind: 'none' };
  // Several checkouts of the Source on this Machine: the selected existing/worktree row names one and
  // changes which through the same menu pattern as Where (never a separate list on the page).
  const checkoutKey = (ref: WorkspaceRefV1) => JSON.stringify(workspaceAddressFromRefV2(ref));
  const checkoutPlace = (ref: WorkspaceRefV1) => isManagedWorkspaceRefV2(ref)
    ? describeManagedCheckoutPlace({ controllerMachineId: ref.controller.machineId,
        machineNameParts: (id) => ({ name: sentenceMachineName(id), hint: null }), managedName: ref.label ?? null }).machineName
    : sentenceMachineName(ref.machineId);
  // A checkout's folder, home-relative on its own Machine (a copy's checkouts live on other Machines).
  const checkoutPath = (ref: WorkspaceRefV1) => formatPathRelativeToHome(ref.rootPath,
    isManagedWorkspaceRefV2(ref) ? undefined
      : (ref.machineId === machineId ? choiceBase.machineHomeDir : readMachineHomeDir(machines.find((candidate) => candidate.id === ref.machineId))) ?? undefined);
  const useRows = options.map((option) => ({
    use: option.use,
    ...(option.candidates.length > 1 ? {
      checkoutChoice: {
        items: option.candidates.map((candidate) => {
          const openedAgo = candidate.lastOpenedAtMs != null
            ? t('projects.open.openedAgo', { when: formatRelativeTime(candidate.lastOpenedAtMs) }) : null;
          // A copy chooses among other Machines' checkouts: each names its Machine first, then its folder.
          return option.use === 'copy'
            ? { id: checkoutKey(candidate), title: checkoutPlace(candidate),
                subtitle: [checkoutPath(candidate), openedAgo].filter(Boolean).join(' · ') }
            : { id: checkoutKey(candidate), title: checkoutPath(candidate), ...(openedAgo ? { subtitle: openedAgo } : {}) };
        }),
        selectedId: option.from ? checkoutKey(option.from) : null,
        onSelect: (key: string) => {
          const candidate = option.candidates.find((ref) => checkoutKey(ref) === key);
          if (candidate) edit({ checkoutId: candidate.id, checkoutAddress: workspaceAddressFromRefV2(candidate) });
        },
      },
    } : {}),
    ...describeProjectOpenUse({
      use: option.use,
      selected: option.use === effectiveUse,
      fromMachine: option.from ? checkoutPlace(option.from) : null,
      fromPath: option.use === 'copy' && option.from ? checkoutPath(option.from) : option.from
        ? formatPathRelativeToHome(option.from.rootPath, choiceBase.machineHomeDir ?? undefined)
        : null,
      gitRef: ref ?? (subject?.kind === 'source' ? (subject.source.defaultRef ?? null) : null),
      lastOpenedAtMs: option.from?.lastOpenedAtMs ?? null,
      candidateCount: option.candidates.length,
      // A clone says where it lands: the folder set, else the one it would suggest.
      destination: (effectiveDestination.trim() || suggestProjectOpenDestination(choiceBase))
        ? formatPathRelativeToHome(effectiveDestination.trim() || suggestProjectOpenDestination(choiceBase), choiceBase.machineHomeDir ?? undefined)
        : null,
    }),
  }));

  return (
    <View
      testID="projects.open"
      style={styles.root}
      onLayout={(event: LayoutChangeEvent) => {
        const next = event.nativeEvent.layout.width;
        setWidth((current) => (current === next ? current : next));
      }}
    >
      <View style={[styles.panes, twoPanes ? styles.panesRow : null]}>
        {twoPanes ? (
          <View
            style={[
              styles.sourcePane,
              { borderRightColor: theme.colors.border.subtle },
            ]}
          >
            <ProjectOpenSourceChooser
              groups={groups}
              empty={groups.length === 0 && catalog.status === 'ready'}
              query={query}
              onChangeQuery={(next) => {
                setQuery(next);
                void catalogController.load(next);
              }}
              selectedSourceId={selectedSourceId}
              chosen={chosenRow}
              folderSelected={subject?.kind === 'folder'}
              folderDisabled={!machineId}
              onSelectSource={(source) => setSubject({ kind: 'source', source })}
              onPickFolder={() => { void pickFolder(); }}
            />
          </View>
        ) : null}
        {/* Menus opened from the choices stay inside them: a picker never covers the footer's Open project. */}
        <View ref={choicesBoundaryRef} style={styles.choicesPane}>
        <PopoverBoundaryProvider boundaryRef={choicesBoundaryRef}>
        <ItemList
          testID="projects.open.choices"
          style={styles.choicesList}
        >
          {dialog ? null : (
            // A pushed page leaves through Back (lab OPENp "‹ Projects"); Cancel belongs to the dialog's footer and to
            // modal sheets, never to this page's header. Where the footer is the phone's, this Back is its cancel.
            <NavigationBackChromeProvider control={twoPanes ? inheritedBack : pageBack}>
              <PageHeader
                title={t('projects.open.title')}
                description={t('projects.open.purpose')}
                alwaysShowTitle
              />
            </NavigationBackChromeProvider>
          )}
          <ProjectOpenSubjectSection
            subject={subject}
            sourceName={sourceName}
            gitRef={ref}
            compact={!twoPanes}
            onChooseSource={openSourceSheet}
            onChangeRef={setRef}
            repositoryAddress={!subject && effectiveUse === 'clone' ? {
              value: repositoryAddress.resolution.kind === 'idle' ? linkedAddress ?? '' : repositoryAddress.resolution.address,
              reading: presentProjectSourceAddressReading(repositoryAddress.resolution, sentenceMachineName),
              refusal: repositoryAddress.refusal && repositoryAddress.refusal !== 'projects.sources.loading'
                ? { resolution: repositoryAddress.resolution, reason: repositoryAddress.refusal, machineName: sentenceMachineName } : null,
              onCommit: (text) => { void repositoryAddress.resolve(text, machineId); },
              onDraftChange: (draft) => {
                if (repositoryAddress.resolution.kind === 'idle' || draft !== repositoryAddress.resolution.address) repositoryAddress.withdrawRefusal();
              },
            } : null}
          />
          <ProjectOpenWhereRow
            items={candidates.map((candidate) => ({
              id: candidate.id,
              title: machineNames.get(candidate.id)!,
              // A choice says its state in a word; the full sentence belongs to the chosen Where row.
              subtitle: resolveMachineReachability(props.scope, candidate, presenceNowMs) === 'unknown' ? t('common.unknown') : isMachineSelectableForFleet(props.scope, candidate, presenceNowMs)
                ? [t('status.online'), formatOSPlatform(candidate.metadata?.platform ?? undefined)].filter(Boolean).join(' · ')
                : t('status.offline'),
              icon: (
                <Icon
                  name={resolveMachineKindGlyph({ isThisComputer: candidate.id === thisComputerMachineId, platform: candidate.metadata?.platform })}
                  size={ICON_SIZE.sm}
                  color={theme.colors.text.secondary}
                />
              ),
              checked: candidate.id === machineId,
            }))}
            selectedId={machineId}
            machineName={machineName}
            isThisComputer={machine?.id === thisComputerMachineId}
            platform={machine?.metadata?.platform ?? null}
            status={whereStatus}
            compact={!twoPanes}
            onSelect={setMachineId}
            managedPlace={managedPlace}
            description={machine?.isShared ? t('machines.sharing.recipientTrustLead', { machine: sentenceMachineName(machine.id) }) : undefined}
          />
          <ProjectOpenUseSection
            rows={useRows}
            selected={effectiveUse}
            destination={effectiveDestination}
            destinationPlaceholder={suggestProjectOpenDestination(choiceBase)}
            destinationError={destinationError}
            destinationErrorAction={addMachineSource && machine ? {
              testID: 'projects.open.destination.addMachine',
              label: t('settings.addMachine'),
              onPress: () => { void openAddMachine(addMachineSource, machine.id); },
            } : undefined}
            branch={branch}
            onSelect={setUse}
            onChangeDestination={setDestination}
            onChangeBranch={setBranch}
            copyFields={effectiveUse === 'copy' && choiceBase.materialization?.kind === 'sync' ? <WorkspaceActivationSyncFields
              action={choiceBase.materialization.workspaceAction}
              onChange={workspaceAction => {
                // The Sync fields never offer `none`; attachment is a different Open choice.
                if (workspaceAction.kind === 'none') return;
                edit({ materialization: { kind: 'sync', targetPath: effectiveDestination, workspaceAction } });
              }}
              testIdPrefix="projects.open"
            /> : null}
          />
          <ProjectOpenSubfolderRow subject={subject} subdir={choiceBase.subdir ?? ''} onChangeSubdir={setSubdir} />
          {destinationError === undefined && <ProjectOpenOutcome open={open} settledPress={settledPress} gitRef={ref} repository={refusalRepository} sshUrl={refusalRepositorySelector?.repository.sshUrl} repositoryProvider={refusalRepositorySelector?.provider} subfolder={choiceBase.subdir ?? null}
            place={{ serverId: props.scope.serverId, machineId, machineHomeDir }}
            destination={effectiveDestination}
            onUseDestination={setDestination}
            onConnectGitHub={connectGitHub}
            machineName={(id) => machineNames.get(id) ?? getMachineDisplayName(machines.find((candidate) => candidate.id === id) ?? null) ?? id}
            sentenceMachineName={sentenceMachineName}
            onChooseCandidate={candidate => {
            const checkout = workspaceAddressFromRefV2(candidate);
            if (!open.draft) return;
            open.setDraft({ ...open.draft, source: open.draft.source?.kind === 'source'
                ? open.draft.source : { kind: 'workspace', workspaceId: checkout.workspaceId },
              editing: { ...open.draft.editing, checkout } });
          }} />}
        </ItemList>
        </PopoverBoundaryProvider>
        </View>
      </View>
      {dialog ? null : (
        <ProjectOpenFooter
          layout={twoPanes ? 'row' : 'phone'}
          disabled={submitDisabled}
          loading={open.pending}
          onCancel={cancel}
          onSubmit={() => { void submit(); }}
        />
      )}
    </View>
  );
});

/**
 * The footer (lab `l12-mf` / `l12-pfoot`): on a computer the setup note, a quiet Cancel and the one
 * primary; on a phone one full-width Open project above the keyboard and safe area, with Back as the
 * cancel.
 */
function ProjectOpenFooter(
  props: Readonly<{
    /** `stacked`: a narrow dialog card; the phone composition without the page's sticky, inset footer. */
    layout: 'row' | 'stacked' | 'phone';
    disabled: boolean;
    loading: boolean;
    onCancel: () => void;
    onSubmit: () => void;
  }>,
) {
  const { theme } = useUnistyles();
  const note = (
    <View style={[styles.footerNoteRow, props.layout === 'stacked' ? styles.footerNoteRowStacked : null]}>
      <Icon name="info" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
      <Text numberOfLines={props.layout === 'row' ? undefined : 1}
        style={[styles.footerNote, { color: theme.colors.text.secondary }]}>
        {t('projects.open.setupDisclosure')}
      </Text>
    </View>
  );
  const submit = (
    <RoundButton
      testID="projects.open.submit"
      size={props.layout === 'row' ? 'small' : 'normal'}
      title={t('projects.open.submit')}
      disabled={props.disabled}
      loading={props.loading}
      onPress={props.onSubmit}
    />
  );
  if (props.layout === 'phone') {
    return (
      <KeyboardStickyFooter>
        <PagePinnedBar style={styles.phoneFooter}>
          {note}
          {submit}
        </PagePinnedBar>
      </KeyboardStickyFooter>
    );
  }
  if (props.layout === 'stacked') {
    // The phone composition inside the card's own footer slot: the note, then the one full-width
    // Open project. The card's close button is the cancel; the slot already sits above the keyboard.
    return (
      <View style={[styles.footerStacked, { borderTopColor: theme.colors.border.subtle }]}>
        {note}
        {submit}
      </View>
    );
  }
  return (
    <PagePinnedBar appearance="embedded" style={[styles.footer, { borderTopColor: theme.colors.border.subtle }]}>
      {note}
      <RoundButton
        testID="projects.open.cancel"
        size="small"
        display="inverted"
        title={t('common.cancel')}
        onPress={props.onCancel}
      />
      {submit}
    </PagePinnedBar>
  );
}

/**
 * "Source": what will be opened. On a computer the repository, its branch as a field select and the
 * folder; on a phone the Source is one row that opens the source sheet, then Branch and Folder.
 */
function ProjectOpenSubjectSection(
  props: Readonly<{
    subject: ProjectOpenSubject | null;
    sourceName: string | null;
    gitRef: string | null;
    compact: boolean;
    onChooseSource: () => void;
    onChangeRef: (ref: string | null) => void;
    /** A clone with no repository yet: the address to read. */
    repositoryAddress: Readonly<{
      value: string;
      /** The Machine reading the address, said while it has not answered (the refusal row stands only once it has). */
      reading: string | null;
      refusal: Readonly<{ resolution: ProjectSourceAddressResolution; reason: ProjectSourceSaveDisabledReason; machineName: (machineId: string) => string }> | null;
      onCommit: (text: string) => void;
      onDraftChange: (draft: string) => void;
    }> | null;
  }>,
) {
  const { theme } = useUnistyles();
  const subject = props.subject;
  if (!subject && props.repositoryAddress) {
    const address = props.repositoryAddress;
    return (
      <ItemGroup title={t('projects.open.source')}>
        <FieldValueItem
          testID="projects.open.subject.address"
          title={t('projects.open.repository')}
          value={address.value}
          placeholder={t('projects.sources.addressPlaceholder')}
          fieldTestID="projects.open.subject.addressField"
          monospace
          {...(address.reading ? { subtitle: address.reading } : {})}
          // The field spans the row, so a refusal reads under it at the row's width (as on Source detail).
          accessoryLayout="stacked"
          autoCapitalize="none"
          autoFocus
          onCommit={(text) => { address.onCommit(text); return text; }}
          onDraftChange={address.onDraftChange}
        />
        {address.refusal ? (
          // Try again asks the same address again: the field commits changed text only, so typing it again is no request.
          <ProjectSourceAddressRefusalRow
            testID="projects.open.subject.address.refusal"
            {...address.refusal}
            onRetry={address.value.trim() ? () => address.onCommit(address.value.trim()) : undefined}
            inGroup
          />
        ) : null}
      </ItemGroup>
    );
  }
  if (!subject) {
    return props.compact ? (
      <ItemGroup title={t('projects.open.source')}>
        <Item
          testID="projects.open.subject.choose"
          title={t('projects.open.chooseSource')}
          icon={<Icon name="git-branch" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
          onPress={props.onChooseSource}
        />
      </ItemGroup>
    ) : null;
  }
  if (subject.kind === 'folder') {
    return (
      <ItemGroup title={t('projects.open.source')}>
        <Item
          testID="projects.open.subject.folder"
          title={t('projects.open.folder')}
          subtitle={subject.path}
          showChevron={props.compact}
          {...(props.compact ? { onPress: props.onChooseSource } : {})}
        />
      </ItemGroup>
    );
  }
  const source = subject.kind === 'source' ? subject.source : null;
  const repository = source?.repository ?? (subject.kind === 'repository' ? subject.selector : null);
  const defaultRef = source?.defaultRef ?? null;
  return (
    <ItemGroup title={t('projects.open.source')}>
      {source && props.compact ? (
        <Item
          testID="projects.open.subject.repository"
          title={props.sourceName ?? source.name ?? (repository ? formatProjectSourceAddress(repository) : '')}
          subtitle={repository ? formatProjectSourceAddress(repository) : undefined}
          icon={<Icon name="git-branch" size={ICON_SIZE.md} color={theme.colors.text.secondary} />}
          onPress={props.onChooseSource}
        />
      ) : repository ? (
        <Item
          testID="projects.open.subject.repository"
          title={t('projects.open.repository')}
          detail={formatProjectSourceAddress(repository)}
          // An address is an identifier: the mono role, as on the Source's own header.
          detailStyle={styles.address}
          // A path or address gives up its middle, never its end, and only once the row runs out of room.
          detailEllipsizeMode="middle"
          showChevron={false}
        />
      ) : (
        <Item
          testID="projects.open.subject.checkout"
          title={t('projects.open.repository')}
          detail={subject.kind === 'workspace' ? subject.workspace.rootPath : ''}
          detailStyle={styles.address}
          detailEllipsizeMode="middle"
          showChevron={false}
        />
      )}
      <ProjectRefSelect
        testID="projects.open.subject.ref"
        title={t('projects.open.branch')}
        value={props.gitRef}
        defaultLabel={defaultRef
          ? t('projects.open.defaultRef', { ref: defaultRef })
          : t('projects.sources.repositoryDefault')}
        {...(defaultRef ? { placeholder: defaultRef } : {})}
        compact={props.compact}
        onChange={props.onChangeRef}
      />
    </ItemGroup>
  );
}

/** The optional narrowing of a repository, after where it goes: most Opens leave it empty. */
function ProjectOpenSubfolderRow(
  props: Readonly<{
    subject: ProjectOpenSubject | null;
    subdir: string;
    onChangeSubdir: (subdir: string) => void;
  }>,
) {
  const source = props.subject?.kind === 'source' ? props.subject.source : null;
  const repository = source?.repository ?? (props.subject?.kind === 'repository' ? props.subject.selector : null);
  if (!repository) return null;
  return (
    <ItemGroup>
      <FieldValueItem
        testID="projects.open.subject.folder"
        title={t('projects.open.subfolderInRepository')}
        value={props.subdir}
        placeholder={source?.subdir ?? t('projects.sources.wholeRepository')}
        fieldTestID="projects.open.subject.subdir"
        monospace
        autoCapitalize="none"
        onCommit={props.onChangeSubdir}
      />
    </ItemGroup>
  );
}

/** One "Use" choice in the person's terms: what it is, and the exact path, ref or account it uses. */
function describeProjectOpenUse(
  input: Readonly<{
    use: ProjectOpenUse;
    /** The way the form stands on: a selected copy leaves its mode to the rows it discloses. */
    selected: boolean;
    /** The Machine a copy comes from, in a sentence. */
    fromMachine: string | null;
    fromPath: string | null;
    gitRef: string | null;
    /** When the existing checkout was last opened here, if known. */
    lastOpenedAtMs: number | null;
    /** How many checkouts of the Source are here; several and none chosen means the person picks one. */
    candidateCount: number;
    /** The clone's destination, home-relative; null while none is set. */
    destination: string | null;
  }>,
): Readonly<{ title: string; subtitle: string | undefined }> {
  switch (input.use) {
    case 'existing':
      return {
        // The machine is already named under Where; the title says only which kind of checkout.
        title: t('projects.open.existing'),
        // "~/src/happier · v0.3 · opened 2 days ago": which checkout, its branch, and when it was last used.
        subtitle: input.fromPath
          ? [
              input.gitRef ? t('projects.open.existingDetail', { path: input.fromPath, ref: input.gitRef }) : input.fromPath,
              input.lastOpenedAtMs != null ? t('projects.open.openedAgo', { when: formatRelativeTime(input.lastOpenedAtMs) }) : null,
            ].filter(Boolean).join(' · ')
          : input.candidateCount > 1 ? t('projects.open.chooseCheckout', { count: input.candidateCount }) : undefined,
      };
    case 'worktree':
      return {
        title: t('projects.open.worktree'),
        // Until a checkout is chosen, the existing row above already asks which one; say it once.
        subtitle: input.fromPath ? t('projects.open.worktreeDetail', { path: input.fromPath }) : undefined,
      };
    case 'clone':
      return {
        title: t('projects.open.clone'),
        subtitle: input.destination ? t('projects.open.cloneDetail', { path: input.destination }) : undefined,
      };
    case 'copy':
      return {
        title: t('projects.open.copy'),
        // Names the checkout it copies ("MacBook Pro’s ~/src/happier"); several and none chosen asks which.
        subtitle: input.fromMachine && input.fromPath
          ? input.selected
            ? t('projects.open.copyFrom', { machine: input.fromMachine, path: input.fromPath })
            : t('projects.open.copyFromDetail', { machine: input.fromMachine, path: input.fromPath })
          : input.candidateCount > 1 ? t('projects.open.chooseCheckout', { count: input.candidateCount })
            : t('projects.open.copyDetail'),
      };
  }
}

/** What the last confirmation came to, while it stays on this screen: its step, or the outcome and next action. */
function ProjectOpenOutcome(props: ProjectOpenOutcomeProps & Readonly<{
    /** The last press that settled. Its outcome ends the scrolled choices, often below the fold, so each press brings it into view. */
    settledPress: object | null }>) {
    const { settledPress } = props;
    const hostRef = React.useRef<View>(null);
    const scrollSource = usePopoverScrollSourceRef();
    const reducedMotion = useReducedMotionPreference();
    const reveal = useEventCallback(() => revealInScrollSource(hostRef.current, scrollSource, { reducedMotion }));
    React.useEffect(() => { if (settledPress) reveal(); }, [settledPress, reveal]);
    const outcome = renderProjectOpenOutcome(props);
    return outcome ? <View ref={hostRef} testID="projects.open.outcome" collapsable={false}>{outcome}</View> : null;
}

type ProjectOpenOutcomeProps = Readonly<{ open: ReturnType<typeof useProjectOpen>; gitRef: string | null;
    /** The repository being opened, as the Source row shows it, so a refusal can name it. */
    repository: string | null;
    sshUrl?: string;
    repositoryProvider?: NonNullable<ProjectSourceV1['repository']>['provider'];
    /** The subfolder this Open asked for, so a refusal can name it. */
    subfolder: string | null;
    machineName(machineId: string): string;
    sentenceMachineName(machineId: string): string;
    /** The Home and Machine this Open chose: a proposed private folder is offered only for them. */
    place: Readonly<{ serverId: string; machineId: string | null; machineHomeDir?: string | null }>;
    /** The Use section's folder, which the private folder review fills before the person confirms. */
    destination: string;
    onUseDestination(path: string): void;
    /** Opens GitHub's connected service, where a refusal that needs a connected account is fixed. */
    onConnectGitHub(): void;
    onChooseCandidate(candidate: WorkspaceRefV1): void }>;

function renderProjectOpenOutcome(props: ProjectOpenOutcomeProps): React.ReactElement | null {
    const result = props.open.result;
    // Keyed apart from what follows: a refusal is announced when its alert appears, not when this notice changes words.
    if (props.open.pending) return <AttentionBanner key="pending" testID="projects.open.pending" tone="neutral" title={t('projects.open.resolving')} />;
    if (!result) {
        // A retired attempt is history: it says what happened and never offers to navigate from it.
        const retired = props.open.retiredAttempt;
        return retired ? <AttentionBanner testID="projects.open.retired" tone="neutral" title={t('projects.open.retired')}
            details={['retired_attempt', retired.input.serverId, retired.input.machineId,
                'kind' in retired.result ? retired.result.kind : retired.result.errorCode]} /> : null;
    }
    if ('ok' in result && result.ok === false) {
        const failure = presentActionExecutionFailure(result, t('projects.open.failedHint'));
        // Choices that are here but could not be saved stop the Open before it is sent; a missing draft has none to name.
        const choicesNotSaved = result.errorCode === 'project_open_draft_unavailable' && props.open.draft !== null;
        return <AttentionBanner testID="projects.open.failed" announce="alert"
            title={resolveActionExecutionFailureTitle(result, t(choicesNotSaved ? 'projects.open.choicesNotSaved' : 'projects.open.failed'))}
            description={failure.reason}
            details={failure.technicalDetails.map(line => `${line.label}: ${line.value}`)} />;
    }
    if (!('kind' in result)) return null;
    switch (result.kind) {
        case 'opened':
            // Accepted but not focused here: the only next step is to go to it ("prepared" is readiness, not setup success).
            return props.open.focusUnavailable ? <AttentionBanner testID="projects.open.acceptedUnfocused" tone="neutral"
              title={t('projects.open.opened', { machine: props.sentenceMachineName('controller' in result.workspace
                  ? result.workspace.controller.machineId : result.workspace.machineId) })}
              description={result.copyCleanupFailure ? `${result.directory} — ${t('projects.open.copyCleanupFailed')}` : result.directory}
              details={[result.setup]}
              action={{ label: t('projects.open.focus'), onPress: () => props.open.submit() }} /> : null;
        case 'ambiguous':
            return <ItemGroup title={t('projects.open.ambiguous')} description={t('projects.open.chooseExact')}>
                {result.candidates.map(candidate => <Item
                    key={`${candidate.serverId}:${candidate.machineId}:${candidate.id}:${candidate.rootPath}`}
                    testID={`projects.open.candidate.${candidate.machineId}:${candidate.id}`}
                    title={candidate.label ?? candidate.rootPath} subtitle={`${props.machineName(candidate.machineId)} · ${candidate.rootPath}`}
                    onPress={() => props.onChooseCandidate(candidate)} showChevron={false} />)}
            </ItemGroup>;
        case 'outcomeUnknown': {
            const cause = result.failureCause;
            const reasonKey = resolveWorkspaceSyncErrorTranslationKey(cause?.errorCode);
            const description = [
                reasonKey ? t(reasonKey) : undefined,
                props.open.canCheck ? undefined : t('projects.open.inspectUnknown', { addProject: t('projects.actions.addProject') }),
            ].filter(Boolean).join(' ');
            const input = props.open.uncertainInput;
            const details = input ? [input.serverId, props.machineName(input.machineId),
                ...(input.materialization.kind === 'clone'
                    ? [input.materialization.destinationParentPath, input.materialization.destinationDirectoryName]
                    : input.materialization.kind === 'sync' ? [input.materialization.targetPath]
                    : input.source.kind === 'folder' ? [input.source.path] : [])] : [];
            if (cause) details.push(cause.errorCode ?? cause.errorClass);
            return <AttentionBanner testID="projects.open.unknown" announce="alert" title={t('projects.open.checkingOutcome')}
                description={description || undefined} details={details.length ? details : undefined}
                action={props.open.canCheck ? { label: t('projects.open.check'), onPress: () => { void props.open.check(); },
                    disabled: props.open.checking, loading: props.open.checking } : undefined} />;
        }
        case 'refused':
            if (result.code === 'REMOTE_RATE_LIMITED') {
                const time = result.retryNotBeforeMs === undefined ? undefined : formatResetAtTime(result.retryNotBeforeMs);
                const provider = props.repositoryProvider;
                if (provider && provider.kind !== 'github') {
                    const title = `${provider.displayName} · ${t('session.usageLimitRecovery.rateLimitedTitle')}`;
                    return <AttentionBanner testID="projects.open.refused" tone="danger" announce="alert"
                        title={time === undefined ? title : t('connectedServices.errors.quotaRefreshRetryAt', { error: `${title}.`, time })}
                        description={time === undefined ? t('session.providerEndpointFailure.rateLimited') : undefined}
                        details={[result.code]} />;
                }
                return <AttentionBanner testID="projects.open.refused" tone="danger" announce="alert"
                    title={time === undefined ? t('projects.open.githubRateLimited') : t('projects.open.githubRateLimitedUntil', { time })}
                    description={result.remediation?.action === 'connect_github' ? t('projects.open.githubConnectHint') : undefined}
                    details={[result.code]} action={connectGitHubAction(result.remediation, props.onConnectGitHub)} />;
            }
            {
                // A Machine that keeps each person's work separate proposes the member's own folder: a review, not an error.
                const review = readProjectOpenPrivateDestinationReview(result, props.place);
                if (review) return <AttentionBanner testID="projects.open.privateDestination" tone="warning" announce="alert"
                    title={review.title} description={review.description} details={review.details}
                    action={props.destination.trim() === review.destination ? undefined
                        : { label: t('projects.open.privateDestinationUse'), onPress: () => props.onUseDestination(review.destination) }} />;
            }
            return <AttentionBanner testID="projects.open.refused" tone="danger" announce="alert"
                {...projectOpenRefusalPresentation(result.code, props.gitRef, result.remediation, props.repository, result.failureCause, props.subfolder,
                    result.unavailableMachine && { reason: result.unavailableMachine.diagnostic.reason,
                        name: props.sentenceMachineName(result.unavailableMachine.machineId) }, result.message, props.sshUrl)}
                action={connectGitHubAction(result.remediation, props.onConnectGitHub)} />;
    }
}

/** The refusal's own remediation, offered as its button: the connected service that gives the Machine a GitHub account. */
function connectGitHubAction(remediation: { action?: string } | undefined, onConnectGitHub: () => void) {
    return remediation?.action === 'connect_github'
        ? { label: t('files.sourceControlOperations.update.publishRepository.remediation.connectGitHub'), onPress: onConnectGitHub } : undefined;
}

const styles = StyleSheet.create(() => ({
  root: { flex: 1, minHeight: 0 },
  panes: { flex: 1, minHeight: 0 },
  panesRow: { flexDirection: 'row' },
  sourcePane: {
    width: SOURCE_LIST_WIDTH_PX,
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  choicesPane: { flex: 1, minWidth: 0, minHeight: 0 },
  choicesList: { flex: 1 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  // Inside the card's footer slot, which already carries the card's edge inset: the note and the
  // button line up with the sheets above.
  footerStacked: {
    gap: 10,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  phoneFooter: { gap: 10 },
  footerNoteRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 },
  footerNoteRowStacked: { flex: 0 },
  footerNote: { ...Typography.variant('meta'), flexShrink: 1 },
  address: { ...Typography.mono() },
}));
