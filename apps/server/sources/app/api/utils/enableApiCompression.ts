import { PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE } from '@happier-dev/protocol/sessions/read/sessionOwnerMetadataBatchV1';
import { USAGE_SESSION_EVIDENCE_PATH, USAGE_WORK_EVIDENCE_PACKED_MEDIA_TYPE } from '@happier-dev/protocol/usage/usageSessionEvidence';
import compress from '@fastify/compress';
import type { FastifyBaseLogger, FastifyInstance, RawReplyDefaultExpression, RawRequestDefaultExpression, RawServerDefault } from 'fastify';

import { isServerApiPathname } from './serverApiPath';

const COMPRESSIBLE_PUBLIC_ROUTES = new Set<string>([
    '/s/:id',
    '/s/:id/viewer.js',
    '/s/_viewer/:id.js',
    '/mcp',
    '/.well-known/mcp/server-card.json',
]);

function matchMediaTypes(...types: string[]): RegExp {
    const alternatives = types.map(type => type.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return new RegExp('^(?:' + alternatives.join('|') + ')(?:\\s*;|$)', 'i');
}

const NDJSON = 'application/x-ndjson';
const NDJSON_RESPONSE = matchMediaTypes(NDJSON);
const COMPRESSIBLE_FINITE_RESPONSE_TYPES = new Map<string, RegExp>([
    ['/v2/usage/query-batch', NDJSON_RESPONSE],
    [USAGE_SESSION_EVIDENCE_PATH, matchMediaTypes(NDJSON, USAGE_WORK_EVIDENCE_PACKED_MEDIA_TYPE)],
    ['/v2/sessions/read-batch', matchMediaTypes(SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE)],
    [PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, NDJSON_RESPONSE],
    ['/v4/connect/qualified/provider-account-usage/history', NDJSON_RESPONSE],
]);

export async function enableApiCompression<Logger extends FastifyBaseLogger>(
    app: FastifyInstance<RawServerDefault, RawRequestDefaultExpression, RawReplyDefaultExpression, Logger>,
): Promise<void> {
    const encodings = ['br', 'gzip', 'identity'] satisfies NonNullable<Parameters<typeof compress>[1]['encodings']>;
    app.addHook('onRoute', (route) => {
        const customTypes = COMPRESSIBLE_FINITE_RESPONSE_TYPES.get(route.url);
        // UI sidecars and Engine.IO own their encodings and streaming lifetimes.
        if ((!isServerApiPathname(route.url) && !COMPRESSIBLE_PUBLIC_ROUTES.has(route.url))
            || route.url === '/v1/updates'
            || route.url.startsWith('/v1/updates/')) {
            route.compress = false;
        } else if (customTypes && route.compress !== false) {
            // These finite response types are outside the MIME database's compression defaults.
            route.compress = {
                // Route options are normalized with plugin defaults, so carry
                // the API encoding policy rather than enabling extra codecs.
                encodings,
                // Ready quota and history frames must arrive while other queries in this batch are still active.
                ...(route.url === PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH ? { flushOnIdle: true } : {}),
                ...(typeof route.compress === 'object' ? route.compress : {}),
                customTypes,
            };
        }
    });

    await app.register(compress, {
        globalDecompression: false,
        encodings,
        // Retain the plugin's 1 KiB threshold, Brotli quality 4 and gzip defaults.
        // Incremental API streams opt out at their route owner with compress: false.
    });
}
