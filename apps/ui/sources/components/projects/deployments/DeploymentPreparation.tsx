import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { SessionServerStartSpawnDraftV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { DeploymentPrepareInputV1Schema, type DeploymentPrepareResultV1 } from '@happier-dev/protocol/deployments/deploymentPreparationV1';
import { readProjectSourceRepositoryIdentityV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import type { MachineWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { projectActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Button } from '@happier-dev/plugin-ui/components';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { SessionServerStartDraftComposerBody } from '@/components/sessions/new/SessionServerStartDraftComposerBody';
import { useSessionServerStartDraftRecipe } from '@/components/sessions/new/useSessionServerStartDraftRecipe';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { createUiProjectAccountRowsClient } from '@/sync/api/projects/projectAccountRowsClient';
import { selectSourceCheckoutWorkspaceRefs } from '@/sync/domains/workspaces/workspaceRefs';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { machineScmStatusSnapshot } from '@/sync/ops/scm/machineScm';
import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { HappyError } from '@/utils/errors/errors';
import { t } from '@/text';
import { buildProjectSourceOpenRoute } from '../activation/projectOpenRoute.mjs';
import { useNavigateToProjectOpen } from '../activation/projectOpenPresentation';
import { useProjectSource } from '../sources/useProjectSources';
import { useOpenNewApp } from '../starters/newAppPresentation';
import { createDeploymentActions } from './deploymentActions';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { DeploymentPreparationResult } from './DeploymentPreparationResult';
import { DeploymentPreparationRecognized, type RecognizedRepositoryRead } from './DeploymentPreparationRecognized';
import { deploymentActionRefusalRemedy } from './deploymentPresentation';
import { deploymentSheetStyles, showDeploymentSheet } from './deploymentSheet';
import { readDeploymentPreparationFacts } from './deploymentPreflightWarnings';

export type DeploymentPreparationContext = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    projectSourceId: string;
    environmentId?: string;
    /** The ordinary deployment review this page leads to once the prepared change is merged. */
    onReviewMerged?: () => void;
}>;
type PreparationMode = 'prepare' | 'import';

/** What the agent is asked to propose (Plan 60 §3.6 brief goal); the pull request itself is the agent's. */
const PREPARATION_PROPOSAL: readonly Readonly<{ id: string; icon: IconName; title: string | null; detail: 'addsDockerfile' | 'addsCompose' | 'addsHealthDetail' | 'addsVariablesDetail' }>[] = [
    { id: 'dockerfile', icon: 'package', title: 'Dockerfile', detail: 'addsDockerfile' },
    { id: 'compose', icon: 'package', title: 'compose.yaml', detail: 'addsCompose' },
    { id: 'health', icon: 'pulse', title: null, detail: 'addsHealthDetail' },
    { id: 'variables', icon: 'key', title: null, detail: 'addsVariablesDetail' },
];

function PreparationProposal() {
    const { theme } = useUnistyles();
    return <ItemGroup testID="project-deployments.prepare.adds" title={t('projects.deployments.preparation.adds')}>
        {PREPARATION_PROPOSAL.map(row => <Item key={row.id} testID={`project-deployments.prepare.adds.${row.id}`}
            title={row.title ?? t(row.id === 'health' ? 'projects.deployments.preparation.addsHealth' : 'projects.deployments.preparation.addsVariables')}
            subtitle={t(`projects.deployments.preparation.${row.detail}`)} showChevron={false}
            icon={<Icon name={row.icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />} />)}
    </ItemGroup>;
}

/** Lab f1prep: what the checkout's own files declare (projects.inspect), read once per chosen checkout. Never a guess. */
export function useRecognizedApplications(lifetime: ServerAccountScopeLifetime | null, workspace: MachineWorkspaceRefV1 | null, enabled: boolean) {
    const [read, setRead] = React.useState<(RecognizedRepositoryRead & Readonly<{ workspaceId: string }>) | null>(null);
    const [retry, setRetry] = React.useState(0);
    const workspaceId = enabled ? workspace?.id ?? null : null;
    // The read is about the checkout (its id, Machine and folder), not the ref object: a republished refs list hands a
    // new object for the same checkout, and keying on it restarted the read on every render (DESIGN-ACCEPT-OWNED-1202 Q8).
    const workspaceServerId = workspace?.serverId ?? null;
    const workspaceMachineId = workspace?.machineId ?? null;
    const workspaceRootPath = workspace?.rootPath ?? null;
    React.useEffect(() => {
        if (!lifetime || !workspaceId || !workspaceServerId || !workspaceMachineId || workspaceRootPath === null) return;
        const cancellation = new AbortController();
        setRead(previous => previous?.workspaceId === workspaceId && previous.status !== 'failed' ? previous : { status: 'loading', workspaceId });
        readDeploymentPreparationFacts(lifetime, { configure: { name: '' }, workspace: { serverId: workspaceServerId, workspaceId,
            machineId: workspaceMachineId, rootPath: workspaceRootPath } }, { signal: cancellation.signal })
            .then(result => {
                if (cancellation.signal.aborted) return;
                setRead(!result.ok ? { status: 'failed', code: result.errorCode, workspaceId }
                    : result.repository.status === 'notInspected' ? { status: 'failed', code: 'unavailable', workspaceId }
                    : { status: 'ready', workspaceId, facts: { applications: result.repository.applications,
                        partial: result.repository.coverage === 'partial', rootFiles: result.repository.rootFiles,
                        environmentExample: result.repository.environmentExample, healthPath: result.repository.healthPath,
                        staticOutputDirectory: result.repository.staticOutputDirectory } });
            })
            .catch((error: unknown) => { if (!cancellation.signal.aborted) setRead({ status: 'failed', code: failureCode(error), workspaceId }); });
        return () => cancellation.abort();
    }, [lifetime, workspaceId, workspaceServerId, workspaceMachineId, workspaceRootPath, retry]);
    return { read: read?.workspaceId === workspaceId ? read : null, retry: () => setRetry(value => value + 1) };
}

/** Prepare and Import share the registered Action; neither depends on an investigation record. */
export function DeploymentPreparationEntry(props: DeploymentPreparationContext & Readonly<{
    mode: PreparationMode;
    /**
     * Set where the entry stands among agent-action controls (an Environment's Ask an agent): it takes their face, at
     * this emphasis, so the row reads as one set of buttons (PAGE-ACCEPT-176 R3-D1). Absent, it is a section action.
     */
    emphasis?: 'primary' | 'secondary' | 'plain';
    /** A draft already offers Railpack in What runs. This button stays the agent PR path there. */
    inDraft?: boolean;
}>) {
    const [handoff, setHandoff] = React.useState<(DeploymentPreparationContext & Readonly<{
        mode: PreparationMode; session: SessionAddress; recognized: RecognizedRepositoryRead | null;
    }>) | null>(null);
    // A returned Session belongs to the captured Entry, including while its modal
    // settles after the person has opened another Source or Account.
    const currentHandoff = handoff && handoff.lifetime === props.lifetime
        && handoff.projectSourceId === props.projectSourceId && handoff.mode === props.mode
        && handoff.environmentId === props.environmentId && props.lifetime.isCurrent()
        ? handoff : null;
    const title = t(`projects.deployments.preparation.${props.mode}`);
    const { emphasis, inDraft, ...context } = props;
    const open = () => showDeploymentSheet({ component: DeploymentPreparationSheet,
        props: { ...context, allowRailpack: !inDraft && !context.environmentId,
            onSessionAvailable: (session, recognized) => setHandoff({ ...context, session, recognized }) },
        title, testID: `project-deployments.${props.mode}.dialog`, closeOnBackdrop: false });
    return <>
        {emphasis ? (
            <CorePluginUiPresentationScope>
                <Button testID={`project-deployments.${props.mode}.open`} title={title} variant={emphasis} size="small" onPress={open} />
            </CorePluginUiPresentationScope>
        ) : <SectionActionButton testID={`project-deployments.${props.mode}.open`} title={title} icon="sparkle" onPress={open} />}
        {currentHandoff ? <DeploymentPreparationResult session={currentHandoff.session} lifetime={props.lifetime}
            recognized={currentHandoff.recognized} onReviewMerged={props.onReviewMerged} /> : null}
    </>;
}

function failureCode(error: unknown): string {
    return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'unavailable';
}

type PreparationFooterProps = Pick<CustomModalInjectedProps, 'onClose' | 'setChrome'> & Readonly<{
    busy: boolean;
    showRailpack: boolean;
    onChooseRailpack: () => void;
    confirmTitle: string;
    confirmDisabled: boolean;
    onConfirm: () => void;
}>;

function DeploymentPreparationFooter(props: PreparationFooterProps) {
    const { onClose, setChrome, busy, showRailpack, onChooseRailpack, confirmTitle, confirmDisabled } = props;
    const onConfirm = useEventCallback(props.onConfirm);
    const footer = React.useMemo(() => <ModalCardFooterActions cancel={{ onPress: onClose, disabled: busy,
        testID: 'project-deployments.prepare.cancel' }}>
        {showRailpack ? <RoundButton
            testID="project-deployments.prepare.railpack" display="secondary"
            title={t('projects.deployments.preparation.railpack.chooseRailpack')} disabled={busy} onPress={onChooseRailpack} /> : null}
        <RoundButton testID="project-deployments.prepare.confirm"
            title={confirmTitle} loading={busy} disabled={confirmDisabled} onPress={onConfirm} />
    </ModalCardFooterActions>, [onClose, busy, showRailpack, onChooseRailpack, confirmTitle, confirmDisabled, onConfirm]);
    const chrome = React.useMemo(() => ({ kind: 'card' as const, footer }), [footer]);
    useModalCardChrome(setChrome, chrome);
    return setChrome ? null : footer;
}

function DeploymentPreparationRecipe({ workspace, onConfirm, ...footer }: Omit<PreparationFooterProps, 'onConfirm'> & Readonly<{
    workspace: MachineWorkspaceRefV1;
    onConfirm: (draft: SessionServerStartSpawnDraftV1) => void;
}>) {
    const { rootPath, serverId, machineId } = workspace;
    const seed = React.useMemo(() => ({ directory: rootPath }), [rootPath]);
    const target = React.useMemo(() => ({ serverId: resolveServerProfileScopeIdForIdentifier(serverId), machineId }), [serverId, machineId]);
    const model = useSessionServerStartDraftRecipe({ seed, target });
    return <>
        <SessionServerStartDraftComposerBody seed={seed} model={model} presentation="chips" showPlacement={false} />
        <DeploymentPreparationFooter {...footer} confirmDisabled={footer.confirmDisabled || !model.canSubmit} onConfirm={() => {
            const draft = model.resolveDraft();
            if (draft) onConfirm(draft);
        }} />
    </>;
}

/** Opened only on the person's gesture: Source and Account rows retain their existing readers. */
function DeploymentPreparationSheet(props: DeploymentPreparationContext & Readonly<{ mode: PreparationMode; allowRailpack: boolean;
    onSessionAvailable(session: SessionAddress, recognized: RecognizedRepositoryRead | null): void }> & CustomModalInjectedProps) {
    const { lifetime, projectSourceId } = props;
    const sourceRead = useProjectSource(lifetime, projectSourceId);
    const source = sourceRead.source?.source ?? null;
    const repository = readProjectSourceRepositoryIdentityV1(source?.repository);
    const [workspaces, setWorkspaces] = React.useState<readonly MachineWorkspaceRefV1[] | null>(null);
    const [readFailure, setReadFailure] = React.useState<string | null>(null);
    const [retry, setRetry] = React.useState(0);
    React.useEffect(() => {
        const cancellation = new AbortController();
        const retired = lifetime.onRetire(() => cancellation.abort());
        void (async () => {
            let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | undefined;
            try {
                account = await captureLazyActionAccountContext(lifetime.scope.serverId, cancellation.signal);
                if (account.accountId !== lifetime.scope.accountId || !lifetime.isCurrent()) {
                    setReadFailure('action_account_scope_changed'); return;
                }
                const rows = await createUiProjectAccountRowsClient(account).read(cancellation.signal);
                if (!cancellation.signal.aborted) {
                    setWorkspaces(selectSourceCheckoutWorkspaceRefs(rows.workspaceRefs, projectSourceId, lifetime.scope.serverId, 'machine'));
                    setReadFailure(null);
                }
            } catch (error) { if (!cancellation.signal.aborted) setReadFailure(failureCode(error)); }
            finally { account?.dispose(); }
        })();
        return () => { cancellation.abort(); retired.dispose(); };
    }, [lifetime, projectSourceId, retry]);
    const [chosenId, setChosenId] = React.useState<string | null>(null);
    const chosen = workspaces?.find(workspace => workspace.id === chosenId)
        ?? (workspaces?.length === 1 ? workspaces[0] : null);
    const [menuOpen, setMenuOpen] = React.useState(false);
    const recognized = useRecognizedApplications(lifetime, chosen ?? null, props.mode === 'prepare');
    const [tool, setTool] = React.useState('');
    const [paths, setPaths] = React.useState('');
    const configurationPaths = paths.split(/\r?\n/).map(path => path.trim()).filter(Boolean);
    const [busy, setBusy] = React.useState(false);
    const [refused, setRefused] = React.useState<ActionExecuteFailure | null>(null);
    const refusal = refused ? presentActionFailureOutcome(refused, 'deployment').reason ?? deploymentActionRefusalRemedy(refused.errorCode) : null;
    const [partial, setPartial] = React.useState<Extract<DeploymentPrepareResultV1, { kind: 'partial' }> | null>(null);
    const router = useRouter();
    const openNewApp = useOpenNewApp();
    const navigateToProjectOpen = useNavigateToProjectOpen();
    const title = t(`projects.deployments.preparation.${props.mode}`);
    const readAtHandoff = recognized.read?.status === 'ready' ? recognized.read : null;
    const openSession = (session: NonNullable<NonNullable<typeof partial>['sessionRef']>) => {
        props.onSessionAvailable(session, readAtHandoff); props.onClose(); router.push(buildScopedSessionRouteHref(session));
    };
    const confirm = useEventCallback(async (sessionDraft?: SessionServerStartSpawnDraftV1) => {
        if (!chosen || !source || !repository || busy) return;
        const chosenMachineId = chosen.machineId;
        setBusy(true); setRefused(null); setPartial(null);
        try {
            const status = await machineScmStatusSnapshot(chosenMachineId, { cwd: chosen.rootPath }, lifetime.scope);
            if (!status.success) { const code = status.errorCode ?? 'unavailable'; setRefused({ ok: false, errorCode: code, error: code }); return; }
            const baseCommit = status.snapshot?.branch.headOid;
            if (!baseCommit) { setRefused({ ok: false, errorCode: 'base_changed', error: 'base_changed' }); return; }
            const input = DeploymentPrepareInputV1Schema.parse({ projectSourceId, sourceRevision: source.revision, repository, baseCommit,
                workspace: { kind: 'workspace-ref', serverId: chosen.serverId, id: chosen.id },
                ...(props.environmentId ? { environmentId: props.environmentId } : {}),
                ...(partial?.sessionRef ? { sessionRef: partial.sessionRef } : {}),
                ...(sessionDraft ? { sessionDraft } : {}),
                ...(props.mode === 'import' ? { importFrom: { tool, configurationPaths } } : {}) });
            const result = await createDeploymentActions(lifetime, projectSourceId).prepare(input, chosenMachineId);
            if (result.kind === 'handedOff') openSession(result.sessionRef);
            else if (result.kind === 'partial') {
                if (result.sessionRef) props.onSessionAvailable(result.sessionRef, readAtHandoff);
                setPartial(result); setRefused({ ok: false, errorCode: result.reason, error: result.reason });
            }
            else setRefused({ ok: false, errorCode: result.reason, error: result.reason });
        } catch (error) {
            const code = failureCode(error);
            setRefused(projectActionExecuteFailure({ ok: false, errorCode: code, error: code,
                ...(error instanceof HappyError ? error : {}) }));
        }
        finally { setBusy(false); }
    });
    const onChooseRailpack = useEventCallback(() => {
        props.onClose();
        openNewApp(null, null, { projectSourceId, projectSourceServerId: lifetime.scope.serverId,
            prepareRailpack: { scope: lifetime.scope, recognized: readAtHandoff } });
    });
    const { onClose, setChrome } = props;
    const footer = {
        onClose, setChrome, busy, onChooseRailpack,
        showRailpack: props.mode === 'prepare' && Boolean(props.allowRailpack) && Boolean(repository),
        confirmTitle: props.mode === 'prepare' ? t('projects.deployments.preparation.askAgent') : title,
        confirmDisabled: busy || !chosen || !repository || (props.mode === 'import' && (!tool.trim() || configurationPaths.length === 0)),
    };
    React.useEffect(() => () => setChrome?.(null), [setChrome]);
    return <ListPresentationProvider value="page" pageInsets="contained">
        <View testID="project-deployments.prepare.sheet" style={deploymentSheetStyles.body}>
            <Text style={deploymentSheetStyles.lead}>{t(props.mode === 'import'
                ? 'projects.deployments.preparation.importLead' : 'projects.deployments.preparation.needsSetupLead')}</Text>
            {!source && (sourceRead.status === 'initial' || sourceRead.status === 'loading') ?
                <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} /> : !source ?
                <SurfaceStateCard size="line" kind="error" title={t('projects.deployments.unavailableTitle')}
                    reason={deploymentActionRefusalRemedy(sourceRead.issue ?? 'unavailable')} diagnosticCode={sourceRead.issue} /> : !repository ?
                <SurfaceStateCard size="line" kind="empty" title={title} reason={t('projects.deployments.preparation.noRepository')}
                    diagnosticCode={sourceRead.issue} /> : null}
            {readFailure ? <SurfaceStateCard testID="project-deployments.prepare.readFailure" size="line" kind="error"
                title={t('projects.deployments.unavailableTitle')} reason={deploymentActionRefusalRemedy(readFailure)} diagnosticCode={readFailure}
                action={{ label: t('common.retry'), onPress: () => setRetry(value => value + 1) }} />
                : workspaces === null ? <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} />
                : workspaces.length === 0 ? <SurfaceStateCard testID="project-deployments.prepare.noWorkspace" size="line" kind="empty"
                    title={t('projects.deployments.preparation.workspace')} reason={t('projects.deployments.preparation.noWorkspace')}
                    {...(source && repository ? { action: { label: t('common.open'), onPress: () => {
                        const route = buildProjectSourceOpenRoute(lifetime.scope.serverId, source);
                        if (route) { props.onClose(); navigateToProjectOpen(route); }
                    } } } : {})} /> :
                <ItemGroup header="none"><DropdownMenu testID="project-deployments.prepare.workspace" open={menuOpen}
                    onOpenChange={setMenuOpen} items={workspaces.map(workspace => ({ id: workspace.id,
                        title: workspace.label ?? workspace.rootPath, subtitle: workspace.rootPath, checked: chosen?.id === workspace.id }))}
                    selectedId={chosen?.id ?? null} onSelect={id => { setChosenId(id); setMenuOpen(false); setRefused(null); setPartial(null); }}
                    itemTrigger={{ title: t('projects.deployments.preparation.workspace'), showSelectedSubtitle: true }} /></ItemGroup>}
            {props.mode === 'prepare' ? <DeploymentPreparationRecognized read={recognized.read} onRetry={recognized.retry} /> : null}
            {props.mode === 'prepare' && repository ? <PreparationProposal /> : null}
            {props.mode === 'import' ? <ItemGroup header="none">
                <Item title={t('projects.deployments.preparation.tool')} accessoryLayout="stacked" rightElement={
                    <FieldTextInput testID="project-deployments.import.tool" value={tool} onChangeText={setTool} editable={!busy}
                        autoCapitalize="none" accessibilityLabel={t('projects.deployments.preparation.tool')} />} />
                <Item title={t('projects.deployments.preparation.paths')} accessoryLayout="stacked" rightElement={
                    <FieldTextInput testID="project-deployments.import.paths" value={paths} onChangeText={setPaths} editable={!busy}
                        multiline minLines={3} monospace autoCapitalize="none" accessibilityLabel={t('projects.deployments.preparation.paths')} />} />
            </ItemGroup> : null}
            {refused ? <SurfaceStateCard testID="project-deployments.prepare.refused" size="line" kind="error" title={t('common.error')}
                reason={refusal ?? undefined} diagnosticCode={refused.errorCode} diagnosticDetail={refused.requestId}
                {...(partial?.sessionRef ? { action: { label: t('common.open'), testID: 'project-deployments.prepare.session',
                    onPress: () => { if (partial.sessionRef) openSession(partial.sessionRef); } } } : {})} /> : null}
            {chosen && repository && !partial?.sessionRef ?
                <DeploymentPreparationRecipe key={JSON.stringify([chosen.id, chosen.serverId, chosen.machineId, chosen.rootPath])}
                    {...footer} workspace={chosen} onConfirm={confirm} /> :
                <DeploymentPreparationFooter {...footer} onConfirm={() => { void confirm(); }} />}
        </View>
    </ListPresentationProvider>;
}
