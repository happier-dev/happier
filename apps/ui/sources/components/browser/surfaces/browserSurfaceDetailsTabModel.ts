import { BrowserViewTargetV1Schema, type BrowserViewTargetV1 } from '@happier-dev/protocol/browser/target/v1';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { BrowserOpenViewCommandV1Schema } from '@happier-dev/protocol/browser/control/v1';
import type { BrowserOpenEngineOverride } from '@/sync/domains/browser/adapters/selection';

import type { DetailsTab, DetailsTabState } from '@/components/appShell/panes/details/workspace/detailsWorkspaceTypes';
import type { DetailsTabPresentation } from '@/components/appShell/panes/details/workspace/DetailsTabStrip';
import { resolveBrowserViewIdentityForTarget } from '@/sync/domains/browser/store';
import { withoutPreviewAdmission } from '@/sync/domains/local/services/preview/url';
import { t } from '@/text';

export const BROWSER_LAUNCHPAD_DETAILS_TAB_KEY = 'browser:launchpad';

/**
 * The kind-agnostic details-workspace engine hosts the browser as just another tab. A
 * `browser-view` tab carries the workspace seam (`browserSessionId`, `viewId`, `target`) and the
 * last committed location for restoration;
 * the live per-view CONTENT lifecycle lives in the browser store, while the workspace owns tab
 * order/active/open/close/pin/split/keep-mounted. This collapses the prior two-tab-levels
 * structure (a launchpad tab containing a bespoke inner browser tab strip) onto one engine.
 *
 * The launchpad (new-tab page) is the SAME `browser-view` tab kind carrying a launchpad resource
 * (`mode: 'launchpad'`, no `viewId`/`target`), so the browser surface has exactly one tab kind and
 * one renderer — there is no second `browserSurface` tab path.
 */
export const BROWSER_VIEW_DETAILS_TAB_KIND = 'browser-view';

function normalizeBrowserSurfaceSessionIdPart(value: string): string {
    const normalized = value.trim().replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
    return normalized || 'unknown';
}

/** An id sent with an encrypted Action holds 256 characters, the person's Account id included: a long address ends in its digest. */
const BROWSER_SURFACE_NAME_MAX_LENGTH = 160;

export function createBrowserSurfaceSessionId(parts: readonly string[]): string {
    const name = parts.map(normalizeBrowserSurfaceSessionIdPart).join(':');
    return `browser_surface:${name.length <= BROWSER_SURFACE_NAME_MAX_LENGTH ? name
        : `${name.slice(0, BROWSER_SURFACE_NAME_MAX_LENGTH - 65)}_${computeSha256HexDigest(name)}`}`;
}

function browserTargetSessionPart(target: BrowserViewTargetV1): string | null {
    return 'sessionId' in target && typeof target.sessionId === 'string' && target.sessionId.trim().length > 0
        ? target.sessionId
        : null;
}

export function resolveBrowserTargetSurfaceSessionId(
    scope: string,
    target: BrowserViewTargetV1,
): string {
    const presentationSessionId = createBrowserSurfaceSessionId([
        scope,
        target.kind,
        ...(browserTargetSessionPart(target) ? [browserTargetSessionPart(target) as string] : []),
        target.targetId,
    ]);
    return resolveBrowserViewIdentityForTarget(target, { browserSessionId: presentationSessionId }).browserSessionId;
}

/**
 * The workspace `resource` for the launchpad (new-tab) `browser-view` tab. It carries no per-view
 * identity — only the deterministic `browserSessionId` the surface host seeds an empty view under.
 * Distinguished from a single-view resource by `mode: 'launchpad'`.
 */
export type BrowserViewLaunchpadResource = Readonly<{
    kind: 'browser-view';
    mode: 'launchpad';
    browserSessionId: string;
}>;

export function createBrowserLaunchpadDetailsTab(): DetailsTab {
    return {
        key: BROWSER_LAUNCHPAD_DETAILS_TAB_KEY,
        kind: BROWSER_VIEW_DETAILS_TAB_KIND,
        title: t('browserSurface.title'),
        resource: {
            kind: 'browser-view',
            mode: 'launchpad',
            browserSessionId: createBrowserSurfaceSessionId(['details', BROWSER_LAUNCHPAD_DETAILS_TAB_KEY]),
        } satisfies BrowserViewLaunchpadResource,
    };
}

/**
 * Narrow an unknown workspace `resource` to a {@link BrowserViewLaunchpadResource}. Returns `null`
 * for single-view `browser-view` resources so the renderer can branch launchpad vs. single-view.
 */
export function readBrowserViewLaunchpadResource(value: unknown): BrowserViewLaunchpadResource | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }
    const resource = value as Partial<BrowserViewLaunchpadResource>;
    if (resource.kind !== 'browser-view' || resource.mode !== 'launchpad') {
        return null;
    }
    if (typeof resource.browserSessionId !== 'string' || resource.browserSessionId.trim().length === 0) {
        return null;
    }
    return {
        kind: 'browser-view',
        mode: 'launchpad',
        browserSessionId: resource.browserSessionId,
    };
}

/**
 * The workspace `resource` for a single-view `browser-view` tab. The workspace stays kind-agnostic
 * (`resource: unknown`); this is the typed seam the browser renderer reads back. It deliberately
 * holds NO ordering/active state — those are the workspace's; only per-view content identity.
 */
export type BrowserViewDetailsResource = Readonly<{
    kind: 'browser-view';
    browserSessionId: string;
    viewId: string;
    target: BrowserViewTargetV1;
    machineId?: string;
    engineOverride?: BrowserOpenEngineOverride;
    /** Previews retain only path/query/hash, never a credential or device-local listener origin. */
    currentUrl?: string;
}>;

function normalizeRestoredLocation(target: BrowserViewTargetV1, value: unknown): string | undefined {
    if (typeof value !== 'string' || !value) return undefined;
    try {
        // Preview locations are relative to freshly acquired access, including after a native
        // listener changes. The parse-only base never becomes a persisted or navigated origin.
        const parsed = new URL(value, target.kind === 'externalUrl' ? target.url : 'https://preview.invalid/');
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
        if (target.kind !== 'localServicePreview') return parsed.href;
        const clean = new URL(withoutPreviewAdmission(parsed.href));
        const pathname = clean.pathname.startsWith('//') ? `.${clean.pathname}` : clean.pathname;
        return pathname + clean.search + clean.hash;
    } catch { return undefined; }
}

/**
 * Build a single-view `browser-view` workspace tab from a target. `key` is stable per
 * target+session so re-opening the same target focuses the existing workspace tab (via the
 * reducer's `findGroupIdByTabKey` path) instead of duplicating it. Presentation identities may
 * scope client-owned views; daemon targets keep their semantic identity. Otherwise the canonical details
 * identity is used so the tab's `viewId` matches the content record the opener seeds via
 * `openBrowserTarget`.
 */
export function createBrowserViewDetailsTab(params: Readonly<{
    target: BrowserViewTargetV1;
    browserSessionId?: string;
    viewId?: string;
    scope?: string;
    machineId?: string;
    currentUrl?: string | null;
    engineOverride?: BrowserOpenEngineOverride;
}>): DetailsTab {
    const scopePart = params.scope ?? 'details';
    const { browserSessionId, viewId } = resolveBrowserViewIdentityForTarget(params.target, {
        browserSessionId: params.browserSessionId ?? resolveBrowserTargetSurfaceSessionId(scopePart, params.target),
        viewId: params.viewId,
    });
    const title = params.target.display?.title
        ?? params.target.display?.addressLabel
        ?? t('browserSurface.title');
    const currentUrl = normalizeRestoredLocation(params.target, params.currentUrl);
    return {
        key: `${BROWSER_VIEW_DETAILS_TAB_KIND}:${browserSessionId}:${viewId}`,
        kind: BROWSER_VIEW_DETAILS_TAB_KIND,
        title,
        resource: {
            kind: 'browser-view',
            browserSessionId,
            viewId,
            target: params.target,
            ...(params.machineId ? { machineId: params.machineId } : {}),
            ...(params.engineOverride ? { engineOverride: params.engineOverride } : {}),
            ...(currentUrl ? { currentUrl } : {}),
        } satisfies BrowserViewDetailsResource,
    };
}

/**
 * Narrow an unknown workspace `resource` to a single-view {@link BrowserViewDetailsResource}.
 * Returns `null` for the launchpad `browser-view` resource (which carries no `viewId`/`target`) so
 * the single-view renderer never collides with the launchpad empty-state.
 */
export function readBrowserViewDetailsResource(value: unknown): BrowserViewDetailsResource | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }
    const resource = value as Partial<BrowserViewDetailsResource>;
    if (resource.kind !== 'browser-view') {
        return null;
    }
    if (typeof resource.browserSessionId !== 'string' || typeof resource.viewId !== 'string') {
        return null;
    }
    const parsedTarget = BrowserViewTargetV1Schema.safeParse(resource.target);
    if (!parsedTarget.success) {
        return null;
    }
    const currentUrl = normalizeRestoredLocation(parsedTarget.data, resource.currentUrl);
    const engineOverride = BrowserOpenViewCommandV1Schema.shape.engineOverride.safeParse(resource.engineOverride);
    return {
        kind: 'browser-view',
        browserSessionId: resource.browserSessionId,
        viewId: resource.viewId,
        target: parsedTarget.data,
        ...(typeof resource.machineId === 'string' && resource.machineId.trim() ? { machineId: resource.machineId } : {}),
        ...(engineOverride.success && engineOverride.data ? { engineOverride: engineOverride.data } : {}),
        ...(currentUrl ? { currentUrl } : {}),
    };
}

/** The viewer consumes the workspace's selected Browser source, never an unrelated Details tab. */
export function selectBrowserWorkspaceViewerTab(details: Readonly<{
    tabs: readonly DetailsTabState[];
    activeTabKey: string | null;
}> | null): DetailsTabState | null {
    const selected = details?.tabs.find((tab) => tab.key === details.activeTabKey);
    if (!selected || (!readBrowserViewDetailsResource(selected.resource) && !readBrowserViewLaunchpadResource(selected.resource))) {
        return null;
    }
    return selected;
}

/**
 * A live, per-view favicon/loading snapshot a surface can expose for its `browser-view` tabs.
 * Keyed lookup is by the tab resource's `viewId`; absence means "no live signal yet".
 */
export type BrowserViewTabLivePresentation = Readonly<{
    faviconUrl?: string | null;
    isLoading?: boolean;
}>;

/**
 * Resolve the canonical details-strip leading-glyph presentation for a `browser-view` tab: a
 * spinner while the view is loading, then its favicon, falling back to the per-kind icon (the
 * strip handles that fallback when this returns a slot with no favicon). This is the single seam
 * the browser surface supplies to {@link DetailsTabStrip}'s `resolveTabPresentation`, so the
 * browser participates in the shared tab chrome rather than shipping its own strip.
 *
 * The launchpad (new-tab) tab is intentionally NOT a browser view — it keeps its per-kind home
 * icon — so this returns `null` for it. For a single-view tab the optional `getLivePresentation`
 * lookup (keyed by the resource `viewId`) supplies the live favicon/loading when the surface has
 * it; with no live signal the slot is empty and the strip renders the globe icon.
 */
export function resolveBrowserTabPresentation(
    tab: DetailsTabState,
    getLivePresentation?: (viewId: string) => BrowserViewTabLivePresentation | null | undefined,
): DetailsTabPresentation | null {
    if (tab.kind !== BROWSER_VIEW_DETAILS_TAB_KIND) {
        return null;
    }
    const resource = readBrowserViewDetailsResource(tab.resource);
    if (!resource) {
        // Launchpad (or any non-single-view browser-view tab): no favicon/spinner slot.
        return null;
    }
    const live = getLivePresentation?.(resource.viewId) ?? null;
    return {
        faviconUrl: live?.faviconUrl ?? null,
        isLoading: live?.isLoading ?? false,
    };
}
