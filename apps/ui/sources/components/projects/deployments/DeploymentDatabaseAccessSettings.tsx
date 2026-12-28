import * as React from 'react';
import type { DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import {
    DatabaseAgentLevelV1Schema,
    DeploymentEnvironmentDataEditorModeV1Schema,
    deploymentEnvironmentPrincipalKeyV1,
    type DatabaseAgentLevelV1,
} from '@happier-dev/protocol/deployments/deploymentEnvironmentDeployerV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useProjectSource } from '@/components/projects/sources/useProjectSources';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { DeployOutcomeBanner } from './DeploymentEnvironmentDetail';
import { DeploymentEnvironmentPeople, deployersLabel } from './DeploymentDeployerFields';
import type { DeploymentEnvironmentEditing } from './DeploymentEnvironmentSettingsPanel';
import type { useDeploymentChangePress } from './deploymentActionOutcome';
import { deploymentEnvironmentRoute } from './deploymentNavigation';

const section = 'database-access';
const testID = 'project-deployments.environment.settings.database-access';
const copy = 'projects.deployments.settingsSections.databaseAccess';
const noEditors: readonly PrincipalRefV1[] = [];
type Environment = DeploymentEnvironmentReadDetailV1['environment'];
type Patch = NonNullable<Parameters<DeploymentEnvironmentEditing['actions']['updateEnvironment']>[1]>;
type DraftValues = Pick<Patch, 'dataEditorMode' | 'dataEditors' | 'dataAgentAccess'>;

export function DeploymentDatabaseAccessSettings(props: Readonly<{
    environment: Environment;
    lifetime: ServerAccountScopeLifetime | null;
    editing: DeploymentEnvironmentEditing | null;
    change: ReturnType<typeof useDeploymentChangePress>;
    controllerMachineName: string | null;
    environmentTitle: (id: string) => string | null;
}>) {
    const router = useRouter();
    const { environment } = props;
    const templateId = environment.previewTemplateEnvironmentId;
    if (templateId) {
        return <ItemGroup testID={testID} title={t(`${copy}.title`)}>
            <Item title={t(`${copy}.inherited`)} subtitle={props.environmentTitle(templateId) ?? undefined}
                onPress={() => router.pushRetainingCurrent(deploymentEnvironmentRoute({
                    serverId: environment.serverId, projectSourceId: environment.projectSourceId,
                    environmentId: templateId, tab: 'settings', section,
                }))} />
        </ItemGroup>;
    }
    return <DatabaseAccessForm key={environment.id} {...props} />;
}

function DatabaseAccessForm({ environment, lifetime, editing, change, controllerMachineName }: Omit<React.ComponentProps<typeof DeploymentDatabaseAccessSettings>, 'environmentTitle'>) {
    const [draft, setDraft] = React.useState<{ base: Environment; values: DraftValues } | null>(null);
    const base = draft?.base ?? environment;
    const currentMode = base.dataEditorMode ?? 'off';
    const currentLevel = base.dataAgentAccess ?? 'read';
    const currentEditors = base.dataEditors ?? noEditors;
    const mode = draft?.values.dataEditorMode ?? currentMode;
    const level = draft?.values.dataAgentAccess ?? currentLevel;
    const editors = draft?.values.dataEditors ?? currentEditors;
    const edit = (values: DraftValues) => setDraft(previous => ({
        base: previous?.base ?? environment,
        values: { ...previous?.values, ...values },
    }));
    const editable = editing !== null;
    const choosePeople = editable && mode === 'chosen';
    const source = useProjectSource(choosePeople ? lifetime : null, choosePeople ? environment.projectSourceId : null).source?.source ?? null;
    const editorLabel = deploymentDatabaseEditorsLabel;
    // Four long choices each: field selects, as the workbench access sheet draws the same choices (control table: more than
    // three or long labels → select; UI-FIDELITY-R2 N12).
    const modeItems = DeploymentEnvironmentDataEditorModeV1Schema.options.map(id => ({ id, title: editorLabel(id) }));
    const [editorsOpen, setEditorsOpen] = React.useState(false);
    const agentItems = DatabaseAgentLevelV1Schema.options.map(id => ({ id, title: deploymentDatabaseAgentLevelLabel(id) }));
    const [agentsOpen, setAgentsOpen] = React.useState(false);
    const disabled = change.running || change.banner.pending;
    const savedKeys = new Set(currentEditors.map(deploymentEnvironmentPrincipalKeyV1));
    const editorsChanged = editors.length !== savedKeys.size || editors.some(editor => !savedKeys.has(deploymentEnvironmentPrincipalKeyV1(editor)));
    const patch: Patch = {
        ...(mode !== currentMode ? { dataEditorMode: mode } : {}),
        ...(mode === 'chosen' && editorsChanged ? { dataEditors: [...editors] } : {}),
        ...(level !== currentLevel ? { dataAgentAccess: level } : {}),
    };
    async function save() {
        if (!editing || disabled || !Object.keys(patch).length) return;
        const ok = await change.press(() => editing.actions.updateEnvironment(base, patch), section);
        if (ok) setDraft(null);
    }
    const outcome = change.outcomeAt === section ? change.outcome : null;
    const banner = outcome?.kind === 'refused' && outcome.code === 'deployment_conflict' ? {
        ...change.banner,
        retry: async () => {
            change.dismissOutcome();
            setDraft(null);
            editing?.onChanged();
        },
    } : change.banner;
    return <ItemGroup testID={testID} title={t(`${copy}.title`)}
        action={editable ? <SectionActionButton testID={`${testID}.save`} title={t('common.save')}
            disabled={disabled || !Object.keys(patch).length} onPress={save} /> : undefined}>
        {outcome && editing ? <DeployOutcomeBanner controller={banner} machine={controllerMachineName} copy="setting" /> : null}
        {editable ? <DropdownMenu testID={`${testID}.editors`} open={editorsOpen} onOpenChange={setEditorsOpen}
            items={modeItems} selectedId={mode} search={false}
            itemTrigger={{ title: t(`${copy}.editors`), itemProps: { disabled } }}
            onSelect={id => {
                setEditorsOpen(false);
                const dataEditorMode = DeploymentEnvironmentDataEditorModeV1Schema.options.find(option => option === id);
                if (dataEditorMode) edit({ dataEditorMode });
            }} /> :
            <Item title={t(`${copy}.editors`)} detail={editorLabel(mode)} mode="info" />}
        {mode === 'chosen' && lifetime ? <DeploymentEnvironmentPeople scope={lifetime.scope} lifetime={lifetime}
            source={source} owner={environment.owner} principals={editors} editable={editable && !disabled} wholeTeams
            onChangePrincipals={next => edit({ dataEditors: [...next] })} /> : null}
        {editable ? <DropdownMenu testID={`${testID}.agents`} open={agentsOpen} onOpenChange={setAgentsOpen}
            items={agentItems} selectedId={level} search={false}
            itemTrigger={{ title: t(`${copy}.agents`), itemProps: { disabled } }}
            onSelect={id => {
                setAgentsOpen(false);
                const dataAgentAccess = DatabaseAgentLevelV1Schema.options.find(option => option === id);
                if (dataAgentAccess) edit({ dataAgentAccess });
            }} /> :
            <Item title={t(`${copy}.agents`)} detail={deploymentDatabaseAgentLevelLabel(level)} mode="info" />}
    </ItemGroup>;
}

export function deploymentDatabaseEditorsLabel(mode: NonNullable<Environment['dataEditorMode']>) {
    return mode === 'off' ? t(`${copy}.off`) : deployersLabel(mode);
}

export function deploymentDatabaseAgentLevelLabel(level: DatabaseAgentLevelV1) {
    return t(`${copy}.levels.${level}`);
}
