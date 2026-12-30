import * as React from 'react';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { resolveMachineKindGlyph } from '@/components/machines/machineKindGlyph';
import { canManageMachine, isForeignMachineLocked, isForeignMachineRestricted } from '@/sync/domains/machines/canManageMachine';
import { openMachinePairingHelp } from '@/components/machines/add/openMachinePairingHelp';
import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { View } from 'react-native';
import Animated from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { MachineAttachedPresetsChip } from './MachineAttachedPresetsChip';
import { beginMachinePageTabIntent } from './machinePageIntent';
import { machinePageTabRouteParams } from './machinePageTabQuery';
import { useAccountUpgradeBlockingMachineIds } from '@/components/settings/account/useAccountSignIns';
import { useMachineRemoval } from '@/components/machines/details/useMachineRemoval';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { MachineReplacementOutputSchema } from '@happier-dev/protocol/actions/specs/machineConnection';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { MachineReplacementPickerModal, type MachineReplacementPickerCandidate } from '@/components/machines/MachineReplacementPickerModal';
import type { ManagedMachineHeaderIdentity } from '@/components/settings/machines/managed/ManagedMachineSections';
import { showMachineShareSheet } from '@/components/sharing/machines/MachineSharingSection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { PageHeader, type PageHeaderMetaFact } from '@/components/ui/layout/PageHeader';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { PageHeaderMarkIcon, PageHeaderMarkSlot } from '@/components/ui/layout/PageHeaderMarkSlot';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { areServerProfileIdentifiersEquivalent, type ProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { resolveMachineSpawnReadiness } from '@/sync/domains/machines/identity/resolveMachineSpawnReadiness';
import { resolveMachineSessionStart } from '@/components/sessions/new/modules/canCreateNewSession';
import { describeMachineDestinationEligibility } from '@/components/sessions/new/components/machineSelection/buildMachineDestinationModel';
import { describeMachineStartUnavailable, machineEditRolesHref, machineHeaderPrimary } from './machineStartAvailability';
import { useMachinesDoor } from './machinesDoor';
import { executeWorkspaceUiAction } from '@/components/appShell/workspace/workspaceActionRuntime';
import type { MachinePageTabId } from './machinePageTabQuery';
import { useMachineListForServer, useMachineListForServerSelection } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useActiveServerAccountScope, useServerScopedMachineLabel } from '@/sync/store/hooks';

import { showMachineTerminalSheet } from '@/components/machines/terminal/MachineTerminalSheet';
import { useMachineShellAvailability } from '@/hooks/machine/useMachineShellAvailability';
import { resolveTerminalFailureMessage } from '@/components/sessions/terminal/terminalErrorCopy';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { readSafeFailureDetails, showActionFailureDetails } from '@/utils/errors/alertActionFailure';
import { useMachineStartSession } from './useMachineStartSession';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { describeMachineLockedReason, getMachineDisplayName, resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { resolveMachineReachability } from '@/sync/domains/machines/reachability/machineReachability';
import type { MachineReachabilityScope } from '@/sync/domains/machines/reachability/machineReachability';
import { useMachinePresenceRows } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { readMachineActivity } from '@/sync/domains/machines/machineActivity';
import { formatLastSeen, formatOSPlatform, readLastSeenRefreshAtMs } from '@/utils/sessions/sessionUtils';
import { describeMachineRuntimePresence } from '@/utils/sessions/machinePresenceLine';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { openActionOperationDetail } from '@/components/inbox/actionOperations/openActionOperationDetail';
import { useMachinePasswordOperationId } from '@/sync/domains/actionOperations/useActionOperations';
import { describeMachineSentence, readMachinePublishedResources, resolveMachineReasonAction, selectHeadlineReason } from '@/components/machines/summary/machineResourceSentences';
import { useMachineHeadlineResources } from '@/components/machines/summary/useMachineHeadlineResources';
import { resolveMachineAttentionWordColor } from '@/components/machines/summary/machineSummaryStripModel';
import { useMachineWorkingCount } from '@/components/machines/work/machineWorkingCounts';
import { trackEnterFromRectTargets, useEnterFromRect, useEnterFromRectMember } from '@/components/ui/motion/rectFlight';
import { measureInWindow } from '@/components/ui/popover/measure';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

import { describeMachineUptime, readMachineUptimeRefreshAtMs } from '@/components/machines/vitals/vitalsFormat';
import { formatMachineBytes, resolveMachineCoreCount } from '@/components/machines/vitals/machineVitalsPresentation';
import type { MachineVitalsHostFactsV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';
import { machineHeaderOriginKey, takeMachineHeaderOrigin } from './machineHeaderOrigin';
import { machineDeploymentRoleSummary } from '@/components/machines/services/machineServicesPresentation';
import { useMachineDeploymentRoles } from '@/components/machines/services/useMachineServiceEnvironments';
import { deploymentEnvironmentRoute } from '@/components/projects/deployments/deploymentNavigation';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
import type { MachinePageTarget } from './useMachinePageTarget';
import { useMachinePageOnline, useMachinePageStatus } from './machinePagePresence';
import { hasCurrentMachineContent } from '@/sync/domains/machines/resolveServerScopedMachines';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';

const styles = StyleSheet.create(() => ({
    actions: {
        flexDirection: 'row',
        // A phone fits a preset's name and Start session on two lines, not one.
        flexWrap: 'wrap',
        flexShrink: 1,
        alignItems: 'center',
        gap: 8,
    },
    // The live sentence under the name (lab `rm` R): the purpose line's step, in ink, because it states the present.
    sentence: {
        ...Typography.default('regular'),
        ...happierPageTextMetrics('pageDescription'),
    },
    sentenceLead: {
        ...Typography.default('semiBold'),
    },
}));

function replacementCandidateSubtitle(machine: Machine, label: string): string {
    // What tells machines apart to a person: the system and the host name when it adds to the name, never a path or an id.
    const host = machine.metadata?.host;
    return [formatOSPlatform(machine.metadata?.platform), host && host !== label ? host : undefined]
        .filter((part): part is string => Boolean(part)).join(' · ');
}

function projectMachineEncryptionFact(machine: Machine): PageHeaderMetaFact | null {
    const mode = machine.access?.resourceMode ?? machine.storageMode;
    if (!mode) return null;
    return mode === 'e2ee'
        ? { key: 'encryption', icon: 'lock', text: t('settingsAccount.endToEndEncrypted'), testID: 'machine-detail-encryption' }
        : { key: 'encryption', icon: 'lock-open', text: t('settingsAccount.notEndToEndEncrypted'), testID: 'machine-detail-encryption' };
}

/**
 * The facts under a machine's name (R2, MPG-5): presence, OS and CPU, its published encryption mode,
 * then the CLI, host and replacement facts it already had. A machine
 * Happier created states its power and provider facts instead of a bare "Online". Plan 20's host facts
 * (cores and memory, uptime while online) follow the platform; plan 50 appends keep-awake here.
 */
/** Representative values for the pending facts' bars: as wide as a typical reading, never shown. */
const REPRESENTATIVE_HOST = { cores: 16, memoryBytes: 64 * 1024 ** 3 } as const;
const REPRESENTATIVE_UPTIME = { days: 6, hours: 12 } as const;
const REPRESENTATIVE_CLI = { version: '0.3.0' } as const;

type MachineRoleEnvironment = Readonly<{ environmentId: string; title: string; projectSourceId: string; roles: readonly string[] }>;

export function composeMachinePageHeaderFacts(input: Readonly<{
    machine: Machine;
    online: boolean | null;
    managedMeta: readonly PageHeaderMetaFact[] | undefined;
    /** A created machine's power word (Asleep, Starting…) from its presence owner: it leads the facts in place of Online. */
    managedPowerWord?: string | null;
    replacedByMachineLabel: string | null;
    /** The machine's published host facts (plan 20): cores and memory, and when it booted. */
    hostFacts?: MachineVitalsHostFactsV1 | null;
    /**
     * Its published daemon state is still opening (it opens after the name, behind every Machine's name): the facts it
     * brings (host size, uptime, CLI version) hold their places as pending facts, so the line does not wrap later.
     */
    daemonStateOpening?: boolean;
    /** The Environments that reference this Machine, with their exact roles (lab J13 role chips). */
    roleEnvironments?: readonly MachineRoleEnvironment[];
    /** Opens an Environment a role chip names, when the chip names exactly one. */
    onOpenEnvironment?: (environment: MachineRoleEnvironment) => void;
    nowMs?: number;
    /** When the presence owner last saw a machine it reports offline: the presence fact stays, saying so (lab b6). */
    offlineLastSeenAt?: number | null;
    /** The presence fact's dot, drawn by the caller in the theme's presence ink. */
    presenceMark?: React.ReactNode;
}>): PageHeaderMetaFact[] {
    const { machine } = input;
    // The shared runtime sentence already names an unavailable or native-transition state; offline keeps its place first
    // ("Offline · last seen 3 h ago"), while a machine this Home can't reach (never seen offline) gets no invented fact.
    const presence = input.managedPowerWord || (input.online ? t('machineDetailPage.online')
        : typeof input.offlineLastSeenAt === 'number'
            ? t('machineDetailPage.offlineFact', { lastSeen: formatLastSeen(input.offlineLastSeenAt, false, input.nowMs) }) : null);
    // Every fact carries its glyph (machine-surfaces-1204 header): the row reads as instruments, wrapping to the first
    // glyph's edge, with no "·" between facts. Presence is its dot.
    const facts: PageHeaderMetaFact[] = [...(!presence ? [] : [{
        key: 'presence',
        text: presence,
        testID: 'machine-detail-presence',
        ...(input.presenceMark ? { mark: input.presenceMark } : { icon: 'pulse' as const }),
    }]), ...(input.managedMeta ?? []).map(fact => fact.icon !== undefined || fact.mark !== undefined ? fact : { ...fact, icon: 'cloud' as const })];
    // What the Machine does for Environments follows its presence (lab J13 "Online · Controller · Hetzner"): each role
    // once, saying what it means and for which Environments. A Machine with no role names none.
    const { onOpenEnvironment } = input;
    const roles: PageHeaderMetaFact[] = machineDeploymentRoleSummary(input.roleEnvironments ?? []).map(({ role, environments }) => {
        const only = environments.length === 1 ? environments[0]! : null;
        return {
            key: `role-${role}`,
            testID: `machine-detail-role-${role}`,
            text: t(`machineServices.roles.role.${role}`),
            icon: 'stack' as const,
            // Which Environments it does this for, read out with the role (the chip's title in lab J13).
            accessibilityLabel: [t(`machineServices.roles.role.${role}`), ...environments.map(environment => environment.title)].join(' · '),
            ...(only && onOpenEnvironment ? { onPress: () => onOpenEnvironment(only) } : {}),
        };
    });
    const presenceEnd = facts.findIndex(fact => fact.key === 'presence') + 1;
    facts.splice(presenceEnd, 0, ...roles);
    // A machine shared with you says whose it is next (lab `m-share` T "Online · Ben's"); an owner without a public
    // name is left out, never drawn as a bare "'s".
    const owner = machine.isShared ? machine.access?.custodian.displayName?.trim() : undefined;
    if (owner) facts.push({ key: 'owner', testID: 'machine-detail-owner', icon: 'user-circle', text: t('machines.destinations.ownerOnly', { owner }) });
    const platform = formatOSPlatform(machine.metadata?.platform);
    const arch = machine.metadata?.arch?.trim();
    if (platform) facts.push({ key: 'platform', icon: 'desktop', text: arch ? t('machineDetailPage.platformFact', { platform, arch }) : platform });
    // Cores and memory are two facts, each with its glyph.
    if (!input.hostFacts && input.daemonStateOpening) {
        facts.push({ key: 'host-size', icon: 'cpu', pending: true, text: t('machineVitals.cpu.cores', { count: REPRESENTATIVE_HOST.cores }) });
        facts.push({ key: 'memory', icon: 'memory', pending: true, text: formatMachineBytes(REPRESENTATIVE_HOST.memoryBytes, 'memory') });
        if (input.online) facts.push({ key: 'uptime', icon: 'clock', pending: true, text: t('machineVitals.header.upDaysHours', REPRESENTATIVE_UPTIME) });
    }
    if (input.hostFacts) {
        facts.push({ key: 'host-size', testID: 'machine-detail-host-size', icon: 'cpu',
            text: t('machineVitals.cpu.cores', { count: resolveMachineCoreCount(input.hostFacts) }) });
        facts.push({ key: 'memory', testID: 'machine-detail-memory', icon: 'memory', text: formatMachineBytes(input.hostFacts.memoryTotalBytes, 'memory') });
        // Uptime is counted from the published boot time, so it never goes stale between reports.
        if (input.online) facts.push({ key: 'uptime', testID: 'machine-detail-uptime', icon: 'clock', text: describeMachineUptime(input.hostFacts.bootedAt, input.nowMs ?? Date.now()) });
    }
    const host = machine.metadata?.host;
    // Managed identity has provider/native facts; the raw host remains in the machine's technical details. A guest
    // Happier created keeps its generated host there too when this Account can't read its managed record.
    if (input.managedMeta === undefined && !machine.managedMachineRef && host && machine.metadata?.displayName && host !== machine.metadata.displayName) facts.push({ key: 'host', icon: 'globe', text: host });
    const encryption = projectMachineEncryptionFact(machine);
    if (encryption) facts.push(encryption);
    const cliVersion = machine.daemonState?.cliVersion;
    if (cliVersion) facts.push({ key: 'cli', icon: 'terminal', text: t('machineDetailPage.cliVersionFact', { version: cliVersion }) });
    else if (input.daemonStateOpening) facts.push({ key: 'cli', icon: 'terminal', pending: true, text: t('machineDetailPage.cliVersionFact', REPRESENTATIVE_CLI) });
    if (input.replacedByMachineLabel) {
        facts.push({ key: 'replaced', icon: 'arrows-left-right', text: t('machineDetailPage.replacedByFact', { machine: input.replacedByMachineLabel }) });
    }
    return facts;
}

/**
 * The share sheet's subtitle (lab m-share S "Machine · Linux · end-to-end encrypted"): what the machine is, in one short
 * line, never the page's whole facts line (presence, size and CLI version belong to the page, not to who has access).
 */
export function composeMachineShareSubtitle(input: Readonly<{
    machine: Machine;
    managedMeta: readonly Pick<PageHeaderMetaFact, 'key' | 'text'>[] | undefined;
}>): string {
    const kind = input.managedMeta?.find(fact => fact.key === 'managed-kind')?.text ?? t('machines.sharing.kind');
    const platform = formatOSPlatform(input.machine.metadata?.platform);
    const encryption = projectMachineEncryptionFact(input.machine)?.text;
    return [kind, platform, encryption].filter(Boolean).join(' · ');
}

/**
 * The machine page's one header, the same for every tab and in both doors (R2): the machine's mark
 * and name, what it is, its facts, then Start session and the machine's `⋯` (Rename, Apply
 * environment, Replace / Undo replacement).
 */
export const MachinePageHeader = React.memo(function MachinePageHeader(props: Readonly<{
    target: MachinePageTarget;
    managedIdentity: ManagedMachineHeaderIdentity | null;
    /** A new name is being saved. */
    renaming: boolean;
    onRename(): void;
    /** The open tab: Start session leads only the Overview (one primary per view). */
    tab?: MachinePageTabId;
}>) {
    const language = usePreferredLanguage();
    const { theme } = useUnistyles();
    const router = useRouter();
    const { target } = props;
    const online = useMachinePageOnline();
    const { reachability } = useMachinePageStatus();
    const machine = target.machine;
    // Until the page has the name it will keep, the header holds its identity's places (the name's line, the facts'
    // line) and draws no actions: they land with the name, together with the page's body, so nothing moves on arrival.
    const namePending = target.namePending === true;
    const identified = machine !== null && !namePending;
    const thisComputerMachineId = useThisComputerMachineId();
    const activeAccountScope = useActiveServerAccountScope();
    const { binding } = useServerCredentialAccountScopeBinding(target.serverId);
    const machineAccountScope = binding?.isCurrent() ? binding.scope : null;
    // The composer's own decider (an asleep created Machine that wakes on send can start one), re-read on presence changes.
    const sessionStart = React.useMemo(() => machine ? resolveMachineSessionStart({ machine, selectedMachineId: target.machineId ?? null,
        scope: machineAccountScope }) : null, [machine, target.machineId, online, machineAccountScope]);
    const machineCanSpawn = sessionStart?.canStart === true;
    // Why Start session is disabled, said at the button (MR6), from the same owners that disabled it: the wake cause, else readiness.
    const wakeRefusal = machine && sessionStart && !sessionStart.eligibility.eligible
        && sessionStart.eligibility.reason === 'new_session_wake_unavailable'
        ? describeMachineDestinationEligibility(sessionStart.eligibility, machine) : undefined;
    const startReadiness = machineCanSpawn || !machine || wakeRefusal ? null
        : resolveMachineSpawnReadiness({ machine, selectedMachineId: target.machineId, scope: machineAccountScope });
    // Somebody else's locked machine: Start session says its lock too, and the machine is asked nothing.
    const foreignLockedReason = isForeignMachineLocked(machine) ? describeMachineLockedReason(machine, 'page') : null;
    const startUnavailableReason = foreignLockedReason ?? wakeRefusal ?? (startReadiness ? describeMachineStartUnavailable(startReadiness, target.machineSentenceName) : undefined);
    // Sessions are off on this Machine: the recovery is one tap away, through the canonical tab Action (machine roles).
    const door = useMachinesDoor();
    const editRolesHref = startReadiness?.status === 'roleInactive' && target.machineId
        ? machineEditRolesHref(door, { machineId: target.machineId, serverId: target.serverId }) : null;
    const handleEditRoles = React.useCallback(() => {
        if (!editRolesHref) return;
        void executeWorkspaceUiAction({ actionId: 'workspace.tabs.open', input: { href: editRolesHref, replace: true } },
            href => router.push(href));
    }, [editRolesHref, router]);
    const administration = useMachineAdministrationActions(target, machineAccountScope, props.onRename, props.renaming);
    const replacedById = machine?.replacedByMachineId;
    const replacedByMachineLabel = useServerScopedMachineLabel(target.serverId, replacedById) ?? replacedById ?? null;
    // What the machine publishes (plan 20): its sentence under the name and, when it needs you, its one action.
    const published = useMachineHeadlineResources(target.serverId, machine);
    const attachedPresets = machine?.daemonState?.setup?.attachedPresets;
    const headline = published && online && published.attention.level !== 'calm' ? selectHeadlineReason(published.attention) : null;
    // A change that waits for the person stands behind a machine that is in trouble itself.
    const waitingOperationId = useMachinePasswordOperationId(target.serverId, online ? target.machineId : null);
    const passwordOperationId = headline ? null : waitingOperationId;
    const needsYouAction = headline ? resolveMachineReasonAction(headline) : null;
    // A row opened from the rail popover hands its mark + name rectangle over once (MPG-32): the header's mark and
    // name travel from it as one piece, and the sentence, facts and actions fade in over the travel's last part.
    const reducedMotion = useReducedMotionPreference();
    const [origin] = React.useState(() => (target.machineId ? takeMachineHeaderOrigin(machineHeaderOriginKey(target)) : null));
    const wrapPart = useMachineHeaderEnter(origin, reducedMotion);

    // The composer owns starting a session: once this machine is chosen its path chip lists the
    // machine's recent paths, so the page hands off with the machine and its Home seeded rather than
    // keeping a second launcher of its own.
    const handleStartSession = useMachineStartSession(target);
    // The terminal owner supplies the requester's admitted Shell root while this page is presented.
    const machineId = machine?.id;
    const presented = useLayoutPresentationActive();
    const machineShell = useMachineShellAvailability({ serverId: target.serverId, machineId,
        enabled: presented && online === true && foreignLockedReason === null && !isForeignMachineRestricted(machine, machineAccountScope?.accountId) });
    const machineName = props.managedIdentity && machine
        ? getMachineDisplayName({ ...machine, managedName: props.managedIdentity.name }, []) : target.machineName;
    const handleOpenTerminal = React.useCallback(() => {
        if (machineId && machineShell.availability?.ok) showMachineTerminalSheet({ serverId: target.serverId, machineId, machineName, machineShell: machineShell.availability });
    }, [machineId, machineName, machineShell, target.serverId]);
    const canOpenTerminal = online && machineShell.state.kind === 'available';
    const shellFailure = machineShell.state.kind === 'unavailable' ? machineShell.failure : null;
    const shellUnavailableReason = shellFailure ? resolveTerminalFailureMessage(shellFailure) : null;

    // Roles come from the exact deployment references (plan 30 row 28), read only while the page is presented.
    const deploymentRoles = useMachineDeploymentRoles({ serverId: target.serverId, machineId: target.machineId ?? '',
        active: presented && Boolean(target.machineId) });
    const roleEnvironments = deploymentRoles.environments;
    const openRoleEnvironment = React.useCallback((environment: MachineRoleEnvironment) => {
        router.push(deploymentEnvironmentRoute({ serverId: target.serverId, projectSourceId: environment.projectSourceId,
            environmentId: environment.environmentId }));
    }, [router, target.serverId]);
    const runtimePresence = machine ? describeMachineRuntimePresence(machine, undefined, props.managedIdentity?.presence, machineAccountScope, reachability) : null;
    // A created machine says its power word once, first in its facts (lab m-detail "Asleep · disk kept"), not as a
    // sentence under its name.
    const managedPowerWord = props.managedIdentity?.presence && runtimePresence?.showStatus ? runtimePresence.label || null : null;
    // The visible elapsed-time fact reuses the shared clock, with no Machine read.
    const pairingRequired = machine?.pairingRequired === true;
    // The Account's encryption upgrade waits for this Machine: the page says so and offers what ends the wait.
    const upgradeBlockingMachineIds = useAccountUpgradeBlockingMachineIds(binding && activeAccountScope
        && areServerProfileIdentifiersEquivalent(activeAccountScope.serverId, target.serverId) ? binding : null);
    const holdsEncryptionUpgrade = !pairingRequired && machine !== null && upgradeBlockingMachineIds.includes(machine.id);
    const lastSeenAt = pairingRequired ? null : runtimePresence?.lastSeenAt ?? null;
    const factsOnline = !pairingRequired && online && !runtimePresence?.showStatus;
    const bootedAt = factsOnline ? published?.host?.bootedAt ?? null : null;
    const hostViewed = useHostActivelyViewed();
    const readFactsDeadline = React.useCallback((nowMs: number) => {
        if (bootedAt !== null) return readMachineUptimeRefreshAtMs(bootedAt, nowMs);
        return lastSeenAt === null ? null : readLastSeenRefreshAtMs(lastSeenAt, nowMs);
    }, [bootedAt, lastSeenAt]);
    const hasElapsedFact = !namePending && (bootedAt !== null || lastSeenAt !== null);
    const elapsedNowMs = useSessionListRuntimeDeadlineNowMs(readFactsDeadline, presented && hostViewed && hasElapsedFact);
    const factsNowMs = hasElapsedFact ? elapsedNowMs : undefined;
    // While the name is opening the facts' line holds its place from the first frame: one pending fact, its bar as wide
    // as the presence word the line most often starts with, in the real meta text's own line box.
    const meta = React.useMemo((): PageHeaderMetaFact[] => namePending
        ? [{ key: 'presence', text: t('machineDetailPage.online'), pending: true }] : machine ? composeMachinePageHeaderFacts({
        machine,
        presenceMark: <StatusDot color={factsOnline
            ? theme.colors.state.success.foreground : theme.colors.text.tertiary} />,
        online: factsOnline,
        offlineLastSeenAt: lastSeenAt,
        nowMs: factsNowMs,
        managedPowerWord,
        managedMeta: props.managedIdentity?.meta,
        replacedByMachineLabel,
        hostFacts: published?.host ?? null,
        daemonStateOpening: machine.metadata !== null && !hasCurrentMachineContent(machine),
        roleEnvironments,
        onOpenEnvironment: openRoleEnvironment,
    }) : [], [language, machine, namePending, theme.colors.state.success.foreground, theme.colors.text.tertiary, lastSeenAt, factsNowMs, managedPowerWord, props.managedIdentity?.meta, published?.host, replacedByMachineLabel, factsOnline, roleEnvironments, openRoleEnvironment]);

    // Entity-header anatomy: presence in the meta, every machine action in one `⋯`.
    const needsYou = needsYouAction !== null || passwordOperationId !== null;
    const terminalInMenu = (needsYou || holdsEncryptionUpgrade) && canOpenTerminal;
    const headerPrimary = machineHeaderPrimary({ tab: props.tab ?? 'overview', online: online === true, needsYou });
    // The header's own controls, each shown only when it applies. With none of them (an offline machine), "⋯" is all
    // the header keeps, and a phone's navigation bar draws it.
    const showPresetsChip = Boolean(attachedPresets?.length);
    const showStartSession = !pairingRequired && headerPrimary !== 'startSession' && startReadiness?.status !== 'offline';
    const showOpenTerminal = canOpenTerminal && !terminalInMenu;
    const needsYouBeside = needsYou && (pairingRequired || headerPrimary !== 'needsYou');
    const hasHeaderActions = showPresetsChip || showStartSession || Boolean(editRolesHref) || showOpenTerminal || needsYouBeside || holdsEncryptionUpgrade;
    // Start session can lead or the needs-you action does (`machineHeaderPrimary`).
    const needsYouControl = {
        testID: 'machine-detail-needs-you-action',
        title: passwordOperationId ? t('machineAttention.actions.enterPassword') : needsYouAction?.label ?? '',
        onPress: () => {
            if (passwordOperationId) openActionOperationDetail({ serverId: target.serverId, operationId: passwordOperationId });
            if (!needsYouAction) return;
            if (target.machineId) beginMachinePageTabIntent({ serverId: target.serverId, machineId: target.machineId }, needsYouAction.tab);
            router.setParams(machinePageTabRouteParams(needsYouAction.tab));
        },
    };
    const startSessionPrimary = {
        testID: 'machine-detail-start-session',
        title: t('machineDetailPage.startAction'),
        disabled: !machineCanSpawn,
        ...(startUnavailableReason ? { disabledReason: startUnavailableReason } : {}),
        onPress: handleStartSession,
    };
    const menuActions = React.useMemo((): PageHeaderMenuAction[] => {
        if (!machine) return [];
        const rename = administration.rename ? [administration.rename] : [];
        // MACH-COMPOSE MR2: "Set up…" opens the Machine's Setup tab, where a preset, recipes and Tools are reviewed in place.
        const environmentApply: PageHeaderMenuAction[] = [{
            id: 'environment-apply',
            testID: 'machine-detail-menu-environment-apply',
            title: t('machineDetailPage.tabs.setupMenu'),
            onSelect: () => router.setParams(machinePageTabRouteParams({ id: 'setup' })),
        }];
        // "Share…" opens the machine's one share sheet, full, with search and Done (lab m-share S); the
        // sheet's title names the machine, so the menu item doesn't repeat (and truncate) it.
        const share: PageHeaderMenuAction[] = activeAccountScope && target.serverId
            && areServerProfileIdentifiersEquivalent(activeAccountScope.serverId, target.serverId) ? [{
            id: 'share',
            testID: 'machine-detail-menu-share',
            title: t('shareSheet.documents.shareMenu'),
            // The sheet's sentences name the machine as copy does ("this machine" while locked), like its Sharing page.
            // Centred, not hung from the ⋯: hung from the title row it covered the facts it shares (lab m-share S).
            onSelect: () => showMachineShareSheet({ machineId: machine.id, machineName: target.machineSentenceName,
                scope: activeAccountScope, shared: machine.isShared === true,
                subtitle: composeMachineShareSubtitle({ machine, managedMeta: props.managedIdentity?.meta }) }),
        }] : [];
        // A leading needs-you action takes the third button's place, so the row keeps its size and the title never wraps.
        const terminal: PageHeaderMenuAction[] = terminalInMenu ? [{ id: 'open-terminal', testID: 'machine-detail-menu-open-terminal',
            title: t('machineDetailPage.openTerminalAction'), onSelect: handleOpenTerminal }] : [];
        return [...terminal, ...rename, ...share, ...(administration.canManage ? environmentApply : []), ...administration.replacement];
    }, [terminalInMenu, handleOpenTerminal, language, activeAccountScope, machine, props.managedIdentity?.meta,
        administration.canManage, administration.rename, administration.replacement, router, target.serverId, target.machineSentenceName]);

    const fallbackDescription = props.managedIdentity?.description ?? t('machineDetailPage.description');
    return (
        <PageHeader
            testID="machine-detail-header"
            wrapPart={wrapPart}
            // The sentence and facts start on the mark's edge. On a narrow page the actions
            // follow them; on a wide page the actions hang from the name's line (lab `rm` R).
            actionsLayout="hang"
            markSpan="title"
            // Start session and the rest stay beside the Machine's identity, not folded into a phone's bar menu.
            actionsPlacement="page"
            title={identified ? machineName : t('machineDetailPage.placeholderTitle')}
            titlePending={namePending}
            description={pairingRequired ? t('machineDetailPage.pairAgain.signedOut')
                : identified && holdsEncryptionUpgrade ? t('settingsAccount.deviceSignIns.encryptionUpgradeWaitingForMachine')
                : identified && machine && !managedPowerWord && (published || runtimePresence?.showStatus) ? (
                <MachineSentence serverId={target.serverId} machineId={machine.id} attention={published?.attention ?? null}
                    online={online && !runtimePresence?.showStatus} offlineLine={runtimePresence?.label}
                    lastSeenAt={lastSeenAt} waitsForPassword={passwordOperationId !== null}
                    fallback={fallbackDescription} />
            ) : foreignLockedReason ? undefined : fallbackDescription}
            // A managed Machine brings its own artwork; every other Machine takes the header owner's glyph, at the owner's size.
            leading={props.managedIdentity?.mark
                ? <PageHeaderMarkSlot testID="machine-detail-managed-mark">{props.managedIdentity.mark}</PageHeaderMarkSlot>
                : <PageHeaderMarkIcon testID={props.managedIdentity ? 'machine-detail-managed-mark' : undefined}
                    name={resolveMachineKindGlyph({ isThisComputer: machine?.id === thisComputerMachineId, platform: machine?.metadata?.platform })} />}
            meta={meta}
            reserveNarrowMetaLines={2}
            details={shellUnavailableReason && shellFailure ? (
                <SurfaceFreshnessLine testID="machine-detail-shell-unavailable" presentation="inline" glyph="terminal"
                    reason={shellUnavailableReason} action={{ label: t('approvals.technicalDetails'),
                        onPress: () => showActionFailureDetails({ code: shellFailure.errorCode,
                            context: readSafeFailureDetails(shellFailure.details) }) }} />
            ) : undefined}
            // One header order: the page's controls, its primary (the needs-you action, or Start session), then "⋯".
            primaryAction={pairingRequired
                ? { testID: 'machine-detail-pair-again', title: t('machineDetailPage.pairAgain.action'), onPress: openMachinePairingHelp }
                : identified && headerPrimary === 'needsYou' ? needsYouControl
                : identified && headerPrimary === 'startSession' ? startSessionPrimary : undefined}
            actions={identified && hasHeaderActions ? (
                <View style={styles.actions}>
                    {showPresetsChip && attachedPresets ? <MachineAttachedPresetsChip serverId={target.serverId} attached={attachedPresets}
                        onPress={() => router.setParams(machinePageTabRouteParams({ id: 'setup' }))} /> : null}
                    {/* When offline is the reason it can't start (the spawn readiness owner's verdict), Start session leaves
                        the header: the sentence says its sessions wait until it is back (lab b6). A removed, replaced or
                        sessions-off machine keeps the button and its reason; a created machine that wakes on start keeps it. */}
                    {showStartSession ? (
                        <RoundButton
                            testID={startSessionPrimary.testID}
                            // Beside the needs-you action, or where the tab's own form leads, it keeps the action's place but not its weight.
                            display="secondary"
                            title={startSessionPrimary.title}
                            disabled={startSessionPrimary.disabled}
                            disabledReason={startSessionPrimary.disabledReason}
                            onPress={startSessionPrimary.onPress}
                        />
                    ) : null}
                    {editRolesHref ? (
                        <RoundButton
                            testID="machine-detail-edit-roles"
                            display="secondary"
                            title={t('machineDetailPage.roles.editAction')}
                            onPress={handleEditRoles}
                        />
                    ) : null}
                    {showOpenTerminal ? (
                        <RoundButton
                            testID="machine-detail-open-terminal"
                            display="secondary"
                            title={t('machineDetailPage.openTerminalAction')}
                            leading={<Icon name="terminal" size={16} color={theme.colors.text.primary} />}
                            onPress={handleOpenTerminal}
                        />
                    ) : null}
                    {/* Where the tab's own review leads, the needs-you action steps back too, last before "⋯". */}
                    {needsYouBeside ? (
                        <RoundButton testID={needsYouControl.testID} display="secondary" title={needsYouControl.title}
                            onPress={needsYouControl.onPress} />
                    ) : null}
                    {holdsEncryptionUpgrade ? (
                        <>
                            <MachineHeaderRemoveButton machine={machine} serverId={target.serverId} />
                            <RoundButton testID="machine-detail-pair-again" display="secondary"
                                title={t('machineDetailPage.pairAgain.action')} onPress={openMachinePairingHelp} />
                        </>
                    ) : null}
                </View>
            ) : undefined}
            menu={identified ? <PageHeaderMenu testID="machine-detail-menu" actions={menuActions} /> : undefined}
        />
    );
});

/** Remove machine from its one owner, beside the reason to use it. */
function MachineHeaderRemoveButton(props: Readonly<{ machine: Machine; serverId: string }>) {
    const removal = useMachineRemoval(props);
    return removal.offered ? (
        <RoundButton testID="machine-detail-remove" display="secondary" title={t('machine.actions.removeMachine')}
            accessibilityHint={removal.consequence} disabled={removal.disabled} loading={removal.loading} onPress={removal.remove} />
    ) : null;
}

/**
 * The header's entrance from a popover row (MPG-32, §4.12): its mark and its title are the two members of one
 * group, measured from the layout effect (web: `getBoundingClientRect`, before paint) and followed while they
 * travel, held unseen until the move is armed; everything else in the header is supporting content. Without an
 * origin nothing is wrapped.
 */
function useMachineHeaderEnter(origin: ReturnType<typeof takeMachineHeaderOrigin>, reducedMotion: boolean) {
    const enter = useEnterFromRect(origin, { reducedMotion });
    const markStyle = useEnterFromRectMember(enter.group, 0);
    const titleStyle = useEnterFromRectMember(enter.group, 1);
    // Each member is measured at an untransformed anchor around it, so a read during the move is its layout rect.
    const markRef = React.useRef<View>(null);
    const titleRef = React.useRef<View>(null);
    const { onTargets, retarget, contentStyle } = enter;
    React.useLayoutEffect(() => {
        if (!origin) return;
        return trackEnterFromRectTargets(() => Promise.all([measureInWindow(markRef.current), measureInWindow(titleRef.current)]), { onTargets, retarget });
    }, [onTargets, origin, retarget]);
    return React.useMemo(() => origin ? (part: 'mark' | 'title' | 'supporting', node: React.ReactNode) => (
        part === 'supporting'
            ? <Animated.View style={contentStyle}>{node}</Animated.View>
            : (
                <View ref={part === 'mark' ? markRef : titleRef} collapsable={false} style={{ alignSelf: 'flex-start', maxWidth: '100%' }}>
                    <Animated.View testID={`machine-detail-header-enter-${part}`} style={part === 'mark' ? markStyle : titleStyle}>
                        {node}
                    </Animated.View>
                </View>
            )
    ) : undefined, [contentStyle, markStyle, origin, titleStyle]);
}

/**
 * The sentence under a machine's name (R2): its lead word toned only when the machine needs a look
 * ("Short on memory. Swapping for 6 min. 2 sessions working."), "Calm. 3 sessions working." otherwise.
 */
const MachineSentence = React.memo(function MachineSentence(props: Readonly<{
    serverId: string;
    machineId: string;
    attention: NonNullable<ReturnType<typeof readMachinePublishedResources>>['attention'] | null;
    online: boolean | null;
    lastSeenAt: number | null;
    offlineLine?: string;
    /** A change here waits for the administrator password. */
    waitsForPassword: boolean;
    fallback: string;
}>) {
    const { theme } = useUnistyles();
    const presented = useLayoutPresentationActive();
    const hostViewed = useHostActivelyViewed();
    const online = props.online === true;
    const { attention, lastSeenAt, offlineLine } = props;
    const working = useMachineWorkingCount({ serverId: props.serverId, machineId: props.machineId },
        presented && online && attention !== null);
    const readNextRefreshAtMs = React.useCallback((nowMs: number) => (
        online ? describeMachineSentence({ attention, working: 0, nowMs })?.nextRefreshAtMs ?? null : null
    ), [attention, online]);
    const nowMs = useSessionListRuntimeDeadlineNowMs(readNextRefreshAtMs, presented && hostViewed && online);
    const sentence = describeMachineSentence({ attention, working, nowMs, online, waitsForPassword: props.waitsForPassword,
        offlineLine, offlineSinceAt: online ? null : lastSeenAt });
    if (!sentence) return <Text style={[styles.sentence, { color: theme.colors.text.secondary }]}>{props.fallback}</Text>;
    const leadColor = sentence.tone === 'calm' ? theme.colors.text.primary
        : resolveMachineAttentionWordColor(theme.colors);
    return (
        <Text testID="machine-detail-sentence" style={[styles.sentence, { color: theme.colors.text.primary }]}>
            <Text style={[styles.sentenceLead, { color: leadColor }]}>{sentence.lead}</Text>
            {' '}
            {sentence.rest}
        </Text>
    );
});

function isReplacementCandidate(candidate: Machine, machineId: string): boolean {
    return candidate.id !== machineId && candidate.isShared !== true && !candidate.revokedAt && !candidate.replacedByMachineId;
}

/**
 * The machines that can replace this one, with their names and presence, built only while the picker is
 * open: the closed header `⋯` needs just whether one exists, so other machines' publications and presence
 * clocks never redraw the page header.
 */
type ReplacementRow = MachineReplacementPickerCandidate & Readonly<{ machine: Machine; serverId: string }>;
const readReplacementMachine = (row: ReplacementRow) => row.machine;
const readReplacementServer = (row: ReplacementRow) => row.serverId;
const readReplacementId = (row: ReplacementRow) => row.id;

function MachineReplacementPicker(props: CustomModalInjectedProps & Readonly<{
    serverId: string;
    machineId: string;
    accountScope: MachineReachabilityScope | null;
    onSelectCandidate: (machineId: string) => void;
}>) {
    const { serverId, machineId, accountScope } = props;
    const machines = useMachineListForServer(serverId) ?? EMPTY_MACHINES;
    const eligible = React.useMemo(() => machines.filter((candidate) => isReplacementCandidate(candidate, machineId)), [machineId, machines]);
    const language = usePreferredLanguage();
    const rows = React.useMemo<readonly ReplacementRow[]>(() => {
        // Candidates are shown together, so same-named machines are told apart by the naming owner.
        const names = resolveMachineDisplayNames(eligible);
        return eligible.map((candidate) => {
            const label = names.get(candidate.id) ?? getMachineDisplayName(candidate, []);
            return { id: candidate.id, label, subtitle: replacementCandidateSubtitle(candidate, label),
                online: null, machine: candidate, serverId };
        });
    }, [eligible, language, serverId]);
    const readPresence = React.useCallback((row: ReplacementRow, nowMs: number, resolveScopeId: ProfileScopeResolver): ReplacementRow => {
        const reachability = resolveMachineReachability(accountScope, row.machine, nowMs, resolveScopeId);
        const online = reachability === 'unknown' ? null : reachability === 'reachable';
        return online === row.online ? row : { ...row, online };
    }, [accountScope]);
    const candidates = useMachinePresenceRows(rows, readReplacementMachine, readReplacementServer, readReplacementId, readPresence);
    return <MachineReplacementPickerModal onClose={props.onClose} candidates={candidates} onSelectCandidate={props.onSelectCandidate} />;
}

const EMPTY_MACHINES: readonly Machine[] = [];

/** The administration choices shown in the header and Settings. The Home authorizes their execution. */
export function useMachineAdministrationActions(
    target: Pick<MachinePageTarget, 'serverId' | 'machineId' | 'machine'>,
    accountScope: MachineReachabilityScope | null,
    onRename?: () => void,
    renaming = false,
): Readonly<{ canManage: boolean; rename: PageHeaderMenuAction | null; replacement: readonly PageHeaderMenuAction[] }> {
    const language = usePreferredLanguage();
    const machine = target.machine;
    const machineId = target.machineId;
    const execution = useMountedActionExecution(target.serverId);
    const [replacingMachineId, setReplacingMachineId] = React.useState<string | null>(null);
    const [isClearingReplacement, setIsClearingReplacement] = React.useState(false);
    const canManage = canManageMachine(machine);
    const replacedById = machine?.replacedByMachineId;
    const hasCandidates = useMachineListForServerSelection(canManage && !replacedById ? target.serverId : null, React.useCallback(
        (machines: readonly Machine[]) => Boolean(machineId) && machines.some((candidate) => isReplacementCandidate(candidate, machineId)),
        [machineId]));

    const replace = React.useCallback((replacementMachineId: string) => {
        if (!machineId || replacingMachineId) return;
        fireAndForget((async () => {
            setReplacingMachineId(replacementMachineId);
            try {
                const outcome = await execution.execute('machines.replacement.set', {
                    serverId: target.serverId,
                    machineId,
                    replacementMachineId,
                    confirmActiveOldMachine: machine ? readMachineActivity(machine).active : false,
                });
                if (!outcome.ok && (outcome.errorCode === 'cancelled' || isActionApprovalDeclinedErrorCode(outcome.errorCode))) return;
                const result = outcome.ok ? MachineReplacementOutputSchema.parse(outcome.result) : null;
                if (!result?.ok) {
                    await Modal.alertAsync(t('common.error'), resolveActionExecutionFailureMessage(outcome, t('machine.replacementRepair.error')) ?? t('machine.replacementRepair.error'));
                    return;
                }
                await sync.refreshMachines({ serverId: target.serverId, machineId });
            } finally {
                setReplacingMachineId(null);
            }
        })(), { tag: 'MachinePage.replaceMachine' });
    }, [execution, machine, machineId, replacingMachineId, target.serverId]);

    const openPicker = React.useCallback(() => {
        if (!machineId || replacingMachineId || !hasCandidates) return;
        Modal.show({
            component: MachineReplacementPicker,
            props: { serverId: target.serverId, machineId, accountScope, onSelectCandidate: replace },
            chrome: {
                kind: 'card',
                title: t('machine.replacementRepair.pickerTitle'),
                testID: 'machine-replacement-picker-modal',
                scrollHost: 'bounded',
                bodyScroll: 'auto',
                dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.86, size: 'md' },
            },
            closeOnBackdrop: true,
        });
    }, [accountScope, hasCandidates, machineId, replace, replacingMachineId, target.serverId]);

    const clear = React.useCallback(() => {
        if (!machineId || isClearingReplacement) return;
        fireAndForget((async () => {
            setIsClearingReplacement(true);
            try {
                const outcome = await execution.execute('machines.replacement.clear', {
                    serverId: target.serverId, machineId,
                });
                if (!outcome.ok && (outcome.errorCode === 'cancelled' || isActionApprovalDeclinedErrorCode(outcome.errorCode))) return;
                const result = outcome.ok ? MachineReplacementOutputSchema.parse(outcome.result) : null;
                if (!result?.ok) {
                    const fallback = t('machine.replacementRepair.error');
                    const message = result?.error === 'machine_storage_mode_mismatch'
                        ? t('machine.replacementRepair.undoReconnectRequired')
                        : resolveActionExecutionFailureMessage(outcome, fallback) ?? fallback;
                    await Modal.alertAsync(t('common.error'), message);
                    return;
                }
                await sync.refreshMachines({ serverId: target.serverId, machineId });
            } finally {
                setIsClearingReplacement(false);
            }
        })(), { tag: 'MachinePage.clearMachineReplacement' });
    }, [execution, isClearingReplacement, machineId, target.serverId]);

    const rename = React.useMemo((): PageHeaderMenuAction | null => canManage && onRename ? {
        id: 'rename', testID: 'machine-detail-menu-rename', title: t('machine.renameTitle'), loading: renaming, onSelect: onRename,
    } : null, [canManage, language, onRename, renaming]);
    const replacement = React.useMemo((): PageHeaderMenuAction[] => {
        if (!canManage) return [];
        if (replacedById) {
            return [{ id: 'undo-replacement', testID: 'machine-replacement-repair-undo', title: t('machine.replacementRepair.undo'),
                loading: isClearingReplacement, onSelect: clear }];
        }
        if (hasCandidates) {
            return [{ id: 'replace', testID: 'machine-replacement-repair-open', title: t('machine.replacementRepair.replaceWithMachine'),
                loading: replacingMachineId !== null, onSelect: openPicker }];
        }
        return [];
    }, [canManage, language, hasCandidates, clear, isClearingReplacement, openPicker, replacedById, replacingMachineId]);

    return { canManage, rename, replacement };
}
