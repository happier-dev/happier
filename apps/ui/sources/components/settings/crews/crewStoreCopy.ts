import type { RegistryItemPointerV1 } from '@happier-dev/protocol/registries';

import type { CapabilityAddModalConfig } from '@/components/capabilities/add/CapabilityAddModal';
import { t } from '@/text';

import type { CrewSummary } from './crewEditorActions';
import { readCrewOwnership } from './crewOwnerGroups';

function listingKey({ sourceId, itemId }: Pick<RegistryItemPointerV1, 'sourceId' | 'itemId'>): string {
    return JSON.stringify([sourceId, itemId]);
}

export function indexCrewStoreCopies(saved: readonly CrewSummary[]) {
    const copiesByItem = new Map<string, CrewSummary[]>();
    for (const crew of saved) {
        const source = crew.storeCopy?.lineage.source;
        if (!source || !readCrewOwnership(crew).yours) continue;
        const key = listingKey(source);
        const copies = copiesByItem.get(key);
        if (copies) copies.push(crew);
        else copiesByItem.set(key, [crew]);
    }
    return copiesByItem;
}

export function matchCrewStoreCopy(copiesByItem: ReturnType<typeof indexCrewStoreCopies>, pointer: RegistryItemPointerV1) {
    const copies = copiesByItem.get(listingKey(pointer));
    const exact = copies?.find(crew => crew.storeCopy?.lineage.source.version === pointer.version);
    return { copy: exact ?? copies?.[0], updateAvailable: !exact && Boolean(copies?.length) };
}

type PrimaryAction = ReturnType<CapabilityAddModalConfig<unknown>['detailFooter']>['primary'];

export function crewStoreCopyActions(
    copy: CrewSummary, updateAvailable: boolean, own: PrimaryAction, openCopy: () => void,
) {
    const open = { label: t('crews.openNamed', { name: copy.name }), onPress: async () => {
        openCopy();
        return null;
    } };
    const [primary, other] = updateAvailable ? [own, open] : [open, own];
    return { primary, other, hint: t(updateAvailable ? 'crews.newerHint' : 'crews.alreadyYours') };
}
