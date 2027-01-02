import * as React from 'react';
import type { View } from 'react-native';
import type { WorkflowExperimentPicturesV1 } from '@happier-dev/protocol/workflows/workflowExperimentV1';

import { readArtifactPicture } from '@/components/artifacts/readArtifactPicture';
import { useFilePreviewSource, type UseFilePreviewSourceInput } from '@/components/ui/media/useFilePreviewSource';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useOnScreen } from '@/components/ui/presentation/useOnScreen';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export type ExperimentPicture = WorkflowExperimentPicturesV1['after'];

/** A picture is asked for only while its place can be seen on the page in front. */
export function useExperimentPictureWanted(target: React.RefObject<View | null>): boolean {
    const onScreen = useOnScreen(target);
    return useLayoutPresentationActive() && onScreen;
}

/** The whole picture, read once when it is first seen: on its step, in the opened try and large it is the same bytes. */
export function useExperimentPicture({ address: { artifactId, bodyVersion } }: ExperimentPicture, lifetime: ServerAccountScopeLifetime, wanted: boolean) {
    const seen = React.useRef(false);
    seen.current ||= wanted;
    const source = React.useMemo((): UseFilePreviewSourceInput => ({ enabled: true, cacheKey: `version:${bodyVersion}`, source: {
        kind: 'resource', id: JSON.stringify(['experiment-picture', lifetime.scope, artifactId]), name: 'picture', lifetime,
        readBytes: (signal) => readArtifactPicture({ artifactId, bodyVersion }, lifetime, false, signal, undefined, null),
    } }), [artifactId, bodyVersion, lifetime]);
    const read = useFilePreviewSource({ ...source, enabled: seen.current, cacheOnly: !wanted });
    // Anything but a picture comes back as words: there is nothing to show of it.
    const uri = read.status === 'loaded' && read.text === undefined && read.uri ? read.uri : null;
    return { source, uri, unreadable: read.status === 'error' || read.status === 'loaded' && uri === null };
}
