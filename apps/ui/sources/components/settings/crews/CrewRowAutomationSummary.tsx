import { isCrewRowPresetEligibleV1, mergeSessionStartAutomationsV1, type CrewRowV1 } from '@happier-dev/protocol/sessions';

import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import { roleDisplayName, type RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';

import type { CrewEditorActions } from './crewEditorActions';
import { useCrewDetail } from './useCrewCollection';

/** Mounts only on an expanded Session row. Both documents come from the editor's Home. */
export function CrewRowAutomationSummary({ row, scope, api, roles }: Readonly<{
    row: CrewRowV1;
    scope: ServerAccountScope | null;
    api: Pick<CrewEditorActions, 'get'>;
    roles: ReadonlyMap<string, RoleCatalogEntry>;
}>) {
    const linkedCrewId = row.setup?.kind === 'crew' ? row.setup.crewId : null;
    const { result: linkedCrew } = useCrewDetail(api, linkedCrewId, Boolean(scope));
    const launchRow = linkedCrewId ? linkedCrew?.ok ? linkedCrew.value.crew.lead : undefined : row;
    const presetId = launchRow?.setup?.kind === 'preset' ? launchRow.setup.presetId : null;
    const { selectedProfile } = useHomeAiLaunchProfileCatalog(presetId ? scope : null, presetId);
    if (!launchRow || (row.roleId && !roles.get(row.roleId)?.role.enabled)) return null;
    const role = launchRow.roleId ? roles.get(launchRow.roleId)?.role : undefined;
    if (launchRow.roleId && !role?.enabled) return null;
    const preset = selectedProfile && isCrewRowPresetEligibleV1(selectedProfile, launchRow.roleId) ? selectedProfile : undefined;
    if (presetId && !preset) return null;
    const inherited = mergeSessionStartAutomationsV1(undefined, preset?.automations, role?.automations);
    if (!inherited?.length) return null;

    const id = `crew.row.${row.rowId}.automations`;
    return <>
        <Item title={t('workflows.triggers.section.title')} detail={String(inherited.length)} detailTestID={id} />
        {inherited.map((entry, index) => <Item key={index} icon={<Icon name="lightning" />}
            title={formatTriggerSummary(entry.trigger)}
            subtitle={preset?.automations?.includes(entry) ? preset.name : role && roleDisplayName(role)} />)}
    </>;
}
