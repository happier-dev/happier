import * as React from 'react';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WidgetInstanceV1, WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';

import { useAddressedWidgetAreaRuntime, useWidgetAreaRuntime } from './WidgetAreaPluginUi';
import { UsageWidgetBatchBoundary } from '@/components/settings/usage/widgets/usageWidgetBatch';
import type { WidgetSetupDraft } from '@/components/widgets/add/widgetSetupModel';
import type { WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';

import { WidgetSurface } from './WidgetSurface';
import { widgetDefinitionOfCandidate } from './widgetSurfaceSetup';
import { isPublicProfileWidgetSurfaceV1 } from '@happier-dev/protocol/widgets';
import { PublicProfileWidgetPreviewBoundary } from '@/components/settings/account/publicProfile/PublicProfileWidgetSurface';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { ProjectWidgetAreaContextV1 } from '@/sync/domains/widgets/projectWidgetAreaContext';

/**
 * The Set up / Edit inputs step's live preview: the same instance body every surface mounts, at the
 * draft's bindings. It goes through the configured-target owner, so a widget pinned to Session B reads
 * with B's own access, machine and plugin projection even when the step opened in A's Companion or on
 * Home. Mounted only while the step is open and the draft resolves; a changed binding retires it.
 */
export function WidgetSetupPreview(props: Readonly<{
    scope: WidgetSurfaceRefV1;
    admittedViewer?: ServerAccountScope;
    providedContext: Readonly<Record<string, readonly JsonValue[]>>;
    projectContext?: ProjectWidgetAreaContextV1 | null;
    candidate: WidgetCandidate;
    draft: WidgetSetupDraft;
    /** The host card's fact: another person can write this content, so its preview runs under the card's limits. */
    othersCanWrite?: boolean;
    /** The placed copy's own network choice. */
    networkOverride?: WidgetInstanceV1['networkOverride'];
    testID: string;
}>): React.ReactElement {
    const appRuntime = useWidgetAreaRuntime();
    const addressed = useAddressedWidgetAreaRuntime();
    const { candidate, draft } = props;
    // A public profile takes no network choice; its copy drops it too.
    const networkOverride = isPublicProfileWidgetSurfaceV1(props.scope) ? undefined : props.networkOverride;
    const instance = React.useMemo(() => ({
        v: 1 as const,
        id: `setup-preview:${candidate.key}`,
        definition: widgetDefinitionOfCandidate(candidate),
        bindings: draft.bindings,
        ...(networkOverride ? { networkOverride } : {}),
    }), [candidate, draft.bindings, networkOverride]);
    const body = (
        <UsageWidgetBatchBoundary><WidgetSurface
            scope={props.scope}
            admittedViewer={props.admittedViewer}
            providedContext={props.providedContext}
            projectContext={props.projectContext}
            descriptor={candidate}
            instance={instance}
            othersCanWrite={props.othersCanWrite}
            appRuntime={appRuntime}
            accountLifetime={addressed?.accountLifetime ?? undefined}
            presentation="content"
            size={draft.size}
            recordRevision={`setup-preview:${stableJsonStringify(draft.bindings)}`}
            testID={props.testID}
        /></UsageWidgetBatchBoundary>
    );
    return isPublicProfileWidgetSurfaceV1(props.scope) ? <PublicProfileWidgetPreviewBoundary scope={props.scope}>{body}</PublicProfileWidgetPreviewBoundary> : body;
}
