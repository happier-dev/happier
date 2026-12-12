import { PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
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

const COMPRESSIBLE_FINITE_NDJSON_ROUTES = new Set<string>([
    '/v2/usage/query-batch',
    '/v2/usage/session-evidence',
    PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH,
    '/v4/connect/qualified/provider-account-usage/history',
]);

export async function enableApiCompression<Logger extends FastifyBaseLogger>(
    app: FastifyInstance<RawServerDefault, RawRequestDefaultExpression, RawReplyDefaultExpression, Logger>,
): Promise<void> {
    const encodings = ['br', 'gzip', 'identity'] satisfies NonNullable<Parameters<typeof compress>[1]['encodings']>;
    app.addHook('onRoute', (route) => {
        // UI sidecars and Engine.IO own their encodings and streaming lifetimes.
        if ((!isServerApiPathname(route.url) && !COMPRESSIBLE_PUBLIC_ROUTES.has(route.url))
            || route.url === '/v1/updates'
            || route.url.startsWith('/v1/updates/')) {
            route.compress = false;
        } else if (COMPRESSIBLE_FINITE_NDJSON_ROUTES.has(route.url) && route.compress !== false) {
            // Finite NDJSON responses carry JSON lines, which the MIME database
            // does not classify as compressible. Other API types keep defaults.
            route.compress = {
                // Route options are normalized with plugin defaults, so carry
                // the API encoding policy rather than enabling extra codecs.
                encodings,
                // Ready quota and history frames must arrive while other queries in this batch are still active.
                ...(route.url === PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH ? { flushOnIdle: true } : {}),
                ...(typeof route.compress === 'object' ? route.compress : {}),
                customTypes: /^application\/x-ndjson(?:\s*;|$)/i,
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
