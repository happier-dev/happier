import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/homeConnectionDescriptorV1';
import { FEATURES_RESPONSE_MAX_UTF8_BYTES_V1 } from '@happier-dev/protocol/features/payload/responseLimits';
import { FeaturesResponseSchema, HomeHostFactSchema, type FeaturesResponse as ServerFeatures, type HomeHostFact } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

import { readBoundedJsonResponse, type HomeResponseIncompatibleCause } from './decodeBoundedJsonResponse';

export const SERVER_FEATURES_RESPONSE_MAX_UTF8_BYTES = FEATURES_RESPONSE_MAX_UTF8_BYTES_V1;

export function parseServerFeatures(raw: unknown): ServerFeatures | null {
    const parsed = FeaturesResponseSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
}

/** The authenticated feature projection is the only Home host source. */
export function readHomeHostFact(features: ServerFeatures | null | undefined): HomeHostFact {
    const parsed = HomeHostFactSchema.safeParse(features?.homeHostFact);
    return parsed.success ? parsed.data : { kind: 'unknown' };
}

/**
 * The single public/authenticated feature-response decoder. It charges bytes
 * before UTF-8 decoding or JSON parsing and does not trust Content-Length.
 */
export async function readServerFeaturesResponse(
    response: Response,
    readPublishedDescriptor = false,
): Promise<
    | Readonly<{ ok: true; features: ServerFeatures; publishedHomeConnectionDescriptor?: ServerFeatures['homeConnectionDescriptor'] }>
    | Readonly<{ ok: false; cause: HomeResponseIncompatibleCause }>
> {
    const read = await readBoundedJsonResponse(response, SERVER_FEATURES_RESPONSE_MAX_UTF8_BYTES);
    if (!read.ok) return read;
    const features = parseServerFeatures(read.value);
    if (!features) return { ok: false, cause: 'schema' };
    if (!readPublishedDescriptor || !features.homeConnectionDescriptor) return { ok: true, features };
    // A routing projection cannot stand in for the publication in a signed operand.
    const wire = read.value as Readonly<{ homeConnectionDescriptor?: unknown }>;
    const published = HomeConnectionDescriptorV1Schema.safeParse(wire.homeConnectionDescriptor);
    return published.success
        ? { ok: true, features, publishedHomeConnectionDescriptor: published.data }
        : { ok: true, features };
}

export async function decodeServerFeaturesResponse(response: Response): Promise<ServerFeatures | null> {
    const read = await readServerFeaturesResponse(response);
    return read.ok ? read.features : null;
}
