import { type ProtocolSchemaOutput, defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion, GroupPrincipalRefV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';

import {
    DatabaseAgentAccessV1Schema,
    DatabaseConnectionTargetV1Schema,
    DatabaseEngineIdV1Schema,
    DatabaseManagedDeploymentTargetV1Schema,
    DatabaseTargetV1Schema,
    DatabaseTargetsConnectScopeV1Schema,
    DatabaseWorktreeTargetV1Schema,
} from '@happier-dev/plugin-sdk/database';

/** Value-free recovery offered with a refused native read when the selected target supports provider reads. */
export { DATABASE_PROVIDER_READ_RECOVERY_REASON_V1, readDatabaseProviderReadRecoveryDetailsV1 } from '@happier-dev/plugin-sdk/database';

/** Association operands only; Saved Secret bytes stay with the existing secret/admission owner. */
export const DatabaseTargetsConnectInputV1Schema = defineProtocolObject({
    scope: DatabaseTargetsConnectScopeV1Schema,
    target: DatabaseManagedDeploymentTargetV1Schema.optional(),
    savedSecretRef: defineProtocolString({ minLength: 1 }),
    /** Omitted, the connection carries its database's own name. */
    label: defineProtocolString({ minLength: 1 }).optional(),
}, { policy: 'closed' });
export type DatabaseTargetsConnectInputV1 = ProtocolSchemaOutput<typeof DatabaseTargetsConnectInputV1Schema>;

/** Value-free association from the owned Connection to its existing login. */
export const DatabaseConnectionSavedSecretReadResultV1Schema = defineProtocolObject({
    label: defineProtocolString().optional(),
    engine: DatabaseEngineIdV1Schema,
    secretId: defineProtocolString({ minLength: 1 }).optional(),
    sharedSecretRef: defineProtocolString({ minLength: 1 }).optional(),
    teamReadSecretRef: defineProtocolString({ minLength: 1 }).optional(),
    /** The Teams the owner shared this connection with. */
    teamIds: defineProtocolArray(defineProtocolString({ minLength: 1 })),
    groups: defineProtocolArray(GroupPrincipalRefV1ProtocolSchema).optional(),
}, { policy: 'closed' });

/** Whether the database now refuses a connection's Team read-only login; the shared Saved Secret is retired separately. */
export const DatabaseTeamLoginRetirementV1Schema = defineProtocolUnion([
    defineProtocolObject({ status: defineProtocolLiteral('disabled') }, { policy: 'closed' }),
    defineProtocolObject({
        status: defineProtocolLiteral('not_disabled'), code: defineProtocolLiteral('database_team_login_not_disabled'),
        /** What ends the login when a person runs it in the database. */
        statement: defineProtocolString({ minLength: 1 }).optional(),
    }, { policy: 'closed' }),
]);
export type DatabaseTeamLoginRetirementV1 = ProtocolSchemaOutput<typeof DatabaseTeamLoginRetirementV1Schema>;

/** Remove the connection row; a Team read-only login is retired first and its Saved Secret named for deletion. */
export const DatabaseTargetsForgetInputV1Schema = defineProtocolObject({ target: DatabaseConnectionTargetV1Schema }, { policy: 'closed' });
export type DatabaseTargetsForgetInputV1 = ProtocolSchemaOutput<typeof DatabaseTargetsForgetInputV1Schema>;
export const DatabaseTargetsForgetResultV1Schema = defineProtocolObject({
    ok: defineProtocolLiteral(true),
    sharedSecretRef: defineProtocolString({ minLength: 1 }).optional(),
    teamLogin: DatabaseTeamLoginRetirementV1Schema.optional(),
}, { policy: 'closed' });
export type DatabaseTargetsForgetResultV1 = ProtocolSchemaOutput<typeof DatabaseTargetsForgetResultV1Schema>;

/** Who sets this database's access (P3 §12). Machine-local targets carry their stored agent level; deployment
 * targets name the Environment whose `deployments.environments.update` is the one writer. `access` is the
 * requester's decision fold, never recomputed by surfaces. */
export const DatabaseAccessReadInputV1Schema = defineProtocolObject({ target: DatabaseTargetV1Schema }, { policy: 'closed' });
export type DatabaseAccessReadInputV1 = ProtocolSchemaOutput<typeof DatabaseAccessReadInputV1Schema>;
export { DatabaseAccessReadResultV1Schema, type DatabaseAccessReadResultV1 } from '@happier-dev/plugin-sdk/database';
/** The one writer of a Machine-local (worktree or manual) database's agent level. Environment access is written by the Environment. */
export const DatabaseAccessSetInputV1Schema = defineProtocolObject({
    target: defineProtocolUnion([DatabaseWorktreeTargetV1Schema, DatabaseConnectionTargetV1Schema]), agentAccess: DatabaseAgentAccessV1Schema,
}, { policy: 'closed' });
export type DatabaseAccessSetInputV1 = ProtocolSchemaOutput<typeof DatabaseAccessSetInputV1Schema>;
export const DatabaseAccessSetResultV1Schema = defineProtocolObject({ ok: defineProtocolLiteral(true), agentAccess: DatabaseAgentAccessV1Schema }, { policy: 'closed' });
export type DatabaseAccessSetResultV1 = ProtocolSchemaOutput<typeof DatabaseAccessSetResultV1Schema>;

export const DatabaseTargetsConnectInputV1ProtocolSchema = DatabaseTargetsConnectInputV1Schema;
export const DatabaseTargetsForgetInputV1ProtocolSchema = DatabaseTargetsForgetInputV1Schema;
export const DatabaseTargetsForgetResultV1ProtocolSchema = DatabaseTargetsForgetResultV1Schema;
export const DatabaseAccessReadInputV1ProtocolSchema = DatabaseAccessReadInputV1Schema;
export { DatabaseAccessReadResultV1Schema as DatabaseAccessReadResultV1ProtocolSchema } from '@happier-dev/plugin-sdk/database';
export const DatabaseAccessSetInputV1ProtocolSchema = DatabaseAccessSetInputV1Schema;
export const DatabaseAccessSetResultV1ProtocolSchema = DatabaseAccessSetResultV1Schema;
