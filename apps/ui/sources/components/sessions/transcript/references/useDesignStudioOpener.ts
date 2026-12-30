import * as React from 'react';
import { DESIGN_PLUGIN_ID, DESIGN_STUDIO_ID, resolveDesignStudioArtifactPath } from '@happier-dev/plugins-design';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { projectPluginUiOpenSurfaceFailureCauseV1, type PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';

import { usePluginSurfaceDestinationNavigationBinding } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { useOptionalSessionTranscriptSource } from '../source/SessionTranscriptSourceContext';

/**
 * Opens a design from the chat at one place in it: a proposal, or what was built of it. Design pages open on the active
 * Home only, so a design of another Home has no `open` here.
 */
export function useDesignStudioOpener(design: Readonly<{ serverId: string; artifactId: string }>, tag: string): Readonly<{
    open?: (input: PluginUiJsonValueV1) => void;
    /** Why the design didn't open on the last press. */
    refusal: string | null;
}> {
    const source = useOptionalSessionTranscriptSource();
    const openSurface = usePluginSurfaceDestinationNavigationBinding()?.openSurface;
    const [refusal, setRefusal] = React.useState<string | null>(null);
    const subPath = resolveDesignStudioArtifactPath(DESIGN_WORK_ARTIFACT_KIND_V1, design.artifactId);
    const activeHome = useActiveServerAccountScopeLifetime();
    const onActiveHome = activeHome !== null && areServerProfileIdentifiersEquivalent(design.serverId, activeHome.scope.serverId);
    if (source?.kind !== 'app' || !openSurface || !subPath || !onActiveHome) return { refusal };
    return { refusal, open: (input) => {
        setRefusal(null);
        // The page owner opens the design, or says why it can't. Naming the Home the press was made on lets it refuse
        // once that Home is no longer the active one.
        fireAndForget(Promise.resolve(openSurface({ destination: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_STUDIO_ID }, subPath, input }, activeHome.scope)).then((opened) => {
            if (!opened.ok) setRefusal(resolveActionExecutionFailureMessage({ ok: false, errorCode: opened.code,
                failureCause: projectPluginUiOpenSurfaceFailureCauseV1(opened.reason) },
            t('pluginSurfaces.openRefusal.plugin_surface_open_unavailable')));
        }), { tag });
    } };
}
