import { z } from 'zod/mini';
import { BrokerPermissionPublicKeyV1Schema, BrokerPermissionRefV1Schema } from '@happier-dev/protocol/broker/brokerPermissionReferenceV1';
import { BrokerEntrySuccessV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';
import {
    TeamComputeStartPermissionPrepareInputV1Schema, TeamComputeStartPermissionsInputV1Schema,
} from '@happier-dev/protocol/machines/managed/homeComputeV1';

export const BROKER_TEAM_COMPUTE_PERMISSIONS_PATH = '/v1/private/broker/team-compute/start-permissions';
const entryDigest = () => BrokerEntrySuccessV1Schema.shape.entryDigest;
const accountId = () => z.string().check(z.minLength(1));

export const BrokerTeamComputePermissionRequestV1Schema = z.union([
    z.extend(TeamComputeStartPermissionPrepareInputV1Schema, {
        kind: z.literal('prepare'), ownerAccountId: accountId(), accountIds: z.array(accountId()), entryDigest: z.optional(entryDigest()),
    }),
    z.extend(TeamComputeStartPermissionsInputV1Schema, { kind: z.literal('enroll'), ownerAccountId: accountId() }),
    z.strictObject({
        kind: z.literal('withdraw'), teamId: TeamComputeStartPermissionPrepareInputV1Schema.shape.teamId,
        entryDigests: z.optional(z.array(entryDigest()).check(z.minLength(1))),
        accountIds: z.optional(z.array(accountId()).check(z.minLength(1))),
    }),
]);

export const BrokerTeamComputePermissionPreparationResultV1Schema = z.strictObject({
    ok: z.literal(true),
    pins: z.array(z.strictObject({
        accountId: accountId(), previousPermission: BrokerPermissionRefV1Schema,
        previousSigningPublicKey: BrokerPermissionPublicKeyV1Schema, current: z.optional(BrokerPermissionRefV1Schema),
    })),
});
