import * as React from 'react';
import type { LaunchProfileV2 } from '@happier-dev/protocol/profiles/v2/schema';

import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { useRoleRailCatalog } from '@/components/roles/rail/useRoleRailItems';
import { useCrewCollection, useCrewDetail, useScopedCrewActions } from '@/components/settings/crews/useCrewCollection';
import type { DropdownMenuItem, DropdownMenuProps } from '@/components/ui/forms/dropdown/DropdownMenu';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

type StartsAs = NonNullable<LaunchProfileV2['startsAs']>;
type Choice = Readonly<{ item: DropdownMenuItem; value: StartsAs }>;

const triggerTestId = 'profile-slim-starts-as';

export function usePresetStartsAsMenu(input: Readonly<{
    serverId?: string | null;
    startsAs: StartsAs | null;
    readOnly: boolean;
    onChange: (startsAs: StartsAs | null) => void;
}>): DropdownMenuProps {
    const { serverId, startsAs, readOnly, onChange } = input;
    const [open, onOpenChange] = React.useState(false);
    const roleId = startsAs?.kind === 'role' ? startsAs.roleId : null;
    const crewId = startsAs?.kind === 'crew' ? startsAs.crewId : null;
    const { items: roles, status: roleStatus } = useRoleRailCatalog(undefined, open || roleId ? serverId : null);
    const roleEntries = useRoleCatalog(open || roleId ? serverId : null).entries;
    const { api, ready } = useScopedCrewActions(serverId, open || crewId !== null);
    const crewCatalog = useCrewCollection(api, open && ready);
    const { result: selectedCrew } = useCrewDetail(api, crewId, ready);
    const currentCrew = crewCatalog.items.find(crew => crew.crewId === crewId);
    const currentRole = roles.find(role => role.roleId === roleId);
    const crewSourceTitle = t('crews.title');
    const roleSourceTitle = t('roles.rail.title');
    const offeredRoles = roles.filter(role => role.unavailable !== 'role');
    const roleChoices: Choice[] = offeredRoles.map(role => ({
        item: { id: `role:${role.roleId}`, title: role.name, subtitle: role.purpose, category: roleSourceTitle },
        value: { kind: 'role', roleId: role.roleId },
    }));
    const crewChoices: Choice[] = crewCatalog.items.filter(crew => crew.startable).map(crew => ({
        item: { id: `crew:${crew.crewId}`, title: crew.name, subtitle: crew.description, category: crewSourceTitle,
            testID: `${triggerTestId}:crew:${crew.crewId}` },
        value: { kind: 'crew', crewId: crew.crewId },
    }));
    // The row under Crews that says the list is loading or couldn't be read, or reads the next page.
    const crewControl: Readonly<{ item: DropdownMenuItem; onSelect?: () => unknown }> | null = crewCatalog.failure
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
        if (!selectedCrew) return t('common.loading');
        if (selectedCrew.ok) return selectedCrew.value.crew.name;
        return selectedCrew.errorCode === 'artifact_access_forbidden' ? notShared(t('crews.crew')) : t('common.unavailable');
    };
    const roleName = () => {
        if (currentRole && currentRole.unavailable !== 'role') return currentRole.name;
        if (roleStatus === 'loading') return t('common.loading');
        return roleStatus === 'ready' && !roleEntries.some(entry => entry.roleId === roleId)
            ? notShared(t('roles.rail.title')) : t('common.unavailable');
    };
    const selectedName = crewId !== null ? crewName() : roleId !== null ? roleName() : t('profilesPage.usesDefaults');
    const selectedPurpose = crewId !== null ? currentCrew?.description ?? (selectedCrew?.ok ? selectedCrew.value.crew.description : undefined)
        : roleId !== null ? currentRole?.purpose : t('profilesPage.startsAsDescription');
    return {
        open,
        onOpenChange,
        variant: 'selectable',
        rowKind: 'item',
        showCategoryTitles: true,
        selectedId: crewId !== null ? `crew:${crewId}` : roleId !== null ? `role:${roleId}` : '',
        itemTrigger: {
            itemProps: { disabled: readOnly, testID: triggerTestId },
            title: crewId !== null ? t('crews.crew') : roleId !== null ? t('crews.role') : t('profilesPage.roleOrCrew'),
            subtitle: selectedPurpose,
            showSelectedSubtitle: false,
            detailFormatter: () => selectedName,
            field: { quietValue: startsAs === null },
        },
        items: [
            { id: '', title: t('profilesPage.usesDefaults') },
            ...roleChoices.map(choice => choice.item),
            ...crewChoices.map(choice => choice.item),
            ...(crewControl ? [crewControl.item] : []),
        ],
        onSelect: id => {
            if (crewControl?.item.id === id) return void crewControl.onSelect?.();
            if (id === '') return onChange(null);
            const choice = roleChoices.find(choice => choice.item.id === id) ?? crewChoices.find(choice => choice.item.id === id);
            if (choice) onChange(choice.value);
        },
    };
}
