import * as React from 'react';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getPreferredLanguage } from '@/text';
import {
    type PluginUiDestinationReferenceV1,
} from '@happier-dev/protocol/plugins/ui';
import {
    arePluginMachineExecutionOriginsEqual,
    type PluginMachineExecutionOriginV1,
} from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';

import {
    buildPluginSurfaceDestinationId,
    resolvePluginSurfaceDestinations,
    type PluginSurfaceDestination,
} from '@/components/plugins/surfaces/pluginSurfaceDestinations';
import type { PluginUiPolicyEvaluationContext } from '@/sync/domains/plugins/ui/policy';
import { resolvePluginLocalizedText, type PluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import type {
    PluginUiProjectionModel,
    PluginUiSurfacePlacementProjection,
} from '@/sync/domains/plugins/ui/projection';
import { selectPluginSurfacePlacementsForBinding } from '@/sync/domains/plugins/ui/surfacePlacementSelectors';
import { reconcilePluginUiProjectionValue } from '@/sync/domains/plugins/ui/projection';
import { readPluginUiProjectionEntryOrPackageExecutionOrigin } from '@/sync/domains/plugins/ui/projectionOrigins';
import { resolvePluginUiProjectionContributionId } from '@/sync/domains/plugins/ui/projectionRefs';
import { normalizePluginPageRouteSubPath } from './pluginAppPageRoutePath';
import { buildPluginPageRoutePath, pluginPageTargetKey, type PluginPageTarget } from './pluginPageRoute';
export type { PluginPageTarget } from './pluginPageRoute';
export { buildPluginAppPageRoutePath, PLUGIN_APP_PAGE_ROUTE_PREFIX } from './pluginPageRoute';

/**
 * The host-owned plugin page catalog (EU-5b, §3.7).
 *
 * A page is addressed by qualified `{ pluginId, localId }` identity and the HOST
 * generates its route: `/plugins/<pluginId>/<localId>` plus the plugin's own
 * location under it. A plugin never names a route, so two plugins declaring the
 * same local page id cannot collide, and the host keeps authority over its URL
 * space — the reason the retired "plugin registers a route" shape was wrong.
 *
 * Identity, dedupe, label, icon, ordering and availability -> `disabledReason`
 * are the shared destination core the right-sidebar tab catalog also consumes;
 * this module adds only what a page has and a tab does not: the generated route
 * and the sub-path grammar under it.
 */

export const PLUGIN_APP_PAGE_BINDING_SLOT = Object.freeze({
    container: 'appPage' as const,
    targetKind: 'app' as const,
});

export type PluginPage = PluginSurfaceDestination & Readonly<{
    target: PluginPageTarget;
    /** Declaration-owned purpose, resolved before the executable page loads. */
    description?: string;
    /**
     * `toolbar` when the page draws a Collection toolbar as its own header (its name leads it); `canvas` when it is a
     * full-screen editor that draws its whole header row; else a page header. A style this host does not know is a page.
     */
    headerStyle?: 'toolbar' | 'canvas';
    /** The page's plugin-local id — the second segment of its generated route. */
    localId: string;
    /** The generated route of the page ROOT (no sub-path). */
    routePath: string;
    /**
     * The page's own shell column, when it declares one and its renderer is available: the same
     * destination and authority, with the producer's column-specific renderer binding and its own
     * mount id so the page and its column are two surfaces.
     */
    columnPlacement?: PluginUiSurfacePlacementProjection;
}>;

function resolvePluginPageColumnPlacement(
    placement: PluginUiSurfacePlacementProjection,
): PluginUiSurfacePlacementProjection | undefined {
    const column = placement.column;
    // An unavailable column renderer means no column: the page stands full width.
    if (!column || column.availability.state !== 'available') return undefined;
    return Object.freeze({
        ...placement,
        id: `${placement.id}:column`,
        pagePlacementId: placement.id,
        binding: column.binding,
        renderer: column.renderer,
        // The column shares this page's unresolved producer selection. Its own
        // renderer availability cannot turn that pending selection into a mount.
        availability: placement.availability.state === 'resolving'
            ? placement.availability : column.availability,
    });
}

/** The plugin-local location a pathname under the page's route names, or `null` when it is not under it. */
export function readPluginPageSubPathFromPathname(page: PluginPage, pathname: string): string | null {
    const trimmed = pathname.split('?', 1)[0]!.replace(/\/+$/, '');
    const root = page.routePath.split('?', 1)[0]!;
    if (trimmed === root) return '';
    if (!trimmed.startsWith(`${root}/`)) return null;
    const segments = trimmed.slice(root.length + 1).split('/');
    try {
        return readPluginPageSubPath(segments.map((segment) => decodeURIComponent(segment)));
    } catch {
        return null;
    }
}

/**
 * Read the plugin-local location out of an Expo Router rest parameter.
 *
 * The router hands the rest segments back already percent-decoded, as either a
 * joined string or a segment array depending on platform and match, so both are
 * accepted and normalized to the one canonical spelling the render context
 * carries. An illegal value is rejected as `null`, so the route owner can show
 * the ordinary unavailable tombstone instead of silently opening page root.
 */
export function readPluginPageSubPath(value: string | readonly string[] | undefined): string | null {
    if (value === undefined) return '';
    const joined = Array.isArray(value) ? value.join('/') : String(value);
    return normalizePluginPageRouteSubPath(joined);
}

export function selectPluginPagePlacements(
    model: PluginUiProjectionModel | null | undefined,
    slot: Readonly<{ container: 'appPage'; targetKind: PluginPageTarget['kind'] }>,
    context?: 'review',
): readonly PluginUiSurfacePlacementProjection[] {
    return model
        ? selectPluginSurfacePlacementsForBinding(model, slot).filter(placement =>
            (placement.binding.target.kind === 'app' ? placement.binding.target.context : undefined) === context)
        : [];
}

/**
 * The page catalog.
 *
 * Unlike a right-sidebar tab, an unavailable page is LISTED and disabled rather
 * than hidden: a page is a destination a user navigates to by name, so silently
 * removing it is indistinguishable from a plugin that never declared it. The
 * reason travels with the entry and the route itself degrades to the canonical
 * unavailable surface.
 */
export function resolvePluginPages(input: Readonly<{
    target: PluginPageTarget;
    /** Prior admitted output in the same Account/policy/localization lifetime. */
    baseline?: readonly PluginPage[];
    placements?: readonly PluginUiSurfacePlacementProjection[];
    policyContext?: PluginUiPolicyEvaluationContext;
    localize?: PluginLocalizedTextResolver;
}>): readonly PluginPage[] {
    const targetKey = pluginPageTargetKey(input.target);
    const baseline = input.baseline?.filter(page => pluginPageTargetKey(page.target) === targetKey);
    const previousById = new Map(baseline?.map(page => [page.id, page]));
    const destinations = resolvePluginSurfaceDestinations({
        baseline,
        ...(input.placements ? { placements: input.placements } : {}),
        ...(input.policyContext ? { policyContext: input.policyContext } : {}),
        ...(input.localize ? { localize: input.localize } : {}),
        select: (placement) => {
            const binding = placement.binding;
            // The Registry-normalized binding is the public page identity. A
            // descriptor id is renderer metadata, not an alternate route or
            // openSurface selector, and a malformed cross-plugin projection is
            // not admitted locally as a replacement identity.
            if (
                binding.container !== PLUGIN_APP_PAGE_BINDING_SLOT.container
                || binding.targetKind !== input.target.kind
                || binding.destination.pluginId !== placement.pluginId
            ) {
                return null;
            }
            return { slug: binding.destination.localId };
        },
    });

    const pages = destinations.map((destination) => {
        const columnPlacement = input.target.kind === 'app' ? resolvePluginPageColumnPlacement(destination.placement) : undefined;
        const declaredDescription = destination.placement.display.description;
        const description = declaredDescription === undefined ? undefined
            : input.localize
                ? input.localize(destination.pluginId, declaredDescription)
                : resolvePluginLocalizedText({ projection: null, pluginId: destination.pluginId, value: declaredDescription });
        return reconcilePluginUiProjectionValue(previousById.get(destination.id), Object.freeze({
            ...destination,
            target: input.target,
            ...(description === undefined ? {} : { description }),
            ...(destination.placement.display.headerStyle === 'toolbar' || destination.placement.display.headerStyle === 'canvas'
                ? { headerStyle: destination.placement.display.headerStyle } : {}),
            localId: destination.placement.binding.destination.localId,
            routePath: buildPluginPageRoutePath({ ...input.target, pluginId: destination.pluginId,
                localId: destination.placement.binding.destination.localId }),
            ...(columnPlacement ? { columnPlacement } : {}),
        }));
    });
    return input.baseline && input.baseline.length === pages.length
        && pages.every((page, index) => page === input.baseline?.[index])
        ? input.baseline : Object.freeze(pages);
}

/**
 * Resolve the page a generated route names, or `null` — fail closed.
 *
 * Both segments must match: the local id alone is not identity, which is what
 * makes two plugins declaring `notes` structurally unable to reach each other.
 */
export function resolvePluginPageForRoute(input: Readonly<{
    pages: readonly PluginPage[];
    pluginId: string;
    localId: string;
}>): PluginPage | null {
    const pluginId = input.pluginId.trim();
    const localId = input.localId.trim();
    if (pluginId.length === 0 || localId.length === 0) {
        return null;
    }
    return input.pages.find((page) => page.pluginId === pluginId && page.localId === localId) ?? null;
}

/** Resolve a Machine-owned page's executable from the same admitted occurrence as its host API. */
export function resolveQualifiedPluginPageArtifact(input: Readonly<{
    projection: PluginUiProjectionModel | null;
    pagePlacementId: string;
    pluginId: string;
    occurrenceId: string | null;
    executionOrigin: PluginMachineExecutionOriginV1 | null | undefined;
    rendererKind: 'hostedWeb' | 'reactNative';
}>): Readonly<Record<string, unknown>> | null {
    const { projection, executionOrigin, occurrenceId } = input;
    if (!projection || !executionOrigin || !occurrenceId) return null;
    const page = projection.surfacePlacementsById[input.pagePlacementId];
    if (page?.occurrenceId !== occurrenceId || page.renderer.kind !== input.rendererKind) return null;
    const family = input.rendererKind === 'reactNative' ? 'reactNativeBundle' : 'hostedWeb';
    const entriesById = family === 'reactNativeBundle' ? projection.reactNativeBundlesById : projection.hostedWebById;
    const id = resolvePluginUiProjectionContributionId({
        family, pluginId: input.pluginId, contributionId: page.renderer.contributionId, entriesById,
    });
    const artifact = id ? entriesById[id] : undefined;
    if (artifact?.artifactSelectionOwner !== 'daemonProjection' || artifact.occurrenceId !== occurrenceId) return null;
    const artifactOrigin = readPluginUiProjectionEntryOrPackageExecutionOrigin(projection, artifact);
    return artifactOrigin && arePluginMachineExecutionOriginsEqual(artifactOrigin, executionOrigin) ? artifact : null;
}

/** A declared view supplies the page's presentation while the route retains its base page. */
export function resolvePluginPageView<Page extends Readonly<{ id: string }>>(
    page: Page | null,
    pages: readonly Page[] | undefined,
    pluginId: string,
    view: string | null,
): Page | null {
    if (view === null) return page;
    const id = buildPluginSurfaceDestinationId(pluginId, view.trim());
    return page?.id === id ? page : pages?.find(candidate => candidate.id === id) ?? page;
}

/**
 * Resolve the page an exact `openSurface(destination, …)` reference names.
 *
 * The Protocol owns exact qualified identity, so a cross-plugin navigation
 * resolves through this one host catalog without a caller-side fallback.
 * Availability remains the catalog/handler decision.
 */
export function resolvePluginPageForReference(input: Readonly<{
    pages: readonly PluginPage[];
    destination: PluginUiDestinationReferenceV1;
}>): PluginPage | null {
    return resolvePluginPageForRoute({
        pages: input.pages,
        pluginId: input.destination.pluginId,
        localId: input.destination.localId,
    });
}

/** A mounted owner carries one prior catalog, scoped by the incumbent Account and locale. */
export function usePluginPages(input: Omit<Parameters<typeof resolvePluginPages>[0], 'target'> & { target: PluginPageTarget | null; accountLifetime?: ServerAccountScopeLifetime | null }): readonly PluginPage[] {
    const authority = input.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : input.accountLifetime;
    const locale = getPreferredLanguage();
    const targetKey = input.target ? pluginPageTargetKey(input.target) : null;
    const previous = React.useRef<Readonly<{
        authority: typeof authority; locale: string; targetKey: string | null; pages: readonly PluginPage[];
    }> | null>(null);
    return React.useMemo(() => {
        const baseline = previous.current?.authority === authority && previous.current.locale === locale
            && previous.current.targetKey === targetKey ? previous.current.pages : undefined;
        const pages = input.target ? resolvePluginPages({ ...input, target: input.target, baseline }) : [];
        previous.current = { authority, locale, targetKey, pages };
        return pages;
    }, [authority, input.localize, input.placements, input.policyContext, locale, targetKey]);
}
