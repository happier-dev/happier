import type { PlanetMomentTarget } from '@/components/atmosphere/moments/planetMomentTimeline';
import type { SessionGettingStartedDecisionKind } from '@/components/sessions/guidance/gettingStartedModel';

type HomePlanetTarget = Extract<PlanetMomentTarget, { kind: 'planet' }>;

/**
 * Where Home's Loading moment ends: nowhere yet while Home does not know what it shows, on Home's
 * planet when Home draws it, otherwise centred.
 */
export function resolveHomeMomentTarget(input: Readonly<{
    guidanceKind: SessionGettingStartedDecisionKind;
    heroActive: boolean;
    planetSource: boolean;
    layer: HomePlanetTarget['layer'] | null;
    pane: HomePlanetTarget['pane'];
}>): PlanetMomentTarget | null {
    if (input.guidanceKind === 'loading') return null;
    if (!input.heroActive || !input.planetSource) return { kind: 'none' };
    return input.layer ? { kind: 'planet', layer: input.layer, pane: input.pane } : null;
}
