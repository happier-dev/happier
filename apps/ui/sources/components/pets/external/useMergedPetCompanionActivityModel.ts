import * as React from 'react';

import {
    mergeUnifiedPetCompanionActivityModel,
    type PetCompanionActivityModel,
} from '@/components/pets/activity';

import { useExternalSourcesActivityItems } from './useExternalSourcesActivityItems';

/**
 * Merge the managed Happier activity model with external read-only source
 * capsules from the local daemon. Managed native events stay authoritative
 * when both report the same machine/source/native-session/run identity.
 */
export function useMergedPetCompanionActivityModel(
    managedActivity: PetCompanionActivityModel,
    options?: Readonly<{
        dismissedTrayItemKeys?: ReadonlySet<string> | readonly string[];
        includeExternalSources?: boolean;
    }>,
): PetCompanionActivityModel {
    const external = useExternalSourcesActivityItems({
        enabled: options?.includeExternalSources !== false,
    });
    return React.useMemo(
        () => mergeUnifiedPetCompanionActivityModel({
            managedItems: managedActivity.trayItems,
            externalItems: external.items,
            dismissedTrayItemKeys: options?.dismissedTrayItemKeys,
            fallbackSessionId: managedActivity.sessionId,
        }),
        [
            external.items,
            managedActivity.sessionId,
            managedActivity.trayItems,
            options?.dismissedTrayItemKeys,
        ],
    );
}
