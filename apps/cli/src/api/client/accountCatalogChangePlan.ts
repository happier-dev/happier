import { APPROVAL_PROFILE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { artifactKindsMayIncludeKindV1, readArtifactKindsChangeHintV1, type ChangeEntry } from '@happier-dev/protocol/changes';
import { launchProfileArtifactSharingAdapterV1 } from '@happier-dev/protocol/launchProfiles/launchProfileArtifactV1';
import { MCP_SERVER_CATALOG_ACCOUNT_KEY_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { isProfileCatalogAccountChangeEntityIdV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { parsePromptLibraryPhysicalKeyV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';

export const ACCOUNT_CATALOGS = [
    'promptLibrary', 'mcpServers', 'notificationChannels', 'profiles',
    'approvalProfiles', 'sessionApprovalConsents', 'providerConnections',
] as const;
export type AccountCatalog = typeof ACCOUNT_CATALOGS[number];

export function readAccountCatalogChangePlan(changes: readonly ChangeEntry[]): readonly AccountCatalog[] {
    const affected = new Set<AccountCatalog>();
    for (const change of changes) {
        if (change.kind === 'account') {
            if (parsePromptLibraryPhysicalKeyV1(change.entityId)) affected.add('promptLibrary');
            if (change.entityId === MCP_SERVER_CATALOG_ACCOUNT_KEY_V1) affected.add('mcpServers');
            if (change.entityId === NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1) affected.add('notificationChannels');
            if (isProfileCatalogAccountChangeEntityIdV1(change.entityId)) affected.add('profiles');
            if (change.entityId === PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1) affected.add('providerConnections');
        } else if (change.kind === 'artifact') {
            const hint = readArtifactKindsChangeHintV1(change.hint);
            if (artifactKindsMayIncludeKindV1(hint, [launchProfileArtifactSharingAdapterV1.kind])) affected.add('profiles');
            if (artifactKindsMayIncludeKindV1(hint, [APPROVAL_PROFILE_ARTIFACT_KIND_V1])) affected.add('approvalProfiles');
            if (artifactKindsMayIncludeKindV1(hint, [SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1])) affected.add('sessionApprovalConsents');
        }
    }
    return ACCOUNT_CATALOGS.filter(catalog => affected.has(catalog));
}
