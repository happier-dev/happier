import { createAgentDisplayColors, formatAgentLikeIdForDisplay, readConcreteAgentPresentation } from '@happier-dev/agents/presentation';
import { readPublicProfileAgentPopulation, type PublicUsageFactsV1 } from '@happier-dev/protocol/account/publicProfile';
import { isUnattributedUsageAgentId } from '@happier-dev/protocol/usage/usageFormatting';

/**
 * The cold renderer's projection of the catalog names and the shared Agent display colours: the same facts population
 * the owner preview ranks, so a hue-less Agent wears the same fallback hue on both. `overflow` is the page's ink ramp
 * for the long tail once the fallback hues are taken.
 */
export function createPublicProfileAgentPresentation(facts: PublicUsageFactsV1, scheme: 'light' | 'dark', overflow: (rank: number) => string) {
    const color = createAgentDisplayColors({ dark: scheme === 'dark', population: readPublicProfileAgentPopulation(facts), overflow });
    return (id: string) => ({
        id,
        name: isUnattributedUsageAgentId(id) ? 'Unknown' : readConcreteAgentPresentation(id)?.name ?? formatAgentLikeIdForDisplay(id),
        color: color(id),
    });
}
