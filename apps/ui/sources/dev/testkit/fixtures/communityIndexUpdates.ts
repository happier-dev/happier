import {
    CommunityIndexListingUpdatesInputV1Schema,
    CommunityIndexListingUpdatesV1Schema,
    type CommunityIndexListingUpdatesV1,
} from '@happier-dev/protocol/registries';

/** Reply with the metadata the Home returns for each requested listing. */
export function createCommunityIndexUpdatesFixtureResponse(
    input: unknown,
    readListing: (slug: string) => CommunityIndexListingUpdatesV1['listings'][number] | undefined,
): Response {
    const { slugs } = CommunityIndexListingUpdatesInputV1Schema.parse(input);
    return Response.json(CommunityIndexListingUpdatesV1Schema.parse({
        listings: [...new Set(slugs)].map(slug => readListing(slug) ?? { slug, status: 'not_found' }),
    }));
}
