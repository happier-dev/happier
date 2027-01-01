import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { MachineSetupApplyInputV1Schema, MachineSetupRemoveInputV1Schema, MachineSetupResolvedSourceEntryV1Schema,
    type MachineSetupApplyTargetV1, type MachineSetupPlanResultV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1, MACHINE_SETUP_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { MachineSetupChangeGroupRow } from '@/components/settings/machines/managed/MachineSetupChangeGroupRow';
import { groupMachineSetupChanges } from '@/components/settings/machines/managed/machineSetupReviewChanges';
import { openMachineSetupPlanScriptReview, reviewMachineSetupPlanScripts, type MachineSetupPlanScriptReviewFacts,
    type MachineSetupTargetSourcePresentations } from '@/components/settings/machines/managed/machineSetupReview';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { presentUnresolvedMachineSetupSources } from '@/sync/ops/machines/managedMachinePresetCustody';
import { MachineSetupReviewedStepV1Schema } from '@happier-dev/protocol/machines/setup/machineSetupOperationV1';
import { TEAM_SETUP_RUN_ACTION_ID_V1, TeamSetupBatchInputV1Schema } from '@happier-dev/protocol/teams';
import { presentActionApproval, readActionApprovalSubject, readApprovalPreviewSummary, readGatewayApprovalMachine, type ApprovalSummaryInput } from './actionApprovalPresentation';
import { readSettledSessionTeamApproval, type SettledSessionTeamApproval } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { useApprovalPrincipalName } from './approvalPrincipalReading';
import { isMachineAccessApproval } from './machineAccessApproval';
import { useMachineAccessApprovalNames } from './useMachineAccessApprovalNames';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { useApprovalHomeLayoutItemReading, useApprovalReferenceReading, useApprovalTeamCredentialResource } from './approvalReferenceReading';
import { TEAM_CREDENTIAL_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/teams/credentials/actionIdsV1';
import { TeamCredentialResourceDeleteInputV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { mayProviderHoldTeamCredential } from '@/sync/store/teams/teamsSnapshots';
import { HOME_HUB_LAYOUT_UPDATE_ACTION_ID, readHomeLayoutApprovalEffect } from '@happier-dev/protocol/actions/specs/homeHub';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/adminAccessActionIdsV1';
import { MachineAdminAccessSetInputV1Schema } from '@happier-dev/protocol/actions/specs/machine/adminAccess';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readTeamCredentialApprovalSources } from '@happier-dev/protocol/actions/specs/teamCredentialApproval';
import { SessionCreationDirectoryApprovalV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { useMachinesDoor } from '@/components/machines/page/machinesDoor';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { ReservedShape } from '@/components/ui/lists/ReservedShape';
import { useWorkflowRunSignInPurposes } from '@/components/workflows/run/useWorkflowRunSignInPurposes';
import { readStartCodeStepsWithTools } from '@/sync/domains/workflows/workflowCodeStepTools';
import { isRequesterAppWorkflowStartV1 } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { useMachineListForServer, useServerScopedMachineLabel } from '@/sync/store/hooks';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { credentialShareApprovalLabel } from '@/sync/domains/teams/teamCredentialSharerPresentation';
import { t } from '@/text';
import { builtInApprovalProfileTitle } from '@/components/approvals/builtInApprovalProfileTitle';
import { DISCUSSION_SECOND_OPINION_START_ACTION_ID_V1 } from '@happier-dev/protocol/discussions/idsV1';
import { SecondOpinionApprovalReviewers } from './SecondOpinionApprovalReviewers';

export const ApprovalPreviewCard = React.memo(function ApprovalPreviewCard(props: Readonly<{ preview: unknown; request?: ApprovalSummaryInput; serverId?: string | null }>) {
    return <>
        <MachineAdminAccessPreview request={props.request} serverId={props.serverId ?? null} />
        <ApprovalPreviewSummary {...props} />
        {props.request?.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && <SpawnTeamCredentialSources preview={props.preview} />}
        <MachineSetupRecipePreview request={props.request} preview={props.preview} serverId={props.serverId ?? null} />
    </>;
});

/** Hosts may place this sentence in their existing Request section while family facts stay in the shared body. */
export const ApprovalPreviewSummary = React.memo(function ApprovalPreviewSummary(props: Readonly<{ preview: unknown; request?: ApprovalSummaryInput; serverId?: string | null }>) {
    const language = usePreferredLanguage();
    const deletedCredential = TeamCredentialResourceDeleteInputV1Schema.safeParse(
        props.request?.actionId === TEAM_CREDENTIAL_DELETE_ACTION_ID_V1 ? props.request.actionArgs : null).data?.resourceId ?? null;
    const heldByProvider = mayProviderHoldTeamCredential(useApprovalTeamCredentialResource(deletedCredential, props.serverId ?? null).resource);
    const request = React.useMemo(() => props.request && heldByProvider ? { ...props.request, heldByProvider } : props.request,
        [props.request, heldByProvider]);
    const settled = React.useMemo(() => request ? readSettledSessionTeamApproval(request) : null, [request]);
    const layoutEffect = React.useMemo(() => request?.actionId === HOME_HUB_LAYOUT_UPDATE_ACTION_ID
        ? readHomeLayoutApprovalEffect(request.actionArgs) : null, [request]);
    const destination = React.useMemo(() => request ? readGatewayApprovalMachine(request) : undefined, [request]);
    const summary = React.useMemo(() => settled || destination || layoutEffect?.kind === 'groupCreate' ? null : readApprovalPreviewSummary(props.preview, request),
        [props.preview, request, language, settled, destination, layoutEffect]);
    if (request && settled) {
        return <SettledSessionTeamPreview request={request} approval={settled} serverId={props.serverId ?? null} />;
    }
    if (request && layoutEffect?.kind === 'groupCreate') {
        return <HomeLayoutGroupPreview {...props} request={request} widgetIds={layoutEffect.widgetIds} />;
    }
    if (request?.actionId === 'scm.diffSummary.result.clear') return <NamedApprovalPreview {...props} request={request} />;
    if (request && isMachineAccessApproval(request.actionId)) return <MachineAccessPreview {...props} request={request} />;
    const profileName = request?.status === 'open' && request.approval?.profile?.status === 'available'
        ? builtInApprovalProfileTitle(request.approval.profile.requestedId)
        : null;
    const profileLine = profileName ? `${t('workflows.triggers.guided.profile.title')} · ${profileName}` : null;
    if (request && destination) return <NamedApprovalPreview {...props} request={request} destination={destination} profileLine={profileLine} />;
    if (request?.executionOriginV1 && isRequesterAppWorkflowStartV1({ ...request, preview: props.preview })
        && readRecord(readRecord(props.preview).requesterCredentialDisclosure).effectiveAccessClass === 'restricted') {
        return <RequesterWorkflowStartPreview {...props} request={request} profileLine={profileLine} />;
    }
    return <ApprovalPreviewText summary={summary && profileLine ? `${summary}\n${profileLine}` : summary ?? profileLine} />;
});

/** These family consequences remain visible even when the host already renders the review's sentence. */
export const ApprovalPreviewFacts = React.memo(function ApprovalPreviewFacts(props: Readonly<{
    request?: ApprovalSummaryInput;
    preview: unknown;
    serverId?: string | null;
}>) {
    return <>
        {props.request?.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && <SpawnNewDirectoryNotice preview={props.preview} />}
        {props.request?.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
            && readRecord(props.preview).teamCredentialDefaults === 'unavailable_without_requester_team'
            && props.serverId ? <SpawnTeamCredentialDefaultsNotice serverId={props.serverId} /> : null}
        {props.request?.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && <SpawnTeamCredentialSources preview={props.preview} />}
        <MachineAdminAccessPreview request={props.request} serverId={props.serverId ?? null} />
        <MachineSetupRecipePreview request={props.request} preview={props.preview} serverId={props.serverId ?? null} />
        {props.request?.actionId === DISCUSSION_SECOND_OPINION_START_ACTION_ID_V1
            && props.serverId
            ? <SecondOpinionApprovalReviewers actionArgs={props.request.actionArgs} serverId={props.serverId} /> : null}
    </>;
});

/** Why a start asks at all: the Machine found no such folder, and agreeing makes it. */
function SpawnNewDirectoryNotice(props: Readonly<{ preview: unknown }>) {
    usePreferredLanguage();
    const approval = SessionCreationDirectoryApprovalV1Schema.safeParse(readRecord(props.preview).sessionCreationDirectoryApproval);
    return approval.success ? <AttentionBanner testID="approvals.preview.new-directory" tone="warning"
        title={t('newSession.createDirectoryConfirm', { directory: approval.data.directory })} /> : null;
}

function SpawnTeamCredentialSources(props: Readonly<{ preview: unknown }>) {
    usePreferredLanguage();
    return readTeamCredentialApprovalSources(props.preview).map(source => (
        <AttentionBanner key={source.resourceId} testID={`approvals.preview.team-credential-source:${source.resourceId}`} tone="neutral"
            title={credentialShareApprovalLabel(source)} />
    ));
}

/** Only a person in a Team has Team defaults to miss. */
function SpawnTeamCredentialDefaultsNotice(props: Readonly<{ serverId: string }>) {
    usePreferredLanguage();
    const serverIds = React.useMemo(() => [props.serverId], [props.serverId]);
    const { rows } = useTeamsDirectory({ serverIds });
    if (rows.length === 0) return null;
    return <AttentionBanner testID="approvals.preview.team-credential-defaults" tone="neutral"
        title={t('actionConfirmations.spawnWithoutTeamCredentialDefaults')} />;
}

/** Apply runs its effect Plans and its sources' scripts; Remove carries sources only as review context. */
function readMachineSetupRecipeTargets(request?: ApprovalSummaryInput) {
    if (request?.actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1) {
        const parsed = MachineSetupApplyInputV1Schema.safeParse(request.actionArgs);
        return parsed.success ? parsed.data.targets : [];
    }
    // A Team setup batch runs the same Machine Apply as its first child.
    if (request?.actionId === TEAM_SETUP_RUN_ACTION_ID_V1) {
        const parsed = TeamSetupBatchInputV1Schema.safeParse(request.actionArgs);
        return parsed.success ? parsed.data.machine?.targets ?? [] : [];
    }
    if (request?.actionId === MACHINE_SETUP_REMOVE_ACTION_ID_V1) {
        const parsed = MachineSetupRemoveInputV1Schema.safeParse(request.actionArgs);
        return parsed.success ? [parsed.data] : [];
    }
    return [];
}

type MachineSetupApprovalTarget = ReturnType<typeof readMachineSetupRecipeTargets>[number];
type MachineSetupApprovalEntry = Readonly<{ target: MachineSetupApplyTargetV1; review?: MachineSetupPlanScriptReviewFacts;
    resolvedSources?: NonNullable<MachineSetupPlanResultV1['resolvedSources']> }>;

/** The admitting host's prepared review for each Apply target, as delivered at `request.preview.deploymentReview`. */
function readMachineSetupApprovalEntries(targets: readonly MachineSetupApprovalTarget[], preview: unknown): MachineSetupApprovalEntry[] {
    const scripts = readRecord(readRecord(preview).deploymentReview).scripts;
    const reviewsByKey = new Map<string, Record<string, unknown>>();
    if (Array.isArray(scripts)) {
        for (const raw of scripts) {
            const candidate = readRecord(raw);
            if (typeof candidate.targetIndex === 'number'
                && typeof candidate.homeId === 'string'
                && typeof candidate.machineId === 'string') {
                const key = `${candidate.targetIndex}\u0000${candidate.homeId}\u0000${candidate.machineId}`;
                if (!reviewsByKey.has(key)) reviewsByKey.set(key, candidate);
            }
        }
    }
    return targets.flatMap((target, targetIndex) => {
        if (!('recipePlans' in target)) return [];
        const entry = reviewsByKey.get(`${targetIndex}\u0000${target.homeId}\u0000${target.machineId}`);
        const review = readMachineSetupPlanScriptReviewFacts(entry?.review);
        const resolved = Array.isArray(entry?.resolvedSources) ? entry.resolvedSources.map(source =>
            source === null ? { success: true as const, data: null } : MachineSetupResolvedSourceEntryV1Schema.safeParse(source)) : null;
        const resolvedSources = resolved?.every(source => source.success) ? resolved.map(source => source.data!) : undefined;
        return [{ target, ...(review ? { review } : {}), ...(resolvedSources ? { resolvedSources } : {}) }];
    });
}

/** One target's reviewed scripts from the shared Setup Review owner; a Plan it cannot place reads as not known. */
function presentMachineSetupApprovalScripts(entry: MachineSetupApprovalEntry,
    reviewed: ReturnType<typeof reviewMachineSetupPlanScripts>): MachineSetupTargetSourcePresentations {
    const { homeId, machineId, sources } = entry.target;
    return { homeId, machineId, ...(reviewed.ok
        ? { sources: reviewed.presentations, ...(reviewed.scripts ? { scripts: reviewed.scripts } : {}) }
        : { sources: presentUnresolvedMachineSetupSources(sources), scripts: [{ label: t('machinePresets.setup.review.unknown') }] }) };
}

/**
 * The approval reviews scripts exactly as Setup Review does: it opens this viewer's copies from the host review's
 * recipient projections, so a readable copy shows its body and only an unopened copy shows its step number. Until
 * the copies open, the same review reads them as unopened.
 */
function useMachineSetupApprovalScripts(entries: readonly MachineSetupApprovalEntry[], serverId: string | null) {
    const initial = React.useMemo(() => entries.map(entry => presentMachineSetupApprovalScripts(entry,
        reviewMachineSetupPlanScripts(entry.review, presentUnresolvedMachineSetupSources(entry.target.sources), false))), [entries]);
    const opens = entries.some(entry => entry.resolvedSources !== undefined);
    const { binding } = useServerCredentialAccountScopeBinding(opens ? serverId : null);
    const [opened, setOpened] = React.useState<Readonly<{ binding: typeof binding; entries: typeof entries;
        value: MachineSetupTargetSourcePresentations[] }> | null>(null);
    React.useEffect(() => {
        if (!binding || !opens) return;
        const abort = new AbortController();
        const retirement = binding.onRetire(() => abort.abort());
        void Promise.all(entries.map(async entry => presentMachineSetupApprovalScripts(entry, await openMachineSetupPlanScriptReview({
            serverId: binding.scope.serverId, accountId: binding.scope.accountId, signal: abort.signal, requireAddresses: false,
            plan: { sources: entry.target.sources, ...(entry.resolvedSources ? { resolvedSources: entry.resolvedSources } : {}),
                ...(entry.review ? { review: entry.review } : {}) },
        })))).then(value => {
            if (!abort.signal.aborted && binding.isCurrent()) setOpened({ binding, entries, value });
        // An unopened copy keeps its step number; a failed open never reads as no change.
        }, () => undefined);
        return () => { abort.abort(); retirement.dispose(); };
    }, [binding, entries, opens]);
    return opened?.binding === binding && opened.entries === entries ? opened.value : initial;
}

function readMachineSetupPlanScriptReviewFacts(value: unknown): MachineSetupPlanScriptReviewFacts | undefined {
    const record = readRecord(value);
    const effects = readRecord(record.presetUpdateEffects);
    const addresses = Array.isArray(effects.scripts) ? effects.scripts.map(readRecord) : null;
    if (typeof effects.toolchain !== 'boolean' || !addresses || addresses.some(address =>
        !Number.isInteger(address.sourceIndex) || !Number.isInteger(address.scriptIndex))) return undefined;
    const steps = Array.isArray(record.steps) ? record.steps.map(step => MachineSetupReviewedStepV1Schema.safeParse(step)) : [];
    return { presetUpdateEffects: { toolchain: effects.toolchain,
        scripts: addresses.map(address => ({ sourceIndex: address.sourceIndex as number, scriptIndex: address.scriptIndex as number })) },
        steps: steps.flatMap(step => step.success ? [step.data] : []) };
}

/** The same change groups the Setup tab's review shows (P-M6), so an agent's setup reads the same everywhere. */
function MachineSetupRecipePreview(props: Readonly<{ request?: ApprovalSummaryInput; preview: unknown; serverId: string | null }>) {
    const targets = React.useMemo(() => readMachineSetupRecipeTargets(props.request), [props.request]);
    const entries = React.useMemo(() => readMachineSetupApprovalEntries(targets, props.preview), [targets, props.preview]);
    const scripts = useMachineSetupApprovalScripts(entries, props.serverId);
    const machines = useMachineListForServer(props.serverId ?? '', targets.length > 0 && props.serverId !== null, true, 'name');
    const machinesById = React.useMemo(() => new Map((machines ?? []).map(machine => [machine.id, machine])), [machines]);
    const nameOf = React.useCallback((machineId: string) =>
        getMachineDisplayName(machinesById.get(machineId), machines ?? []) ?? t('common.unknown'), [machines, machinesById]);
    const groups = groupMachineSetupChanges(targets, scripts);
    return groups.length > 0 ? <>{groups.map(group => (
        <MachineSetupChangeGroupRow key={group.kind} group={group} testID={`approvals.preview.${group.kind}`}
            nameOf={nameOf} targetCount={targets.length} />
    ))}</> : null;
}

/**
 * An agent asking to preauthorize administrator access is a permission change, said first (lab `inbox/P`), with the
 * safer path beside Allow and Deny: separate users, turned on from the Machine's Security page.
 */
function MachineAdminAccessPreview(props: Readonly<{ request?: ApprovalSummaryInput; serverId: string | null }>) {
    const parsed = props.request?.actionId === MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1
        ? MachineAdminAccessSetInputV1Schema.safeParse(props.request.actionArgs) : null;
    const input = parsed?.success && parsed.data.adminAccess.mode === 'preauthorized' ? parsed.data : null;
    const router = useRouter();
    const door = useMachinesDoor();
    const name = useServerScopedMachineLabel(input ? props.serverId : null, input?.machineId ?? null);
    if (!input) return null;
    return (
        <AttentionBanner testID="approvals.preview.permission" tone="warning"
            title={t('machinePresets.setup.tab.permissionChange')}
            description={t('machinePresets.setup.tab.permissionChangeHelp', { machine: name ?? t('common.unknown') })}
            action={{ label: t('machinePresets.setup.tab.separateUsersInstead'), onPress: () => router.push(machinePageHref({
                door, target: { machineId: input.machineId, ...((props.serverId ?? input.serverId) ? { serverId: (props.serverId ?? input.serverId)! } : {}) }, tab: { id: 'security' },
            }) as never) }} />
    );
}

/**
 * A Workflow an Agent asked for on somebody else's Restricted computer: what goes along, in the one sentence the start form
 * uses. The names arrive after the card, so their lines are held from the start and stay held: Approve never moves up or down
 * for them, and a read that fails leaves the sentence without names.
 */
function RequesterWorkflowStartPreview(props: Readonly<{ preview: unknown; request: ApprovalSummaryInput; serverId?: string | null; profileLine: string | null }>) {
    usePreferredLanguage();
    const { request, preview, profileLine } = props;
    // The names are of a start still to come. Answering keeps the ones the person read.
    const [asked] = React.useState(request.status === 'open');
    const start = React.useMemo(() => {
        const target = request.executionOriginV1?.target;
        const input = asked && target?.kind === 'machine' ? WorkflowRunStartRequestV1Schema.safeParse(request.actionArgs).data : undefined;
        return input && target?.kind === 'machine' ? { request: input, machineId: target.machineId, directory: target.project?.directory } : null;
    }, [asked, request]);
    const names = useWorkflowRunSignInPurposes(props.serverId, start);
    const codeStepsWithTools = React.useMemo(() => start ? readStartCodeStepsWithTools(start.request.source) : undefined, [start]);
    const heldHeight = React.useRef(0);
    const say = (signInPurposes?: readonly string[]) => <ApprovalPreviewText summary={[
        readApprovalPreviewSummary(preview, { ...request, signInPurposes, codeStepsWithTools }), profileLine].filter(Boolean).join('\n') || null} />;
    if (!start) return say();
    return names ? <View style={{ minHeight: heldHeight.current }}>{say(names)}</View>
        : <View onLayout={event => { heldHeight.current = event.nativeEvent.layout.height; }}>
            <ReservedShape shape={say([t('capabilities.notice.openSkills'), t('capabilities.notice.openMcp'), t('capabilities.notice.prompts')])}>{say()}</ReservedShape>
        </View>;
}

function NamedApprovalPreview(props: Readonly<{ preview: unknown; request: ApprovalSummaryInput; serverId?: string | null;
    destination?: ReturnType<typeof readGatewayApprovalMachine>; profileLine?: string | null }>) {
    const reference = readActionApprovalSubject(props.request);
    const reading = useApprovalReferenceReading(reference, '', props.serverId ?? null);
    const subject = reading.named && !reading.resolving ? reading.text : null;
    const machine = useApprovalReferenceReading(props.destination, '', props.serverId ?? null);
    const summary = readApprovalPreviewSummary(props.preview, props.request, subject, undefined,
        props.destination ? machine.text : null);
    return <ApprovalPreviewText summary={summary && props.profileLine ? `${summary}\n${props.profileLine}` : summary ?? props.profileLine ?? null} />;
}

function MachineAccessPreview(props: Readonly<{ preview: unknown; request: ApprovalSummaryInput; serverId?: string | null }>) {
    const machineAccessNames = useMachineAccessApprovalNames(props.request, props.serverId ?? null);
    return <ApprovalPreviewText summary={readApprovalPreviewSummary(props.preview, { ...props.request, machineAccessNames })} />;
}

function SettledSessionTeamPreview(props: Readonly<{ request: ApprovalSummaryInput; approval: SettledSessionTeamApproval; serverId: string | null }>) {
    const { approval, serverId } = props;
    const reference = approval.kind === 'teamSet' && approval.teamGrantName === null ? approval.team : undefined;
    const { name } = useApprovalPrincipalName(reference, serverId);
    return <ApprovalPreviewText summary={presentActionApproval({ ...props.request, sessionTeamName: name }).summary} />;
}

function HomeLayoutGroupPreview(props: Readonly<{
    preview: unknown; request: ApprovalSummaryInput; serverId?: string | null; widgetIds: readonly string[];
}>) {
    const viewer = useAccountSettingsScope();
    const layout = useApprovalHomeLayoutItemReading(props.serverId ?? null, viewer?.serverId);
    const widgets = props.widgetIds.map(id => layout.readName(id) ?? t('common.unavailable'));
    // The page reads the whole sentence; the tray card draws it in its own bounded line (its render scope).
    return <ApprovalPreviewText summary={readApprovalPreviewSummary(props.preview, props.request, undefined, widgets)} />;
}

/** A host that sets the request's summary sentence in its own line (the composer tray's card) draws it there. */
export type ApprovalPreviewSummaryRender = (summary: string) => React.ReactNode;
const ApprovalPreviewSummaryRenderContext = React.createContext<ApprovalPreviewSummaryRender | null>(null);

/** Places the one summary sentence `ApprovalPreviewSummary` reads in the host's own line; the page's Request section is the default. */
export function ApprovalPreviewSummaryRenderScope(props: Readonly<{ render: ApprovalPreviewSummaryRender; children: React.ReactNode }>) {
    return <ApprovalPreviewSummaryRenderContext.Provider value={props.render}>{props.children}</ApprovalPreviewSummaryRenderContext.Provider>;
}

export function ApprovalPreviewText(props: Readonly<{ summary: string | null }>) {
    const render = React.useContext(ApprovalPreviewSummaryRenderContext);
    if (!props.summary) return null;
    if (render) return <>{render(props.summary)}</>;

    return (
        <View style={styles.card}>
            <Text style={styles.summary}>{props.summary}</Text>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    // Sheet content of the approval's "Request" section: the section owns the chrome.
    card: {
        gap: theme.space.s4,
    },
    // What was asked is the section's first fact, read in the ink of the facts below it, never as a muted aside.
    summary: {
        ...Typography.variant('reading'),
        color: theme.colors.text.primary,
    },
}));
