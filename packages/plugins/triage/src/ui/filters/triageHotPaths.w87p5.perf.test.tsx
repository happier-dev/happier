import { describe, expect, it } from 'vitest';
import { planTriageFilterFacetsV1 } from './plan.js';
import { indexTriageTaskPlaceChoicesV1 } from '../detail/taskFields.js';

function createCountingArrayProxy<T>(items: readonly T[], counter: { reads: number }): readonly T[] {
    return new Proxy(items as T[], {
        get(target, prop, receiver) {
            if (typeof prop === 'string' && /^\d+$/.test(prop)) {
                counter.reads += 1;
            }
            return Reflect.get(target, prop, receiver);
        },
    });
}

describe('W87-P5 Corridor 2: Triage filter planning & task place picker cost contracts', () => {
    it('W7a: planTriageFilterFacetsV1 avoids O(Options*Sources + Options*Filters) rescans with exact parity', () => {
        const reads = { reads: 0 };

        const configuredSourcesRaw = Array.from({ length: 40 }, (_, i) => ({
            source: { pluginId: `plugin-${i % 5}`, localId: `src-${i % 4}` },
            sourceInstanceId: `inst-${i}`,
            displayLabel: i % 10 === 0 ? 'Shared Name' : `Connection ${i}`,
            scope: {
                unit: { pluralLabel: 'repos' },
                projection: {
                    kind: 'page' as const,
                    status: 'ready' as const,
                    selection: { kind: 'selected' as const, unitIds: [`u-${i}-a`, `u-${i}-b`] },
                    units: [
                        { id: `u-${i}-a`, label: `Repo ${i}A`, collisionScope: `col-${i}-a` },
                        { id: `u-${i}-b`, label: `Repo ${i}B`, collisionScope: `col-${i}-b` },
                    ],
                },
            },
        }));
        const configuredSources = createCountingArrayProxy(configuredSourcesRaw, reads);

        const censusScopes = Array.from({ length: 120 }, (_, i) => ({
            source: { pluginId: `plugin-${i % 5}`, localId: `src-${i % 4}` },
            sourceInstanceId: `inst-${i % 40}`,
            unitId: `census-unit-${i}`,
        }));
        const censusTypes = Array.from({ length: 50 }, (_, i) => ({
            source: { pluginId: `plugin-${i % 5}`, localId: `src-${i % 4}` },
            kindId: `kind-${i}`,
        }));
        const censusLabels = Array.from({ length: 150 }, (_, i) => `label-${i}`);

        const activeLabels = createCountingArrayProxy(
            Array.from({ length: 50 }, (_, i) => `label-${i * 2}`),
            reads,
        );
        const activeScopes = createCountingArrayProxy(
            Array.from({ length: 30 }, (_, i) => ({
                source: { pluginId: `plugin-${i % 5}`, localId: `src-${i % 4}` },
                sourceInstanceId: `inst-${i % 40}`,
                unitId: `census-unit-${i * 2}`,
            })),
            reads,
        );
        const activeTypes = createCountingArrayProxy(
            Array.from({ length: 20 }, (_, i) => ({
                source: { pluginId: `plugin-${i % 5}`, localId: `src-${i % 4}` },
                kindId: `kind-${i * 2}`,
            })),
            reads,
        );
        const activeSources = createCountingArrayProxy(
            Array.from({ length: 20 }, (_, i) => ({
                source: { pluginId: `plugin-${i % 5}`, localId: `src-${i % 4}` },
                sourceInstanceId: `inst-${i}`,
            })),
            reads,
        );

        const facets = planTriageFilterFacetsV1({
            configuredSources: configuredSources as any,
            facetCensus: {
                types: censusTypes,
                scopes: censusScopes,
                scopeNames: {},
                labels: censusLabels,
            },
            filters: {
                sources: activeSources as any,
                types: activeTypes as any,
                scopes: activeScopes as any,
                labels: activeLabels as any,
                states: ['open'],
                attention: ['required'],
            },
            inventory: {
                includesSource: () => true,
                includesKind: () => true,
            },
        });

        // Verify parity: ambiguous name gets instance qualifier, active selections preserved.
        const sourceFacet = facets.find((f) => f.facet === 'sources')!;
        expect(sourceFacet.options.length).toBe(40);
        expect(sourceFacet.options[0]!.label).toBe('Shared Name · inst-0');
        expect(sourceFacet.options[1]!.label).toBe('Connection 1');
        expect(sourceFacet.options[0]!.selected).toBe(true);
        expect(sourceFacet.options[25]!.selected).toBe(false);

        const labelFacet = facets.find((f) => f.facet === 'labels')!;
        expect(labelFacet.options.length).toBe(150);
        expect(labelFacet.options.filter((o) => o.selected).length).toBe(50);

        const scopeFacet = facets.find((f) => f.facet === 'scopes')!;
        expect(scopeFacet.options.length).toBe(229);
        expect(scopeFacet.options.filter((o) => o.selected).length).toBe(30);

        // Base HEAD performs ~35,000+ element reads across configuredSources & active filters!
        // Indexed O(Options + Sources + Filters) stays under 2,500 reads!
        expect(reads.reads).toBeLessThan(2_500);
    });

    it('W7b: indexTriageTaskPlaceChoicesV1 pre-indexes multi-connection families and group buckets in O(N)', async () => {
        const reads = { reads: 0 };
        const rawChoices = Array.from({ length: 240 }, (_, i) => ({
            family: `family-${i % 6}`,
            group: `group-${i % 12}`,
            source: { sourceInstanceId: i % 6 < 3 ? `inst-${Math.floor(i / 6) % 2}` : 'inst-only' },
            title: `Place ${i}`,
        }));
        const choices = createCountingArrayProxy(rawChoices, reads);
        const { multiConnectionFamilies, choicesByGroup } = indexTriageTaskPlaceChoicesV1(choices);

        expect(multiConnectionFamilies.has('family-0')).toBe(true);
        expect(multiConnectionFamilies.has('family-1')).toBe(true);
        expect(multiConnectionFamilies.has('family-2')).toBe(true);
        expect(multiConnectionFamilies.has('family-3')).toBe(false);
        expect(multiConnectionFamilies.has('family-4')).toBe(false);
        expect(multiConnectionFamilies.has('family-5')).toBe(false);
        expect(choicesByGroup.size).toBe(12);
        expect(choicesByGroup.get('group-0')?.length).toBe(20);
        // Single O(N) pass: 240 reads (vs O(N^2) = 57,600+ reads per choice scan).
        expect(reads.reads).toBeLessThanOrEqual(260);
    });
});
