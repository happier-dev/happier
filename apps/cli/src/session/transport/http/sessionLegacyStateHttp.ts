import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import {
    SESSION_LEGACY_STATE_PATH_V1, SessionLegacyStatePageV1Schema, type SessionLegacyStateBackfillV1,
} from '@happier-dev/protocol/sessions/metadata/sessionLegacyStateV1';

import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';

const sessionLegacyStatePageAnswer = answerReader(SessionLegacyStatePageV1Schema);

function legacyStateRequest(input: Readonly<{ token: string; signal?: AbortSignal }>) {
    return {
        headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${input.token}`,
            'X-Happier-Request-Purpose': 'session:legacy-state-migration' },
        timeout: configuration.sessionControlHttpTimeoutMs,
        ...(input.signal ? { signal: input.signal } : {}),
    };
}

export async function fetchOwnedSessionLegacyStateIds(input: Readonly<{
    token: string; cursor: string | null; signal?: AbortSignal;
}>) {
    const response = await axios.get<unknown>(`${resolveServerHttpBaseUrl()}${SESSION_LEGACY_STATE_PATH_V1}`, {
        ...legacyStateRequest(input), params: { cursor: input.cursor },
        validateStatus: status => status === 200 || status === 404,
    });
    return response.status === 404 ? null : sessionLegacyStatePageAnswer.parse(response.data);
}

export async function backfillOwnedSessionLegacyState(input: Readonly<{
    token: string; sessionId: string; observation: SessionLegacyStateBackfillV1; signal?: AbortSignal;
}>): Promise<'settled' | 'stale'> {
    const path = `${SESSION_LEGACY_STATE_PATH_V1}/${encodeURIComponent(input.sessionId)}`;
    const response = await axios.post(`${resolveServerHttpBaseUrl()}${path}`, input.observation, {
        ...legacyStateRequest(input),
        validateStatus: status => status === 204 || status === 404 || status === 409,
    });
    return response.status === 409 ? 'stale' : 'settled';
}
