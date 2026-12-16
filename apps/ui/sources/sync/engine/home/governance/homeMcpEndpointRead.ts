import { z } from 'zod/mini';

import { requestHomeDomain } from '@/sync/api/home/homeServerActionTransport';
import { createHomeAdministrationRead } from './homeAdministrationReads';

/**
 * What this client reads of a Home's public protected-resource metadata (RFC 9728): the exact address an assistant
 * connects to. The Home decides it (its configured public address, else the one it was asked at), so the app never
 * builds it from the address it happens to use itself.
 */
const HomeMcpEndpointSchema = z.object({ resource: z.url({ protocol: /^https?$/ }) });

/** Read while a page shows it, kept per Home and Account, and read again when the Home's addresses change. */
export const homeMcpEndpointRead = createHomeAdministrationRead<string>(async ({ scope, signal }) => {
    const result = await requestHomeDomain({
        scope,
        signal,
        method: 'GET',
        path: '/.well-known/oauth-protected-resource/mcp',
        input: undefined,
        schema: HomeMcpEndpointSchema,
        effect: 'read',
    });
    return result.ok
        ? { kind: 'succeeded', value: result.value.resource }
        : { kind: 'failed', failure: result.failure };
}, { settingsCompanion: true });
