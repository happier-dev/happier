import {
    PluginUiOpenSurfaceRequestV1Schema,
    projectPluginUiOpenSurfaceFailureCauseV1,
    type PluginUiHostApiErrorCodeV1,
    type PluginUiHostApiRequestEnvelopeV1,
    type PluginUiJsonValueV1,
    type PluginUiOpenSurfaceRequestV1,
} from '@happier-dev/protocol/plugins/ui';

import {
    createPluginSurfaceHostApiError,
    type PluginSurfaceHostApiMethodHandler,
} from './createPluginSurfaceHostApi';
import type { OpenTemporaryWorkspacePage } from '@/components/appShell/workspace/destinationInstanceContext';
import type { PaneRegion } from '@/components/appShell/panes/paneRegionContext';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/**
 * The canonical `openSurface` host request (EU-5a).
 *
 * One Protocol-owned shape serves every producer: the declarative
 * `{ kind: 'openSurface' }` action descriptor and the public mounted-surface
 * host API. A destination is always exact qualified contribution identity;
 * caller-scoped strings are not a navigation contract.
 *
 * `input` is absent, never defaulted: a destination that was opened without
 * input must be able to tell that apart from one opened with `null` or `{}`.
 */
export type PluginSurfaceOpenRequest = PluginUiOpenSurfaceRequestV1;

/**
 * A placement that can select a destination answers with a typed outcome. A
 * destination it cannot resolve is a failure the caller observes, not a silent
 * no-op — the public method returns a promise, and resolving it after doing
 * nothing is indistinguishable from success.
 */
export type PluginSurfaceOpenOutcome =
    | Readonly<{ ok: true }>
    | Readonly<{ ok: false; code: PluginUiHostApiErrorCodeV1; reason: string }>;

export type PluginSurfaceOpenHandler = (
    request: PluginSurfaceOpenRequest,
    sourceAccount?: ServerAccountScope,
    /** Host-local presentation context; never accepted from a plugin payload. */
    openerRegion?: PaneRegion | null,
    openTemporaryPage?: OpenTemporaryWorkspacePage,
) => PluginSurfaceOpenOutcome | Promise<PluginSurfaceOpenOutcome>;

function createOpenSurfaceRefusal(code: PluginUiHostApiErrorCodeV1, reason: string): PluginUiJsonValueV1 {
    return createPluginSurfaceHostApiError(code, [reason], undefined, {
        failureCause: projectPluginUiOpenSurfaceFailureCauseV1(reason),
    });
}

/**
 * The mounted `openSurface` handler parses the public envelope through the
 * single Protocol request owner, then defers destination resolution and
 * selection to the placement that supplied {@link handler}.
 */
export function createPluginSurfaceOpenSurfaceHandler(
    handler: PluginSurfaceOpenHandler,
    isCurrent?: () => boolean,
): PluginSurfaceHostApiMethodHandler {
    return async (request: PluginUiHostApiRequestEnvelopeV1): Promise<PluginUiJsonValueV1> => {
        // `openSurface` is a visible navigation request, but it is still a
        // mount-scoped host operation. A route/pane admission that settles after
        // the source mount retired must not report success to a replacement
        // Account, generation, or renderer.
        if (isCurrent?.() === false) {
            return createPluginSurfaceHostApiError('stale_surface', ['plugin_surface_retired']);
        }
        const parsed = PluginUiOpenSurfaceRequestV1Schema.safeParse(request.payload);
        if (!parsed.success) {
            return createOpenSurfaceRefusal('invalid_payload', 'plugin_surface_open_payload_invalid');
        }

        // The placement's outcome is the authoritative settlement of work
        // admitted at the request's natural boundary: by the
        // time it resolves, the destination was either opened or refused. It is
        // deliberately NOT re-fenced against currentness here — a successful
        // open routinely retires this very mount, and answering that with
        // `stale_surface` told the caller nothing happened after it had, which
        // invites a second navigation.
        const outcome = await handler(parsed.data);
        return outcome.ok
            ? null
            : createOpenSurfaceRefusal(outcome.code, outcome.reason);
    };
}
