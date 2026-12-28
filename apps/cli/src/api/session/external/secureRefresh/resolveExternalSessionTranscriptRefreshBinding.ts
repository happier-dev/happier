import { ExternalSessionTranscriptRefreshBindingV1Schema } from '@happier-dev/protocol/sessions/external/secureRefreshV1';
import type { ExternalSessionTranscriptRefreshBindingV1 } from '@happier-dev/protocol';

import {
    resolveExternalSessionObservationLinkInput,
    type ExternalSessionObservationLinkInput,
} from '@/api/session/external/leases/resolveExternalSessionObservationLinkInput';
import { loadLinkedExternalSession, type LoadedLinkedExternalSession } from '@/api/session/external/takeover/loadLinkedExternalSession';
import type { DeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { readStoredCredentials } from '@/persistence';
import type { PluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';

type ExternalSessionTranscriptRefreshAuthority = Omit<
    ExternalSessionTranscriptRefreshBindingV1,
    'v' | 'cursorIdentity'
>;

export function deriveExternalSessionTranscriptRefreshCursorIdentity(params: Readonly<{
    deviceLocalSecretStorage: DeviceLocalSecretStorage;
    cursor: string;
    authority: ExternalSessionTranscriptRefreshAuthority;
}>): string {
    const { authority } = params;
    const commitment = JSON.stringify([
        'external_session_cursor_binding_v1',
        authority.machineId,
        authority.sessionId,
        authority.link.generation,
        authority.link.remoteSessionId,
        authority.source.qualifiedIdentity.v,
        authority.source.qualifiedIdentity.agent.pluginId,
        authority.source.qualifiedIdentity.agent.localId,
        authority.source.qualifiedIdentity.source.kind,
        authority.source.qualifiedIdentity.source.contractVersion,
        authority.source.generation,
        JSON.stringify(authority.sourceCustody),
        params.cursor,
    ]);
    return `external_session_cursor_binding_v1:${
        params.deviceLocalSecretStorage.deriveOpaqueIdentity({
            purpose: 'external_session_transcript_refresh_cursor',
            value: commitment,
        })
    }`;
}

export function buildExternalSessionTranscriptRefreshBinding(params: Readonly<{
    sessionId: string;
    cursor: string;
    linked: LoadedLinkedExternalSession;
    observation: ExternalSessionObservationLinkInput;
    deviceLocalSecretStorage: DeviceLocalSecretStorage;
}>): ExternalSessionTranscriptRefreshBindingV1 | null {
    if (!params.observation.sourceCustody) return null;
    const authority: ExternalSessionTranscriptRefreshAuthority = {
        machineId: params.linked.machineId,
        sessionId: params.sessionId,
        link: {
            generation: params.linked.linkGeneration,
            remoteSessionId: params.linked.remoteSessionId,
        },
        source: {
            qualifiedIdentity: params.observation.target.qualifiedLinkIdentity,
            generation: params.observation.resource.resourceKey,
        },
        sourceCustody: params.observation.sourceCustody,
    };
    return ExternalSessionTranscriptRefreshBindingV1Schema.parse({
        v: 1,
        ...authority,
        cursorIdentity: deriveExternalSessionTranscriptRefreshCursorIdentity({
            deviceLocalSecretStorage: params.deviceLocalSecretStorage,
            cursor: params.cursor,
            authority,
        }),
    });
}

export async function resolveExternalSessionTranscriptRefreshCurrentness(params: Readonly<{
    sessionId: string;
    cursor: string;
    deviceLocalSecretStorage?: DeviceLocalSecretStorage;
}>): Promise<Readonly<{
    binding: ExternalSessionTranscriptRefreshBindingV1;
    occurrenceId: PluginRuntimeOccurrenceId;
    linked: LoadedLinkedExternalSession;
}> | null> {
    if (!params.deviceLocalSecretStorage) return null;
    const credentials = await readStoredCredentials().catch(() => null);
    if (!credentials) return null;
    const loaded = await loadLinkedExternalSession({
        credentials,
        sessionId: params.sessionId,
        follow: true,
    }).catch(() => null);
    if (!loaded?.ok) return null;
    const observation = await resolveExternalSessionObservationLinkInput({
        linked: loaded.session,
        sessionId: params.sessionId,
    }).catch(() => null);
    if (!observation) return null;
    const binding = buildExternalSessionTranscriptRefreshBinding({
        sessionId: params.sessionId,
        cursor: params.cursor,
        linked: loaded.session,
        observation,
        deviceLocalSecretStorage: params.deviceLocalSecretStorage,
    });
    if (!binding) return null;
    return {
        binding,
        occurrenceId: observation.resource.occurrenceId as PluginRuntimeOccurrenceId,
        linked: loaded.session,
    };
}

export async function resolveExternalSessionTranscriptRefreshBinding(params: Readonly<{
    sessionId: string;
    cursor: string;
    deviceLocalSecretStorage?: DeviceLocalSecretStorage;
}>): Promise<ExternalSessionTranscriptRefreshBindingV1 | null> {
    return (await resolveExternalSessionTranscriptRefreshCurrentness(params))?.binding ?? null;
}
