import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ReviewTryItComparisonAddressV1Schema, ReviewTryItStepRefV1Schema } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { z } from 'zod/v4-mini';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { randomUUID } from '@/platform/randomUUID';
import { executeOriginalAccountMachineAction } from '@/sync/api/externalActionAccountTransport';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

// U8 wire shape while the app-map producer is being integrated.
const AppFeaturePageSchema = z.object({
    name: z.string().check(z.minLength(1)),
    title: z.string().check(z.minLength(1)),
    group: z.optional(z.string()),
    order: z.optional(z.number()),
    worksWhen: z.optional(z.string()),
    notReached: z.optional(z.string()),
    way: z.array(z.string()),
    alsoTry: z.optional(z.string()),
    picture: z.optional(z.object({ file: z.string(), date: z.optional(z.string()) })),
    tests: z.array(z.object({ path: z.string(), title: z.string() })),
    recording: z.optional(z.union([ReviewTryItStepRefV1Schema, ReviewTryItComparisonAddressV1Schema])),
});

const AppMapReadSchema = z.discriminatedUnion('state', [
    z.object({ state: z.literal('ready'), pages: z.array(AppFeaturePageSchema), unreadable: z.number() }),
    z.object({ state: z.literal('unavailable'), reason: z.enum(['no_checkout', 'unreadable']) }),
]);

export type ReviewAppFeaturePage = z.infer<typeof AppFeaturePageSchema>;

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
