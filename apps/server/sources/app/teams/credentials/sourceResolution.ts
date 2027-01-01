import { isBrokerTypedAccountModeV1 } from '@/app/deployments/privateBroker/privateBrokerTypedAccountMode';
import type { ConnectedAccountDirectExportProjectionV1 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import type { QualifiedConnectedAccountServiceRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import { computeTeamCredentialSourceMemberKeyV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { TeamCredentialSourceBindingV1Schema } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import type { TeamCredentialSavedSecretSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import type { HostedDeploymentBrokerSavedSecretPin } from '@/app/account/savedSecrets/savedSecretResourceService';
import type { QualifiedConnectedAccountSourceIdentity } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import type { QualifiedConnectedAccountGroupSourceSnapshot } from '@/app/api/routes/connect/qualifiedConnectedAccounts/groupRepository';

type DirectExportSupport = "supported" | "mixed" | "unsupported";

type TeamCredentialSourceAuthentication = Readonly<{
    /** Authentication is independent of source lifetime and Direct-material currentness. */
    authenticationFailure?: typeof CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired;
}>;

export function projectTeamCredentialSourceAuthentication(
    status: QualifiedConnectedAccountSourceIdentity["status"] | undefined,
): TeamCredentialSourceAuthentication {
    return status === "needs_reauth"
        ? { authenticationFailure: CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.connectedServiceCredentialReconnectRequired }
        : {};
}

export function isSavedDeploymentShareDelivery(input: {
    teamId: string | null;
    brokerPlacement: unknown;
    deliveryPolicy: { preferredAllowedModes: readonly string[] };
    sessionUsePolicy: string;
    requestPolicy: unknown;
}): boolean {
    const { preferredAllowedModes } = input.deliveryPolicy;
    return input.teamId !== null && input.brokerPlacement === null && input.requestPolicy === null
        && input.sessionUsePolicy === 'personal_allowed' && preferredAllowedModes.length === 1 && preferredAllowedModes[0] === 'brokered';
}

export type TeamCredentialResourceSourceCurrentness =
    | Readonly<{ kind: 'saved_secret'; pin: HostedDeploymentBrokerSavedSecretPin }>
    | Readonly<{
        kind: "provider_connection";
        connectionId: string;
        connectionSecurityFingerprint: string;
        credentialSlotId: string;
    }>
    | Readonly<{
        kind: "connected_account";
        identity: QualifiedConnectedAccountSourceIdentity;
    }>
    | Readonly<{
        kind: "connected_pool";
        snapshot: QualifiedConnectedAccountGroupSourceSnapshot;
    }>;

export type TeamCredentialResourceSourceResolution =
    | Readonly<{
        status: "current";
        /** Opaque member attribution only when this source binding itself proves one exact member. */
        usageSourceMemberKey: string | null;
        brokerHeldDirect?: true;
        directExportSupport: DirectExportSupport;
        directExportFailure?: ConnectedAccountDirectExportProjectionV1['directExportFailure'];
        requestPolicyCurrentness: TeamCredentialResourceSourceCurrentness;
        metadata:
            | Readonly<{ kind: 'saved_secret' }>
            | Readonly<{
                kind: "connected_account" | "connected_pool";
                service: QualifiedConnectedAccountServiceRef;
            }>
            | Readonly<{
                kind: "provider_connection";
                connectionId: string;
                connectionSecurityFingerprint: string;
                credentialSlotId: string;
            }>;
    }> & TeamCredentialSourceAuthentication
    | Readonly<{
        status: "unavailable";
        reason: "invalid_source_binding" | "source_missing" | "source_changed";
    }>;

export function projectTeamCredentialBrokerAccountSource(source: TeamCredentialResourceSourceResolution) {
    if (source.status !== "current" || source.requestPolicyCurrentness.kind !== "connected_account"
        || source.requestPolicyCurrentness.identity.secretLocation !== 'broker' || !source.usageSourceMemberKey) return null;
    return {
        sourceMemberKey: source.usageSourceMemberKey,
        sourceVersion: source.requestPolicyCurrentness.identity.credentialRevision,
        permissionVersionBound: source.brokerHeldDirect === true,
        credentialIncarnation: source.requestPolicyCurrentness.identity.incarnation,
    };
}

export function projectTeamCredentialBrokerPersonSource(source: TeamCredentialResourceSourceResolution) {
    if (source.status === 'current' && source.requestPolicyCurrentness.kind === 'saved_secret' && source.usageSourceMemberKey) {
        return {
            sourceMemberKey: source.usageSourceMemberKey,
            sourceVersion: source.requestPolicyCurrentness.pin.entryDigest,
            permissionVersionBound: true,
            pin: source.requestPolicyCurrentness.pin,
        };
    }
    return projectTeamCredentialBrokerAccountSource(source);
}

export function projectSavedSecretSourceResolution(
    source: TeamCredentialSavedSecretSourceBindingV1, pin: HostedDeploymentBrokerSavedSecretPin | null,
): TeamCredentialResourceSourceResolution {
    if (!pin) return { status: 'unavailable', reason: 'source_changed' };
    return {
        status: 'current', directExportSupport: 'unsupported',
        usageSourceMemberKey: projectTeamCredentialUsageSourceMemberKey(source),
        requestPolicyCurrentness: { kind: 'saved_secret', pin }, metadata: { kind: 'saved_secret' },
    };
}

type TeamCredentialSourceBinding = ReturnType<
    typeof TeamCredentialSourceBindingV1Schema.parse
>;
type ConnectedAccountSourceBinding = Extract<
    TeamCredentialSourceBinding,
    { kind: "connected_account" }
>;
type ConnectedPoolSourceBinding = Extract<
    TeamCredentialSourceBinding,
    { kind: "connected_pool" }
>;

/** Usage can attribute the exact admitted source without acquiring it again. */
export function projectTeamCredentialUsageSourceMemberKey(source: TeamCredentialSourceBinding): string | null {
    if (source.kind === 'saved_secret') return computeCanonicalDomainSeparatedDigest(
        'happier.team-credential-saved-secret-member.v1', [source.resourceId],
    );
    if (source.kind === "connected_pool") return null;
    return computeTeamCredentialSourceMemberKeyV1(source.kind === "connected_account" ? {
        kind: "connected_account",
        service: source.target.account.service,
        connectedAccountId: source.target.account.accountId,
    } : {
        kind: "provider_credential_slot",
        connectionId: source.connectionId,
        credentialSlotId: source.credentialSlotId,
    });
}

export function readConnectedAccountSourceDirectExport(
    source: ConnectedAccountSourceBinding,
    current: QualifiedConnectedAccountSourceIdentity,
): Pick<QualifiedConnectedAccountSourceIdentity, 'directExportContract' | 'contributionContractVersion' | 'directExportFailure'> | null {
    // A Provider purpose shares scoped inference through the broker. An Account
    // export contract cannot authorize exporting its credential for that purpose.
    return source.providerPurpose === undefined ? current : null;
}

export function projectBrokerHeldTeamCredentialDirectSource(
    source: ConnectedAccountSourceBinding,
    identity: QualifiedConnectedAccountSourceIdentity,
) {
    if (source.providerPurpose !== undefined || identity.secretLocation !== 'broker'
        || !isBrokerTypedAccountModeV1(source.target.account.service, identity.authenticationModeId)) return null;
    return {
        status: 'current' as const,
        sourceMember: { kind: 'connected_account' as const, service: source.target.account.service,
            connectedAccountId: source.target.account.accountId },
        sourceCredentialIncarnation: identity.incarnation,
        sourceVersion: identity.credentialRevision,
        directExportSupport: 'supported' as const,
        brokerHeld: true as const,
    };
}

export function projectConnectedAccountSourceResolution(
    source: ConnectedAccountSourceBinding,
    current: QualifiedConnectedAccountSourceIdentity | null,
): TeamCredentialResourceSourceResolution {
    if (!current) return { status: "unavailable", reason: "source_missing" };
    if (current.incarnation !== source.credentialIncarnation) {
        return { status: "unavailable", reason: "source_changed" };
    }
    const directExport = readConnectedAccountSourceDirectExport(source, current);
    const brokerHeldDirect = projectBrokerHeldTeamCredentialDirectSource(source, current) !== null;
    return {
        status: "current",
        ...projectTeamCredentialSourceAuthentication(current.status),
        ...(brokerHeldDirect ? { brokerHeldDirect: true as const } : {}),
        directExportSupport: brokerHeldDirect || (directExport?.directExportContract != null
            && directExport.contributionContractVersion !== null) ? "supported" : "unsupported",
        ...(!brokerHeldDirect && directExport?.directExportFailure ? { directExportFailure: directExport.directExportFailure } : {}),
        requestPolicyCurrentness: { kind: "connected_account", identity: current },
        usageSourceMemberKey: projectTeamCredentialUsageSourceMemberKey(source),
        metadata: {
            kind: source.kind,
            service: source.target.account.service,
        },
    };
}

type PoolSourceMember = QualifiedConnectedAccountGroupSourceSnapshot["members"][number];
type ConnectedPoolAccountSourceMember = Extract<PoolSourceMember, { account: unknown }>;
type DirectPoolSourceMember = ConnectedPoolAccountSourceMember & Readonly<{ credentialRevision: string }>;

export function filterTeamCredentialDirectPoolMembers(members: readonly PoolSourceMember[]): DirectPoolSourceMember[] {
    return members.filter((member): member is DirectPoolSourceMember => (
        member.enabled
        && "account" in member
        && member.credentialRevision !== null
        && member.directExportContract !== null
        && member.contributionContractVersion !== null
    ));
}

export function projectConnectedPoolSourceResolution(
    source: ConnectedPoolSourceBinding,
    current: QualifiedConnectedAccountGroupSourceSnapshot | null,
): TeamCredentialResourceSourceResolution {
    // Health-triggered rotation commits at the daemon's switch coordinator.
    // Project the actual active member until that commit; readers never pick a backup.
    if (!current) return { status: "unavailable", reason: "source_missing" };
    if (current.incarnation !== source.poolIncarnation) {
        return { status: "unavailable", reason: "source_changed" };
    }
    const enabled = current.members.filter(member => member.enabled);
    const exporting = filterTeamCredentialDirectPoolMembers(enabled);
    const supported = exporting.length;
    const directExportSupport: DirectExportSupport = supported === 0
        ? "unsupported"
        : supported === enabled.length ? "supported" : "mixed";
    const active = enabled.find((member): member is ConnectedPoolAccountSourceMember =>
        "account" in member && member.account.accountId === current.activeConnectedAccountId);
    return {
        status: "current",
        ...projectTeamCredentialSourceAuthentication(active?.status),
        directExportSupport,
        ...(exporting.length > 0 && exporting.every(member => member.directExportFailure !== undefined)
            ? { directExportFailure: exporting[0]!.directExportFailure } : {}),
        requestPolicyCurrentness: { kind: "connected_pool", snapshot: current },
        usageSourceMemberKey: projectTeamCredentialUsageSourceMemberKey(source),
        metadata: {
            kind: source.kind,
            service: source.target.service,
        },
    };
}

export function projectProviderConnectionSourceResolution(
    source: Extract<TeamCredentialSourceBinding, { kind: "provider_connection" }>,
): TeamCredentialResourceSourceResolution {
    // Provider Settings may be E2EE, so the Home deliberately retains only
    // the source owner's opaque currentness snapshot. The canonical Provider
    // owner on the exact broker Machine re-resolves private material.
    return {
        status: "current",
        directExportSupport: "supported",
        requestPolicyCurrentness: {
            kind: "provider_connection",
            connectionId: source.connectionId,
            connectionSecurityFingerprint: source.connectionSecurityFingerprint,
            credentialSlotId: source.credentialSlotId,
        },
        usageSourceMemberKey: projectTeamCredentialUsageSourceMemberKey(source),
        metadata: {
            kind: source.kind,
            connectionId: source.connectionId,
            connectionSecurityFingerprint: source.connectionSecurityFingerprint,
            credentialSlotId: source.credentialSlotId,
        },
    };
}
