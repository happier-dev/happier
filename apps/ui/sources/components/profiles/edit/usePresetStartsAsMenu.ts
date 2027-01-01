import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import type { LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';
import { readTeamArtifactReferenceChoiceV1 } from '@happier-dev/protocol/artifacts/teamArtifactReferenceV1';
import { CREW_ARTIFACT_KIND_V1, ROLE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useTeamSharedArtifacts } from '@/components/artifacts/useTeamSharedArtifacts';
import { useLockedReference } from '@/hooks/projects/useProjectCrewReferences';

import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { useRoleRailCatalog } from '@/components/roles/rail/useRoleRailItems';
import { useCrewCollection, useCrewDetail, useScopedCrewActions } from '@/components/settings/crews/useCrewCollection';
import type { DropdownMenuItem, DropdownMenuProps } from '@/components/ui/forms/dropdown/DropdownMenu';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { describeArtifactTeam } from '@/components/artifacts/owner/groupArtifactsByOwner';
import { START_AS_ICONS } from '@/components/sessions/new/startAs/startAsPickerTypes';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';

type StartsAs = NonNullable<LaunchProfileV2['startsAs']>;
type Choice = Readonly<{ item: DropdownMenuItem; value: StartsAs }>;

const triggerTestId = 'profile-slim-starts-as';
const STARTS_AS_KINDS = [ROLE_ARTIFACT_KIND_V1, CREW_ARTIFACT_KIND_V1] as const;

export function usePresetStartsAsMenu(input: Readonly<{
    serverId?: string | null;
    scope?: ServerAccountScope | null;
    addressed?: ServerAccountScopeLifetime;
    teamId?: string;
    startsAs: StartsAs | null;
    readOnly: boolean;
    onChange: (startsAs: StartsAs | null) => void;
}>): DropdownMenuProps {
    const { serverId, scope, addressed, teamId, startsAs, readOnly, onChange } = input;
    const [open, onOpenChange] = React.useState(false);
    const roleId = startsAs?.kind === 'role' ? startsAs.roleId : null;
    const crewId = startsAs?.kind === 'crew' ? startsAs.crewId : null;
    const personalRolesActive = !teamId && (open || roleId !== null);
    const personalRoleServer = personalRolesActive ? serverId : null;
    const { items: roles, status: roleStatus } = useRoleRailCatalog(undefined, personalRoleServer, undefined, false, addressed, personalRolesActive);
    const roleEntries = useRoleCatalog(personalRoleServer, addressed, personalRolesActive).entries;
    const { api, ready } = useScopedCrewActions(serverId, !teamId && (open || crewId !== null));
    const crewCatalog = useCrewCollection(api, open && ready);
    const { result: selectedCrew } = useCrewDetail(api, crewId, ready);
    const teamCatalog = useTeamSharedArtifacts({ scope: scope ?? null,
        address: scope && teamId ? { serverId: scope.serverId, teamId } : null,
        teamResourceKind: 'otherArtifacts', kinds: STARTS_AS_KINDS, enabled: open || startsAs !== null });
    const lockedReference = useLockedReference(scope ?? null, teamId ? null : crewId ?? roleId);
    const currentCrew = crewCatalog.items.find(crew => crew.crewId === crewId);
    const currentRole = roles.find(role => role.roleId === roleId);
    const crewSourceTitle = t('crews.title');
    const roleSourceTitle = t('roles.rail.title');
    const offeredRoles = roles.filter(role => role.unavailable !== 'role');
    const personalRoleChoices: Choice[] = offeredRoles.map(role => ({
        item: { id: `role:${role.roleId}`, title: role.name, subtitle: joinHappierFacts(role.origin, role.purpose), category: roleSourceTitle },
        value: { kind: 'role', roleId: role.roleId },
    }));
    const personalCrewChoices: Choice[] = crewCatalog.items.filter(crew => crew.startable).map(crew => ({
        item: { id: `crew:${crew.crewId}`, title: crew.name, subtitle: joinHappierFacts(describeArtifactTeam(crew), crew.description), category: crewSourceTitle,
            testID: `${triggerTestId}:crew:${crew.crewId}` },
        value: { kind: 'crew', crewId: crew.crewId },
    }));
    const teamChoices: Choice[] = teamCatalog.rows.flatMap((row): Choice[] => {
        const choice = readTeamArtifactReferenceChoiceV1(row);
        if (!choice) return [];
        const { id, title, kind, canStart } = choice;
        if (kind === ROLE_ARTIFACT_KIND_V1) return [{
            item: { id: `role:${id}`, title, category: roleSourceTitle },
            value: { kind: 'role', roleId: id },
        }];
        if (kind === CREW_ARTIFACT_KIND_V1 && canStart) return [{
            item: { id: `crew:${id}`, title, category: crewSourceTitle, testID: `${triggerTestId}:crew:${id}` },
            value: { kind: 'crew', crewId: id },
        }];
        return [];
    });
    const choices = teamId ? teamChoices : [...personalRoleChoices, ...personalCrewChoices];
    // The row under Crews that says the list is loading or couldn't be read, or reads the next page.
    const crewControl: Readonly<{ item: DropdownMenuItem; onSelect?: () => unknown }> | null = teamId
        ? teamCatalog.error
            ? { item: { id: 'choices:retry', title: t('common.retry'), keepMenuOpen: true }, onSelect: teamCatalog.reload }
            : teamCatalog.status === 'loading' || teamCatalog.status === 'loading_more'
                ? { item: { id: 'choices:loading', title: t('common.loading'), disabled: true } }
                : teamCatalog.hasMore
                    ? { item: { id: 'choices:more', title: t('common.loadMore'), keepMenuOpen: true }, onSelect: teamCatalog.loadMore }
                    : null
        : crewCatalog.failure
        ? { item: { id: 'crews:retry', title: t('common.retry'), category: crewSourceTitle, keepMenuOpen: true,
            subtitle: presentActionExecutionFailure(crewCatalog.failure, t('crews.loadFailed'), { closedCodesOnly: true }).reason }, onSelect: crewCatalog.refresh }
        : crewCatalog.pending ? { item: { id: 'crews:loading', title: t('common.loading'), category: crewSourceTitle, disabled: true } }
        : crewCatalog.cursor !== undefined
            ? { item: { id: 'crews:more', title: t('crews.more'), category: crewSourceTitle, keepMenuOpen: true }, onSelect: crewCatalog.more } : null;
    // An item the person can't open reads as its kind, never its title or id. The full Role catalog holds every
    // Role they can open, turned off ones included, so a Role missing from it isn't shared with them.
    const notShared = (kind: string) => `${kind} · ${t('projects.sessionDefaults.notShared')}`;
    const crewName = () => {
        if (currentCrew) return currentCrew.name;
        if (selectedCrew?.ok) return selectedCrew.value.crew.name;
        if (lockedReference) return lockedReference.title;
        if (!selectedCrew) return t('common.loading');
        return selectedCrew.errorCode === 'artifact_access_forbidden' ? notShared(t('crews.crew')) : t('common.unavailable');
    };
    const roleName = () => {
        if (currentRole && currentRole.unavailable !== 'role') return currentRole.name;
        if (lockedReference) return lockedReference.title;
        if (roleStatus === 'loading') return t('common.loading');
        return roleStatus === 'ready' && !roleEntries.some(entry => entry.roleId === roleId)
            ? notShared(t('roles.rail.title')) : t('common.unavailable');
    };
    const selectedId = crewId !== null ? `crew:${crewId}` : roleId !== null ? `role:${roleId}` : '';
    const selectedName = !selectedId ? t('roles.settings.engineYourPick') : teamId
        ? teamChoices.find(choice => choice.item.id === selectedId)?.item.title
            ?? (teamCatalog.status === 'loading' ? t('common.loading') : t('common.unavailable'))
        : crewId !== null ? crewName() : roleName();
    const selectedPurpose = teamId ? undefined : crewId !== null ? currentCrew?.description ?? (selectedCrew?.ok ? selectedCrew.value.crew.description : undefined)
        : roleId !== null ? currentRole?.purpose : t('profilesPage.startsAsDescription');
    return {
        open,
        onOpenChange,
        variant: 'selectable',
        rowKind: 'item',
        showCategoryTitles: true,
        selectedId,
        itemTrigger: {
            itemProps: { disabled: readOnly, testID: triggerTestId },
            icon: React.createElement(Icon, { name: crewId !== null ? 'users' : START_AS_ICONS.role }),
            title: crewId !== null ? t('crews.crew') : roleId !== null ? t('crews.role') : t('profilesPage.roleOrCrew'),
            subtitle: selectedPurpose,
            showSelectedSubtitle: false,
            detailFormatter: () => selectedName,
            field: { quietValue: startsAs === null },
        },
        items: [
            { id: '', title: t('roles.settings.engineYourPick') },
            ...choices.map(choice => choice.item),
            ...(crewControl ? [crewControl.item] : []),
        ],
        onSelect: id => {
            if (crewControl?.item.id === id) return void crewControl.onSelect?.();
            if (id === '') return onChange(null);
            const choice = choices.find(choice => choice.item.id === id);
            if (choice) onChange(choice.value);
        },
    };
}
