import * as React from 'react';

import type { InteractionTransientQuestionArtifactReferenceV1 } from '@happier-dev/protocol/plugins/interactions/transientV1';

import { useFilePreviewSource, type ResourceFilePreviewSource } from '@/components/ui/media/useFilePreviewSource';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readArtifactViewThroughAction } from '@/sync/ops/actions/lazyDefaultActionExecutor';

const NO_IMAGE = { kind: 'uri', uri: '' } as const;

type QuestionArtifactImage =
    | Readonly<{ phase: 'loading' | 'unavailable'; uri?: undefined }>
    | Readonly<{ phase: 'ready'; uri: string; width?: number; height?: number }>;

export function useQuestionArtifactImage(
    serverId: string | undefined,
    reference?: InteractionTransientQuestionArtifactReferenceV1,
): QuestionArtifactImage {
    const { artifactId, bodyVersion } = reference ?? {};
    const { binding, resolution } = useServerCredentialAccountScopeBinding(artifactId ? serverId : undefined);
    const source = React.useMemo<ResourceFilePreviewSource | null>(() => {
        if (!artifactId || bodyVersion === undefined || !binding) return null;
        return {
            kind: 'resource',
            id: JSON.stringify(['question-image', binding.serverId, binding.accountId, binding.revision, artifactId]),
            name: artifactId,
            lifetime: binding,
            async readBytes(signal) {
                const opened = await readArtifactViewThroughAction(artifactId, binding.scope, signal, { bodyVersion });
                const blob = opened?.artifact.body;
                if (!opened?.binaryBytes || typeof blob !== 'object' || blob === null || !blob.mime.startsWith('image/')) {
                    throw new Error('artifact_image_unavailable');
                }
                return { bytes: opened.binaryBytes, mimeType: blob.mime };
            },
        };
    }, [artifactId, binding, bodyVersion]);
    const preview = useFilePreviewSource({
        enabled: source !== null,
        source: source ?? NO_IMAGE,
        cacheKey: bodyVersion === undefined ? null : String(bodyVersion),
    });
    if (preview.status === 'loaded') return { phase: 'ready', uri: preview.uri };
    if (preview.status === 'loading' || (artifactId && resolution.kind === 'resolving')) return { phase: 'loading' };
    return { phase: 'unavailable' };
}
