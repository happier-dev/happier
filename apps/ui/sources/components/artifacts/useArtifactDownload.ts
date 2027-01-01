import * as React from 'react';
import type { ArtifactBlobReferenceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { createActionExecuteFailureError, parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t } from '@/text';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';

import { presentArtifactActionFailure } from './artifactActionFailure';
import { readArtifactActionFailure, type ArtifactActionsClient } from './artifactActionsClient';

/** Saves the document that is on screen, in the version that is on screen, as a file on this device. */
export function useArtifactDownload(input: Readonly<{
    actions: Pick<ArtifactActionsClient, 'exportArtifact'> | null;
    artifactId: string;
    bodyVersion?: number;
    reference?: ArtifactBlobReferenceV1;
    fileName: string;
    previousPictureMayRemain?: true;
}>): Readonly<{ download: () => void; downloading: boolean; failed: boolean; previousPictureMayRemain?: true }> {
    const [downloading, setDownloading] = React.useState(false);
    const [failed, setFailed] = React.useState(false);
    const controllerRef = React.useRef<AbortController | null>(null);
    const key = [input.artifactId, input.bodyVersion, input.reference?.blobId, input.reference?.sha256].join(':');
    React.useEffect(() => {
        setDownloading(false); setFailed(false);
        return () => {
            controllerRef.current?.abort();
            controllerRef.current = null;
        };
    }, [key, input.actions]);
    const run = useEventCallback(async () => {
        if (controllerRef.current) return;
        const controller = new AbortController();
        controllerRef.current = controller;
        setDownloading(true); setFailed(false);
        try {
            const outcome = await input.actions?.exportArtifact({ artifactId: input.artifactId, destination: 'client',
                ...(input.bodyVersion === undefined ? {} : { bodyVersion: input.bodyVersion }),
                ...(input.reference ? { reference: input.reference } : {}), fileName: input.fileName }, { signal: controller.signal });
            if (outcome && 'approvalId' in outcome) return;
            if (outcome && !outcome.ok) throw createActionExecuteFailureError({ ...outcome.failure, ok: false, errorCode: outcome.failure.code,
                error: outcome.failure.error ?? outcome.failure.code });
            if (!outcome?.ok || !('status' in outcome.value)) throw new Error('artifact_export_failed');
        } catch (error) {
            if (!controller.signal.aborted) {
                setFailed(true);
                alertActionFailure(presentArtifactActionFailure(
                    readArtifactActionFailure(parseActionExecuteFailure(error) ?? normalizeActionExecutorThrownError(error)),
                    t('artifacts.browser.loadFailedBody'),
                ));
            }
        } finally {
            if (controllerRef.current === controller) controllerRef.current = null;
            if (!controller.signal.aborted) setDownloading(false);
        }
    });
    const download = React.useCallback(() => { void run(); }, [run]);
    return { download, downloading, failed, previousPictureMayRemain: input.previousPictureMayRemain };
}
