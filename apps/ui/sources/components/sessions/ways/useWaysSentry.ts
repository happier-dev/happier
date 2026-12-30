import * as React from 'react';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { SENTRY_CONTRIBUTION_ID, SENTRY_ISSUE_SCAN_ACTION_ID, SENTRY_MAX_NATIVE_ISSUE_PAGE_LIMIT, SENTRY_PLUGIN_ID,
    TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1, TriageReadConfiguredSourceInstancesResultV1Schema } from '@happier-dev/triage-protocol/v1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import type { WaysSource } from './waysToHelpRun';

export type WaysSentry = Readonly<{ id: string; label: string | null; source: WaysSource }>;

const NONE: readonly WaysSentry[] = [];
const ACTION_ID = formatQualifiedPluginActionId({ pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_ISSUE_SCAN_ACTION_ID });

/** The Sentry sources this person set up, each with the read its owner prepared. Listing them asks Sentry nothing. */
export function useWaysSentry(lifetime: ServerAccountScopeLifetime | null): readonly WaysSentry[] {
    const [sources, setSources] = React.useState(NONE);
    React.useEffect(() => {
        setSources(NONE);
        if (!lifetime) return;
        const asking = new AbortController();
        void scopedHomeActionExecutor(lifetime.scope)(ACTION_INVOKE_ACTION_ID_V1, {
            action: TRIAGE_SOURCES_READ_CONFIGURED_ACTION_REF_V1,
            input: { v: 1, source: { pluginId: SENTRY_PLUGIN_ID, localId: SENTRY_CONTRIBUTION_ID },
                initialScanPage: { kind: 'initial', limit: SENTRY_MAX_NATIVE_ISSUE_PAGE_LIMIT } },
        }, { surface: 'ui', signal: asking.signal }).then(answer => {
            const read = answer.ok ? TriageReadConfiguredSourceInstancesResultV1Schema.safeParse(answer.result) : null;
            if (asking.signal.aborted || !read?.success || read.data.kind !== 'read') return;
            setSources(read.data.instances.flatMap(({ configured, sourceRead }) => sourceRead
                ? [{ id: configured.instance.sourceInstanceId, label: configured.locator?.displayLabel ?? null, source: { actionId: ACTION_ID, sourceRead } }] : []));
        }, () => {});
        return () => asking.abort();
    }, [lifetime]);
    return sources;
}
