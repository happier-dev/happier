import { readCrewRecipientChoicesForIdV1 } from '@happier-dev/protocol/account/settings/accountSettings';
import { z } from 'zod/mini';

import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { settingsParse } from '@/sync/domains/settings/settings';
import { createPersistentUiState, usePersistentUiStateValue } from '@/sync/domains/state/persistentUiState';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

export type SavedCrewRecipientTarget = Readonly<{ scope: ServerAccountScope; crewId: string }>;
const softwareChoicesSchema = z.array(z.strictObject({ key: z.string(), action: z.enum(['install', 'skip']) }));
type SoftwareChoices = z.infer<typeof softwareChoicesSchema>;
export type CrewRecipientChoice = Readonly<{ kind: 'mcpServer'; key: string; serverId: string }>
    | Readonly<{ kind: 'software'; machineId: string; choices: SoftwareChoices }>;

const softwareProgress = createPersistentUiState('crew-software-progress-v1', value => softwareChoicesSchema.safeParse(value).data);

export function readCrewSoftwareProgress(target: SavedCrewRecipientTarget, machineId: string) {
    return softwareProgress.read(serverAccountScopedResourceKey(target.scope, target.crewId, machineId));
}

export function useCrewSoftwareProgress(scope: ServerAccountScope | null, crewId: string | null, machineId: string | null) {
    return usePersistentUiStateValue(softwareProgress,
        scope && crewId && machineId ? serverAccountScopedResourceKey(scope, crewId, machineId) : null);
}

export async function saveCrewRecipientChoices(target: SavedCrewRecipientTarget, change: CrewRecipientChoice) {
    if (change.kind === 'software') {
        const { machineId, choices } = change;
        const key = serverAccountScopedResourceKey(target.scope, target.crewId, machineId);
        const changedKeys = new Set(choices.map(choice => choice.key));
        const retained = (softwareProgress.readStrict(key) ?? []).filter(choice => !changedKeys.has(choice.key));
        softwareProgress.set(key, [...retained, ...choices]);
        return;
    }
    const account = await captureLazyActionAccountContext(target.scope.serverId, undefined, undefined, target.scope);
    try {
        await account.mutateRawSettings(raw => {
            const byCrew = settingsParse(raw).crewRecipientChoicesV1;
            const mcpServers = readCrewRecipientChoicesForIdV1(byCrew, target.crewId)?.mcpServers ?? [];
            const { key, serverId } = change;
            return { ...raw, crewRecipientChoicesV1: { ...byCrew, [target.crewId]: {
                mcpServers: [...mcpServers.filter(choice => choice.key !== key), { key, serverId }],
            } } };
        });
    } finally { account.dispose(); }
}
