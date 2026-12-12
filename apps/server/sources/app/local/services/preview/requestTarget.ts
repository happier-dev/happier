import { encodeRootedUrlPath } from '@happier-dev/protocol/server/urls';

/** Prepare Fastify's decoded wildcard for the upstream request line and token exchange redirect. */
export function readLocalServiceRequestPath(wildcard: unknown): string {
    return encodeRootedUrlPath(typeof wildcard === 'string' && wildcard.trim().length > 0 ? wildcard : '');
}
