import { openXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import type { MachineInstallationIdentityV1 } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { z } from 'zod/mini';
import { TeamCredentialConnectedAccountSourceBindingV1Schema, TeamCredentialConnectedPoolSourceBindingV1Schema } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { projectComparableQuotaContribution, readQuotaRefusal } from '@happier-dev/protocol/connect/connectedServiceComparableQuota';
import type { ProviderBrokerQuotaAdmissionResponseV4, ProviderBrokerQuotaProjectionV4, SignedProviderBrokerQuotaRouteGrantV4, WithBrokerQuotaFreshness } from '@happier-dev/protocol/providers/brokerRouteGrantV1';

import { createProviderAccountUsageRecoveryReader } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { readQualifiedConnectedAccountGroupV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { readProviderAccountUsageQuotaV4 } from '@/daemon/connectedServices/accountUsage/readQuota';
import { withInstallationXWingIdentity } from '@/daemon/externalActions/openInstalledControllerCodec';
import type { StoredCredentials } from '@/persistence';
import { TeamCredentialShareRefusedError, type TeamCredentialShareAdmission } from './teamCredentialShareAdmission';

const QuotaSources = z.array(z.strictObject({ teamId: z.string(), resourceId: z.string(), source: z.discriminatedUnion('kind', [
    TeamCredentialConnectedAccountSourceBindingV1Schema, TeamCredentialConnectedPoolSourceBindingV1Schema,
]) })).check(z.minLength(1));

export function createTeamCredentialQuotaContributionReader(input: Readonly<{
    credentials: StoredCredentials;
    admit(authority: SignedProviderBrokerQuotaRouteGrantV4, signal: AbortSignal): Promise<ProviderBrokerQuotaAdmissionResponseV4>;
    readInstallation(): Pick<MachineInstallationIdentityV1, 'installationId' | 'publicKey'> | null;
    shareAdmission: Pick<TeamCredentialShareAdmission, 'admit'>;
    now?: () => number;
}>) {
    return async ({ authority, signal }: Readonly<{
        authority: SignedProviderBrokerQuotaRouteGrantV4;
        signal: AbortSignal;
    }>): Promise<WithBrokerQuotaFreshness<ProviderBrokerQuotaProjectionV4>> => {
        signal.throwIfAborted();
        const { quotaLimitSelection } = authority.payload;
        try {
            const admission = await input.admit(authority, signal);
            if (!admission.ok) return admission;
            const installation = input.readInstallation();
            if (!installation) return { ok: false, reasonCode: 'quota_unavailable' };
            const material = await withInstallationXWingIdentity(installation, opener => openXWingBoxV1({
                ...opener, envelope: Buffer.from(admission.sealedSources, 'base64'),
                purpose: 'team-credential', context: new TextEncoder().encode(authority.payload.grantId),
            }));
            if (!material) return { ok: false, reasonCode: 'quota_unavailable' };
            const decoded = (() => {
                try { return QuotaSources.safeParse(JSON.parse(new TextDecoder().decode(material))); }
                finally { material.fill(0); }
            })();
            if (!decoded.success) return { ok: false, reasonCode: 'quota_unavailable' };
            const storage = await resolveCliAccountContentStorageContext({ credentials: input.credentials, usage: 'identity', signal });
            if (storage.mode !== 'e2ee') return { ok: false, reasonCode: 'quota_unavailable' };
            const recoveryReader = createProviderAccountUsageRecoveryReader(storage.readPredecessorHistory);
            const nowMs = input.now?.() ?? Date.now();
            const readingsBySource = await Promise.all(decoded.data.map(async ({ teamId, resourceId, source }) => {
                const share = await input.shareAdmission.admit({ teamId, resourceId, source, route: 'brokered' }).catch((error: unknown) => {
                    if (error instanceof TeamCredentialShareRefusedError) return null;
                    throw error;
                });
                if (!share) return [];
                const group = source.kind === 'connected_pool'
                    ? await readQualifiedConnectedAccountGroupV4({
                        token: input.credentials.token, group: { service: source.target.service, groupId: source.target.groupId }, signal,
                    }) : null;
                if (source.kind === 'connected_pool' && (!group || group.incarnation !== source.poolIncarnation)) return [];
                const usageSources = source.kind === 'connected_account'
                    ? [{ ref: source.target.account }]
                    : (group?.members ?? []).flatMap(member => member.enabled && 'connectedAccountId' in member
                        ? [{ ref: { service: source.target.service, accountId: member.connectedAccountId },
                            quotaRefusal: readQuotaRefusal(member.state) }] : []);
                return await Promise.all(usageSources.filter(({ ref }) => share.names(ref)).map(async ({ ref, ...refusal }) => {
                    // An account's usage is published for the account, whichever pools it is in.
                    const result = await readProviderAccountUsageQuotaV4({ source: { ref, bindingKind: 'account' } }, {
                        credentials: input.credentials, accountMode: storage.mode, material: storage.material,
                        recoveryReader, signal, nowMs, includePendingWork: false,
                        ...(source.kind === 'connected_account' ? { expectedCredentialIncarnation: source.credentialIncarnation } : {}),
                    });
                    return result.current ? [{
                        account: ref,
                        snapshot: result.current,
                        ...refusal,
                        meters: result.current.meters,
                    }] : [];
                }));
            })).finally(recoveryReader.dispose);
            signal.throwIfAborted();
            const contribution = projectComparableQuotaContribution(readingsBySource.flat(2), nowMs, quotaLimitSelection);
            return contribution.windows.length > 0 ? { ok: true, ...contribution } : { ok: false, reasonCode: 'quota_unavailable' };
        } catch {
            signal.throwIfAborted();
            return { ok: false, reasonCode: 'quota_unavailable' };
        }
    };
}
