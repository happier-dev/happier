import { createHomeAdministrationRead } from '@/sync/engine/home/governance/homeAdministrationReads';
import { readHomeCompute } from '@/sync/ops/home/homeComputeOperations';
import {
    isHomeAdministrationAccountChange,
    subscribeHomeAccountChange,
    type HomeAccountChangeEvent,
} from '@/sync/runtime/orchestration/homeAccountChange';

function isHomeComputeAccountChange(event: HomeAccountChangeEvent): boolean {
    if (event.settingsDocumentChange === 'only') return false;
    // An owner who also owns the computer already receives its managed Machine change.
    return isHomeAdministrationAccountChange(event) || event.managedMachineInventoryAffect === true;
}

export function subscribeHomeComputeChange(serverId: string, onChange: () => void): () => void {
    return subscribeHomeAccountChange(event => {
        if (isHomeComputeAccountChange(event)) onChange();
    }, { serverIds: [serverId], includeCatchUpPending: 'recovery' });
}

/** The providers a Home makes cloud computers with, their use this month and who may use them, as its owner manages them. */
export const homeComputeRead = createHomeAdministrationRead(({ scope, signal }) => readHomeCompute({ scope, signal }), {
    matchesWake: isHomeComputeAccountChange,
});
