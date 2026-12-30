import * as React from 'react';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { CrewEditor } from '@/components/settings/crews/CrewEditor';
import { CrewRowSetupField } from '@/components/settings/crews/CrewRowSetupField';
import { crewRoute } from '@/components/settings/crews/crewCollectionRoutes';
import { useCrewRowEngines } from '@/components/settings/crews/useCrewRowEngines';
import { isCrewGone, type CrewActionFailure, type CrewEditorActions } from '@/components/settings/crews/crewEditorActions';
import { useCrewCollection, useCrewDetail, useScopedCrewActions } from '@/components/settings/crews/useCrewCollection';
import type { CrewEditorInitial } from '@/components/settings/crews/useCrewEditor';
import { roleRoute } from '@/components/settings/roles/roleCollectionRoutes';
import { SettingAnchor, SettingSection } from '@/components/settings/shell/SettingRow';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useSetting } from '@/sync/domains/state/storage';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import { SUB_AGENT_SETTINGS } from './subAgentSettings';

const setting = SUB_AGENT_SETTINGS.settings.defaultSubagentsCrewId;
const TEST_ID = 'settings.subAgent.defaults';

export function DefaultSubagentsSection() {
    const { api, scope, ready, binding } = useScopedCrewActions();
    const active = useLayoutPresentationActive();
    return <ScopedDefaultSubagentsSection key={scope ? serverAccountScopeKeySuffix(scope) : 'unavailable'}
        api={api} scope={scope} binding={binding} ready={ready && active} />;
}

function ScopedDefaultSubagentsSection({ api, scope, binding, ready }: Readonly<{
    api: CrewEditorActions; scope: ServerAccountScope | null; ready: boolean;
    binding: ReturnType<typeof useScopedCrewActions>['binding'];
}>) {
    const router = useRouter();
    const crewId = useSetting('defaultSubagentsCrewId');
    const settingWriter = useSettingActionFeedback();
    const canChoose = ready && settingWriter.ready;
    const choose = (next: string) => settingWriter.setSetting(setting, next);
    const [pendingNewCrew, setPendingNewCrew] = React.useState<string | null>(null);
    const opened = useCrewDetail(api, crewId, ready, binding);
    const result = opened.result;
    const failure = result && !result.ok ? result : null;
    const detail = result?.ok ? result.value : null;
    const unshared = failure !== null && isCrewGone(failure);
    const title = t('subAgentGuidance.settings.defaults.title');

    function bindCreatedCrew(next: string) {
        setPendingNewCrew(null);
        void choose(next).then(applied => {
            if (!applied) setPendingNewCrew(next);
        });
    }

    const initial: CrewEditorInitial | null = detail ? {
        crew: detail.crew,
        saved: { crewId: detail.crewId, revision: detail.revision, access: detail.access },
    } : crewId === null ? { crew: { name: title, members: [] }, saved: null } : null;

    const [choosing, setChoosing] = React.useState(false);
    const readOnly = detail !== null && !hasResourceAccessLevelV1(detail.access, 'edit');
    // Duplicate makes the person's own copy and points the default at it: the two existing Actions, nothing new.
    const [duplicateFailure, setDuplicateFailure] = React.useState<CrewActionFailure | null>(null);
    async function duplicate() {
        if (!detail) return;
        const created = await api.create(detail.crew);
        setDuplicateFailure(created.ok ? null : created);
        if (created.ok) bindCreatedCrew(created.value.crewId);
    }

    // The section edits one list in place (lab `subagents`): its rows, Add subagent and a quiet "Open in Crews" at the
    // section head. Loading reserves three rows; a failed read is the shared failed row (it waits quietly while the
    // Home is unreachable, under the page's own banner); a shared list reads with Duplicate; a list that is no longer
    // shared says what a new start does and offers Choose a list.
    return <SettingSection section={SUB_AGENT_SETTINGS.sectionRefs.defaults}>
        <SettingAnchor setting={setting}>
            <ItemGroup testID={TEST_ID} title={title} description={t('subAgentGuidance.settings.defaults.description')}
                // One verb, one picker (U9 15:38): "Choose a list" on the title line, also what the not-shared row offers.
                action={canChoose ? <DefaultSubagentsChooser api={api} selectedId={crewId} choose={choose}
                    open={choosing} onOpenChange={setChoosing} /> : undefined}>
                {failure && !unshared ? <ItemLoadStateRows testID={`${TEST_ID}.failure`} state={{
                    kind: 'failed',
                    reason: presentActionExecutionFailure(failure, t('subAgentGuidance.settings.defaults.loadFailed')).reason,
                    onRetry: opened.retry,
                    ...(scope ? { homeServerIds: [scope.serverId] } : {}),
                }} /> : null}
                {unshared ? <SurfaceStateCard kind="warning" size="line" testID={`${TEST_ID}.failure`}
                    diagnosticCode={failure?.errorCode} title={t('subAgentGuidance.settings.defaults.notShared')}
                    action={canChoose ? { label: t('subAgentGuidance.settings.defaults.choose'), onPress: () => setChoosing(true),
                        testID: `${TEST_ID}.failure.choose` } : undefined} /> : null}
                {ready && crewId !== null && !result ? <ItemLoadStateRows testID={`${TEST_ID}.loading`}
                    state={{ kind: 'loading' }} rows={3} /> : null}
                {readOnly ? <SurfaceStateCard kind="unavailable" size="line" testID={`${TEST_ID}.readOnly`}
                    title={t('subAgentGuidance.settings.defaults.readOnly')}
                    action={canChoose ? { label: t('common.duplicate'), onPress: duplicate,
                        testID: `${TEST_ID}.duplicate` } : undefined} /> : null}
                {readOnly && duplicateFailure ? <SurfaceStateCard kind="error" size="line" testID={`${TEST_ID}.duplicateFailed`}
                    diagnosticCode={duplicateFailure.errorCode}
                    title={presentActionExecutionFailure(duplicateFailure, t('crews.saveFailed')).reason} /> : null}
                {ready && initial && (detail || settingWriter.ready) ? <DefaultSubagentsEditor key={crewId ?? 'draft'}
                    scope={scope} api={api} initial={initial} onCreated={bindCreatedCrew} /> : null}
                {pendingNewCrew && crewId !== pendingNewCrew && canChoose ? <SurfaceStateCard kind="warning" size="line"
                    title={t('subAgentGuidance.settings.defaults.bindingFailed')}
                    action={{ label: t('common.retry'), onPress: () => bindCreatedCrew(pendingNewCrew) }} /> : null}
                {detail ? <Item testID={`${TEST_ID}.open`} icon={<Icon name="users" />}
                    title={t('subAgentGuidance.settings.defaults.openInCrews')}
                    onPress={() => router.push(crewRoute(detail.crewId) as never)} /> : null}
            </ItemGroup>
        </SettingAnchor>
    </SettingSection>;
}

function DefaultSubagentsEditor({ initial, scope, api, onCreated }: Readonly<{
    initial: CrewEditorInitial; scope: ServerAccountScope | null; api: CrewEditorActions; onCreated(id: string): void;
}>) {
    const router = useRouter();
    const depthLimit = useSetting('workDepthLimit');
    const roles = useRoleCatalog();
    const engines = useCrewRowEngines({ scope, roleEntries: roles.entries });
    return <>
        {initial.saved === null ? <SurfaceStateCard kind="empty" size="line" testID={`${TEST_ID}.empty`}
            title={t('subAgentGuidance.settings.defaults.empty')} /> : null}
        <CrewEditor mode="default-subagents" initial={initial} scope={scope} api={api} depthLimit={depthLimit}
            roleEntries={roles.entries} rolesStatus={roles.status} {...engines} SetupControl={CrewRowSetupField} onCreated={onCreated} onClose={closeEmbeddedEditor}
            resolveOpenRole={roleId => () => router.push(roleRoute(roleId) as never)} />
    </>;
}

function closeEmbeddedEditor() {
    // The Settings page owns navigation. The embedded editor has no Close affordance.
}

function DefaultSubagentsChooser({ api, selectedId, choose, open, onOpenChange: setOpen }: Readonly<{
    api: CrewEditorActions; selectedId: string | null; choose(id: string): Promise<boolean>;
    open: boolean; onOpenChange(open: boolean): void;
}>) {
    const catalog = useCrewCollection(api, open);
    const items = React.useMemo(() => catalog.items.filter(crew => !crew.startable).map(crew => ({
        id: crew.crewId, title: crew.name, subtitle: crew.description, keepMenuOpen: true,
    })), [catalog.items]);
    const chooseList = t('subAgentGuidance.settings.defaults.choose');
    return <DropdownMenu open={open} onOpenChange={setOpen} items={items} selectedId={selectedId} search
        popoverAccessibilityLabel={chooseList} matchTriggerWidth={false}
        trigger={({ toggle }) => <SectionActionButton testID={`${TEST_ID}.choose`} title={chooseList} expanded={open}
            onPress={toggle} />}
        emptyLabel={catalog.pending ? t('common.loading') : t('subAgentGuidance.settings.defaults.noChoices')}
        footer={catalog.failure ? <SurfaceStateCard kind="error" size="line" diagnosticCode={catalog.failure.errorCode}
            title={presentActionExecutionFailure(catalog.failure, t('subAgentGuidance.settings.defaults.loadFailed')).reason}
            action={{ label: t('common.retry'), onPress: catalog.refresh }} />
            : catalog.cursor ? <Item title={t('common.loadMore')} onPress={() => { void catalog.more(); }} /> : undefined}
        onSelect={id => { void choose(id).then(applied => { if (applied) setOpen(false); }); }} />;
}
