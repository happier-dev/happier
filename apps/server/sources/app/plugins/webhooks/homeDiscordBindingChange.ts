import { publishHomeWorkerWake } from '@/app/workers/homeWorkerWake';
import { afterTx, type Tx } from '@/storage/inTx';

import { DISCORD_SHARED_INSTALLATION_SETUP_KIND_V1 } from './routingKind';

/** Notify gateway workers after a shared binding has been added or withdrawn. */
export function publishHomeDiscordBindingChangeAfterCommit(tx: Tx, changedSetupKinds: readonly (string | null)[]): void {
    if (changedSetupKinds.includes(DISCORD_SHARED_INSTALLATION_SETUP_KIND_V1)) {
        afterTx(tx, () => publishHomeWorkerWake('discord'));
    }
}
