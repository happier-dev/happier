import { buildCommittedLaunchMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import type { SessionStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import type { SessionMessageCollectBirthV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends';
import type { SessionSpawnNewHomeActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { buildAcpConfigOptionOverridesV1 } from '@happier-dev/protocol/sessions/metadata/overrides';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import {
    createPlainSessionOwnerMetadataEnvelopeV1,
    createSessionOwnerMetadataV1,
    projectSessionSharedMetadataV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { createOrRejoinLayout1SessionByTag } from '@/app/session/create/createOrRejoinLayout1SessionByTag';
import type { Layout1SessionCreateOutcome } from '@/app/session/create/layout1SessionRowWrite';
import {
    prepareLayout1SessionCreate,
    type Layout1SessionCreateRequest,
} from '@/app/session/create/prepareLayout1SessionCreate';

export function readHomeCloudLaunchToolPolicy(input: SessionSpawnNewHomeActionInputV2) {
    return {
        allowedTools: input.allowedTools ?? input.configuration?.allowedTools,
        unlistedTools: input.unlistedTools ?? input.configuration?.unlistedTools,
    };
}

export function buildHomeCloudLaunchMetadata(
    input: SessionSpawnNewHomeActionInputV2, descriptor: RuntimeDescriptorV1,
    providerSessionId?: string, accountSettings?: Readonly<Record<string, unknown>>, sessionMessageCollect?: SessionMessageCollectBirthV1,
    startSettingsApplied?: SessionStartSettingsV1,
) {
    const { configuration } = input;
    const requestedPermissionMode = input.permissionMode ?? configuration?.permissionIntent.value ?? undefined;
    const model = configuration?.model;
    const overrides = Object.fromEntries(Object.entries(configuration?.options ?? {}).map(([id, entry]) => [id, {
        value: entry.value, updatedAt: entry.updatedAtMs,
    }]));
    return buildCommittedLaunchMetadata({
        options: {
            directoryKind: input.directory.kind,
            runtimeDescriptorV1: descriptor,
            resume: providerSessionId,
            connectedServices: input.connectedServices,
            sessionMessageCollect,
            startSettingsApplied,
            initialTitle: input.title,
            permissionMode: requestedPermissionMode,
            permissionModeUpdatedAt: configuration?.permissionIntent.updatedAtMs,
            modelSelection: model?.value == null ? undefined : {
                v: 1,
                ref: {
                    agentTargetKey: buildBackendTargetKeyV2(input.agentTarget),
                    providerConnectionId: null,
                    modelId: model.value,
                },
                updatedAt: model.updatedAtMs,
            },
            sessionConfigOptionOverrides: Object.keys(overrides).length > 0
                ? buildAcpConfigOptionOverridesV1({
                    updatedAt: Object.values(overrides).reduce((latest, entry) => Math.max(latest, entry.updatedAt), 0),
                    overrides,
                }) : undefined,
            ...readHomeCloudLaunchToolPolicy(input),
        },
        agentModeId: configuration?.mode.value ?? undefined,
        agentModeUpdatedAt: configuration?.mode.updatedAtMs,
        accountSettings,
    });
}

/** Adapt admitted Home Start to the ordinary Layout 1 Session birth and tag-rejoin owner. */
export async function createHomeCloudSessionBirth(params: Readonly<{
    homeId: string;
    authentication: SessionAccessAuthentication;
    input: SessionSpawnNewHomeActionInputV2;
    descriptor: RuntimeDescriptorV1;
    providerSessionId?: string;
    accountSettings?: Readonly<Record<string, unknown>>;
    sessionMessageCollect?: SessionMessageCollectBirthV1;
    startSettingsApplied?: SessionStartSettingsV1;
    preparedSessionId?: string;
    brokerStart?: Readonly<{ operationId: string; localId: string; expiresAt: number }>;
    birth: Pick<Layout1SessionCreateRequest, 'accountId' | 'tag' | 'storagePolicy' | 'defaultAccountMode'
        | 'accountEncryptionMode' | 'originKind' | 'originSessionId' | 'workDepth'>;
}>): Promise<Layout1SessionCreateOutcome> {
    const { input, descriptor, providerSessionId, accountSettings } = params;
    const metadata = {
        ...buildHomeCloudLaunchMetadata(input, descriptor, providerSessionId, accountSettings,
            params.sessionMessageCollect, params.startSettingsApplied),
        ...(params.brokerStart ? {
            cloudBrokerStartOperationId: params.brokerStart.operationId,
            cloudBrokerStartLaunchV1: {
                localId: params.brokerStart.localId,
                expiresAt: params.brokerStart.expiresAt,
                providerEnvironment: input.configuration?.providerEnvironment,
                providerSessionResume: input.configuration?.providerSessionResume,
            },
        } : {}),
    };
    const ownerMetadata = createSessionOwnerMetadataV1({ metadata });
    if (!ownerMetadata.ok) return { kind: 'rejected', rejection: { reason: 'invalid-params' } };
    const preparation = prepareLayout1SessionCreate({
        ...params.birth,
        metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
        ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata.ownerMetadata),
        agentState: null,
        dataEncryptionKey: null,
        requestedEncryptionMode: 'plain',
        requestedStorageState: undefined,
        preparedFinalSessionId: params.preparedSessionId ?? input.initialTriggers?.preparedFinalSessionId,
        initialTriggers: input.initialTriggers?.definitions,
        recordAssociationKey: input.recordAssociationKey,
        organizationPlacement: input.organizationPlacement && {
            folderId: input.organizationPlacement.sectionId, tagIds: input.organizationPlacement.tagIds,
        },
    }, { hostedCloudHomeId: params.homeId });
    if (!preparation.ok) return { kind: 'rejected', rejection: preparation.rejection };
    return await createOrRejoinLayout1SessionByTag(preparation.prepared, params.authentication);
}
