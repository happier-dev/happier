import * as React from 'react';
import { WORKFLOW_LIBRARY_MIN_WIDTH_PX } from './workflowLibraryMetrics';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HostCollection as Collection, useHappierCollection, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import { WORKFLOW_REPOSITORY_DIRECTORY_V1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { useIsPresented, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useNavigateToProjectOpen } from '@/components/projects/activation/projectOpenPresentation';
import { seedAndOpenProjectDraft } from '@/components/projects/activation/projectOpenDraftSeed';
import { MACHINES_ADD_ROUTE } from '@/components/settings/machines/collection/machineCollectionModel';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createRepositoryWorkflowEditorRoute } from '@/sync/domains/workflows/workflowRepositoryEditorSeed';
import { isWorkflowProjectTarget, resolveWorkflowProjectWorkspaceRefId, type WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { useIsMachineListSettled, useMachineListForServerSelection, useServerScopedMachine } from '@/sync/store/hooks';
import type { Machine } from '@/sync/domains/state/storageTypes';

const selectMachineDisplayName = (machine: Machine | null): string | null => (machine ? getMachineDisplayName(machine) : null);
const selectMachineHomeDir = (machine: Machine | null): string | undefined => machine?.metadata?.homeDir ?? undefined;
import { useWorkspaceScmSummarySnapshot } from '@/sync/store/scmHooks';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { WorkflowProjectTargetControl } from '../editor/WorkflowProjectTargetControl';
import { repositoryWorkflowStatus } from '../presentation/repositoryWorkflowPresentation';
import { resolveWorkflowProblemPresentation } from '../presentation/workflowProblemPresentation';
import { useRepositoryWorkflowCatalog, type RepositoryWorkflowCatalogRow } from './useRepositoryWorkflowCatalog';

const COMPLETE = { kind: 'complete' } as const;
const passThroughPageScroller = (children: React.ReactNode) => children;
const rowKey = (row: RepositoryWorkflowCatalogRow) => row.workflow;

/** Only a file that needs the person speaks (review, a change since approval, invalid YAML); a trusted file stays quiet. */
const speaks = (row: RepositoryWorkflowCatalogRow) => row.status !== 'available' || row.consent !== 'trusted';

const anatomy: CollectionAnatomy<RepositoryWorkflowCatalogRow> = {
    rowRole: 'catalogRow',
    // Every file would repeat the same mark, so none draws one and the names start on the sheet's text edge, as the
    // Library rows above do.
    glyph: () => null,
    loadingGlyph: false,
    title: row => row.displayTitle,
    description: row => row.duplicateTitleFile ?? null,
    descriptionLines: 1,
    reason: row => speaks(row) ? repositoryWorkflowStatus(row) : null,
    listFact: row => speaks(row) ? null : repositoryWorkflowStatus(row),
    accessibilityLabel: row => [row.displayTitle, row.duplicateTitleFile, repositoryWorkflowStatus(row)].filter(Boolean).join(' · '),
    testID: row => `workflow-repository-row:${row.workflow}`,
    columnTitles: { title: t('workflows.destination.columns.workflow') },
};

const hasNoMachine = (machines: readonly unknown[]): boolean => machines.length === 0;

/** The checkout whose workflows are shown or written. Without any Machine there is none to choose: one line adds the first. */
export function WorkflowRepositoryTarget(props: Readonly<{
    target: WorkflowAuthoringTarget | null;
    onChange: (target: WorkflowAuthoringTarget) => void;
    lifetime: ServerAccountScopeLifetime | null;
    testID: string;
    /** Closes a sheet this stands in, so the person lands on the page that adds a Machine. */
    onLeave?: () => void;
    /** A page section states its checkout as a chip row, as page context reads; a sheet's form keeps the labelled field row. */
    presentation?: 'field' | 'chips';
}>) {
    const router = useRouter();
    const serverId = props.lifetime?.scope.serverId;
    // A Machine on another Home holds no checkout this section can read.
    const machineListSettled = useIsMachineListSettled(serverId);
    const homeHasNoMachine = useMachineListForServerSelection(serverId ?? null, hasNoMachine) && machineListSettled;
    const machineName = useServerScopedMachine(serverId, props.target?.machineId, selectMachineDisplayName);
    const machineHomeDir = useServerScopedMachine(serverId, props.target?.machineId, selectMachineHomeDir);
    const project = props.target && isWorkflowProjectTarget(props.target) ? props.target : null;
    const scope = React.useMemo(() => project && serverId && project.directory
        ? { serverId, machineId: project.machineId, rootPath: project.directory } : null, [project, serverId]);
    const scm = useWorkspaceScmSummarySnapshot(scope);
    const repoRoot = scm?.repo.rootPath;
    const subtitle = [repoRoot && repoRoot !== scope?.rootPath ? formatPathRelativeToHome(repoRoot, machineHomeDir) : null,
        scm?.branch.head].filter(Boolean).join(' · ');
    if (homeHasNoMachine && props.target === null) return <SectionContentRow showDivider={false}>
        <SurfaceStateCard testID={`${props.testID}:needs-machine`} size="line" kind="empty"
            title={t('workflows.destination.repository.needsMachine')}
            action={{ label: t('settings.addMachine'), testID: `${props.testID}:needs-machine:action`,
                onPress: () => { props.onLeave?.(); router.push(MACHINES_ADD_ROUTE); } }} />
    </SectionContentRow>;
    if (props.presentation === 'chips') return <SectionContentRow showDivider={false} testID={props.testID}>
        <View style={styles.checkout}>
            <WorkflowProjectTargetControl testIDPrefix={props.testID} presentation="chip" target={props.target}
                machineName={machineName} machineHomeDir={machineHomeDir}
                machineEditable={props.lifetime !== null} onChange={props.onChange} accountLifetime={props.lifetime} />
            {subtitle ? <Text variant="meta" numberOfLines={1} style={styles.checkoutFacts}>{subtitle}</Text> : null}
        </View>
    </SectionContentRow>;
    return <View testID={props.testID}>
        <WorkflowProjectTargetControl testIDPrefix={props.testID} presentation="field"
            title={t('workflows.destination.repository.checkout')} subtitle={subtitle || undefined} target={props.target}
            machineName={machineName} machineHomeDir={machineHomeDir}
            machineEditable={props.lifetime !== null} onChange={props.onChange} accountLifetime={props.lifetime} />
    </View>;
}

export function WorkflowRepositorySection(props: Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    needle: string;
    onNewWorkflow: () => void;
}>) {
    const router = useRouter();
    const presented = useIsPresented();
    const [selection, setSelection] = React.useState<{ lifetime: ServerAccountScopeLifetime | null; target: WorkflowAuthoringTarget }>();
    const target = selection?.lifetime === props.lifetime && props.lifetime?.isCurrent() ? selection?.target ?? null : null;
    const checkout = target && isWorkflowProjectTarget(target) && target.directory ? target : null;
    const scope = props.lifetime?.scope;
    // Which files are trusted is recorded on the Project, so only a Project's folder can be read here. Its id is read
    // from the Account's Projects as they stand now: adding the folder as one is enough to list its files.
    const workspaceRefId = useProjectAccountRows(rows => {
        if (!checkout || checkout.workspaceRefId || !scope || !rows || !areServerAccountScopesEqual(rows.scope, scope)) return checkout?.workspaceRefId;
        return resolveWorkflowProjectWorkspaceRefId({ ...checkout, serverId: scope.serverId, workspaceRefs: rows.workspaceRefs }) ?? null;
    }, presented && checkout !== null);
    const needsProject = checkout !== null && workspaceRefId === null;
    const project = React.useMemo(() => checkout && workspaceRefId ? { ...checkout, workspaceRefId } : null, [checkout, workspaceRefId]);
    const navigateToProjectOpen = useNavigateToProjectOpen();
    const addProject = () => {
        if (!checkout || !props.lifetime?.isCurrent()) return;
        fireAndForget(seedAndOpenProjectDraft({ lifetime: props.lifetime, navigate: navigateToProjectOpen, selection: {
            serverId: props.lifetime.scope.serverId, machineId: checkout.machineId,
            source: { kind: 'folder', path: checkout.directory }, materialization: { kind: 'attach' } } }), { tag: 'workflows.repository.addProject' });
    };
    const catalog = useRepositoryWorkflowCatalog(project, props.lifetime, presented);
    const rows = React.useMemo(() => props.needle ? catalog.rows.filter(row =>
        row.displayTitle.toLowerCase().includes(props.needle) || row.path.toLowerCase().includes(props.needle)) : catalog.rows,
        [catalog.rows, props.needle]);
    const open = React.useCallback((workflow: string | null) => {
        if (workflow && project && props.lifetime?.isCurrent()) {
            router.push(createRepositoryWorkflowEditorRoute({ project, workflow }, props.lifetime) as never);
        }
    }, [project, props.lifetime, router]);
    const model = useHappierCollection<RepositoryWorkflowCatalogRow>({ items: rows, keyOf: rowKey,
        window: COMPLETE, openKey: null, onOpenChange: open });
    if (props.needle && rows.length === 0) return null;
    const problem = catalog.failure ? resolveWorkflowProblemPresentation(catalog.failure) : null;
    return <ItemGroup testID="workflows-home:repository" title={t('workflows.destination.repository.title')}
        action={project && !problem ? <RoundButton size="small" display="inverted" title={t('common.refresh')}
            onPress={catalog.retry} disabled={catalog.loading} /> : undefined}>
        {/* The checkout leads the section as its chip row; what it holds (a state, the files) follows on the sheet. */}
        <WorkflowRepositoryTarget testID="workflow-repository:choose" presentation="chips" target={target} lifetime={props.lifetime}
            onChange={target => setSelection({ lifetime: props.lifetime, target })} />
        {needsProject ? <SectionContentRow>
            <SurfaceStateCard testID="workflow-repository:needs-project" size="line" kind="empty"
                title={t('projects.scripts.editor.target.personalUnavailable')}
                action={{ label: t('projects.actions.addProject'), testID: 'workflow-repository:needs-project:action', onPress: addProject }} />
        </SectionContentRow> : null}
        {problem || project || catalog.truncated ? <SectionContentRow>
            {problem ? <SurfaceStateCard size="line" kind="error" title={problem.title} reason={problem.message}
                action={{ label: t('workflows.retry'), onPress: catalog.retry }} /> : null}
            {project && !catalog.loading && !problem && !rows.length ? <SurfaceStateCard size="line" kind="empty"
                title={t('workflows.destination.repository.empty')} reason={WORKFLOW_REPOSITORY_DIRECTORY_V1}
                action={{ label: t('workflows.newWorkflow'), onPress: props.onNewWorkflow }} /> : null}
            {project && (catalog.loading || rows.length > 0) ? <CoreCollectionScope renderPageScroller={passThroughPageScroller}>
                <Collection<RepositoryWorkflowRow> model={model} anatomy={anatomy}
                    minListWidth={WORKFLOW_LIBRARY_MIN_WIDTH_PX} minDetailWidth={WORKFLOW_LIBRARY_MIN_WIDTH_PX} preferredListRatio={1}
                    accessibilityLabel={t('workflows.destination.repository.title')} loading={catalog.loading && !rows.length} detail="none" scroll="page" />
            </CoreCollectionScope> : null}
            {catalog.truncated ? <Text variant="meta" style={styles.truncated}>{t('workflows.destination.repository.truncated')}</Text> : null}
        </SectionContentRow> : null}
    </ItemGroup>;
}

const styles = StyleSheet.create((theme) => ({
    truncated: { color: theme.colors.text.secondary },
    checkout: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
    checkoutFacts: { color: theme.colors.text.secondary, flexShrink: 1 },
}));
