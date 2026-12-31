import { projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot as projectSessionPurposeBindings } from '@happier-dev/cli-common/connectedAccounts';
import { ConnectedServiceCredentialRevisionV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import { readBuiltInLegacyConnectedAccountServiceKeyIngress } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { ConnectedAccountPurposeDeclarationV1, ConnectedAccountServiceKey, ConnectedServiceBindingsV2, ConnectedServiceId, PluginContributionIdentityV1, QualifiedConnectedAccountRef, QualifiedConnectedAccountPurposeBindingV1, QualifiedConnectedAccountRequestAuthUseV1 } from '@happier-dev/protocol';
import {
    ConnectedAccountRequestAuthError,
    type ConnectedAccountRequestAuthResolvedBinding,
} from './ConnectedAccountRequestAuthService';
import {
    resolveFirstPartyLegacyAgentConnectedAccountServiceId,
    resolveFirstPartyLegacyRequestAuthServiceId,
} from '@/plugins/projection/registry/connectedAccountPurposeCompatibility';
import {
    parseHttpHeadersRequestAuthMaterial,
} from './parseHttpHeadersRequestAuthMaterial';
import type { ConnectedAccountTeamDirectMaterialOrigin } from '../purposeBindings/ConnectedAccountPurposeBindingOwner';

export type QualifiedPurposeTeamDirectMaterialOrigin = ConnectedAccountTeamDirectMaterialOrigin;

/**
 * The sole compatibility map from the released service-keyed Connected Services namespace to the
 * qualified Connected Account namespace. New purpose bindings carry the qualified ref and this
 * adapter only translates at the legacy credential/projection boundary. It never selects or writes
 * a binding. Consumers are prepareConnectedAccountRequestAuthForSpawn,
 * prepareForegroundAdmission and startDaemonSessionControlRuntime; their released
 * service-keyed inputs meet qualified purposes at this ingress.
 * Remove each entry after the corresponding service-keyed Agent/session producers,
 * rollback readers, and persisted inputs leave the supported release frontier.
 */
export function resolveFirstPartyConnectedAccountServiceId(
    service: QualifiedConnectedAccountRef['service'],
): ConnectedServiceId | null {
    return resolveFirstPartyLegacyAgentConnectedAccountServiceId(service);
}

/**
 * Projects already-selected canonical qualified bindings into manifest-declared purposes. The
 * released service-keyed Agent/session shape is accepted only as a one-way fallback at this same
 * ingress; current consumers and persistence never write that scalar compatibility shape.
 */
export function projectConnectedServiceBindingsToQualifiedPurposeBindings(input: Readonly<{
    consumer: PluginContributionIdentityV1;
    declarations: readonly ConnectedAccountPurposeDeclarationV1[];
    bindings: ConnectedServiceBindingsV2;
}>): readonly QualifiedConnectedAccountPurposeBindingV1[] {
    return projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot(input).bindings;
}

export function projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot(
    input: Omit<Parameters<typeof projectSessionPurposeBindings>[0], 'resolveLegacyServiceId'>,
) {
    return projectSessionPurposeBindings({ ...input, resolveLegacyServiceId: resolveFirstPartyConnectedAccountServiceId });
}

type FirstPartyRequestAuthProjection = Readonly<{
    groups: readonly Readonly<{
        serviceId: ConnectedAccountServiceKey;
        groupId: string;
        activeProfileId: string | null;
        generation: number;
    }>[];
    resolveCredentialRevision: (
        serviceId: ConnectedAccountServiceKey,
        profileId: string,
    ) => string | null;
}>;

export function resolveFirstPartyConnectedAccountBinding(
    binding: QualifiedConnectedAccountPurposeBindingV1,
    projection: FirstPartyRequestAuthProjection,
): ConnectedAccountRequestAuthResolvedBinding | null {
    const service = binding.target.kind === 'account'
        ? binding.target.account.service
        : binding.target.service;
    const serviceId = resolveFirstPartyLegacyRequestAuthServiceId(service);
    if (!serviceId) return null;
    const serviceKey = readBuiltInLegacyConnectedAccountServiceKeyIngress(serviceId);
    if (!serviceKey) return null;

    if (binding.target.kind === 'account') {
        const credentialRevision = projection.resolveCredentialRevision(
            serviceKey,
            binding.target.account.accountId,
        );
        const parsedRevision = ConnectedServiceCredentialRevisionV1Schema.safeParse(credentialRevision);
        if (!parsedRevision.success) return null;
        return Object.freeze({
            account: Object.freeze({
                service: Object.freeze({ ...binding.target.account.service }),
                accountId: binding.target.account.accountId,
            }),
            credentialRevision: parsedRevision.data,
        });
    }

    const groupTarget = binding.target;
    const group = projection.groups.find((candidate) => (
        candidate.serviceId === serviceKey
        && candidate.groupId === groupTarget.groupId
    ));
    if (!group?.activeProfileId) return null;
    const credentialRevision = projection.resolveCredentialRevision(
        serviceKey,
        group.activeProfileId,
    );
    const parsedRevision = ConnectedServiceCredentialRevisionV1Schema.safeParse(credentialRevision);
    if (!parsedRevision.success) return null;
    return Object.freeze({
        account: Object.freeze({
            service: Object.freeze({ ...groupTarget.service }),
            accountId: group.activeProfileId,
        }),
        credentialRevision: parsedRevision.data,
        group: Object.freeze({
            groupId: group.groupId,
            generation: group.generation,
        }),
    });
}

type ConnectedAccountRequestAuthEstablishedMaterializer = Readonly<{
    invokeWithReceipt(input: Readonly<{
        account: QualifiedConnectedAccountRef;
        operation: Readonly<{
            kind: 'materialize';
            request: QualifiedConnectedAccountRequestAuthUseV1['materialization'];
        }>;
        signal?: AbortSignal;
    }>): Promise<Readonly<{
        result: unknown;
        basis: Readonly<{
            credentialRevision: string;
            isCurrent(): boolean;
        }>;
    }>>;
}>;

export async function materializeFirstPartyConnectedAccountHeaders(input: Readonly<{
    resolved: ConnectedAccountRequestAuthResolvedBinding;
    materialization: QualifiedConnectedAccountRequestAuthUseV1['materialization'];
    signal?: AbortSignal;
    establishedRuntimeOwner?: ConnectedAccountRequestAuthEstablishedMaterializer;
}>): Promise<Readonly<{
    headers: Readonly<Record<string, string>>;
    facts: Readonly<Record<string, string | number | boolean>>;
    expiresAt?: number;
}>> {
    input.signal?.throwIfAborted();
    if (!input.establishedRuntimeOwner) {
        throw new ConnectedAccountRequestAuthError('request_auth_credential_unavailable', { causeCode: 'request_auth_established_runtime_unavailable' });
    }
    const invocation = await input.establishedRuntimeOwner.invokeWithReceipt({
        account: input.resolved.account,
        operation: Object.freeze({
            kind: 'materialize' as const,
            request: input.materialization,
        }),
        ...(input.signal ? { signal: input.signal } : {}),
    });
    input.signal?.throwIfAborted();
    if (
        invocation.basis.credentialRevision
            !== input.resolved.credentialRevision
        || !invocation.basis.isCurrent()
    ) {
        throw new ConnectedAccountRequestAuthError('request_auth_credential_unavailable', { causeCode: 'request_auth_credential_superseded' });
    }
    return parseHttpHeadersRequestAuthMaterial(
        input.materialization,
        invocation.result,
    );
}
