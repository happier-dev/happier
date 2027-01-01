import * as React from 'react';
import type { ArtifactBodyV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { artifactHtmlBundleFromBodyV1, isArtifactHtmlHeaderV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';

import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { ArtifactBinaryBody } from './ArtifactBinaryBody';
import { ArtifactHtmlBody } from './ArtifactHtmlBody';
import { ArtifactProseBody } from './ArtifactProseBody';
import { ArtifactTableBody } from './ArtifactTableBody';
import { isArtifactTable } from './artifactBrowserModel';
import { ArtifactReadOnlyPreview } from './ArtifactReadOnlyPreview';

/** One version's body in History, drawn as its kind is drawn on its page: a page as a page, a file in its viewer. */
export function ArtifactVersionBody(props: Readonly<{
    artifact: Pick<DecryptedArtifact, 'id' | 'title' | 'headerVersion' | 'header' | 'rawHeader' | 'provenance'>;
    bodyVersion: number;
    previousPictureMayRemain?: true;
    body: ArtifactBodyV1;
    readBytes: React.ComponentProps<typeof ArtifactBinaryBody>['readBytes'];
    scope: ServerAccountScope;
    onReadFailedForGood?: () => void;
}>): React.ReactElement {
    const { artifact, body, bodyVersion, readBytes } = props;
    const header = artifact.rawHeader ?? artifact.header;
    const headerMime = typeof artifact.rawHeader?.mime === 'string' ? artifact.rawHeader.mime : undefined;
    const readPreview = React.useCallback(async (artifactId: string, signal?: AbortSignal) => ({
        bundle: typeof body === 'string' ? artifactHtmlBundleFromBodyV1(body, headerMime, 'stored')
            : artifactHtmlBundleFromBodyV1(await readBytes(artifactId, body, signal), body.mime, 'stored'),
    }), [body, headerMime, readBytes]);
    if (isArtifactHtmlHeaderV1(header)) return <ArtifactHtmlBody artifactId={artifact.id} headerVersion={artifact.headerVersion}
        bodyVersion={bodyVersion} body={body} name={artifact.title || t('artifacts.untitled')} readPreview={readPreview} />;
    if (typeof body === 'string') return <ArtifactReadOnlyPreview artifact={{ ...artifact, bodyVersion, body }}>
        {isArtifactTable(artifact) ? <ArtifactTableBody text={body} /> : <ArtifactProseBody markdown={body} />}
    </ArtifactReadOnlyPreview>;
    return <ArtifactBinaryBody artifactId={artifact.id} reference={body} bodyVersion={bodyVersion} name={artifact.title || t('artifacts.untitled')}
        officeWordReview={artifact.rawHeader?.officeWordReview}
        previousPictureMayRemain={props.previousPictureMayRemain}
        readBytes={readBytes} scope={props.scope} onReadFailedForGood={props.onReadFailedForGood} />;
}
