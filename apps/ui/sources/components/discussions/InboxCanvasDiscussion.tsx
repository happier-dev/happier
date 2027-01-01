import * as React from 'react';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { createArtifactActionsClient } from '@/components/artifacts/artifactActionsClient';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

type CanvasNotice = Readonly<{ artifactId: string; discussionId: string; messageId: string; scope: ServerAccountScope }>;

export async function resolveInboxCanvasDiscussionPage(notice: CanvasNotice, signal: AbortSignal): Promise<string | null> {
    const artifact = await createArtifactActionsClient(notice.scope).getArtifact(notice.artifactId, { signal });
    if (signal.aborted || !artifact.ok || artifact.value.artifact?.header.kind !== DESIGN_SYSTEM_ARTIFACT_KIND_V1) return null;
    const { DESIGN_PLUGIN_ID, DESIGN_STUDIO_ID, designStudioSystemCommentPath } = await import('@happier-dev/plugins-design/studio-paths');
    return buildPluginAppPageRoutePath({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_STUDIO_ID,
        subPath: designStudioSystemCommentPath(notice.artifactId, {
            kind: 'discussion', discussion: { serverId: notice.scope.serverId, discussionId: notice.discussionId }, messageId: notice.messageId,
        }) });
}

/** Follow a canvas notice after the scoped artifact read identifies the page where the comment lives. */
export function InboxCanvasDiscussion({ scope, artifactId, discussionId, messageId, focused, loading, fallback }: CanvasNotice & Readonly<{
    focused: boolean;
    loading: React.ReactElement;
    fallback: React.ReactElement;
}>) {
    const router = useRouter();
    const [ordinaryDiscussion, setOrdinaryDiscussion] = React.useState(false);
    React.useEffect(() => {
        if (!focused) return;
        const controller = new AbortController();
        void resolveInboxCanvasDiscussionPage({ scope, artifactId, discussionId, messageId }, controller.signal).then(href => {
            if (controller.signal.aborted) return;
            if (href) router.redirect(href as Href);
            else setOrdinaryDiscussion(true);
        }, () => {
            if (!controller.signal.aborted) setOrdinaryDiscussion(true);
        });
        return () => controller.abort();
    }, [artifactId, discussionId, focused, messageId, router, scope]);
    return ordinaryDiscussion ? fallback : loading;
}
