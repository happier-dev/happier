import { describe, expect, it } from 'vitest';

import {
    normalizePluginUiDestinationBindingV1,
    type PluginUiTargetKindV1,
} from '@happier-dev/protocol/plugins/ui';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { PluginUiContributionOriginV1 } from '@/sync/domains/plugins/ui/projectionOrigins';

import { resolveSelectedPaneDestination } from './resolveSelectedPaneDestination';

function createProjection(
    container: 'rightPane' | 'bottomPane' | 'detailsPane',
    targetKind: Extract<PluginUiTargetKindV1, 'session' | 'project'> = 'session',
    instancePolicy: 'singleton' | 'multiple' = 'singleton',
): PluginUiProjectionModel {
    const binding = normalizePluginUiDestinationBindingV1({
        pluginId: 'acme.review',
        destinationId: 'review',
        rendererId: 'review-renderer',
        container,
        instancePolicy,
        target: targetKind === 'session'
            ? { kind: 'session', sessionIdPath: '/session/id' }
            : { kind: 'project', projectIdPath: '/project/id' },
    });
    if (!binding) throw new Error('test binding is required');
    const placement = {
        id: `surfacePlacement:acme.review:${container}`,
        pluginId: 'acme.review',
        occurrenceId: 'acme-review-occurrence',
        contributionKind: 'surfacePlacement' as const,
        descriptorId: 'review',
        binding,
        target: binding.target,
        renderer: { kind: 'hostedWeb', contributionId: 'review-renderer' },
        display: { developerFallback: 'Review' },
        availability: { state: 'available' as const, reason: 'available', diagnostics: [] },
        headerActions: [],
    };
    return {
        ...EMPTY_PLUGIN_UI_PROJECTION,
        surfacePlacementsById: { [placement.id]: placement },
    };
}

function createAppSidebarTabProjection(hostOrigin?: PluginUiContributionOriginV1): PluginUiProjectionModel {
    const binding = normalizePluginUiDestinationBindingV1({
        pluginId: 'acme.inspector',
        destinationId: 'inspector-panel',
        rendererId: 'inspector-renderer',
        container: 'rightSidebarTab',
        target: { kind: 'app' },
    });
    if (!binding) throw new Error('test binding is required');
    const placement = {
        id: 'surfacePlacement:acme.inspector:inspector-panel',
        pluginId: 'acme.inspector',
        occurrenceId: 'acme-inspector-occurrence',
        contributionKind: 'surfacePlacement' as const,
        descriptorId: 'inspector-panel',
        binding,
        target: binding.target,
        renderer: { kind: 'hostedWeb', contributionId: 'inspector-renderer' },
        display: { developerFallback: 'Inspector' },
        ...(hostOrigin ? { hostOrigin } : {}),
        availability: { state: 'available' as const, reason: 'available', diagnostics: [] },
        headerActions: [],
    };
    return { ...EMPTY_PLUGIN_UI_PROJECTION, surfacePlacementsById: { [placement.id]: placement } };
}

describe('resolveSelectedPaneDestination', () => {
    it("admits an App tab in a Session's or Project's right sidebar, from the app projection, and nowhere else", () => {
        const appProjection = createAppSidebarTabProjection();
        const selectedDestination = {
            kind: 'plugin' as const,
            destination: { pluginId: 'acme.inspector', localId: 'inspector-panel' },
        };
        for (const targetKind of ['session', 'project'] as const) {
            expect(resolveSelectedPaneDestination({
                container: 'rightSidebarTab',
                targetKind,
                projection: EMPTY_PLUGIN_UI_PROJECTION,
                appProjection,
                projectionPhase: 'current',
                selectedDestination,
            })).toMatchObject({
                kind: 'available',
                placement: appProjection.surfacePlacementsById['surfacePlacement:acme.inspector:inspector-panel'],
            });
        }
        // Only the right sidebar lists App tabs: a right pane never mounts one.
        expect(resolveSelectedPaneDestination({
            container: 'rightPane',
            targetKind: 'session',
            projection: EMPTY_PLUGIN_UI_PROJECTION,
            appProjection,
            projectionPhase: 'current',
            selectedDestination,
        })).toMatchObject({ kind: 'unavailable' });
    });

    it('admits a current App tab while its Project checkout has no projection', () => {
        const input = {
            targetKind: 'project',
            projection: null,
            projectionPhase: 'unavailable',
            runtimeAdmission: { platform: 'web', formFactor: 'tablet' },
        } as const;
        const origin = { phase: 'current', machineId: 'live-app-machine', serverId: 'home',
            interactionEnabled: true, executionOrigin: null } as const;
        const appProjection = createAppSidebarTabProjection(origin);
        const selectedDestination = {
            kind: 'plugin' as const,
            destination: { pluginId: 'acme.inspector', localId: 'inspector-panel' },
        };

        expect(resolveSelectedPaneDestination({ ...input, container: 'rightSidebarTab', appProjection, selectedDestination }))
            .toMatchObject({ kind: 'available', placement: appProjection.surfacePlacementsById['surfacePlacement:acme.inspector:inspector-panel'] });
        expect(resolveSelectedPaneDestination({ ...input, container: 'rightPane', appProjection, selectedDestination }))
            .toEqual({ kind: 'unavailable', reason: 'pane_destination_projection_unavailable' });
        expect(resolveSelectedPaneDestination({
            ...input, container: 'rightSidebarTab', appProjection,
            selectedDestination: { kind: 'plugin', destination: { pluginId: 'acme.review', localId: 'review' } },
        })).toEqual({ kind: 'unavailable', reason: 'pane_destination_projection_unavailable' });
        expect(resolveSelectedPaneDestination({
            ...input, container: 'rightSidebarTab', appProjection: createAppSidebarTabProjection({ ...origin, phase: 'establishing' }), selectedDestination,
        })).toEqual({ kind: 'unresolved' });
    });

    it('keeps a scoped sidebar selection unavailable when there is no App or scope projection', () => {
        expect(resolveSelectedPaneDestination({
            container: 'rightSidebarTab',
            targetKind: 'project',
            projection: null,
            projectionPhase: 'unavailable',
            selectedDestination: { kind: 'plugin', destination: { pluginId: 'acme.inspector', localId: 'inspector-panel' } },
        })).toEqual({ kind: 'unavailable', reason: 'pane_destination_projection_unavailable' });
    });

    it('uses the supplied scope target rather than recasting every pane as app', () => {
        const projection = createProjection('rightPane', 'session');

        expect(resolveSelectedPaneDestination({
            container: 'rightPane',
            targetKind: 'session',
            projection,
            projectionPhase: 'current',
            selectedDestination: {
                kind: 'plugin',
                destination: { pluginId: 'acme.review', localId: 'review' },
            },
        })).toMatchObject({
            kind: 'available',
            placement: projection.surfacePlacementsById['surfacePlacement:acme.review:rightPane'],
        });
    });

    it('keeps a desktop/tablet pane selection as a phone tombstone while admitting the same binding on tablet', () => {
        const projection = createProjection('rightPane', 'session');
        const selectedDestination = {
            kind: 'plugin' as const,
            destination: { pluginId: 'acme.review', localId: 'review' },
        };

        expect(resolveSelectedPaneDestination({
            container: 'rightPane',
            targetKind: 'session',
            projection,
            projectionPhase: 'current',
            selectedDestination,
            runtimeAdmission: { platform: 'ios', formFactor: 'phone' },
        })).toEqual({
            kind: 'unavailable',
            reason: 'pane_destination_platform_unavailable',
        });

        expect(resolveSelectedPaneDestination({
            container: 'rightPane',
            targetKind: 'session',
            projection,
            projectionPhase: 'current',
            selectedDestination,
            runtimeAdmission: { platform: 'ios', formFactor: 'tablet' },
        })).toMatchObject({
            kind: 'available',
            placement: projection.surfacePlacementsById['surfacePlacement:acme.review:rightPane'],
        });
    });

    it('resolves the exact selected binding and retains its bounded multiple-instance key', () => {
        const projection = createProjection('rightPane', 'session', 'multiple');

        expect(resolveSelectedPaneDestination({
            container: 'rightPane',
            targetKind: 'session',
            projection,
            projectionPhase: 'current',
            selectedDestination: {
                kind: 'plugin',
                destination: { pluginId: 'acme.review', localId: 'review' },
                instanceKey: 'compare:before',
            },
        })).toMatchObject({
            kind: 'available',
            placement: projection.surfacePlacementsById['surfacePlacement:acme.review:rightPane'],
            instanceKey: 'compare:before',
        });
    });

    it('resolves a details overlay only through its exact detailsPane binding and refuses an invalid instance shape', () => {
        const projection = createProjection('detailsPane', 'session', 'multiple');

        expect(resolveSelectedPaneDestination({
            container: 'detailsPane',
            targetKind: 'session',
            projection,
            projectionPhase: 'current',
            selectedDestination: {
                kind: 'plugin',
                destination: { pluginId: 'acme.review', localId: 'review' },
            },
        })).toEqual({
            kind: 'unavailable',
            reason: 'pane_destination_instance_unavailable',
        });

        expect(resolveSelectedPaneDestination({
            container: 'detailsPane',
            targetKind: 'session',
            projection,
            projectionPhase: 'current',
            selectedDestination: {
                kind: 'plugin',
                destination: { pluginId: 'acme.review', localId: 'review' },
                instanceKey: 'activity:run-1',
            },
        })).toMatchObject({
            kind: 'available',
            placement: projection.surfacePlacementsById['surfacePlacement:acme.review:detailsPane'],
            instanceKey: 'activity:run-1',
        });
    });

    it('does not substitute built-in content when the selected destination belongs to another pane container', () => {
        expect(resolveSelectedPaneDestination({
            container: 'rightPane',
            targetKind: 'session',
            projection: createProjection('bottomPane'),
            projectionPhase: 'current',
            selectedDestination: {
                kind: 'plugin',
                destination: { pluginId: 'acme.review', localId: 'review' },
            },
        })).toEqual({
            kind: 'unavailable',
            reason: 'pane_destination_container_unavailable',
        });
    });

    it('resolves a shared qualified destination from the current pane slot, not projection record order', () => {
        const bottomProjection = createProjection('bottomPane');
        const rightProjection = createProjection('rightPane');
        const projection: PluginUiProjectionModel = {
            ...EMPTY_PLUGIN_UI_PROJECTION,
            // Deliberately insert the other pane first: record order is not
            // destination authority.
            surfacePlacementsById: {
                ...bottomProjection.surfacePlacementsById,
                ...rightProjection.surfacePlacementsById,
            },
        };

        expect(resolveSelectedPaneDestination({
            container: 'rightPane',
            targetKind: 'session',
            projection,
            projectionPhase: 'current',
            selectedDestination: {
                kind: 'plugin',
                destination: { pluginId: 'acme.review', localId: 'review' },
            },
        })).toMatchObject({
            kind: 'available',
            placement: rightProjection.surfacePlacementsById['surfacePlacement:acme.review:rightPane'],
        });
    });

    it('fails closed when duplicate records claim the selected destination in one pane slot', () => {
        const rightProjection = createProjection('rightPane');
        const primary = rightProjection.surfacePlacementsById['surfacePlacement:acme.review:rightPane'];
        const projection: PluginUiProjectionModel = {
            ...EMPTY_PLUGIN_UI_PROJECTION,
            surfacePlacementsById: {
                [primary.id]: primary,
                'surfacePlacement:acme.review:rightPane-duplicate': {
                    ...primary,
                    id: 'surfacePlacement:acme.review:rightPane-duplicate',
                    descriptorId: 'review-duplicate',
                },
            },
        };

        expect(resolveSelectedPaneDestination({
            container: 'rightPane',
            targetKind: 'session',
            projection,
            projectionPhase: 'current',
            selectedDestination: {
                kind: 'plugin',
                destination: { pluginId: 'acme.review', localId: 'review' },
            },
        })).toEqual({
            kind: 'unavailable',
            reason: 'pane_destination_unavailable',
        });
    });

    it('keeps a selected plugin unresolved while its projection has not arrived', () => {
        expect(resolveSelectedPaneDestination({
            container: 'bottomPane',
            targetKind: 'session',
            projection: null,
            projectionPhase: 'establishing',
            selectedDestination: {
                kind: 'plugin',
                destination: { pluginId: 'acme.review', localId: 'review' },
            },
        })).toEqual({ kind: 'unresolved' });
    });

    it('keeps a restored selected destination pending while its first projection is establishing', () => {
        expect(resolveSelectedPaneDestination({
            container: 'bottomPane',
            targetKind: 'session',
            projection: EMPTY_PLUGIN_UI_PROJECTION,
            projectionPhase: 'establishing',
            selectedDestination: {
                kind: 'plugin',
                destination: { pluginId: 'acme.review', localId: 'review' },
            },
        })).toEqual({ kind: 'unresolved' });
    });

    it('retains an admitted selected destination while its projection is offline', () => {
        const projection = createProjection('bottomPane');

        expect(resolveSelectedPaneDestination({
            container: 'bottomPane',
            targetKind: 'session',
            projection,
            projectionPhase: 'retainedOffline',
            selectedDestination: {
                kind: 'plugin',
                destination: { pluginId: 'acme.review', localId: 'review' },
            },
        })).toMatchObject({
            kind: 'available',
            placement: projection.surfacePlacementsById['surfacePlacement:acme.review:bottomPane'],
        });
    });

    it('marks a current scope with no matching projection as unavailable, never pending', () => {
        expect(resolveSelectedPaneDestination({
            container: 'bottomPane',
            targetKind: 'session',
            projection: null,
            projectionPhase: 'current',
            selectedDestination: {
                kind: 'plugin',
                destination: { pluginId: 'acme.review', localId: 'review' },
            },
        })).toEqual({
            kind: 'unavailable',
            reason: 'pane_destination_projection_unavailable',
        });
    });
});
