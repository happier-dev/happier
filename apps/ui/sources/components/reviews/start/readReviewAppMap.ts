import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { AppFeaturePageV1Schema, type AppFeaturePageV1 } from '@happier-dev/protocol/qa/appFeaturePageV1';
import { z } from 'zod/v4-mini';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { randomUUID } from '@/platform/randomUUID';
import { executeOriginalAccountMachineAction } from '@/sync/api/externalActionAccountTransport';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

const AppMapReadSchema = z.discriminatedUnion('state', [
    z.object({ state: z.literal('ready'), pages: z.array(AppFeaturePageV1Schema), unreadable: z.number() }),
    z.object({ state: z.literal('unavailable'), reason: z.enum(['no_checkout', 'unreadable']) }),
]);

export type ReviewAppFeaturePage = AppFeaturePageV1;

export async function readReviewAppMap(
    scope: ServerAccountScope,
    input: Readonly<{ workspaceId: string; machineId: string }>,
    signal: AbortSignal,
): Promise<z.infer<typeof AppMapReadSchema> | null> {
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    const result = await account.runPrepared(() => executeOriginalAccountMachineAction({
        account, requestId: randomUUID(), machineId: input.machineId, actionId: ACTION_INVOKE_ACTION_ID_V1,
        authority: 'present_user', signal,
        input: { action: { pluginId: 'happier.qa', localId: 'app-map/read' }, requiredReadOnly: true, input },
    })).finally(() => account.dispose());
    return result.ok ? AppMapReadSchema.parse(result.result) : null;
}
