import { sealRestrictedReviewBirthV1, type RestrictedReviewBirthV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

import { waitForAccountPqSelfEnrollment } from '@/auth/flows/accountPqSelfEnrollment';
import { readAccountResourceSealCurrentness } from './account/readAccountResourceSealRecipient';

export async function createGuestReviewBirth(input: Readonly<{
    contentRoot: Uint8Array;
    dataKey: Uint8Array;
    randomBytes: (length: number) => Uint8Array;
    request: (path: string, init?: RequestInit) => Promise<Response>;
    homeId: string;
    accountId: string;
    signal?: AbortSignal;
    assertCurrent?: () => void;
}>): Promise<RestrictedReviewBirthV1> {
    await waitForAccountPqSelfEnrollment({ serverId: input.homeId, accountId: input.accountId }, { signal: input.signal });
    const currentness = await readAccountResourceSealCurrentness(input);
    const birth = await sealRestrictedReviewBirthV1({ ...input, currentness });
    input.assertCurrent?.();
    input.signal?.throwIfAborted();
    return birth;
}
