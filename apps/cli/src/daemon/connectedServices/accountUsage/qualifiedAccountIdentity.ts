import type { QualifiedProviderAccountUsagePersistenceTarget } from './persistence';
import type { ConnectedServiceUsageSourceV1, QualifiedConnectedAccountCredentialSnapshotV4 } from '@happier-dev/protocol';

export { buildProviderAccountUsageIdentityFromQualifiedAccount,
    type QualifiedProviderAccountUsageIdentity } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

/** Preserve the exact credential/configuration basis admitted by the qualified reader. */
export function buildProviderAccountUsagePersistenceTargetFromQualifiedCredential(input: Readonly<{
    source: ConnectedServiceUsageSourceV1;
    snapshot: Extract<QualifiedConnectedAccountCredentialSnapshotV4, { revisionSemantics: 'revisioned' }>;
}>): QualifiedProviderAccountUsagePersistenceTarget {
    return {
        source: input.source.bindingKind === 'profile'
            ? { ref: input.snapshot.ref, bindingKind: 'account' }
            : { ref: input.snapshot.ref, bindingKind: 'group_member', groupId: input.source.groupId,
                ...(input.source.groupGeneration === undefined ? {} : { groupGeneration: input.source.groupGeneration }) },
        expectedCredentialRevision: input.snapshot.credentialRevision,
        expectedConfigurationRevision: input.snapshot.configurationRevision,
    };
}
