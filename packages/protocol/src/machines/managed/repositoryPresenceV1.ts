import { z } from '../../zodRuntimePolicy.js';
import { ScmHostingRepositoryIdentityV1Schema } from '../../scm/hostingRepositoryIdentity.js';

/** Server-origin read for Pool locality; the admitted managed target owns filesystem access. */
export const MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1 = 'managed.repositoryPresence.read.v1';

export const ManagedRepositoryPresenceRequestV1Schema = z.strictObject({
    machineId: z.string().check(z.minLength(1)),
    managedId: z.string().check(z.minLength(1)),
    requesterAccountId: z.string().check(z.minLength(1)),
    repository: ScmHostingRepositoryIdentityV1Schema,
});

export const ManagedRepositoryPresenceResponseV1Schema = z.strictObject({
    status: z.enum(['present', 'absent', 'unavailable']),
});

export type ManagedRepositoryPresenceRequestV1 = z.infer<typeof ManagedRepositoryPresenceRequestV1Schema>;
export type ManagedRepositoryPresenceResponseV1 = z.infer<typeof ManagedRepositoryPresenceResponseV1Schema>;
