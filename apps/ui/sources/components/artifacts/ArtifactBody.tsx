import * as React from 'react';
import { isArtifactHtmlHeaderV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { WIDGET_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets';

import { parseInstalledAssetPackArtifact } from '@/components/store/catalog/resolveAssetPackPickerData';
import { StoreAssetPackGallery } from '@/components/store/StoreAssetPackGallery';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ArtifactViewRead } from '@/sync/engine/artifacts/syncArtifacts';
import { sync } from '@/sync/sync';
import { t } from '@/text';

import { isArtifactTable, isArtifactTextDocument, readArtifactBodyText, readArtifactCodeLanguage } from './artifactBrowserModel';
import { artifactDocumentMarkdown } from './artifactCodeLanguage';
import { ArtifactBinaryBody } from './ArtifactBinaryBody';
import { ArtifactHtmlBody } from './ArtifactHtmlBody';
import { ArtifactWidgetBody } from './ArtifactWidgetBody';
import { ArtifactPassageSelection, type ArtifactPassageMargin } from './ArtifactPassageSelection';
import { showArtifactPassageRefineSheet } from './ArtifactPassageRefineSheet';
import type { ArtifactFilePosition } from './artifactDetailsTab';
import { ArtifactProseBody } from './ArtifactProseBody';
import { ArtifactTableBody } from './ArtifactTableBody';
import { ArtifactReadOnlyPreview } from './ArtifactReadOnlyPreview';

/** Reads a file's bytes with the Account the page reads with. */
export function useArtifactBytesReader(lifetime: ServerAccountScopeLifetime | undefined) {
    return React.useCallback<typeof sync.fetchArtifactBinary>(async (artifactId, reference, signal) => {
        if (!lifetime) return sync.fetchArtifactBinary(artifactId, reference, signal);
        const { readArtifactBinaryForAccount } = await import('@/sync/ops/actions/actionAccountContext');
        return readArtifactBinaryForAccount(lifetime.scope, artifactId, reference, signal);
    }, [lifetime]);
}

/** Dispatch the opened body through its one kind-specific renderer. */
type ArtifactBodyProps = Readonly<{
    artifact: DecryptedArtifact;
    prepared: ArtifactViewRead | null;
    onRetry: () => void;
    canEdit?: boolean;
    margin?: ArtifactPassageMargin;
    /** The Home this document was opened on, when its link names one. */
    lifetime?: ServerAccountScopeLifetime;
    filePosition?: ArtifactFilePosition;
}>;

export function ArtifactBody(props: ArtifactBodyProps) {
    return <ArtifactReadOnlyPreview artifact={props.artifact} binaryBytes={props.prepared?.binaryBytes}>
        <ArtifactBodyFallback {...props} />
    </ArtifactReadOnlyPreview>;
}

function ArtifactBodyFallback(props: ArtifactBodyProps) {
    const artifact = props.artifact;
    const readBytes = useArtifactBytesReader(props.lifetime);
    const writableRevision = React.useMemo(() => props.canEdit && artifact.bodyVersion !== undefined
        ? { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion } : undefined,
    [props.canEdit, artifact.headerVersion, artifact.bodyVersion]);
    const assetPack = React.useMemo(() => parseInstalledAssetPackArtifact(artifact), [artifact]);
    if (assetPack) return <StoreAssetPackGallery pack={assetPack.pack} />;
    if (isArtifactHtmlHeaderV1(artifact.rawHeader ?? artifact.header)) return <ArtifactHtmlBody
        artifactId={artifact.id} headerVersion={artifact.headerVersion} bodyVersion={artifact.bodyVersion}
        body={artifact.body} name={artifact.title || t('artifacts.untitled')} readPreview={sync.fetchArtifactHtmlPreview}
        preview={props.prepared?.htmlPreview} onRetry={props.onRetry} />;
    if ((artifact.rawHeader ?? artifact.header)?.kind === WIDGET_DEFINITION_ARTIFACT_KIND_V1) return <ArtifactWidgetBody
        artifact={artifact} lifetime={props.lifetime} />;
    if (artifact.body !== null && typeof artifact.body === 'object') return <ArtifactBinaryBody followsNewest
        officeWordReview={artifact.rawHeader?.officeWordReview}
        previousPictureMayRemain={artifact.provenance?.previousPictureMayRemain}
        artifactId={artifact.id} reference={artifact.body} bodyVersion={artifact.bodyVersion} name={artifact.title || t('artifacts.untitled')} readBytes={readBytes}
        initialBytes={props.prepared?.binaryBytes} onRetry={props.onRetry} scope={props.lifetime?.scope} writableRevision={writableRevision} filePosition={props.filePosition} />;
    const body = typeof artifact.body === 'string' ? artifact.body : '';
    const text = readArtifactBodyText(artifact, body);
    if (isArtifactTable(artifact) && isArtifactTextDocument(artifact)) return <ArtifactTableBody text={text} />;
    const language = readArtifactCodeLanguage(artifact);
    // A code document's fence is presentation, never a selectable Doc passage; nor is a structured kind's body.
    if (language || artifact.bodyVersion === undefined || typeof artifact.body !== 'string' || !isArtifactTextDocument(artifact)) {
        return <ArtifactProseBody testID="artifact:body" markdown={artifactDocumentMarkdown(text, language)} />;
    }
    return <ArtifactPassageSelection artifactId={artifact.id} markdown={text} itemEncryptionMode={artifact.storageMode}
        // The text inside an envelope is read, with what stands at it; a passage taken from it would address the envelope's own bytes.
        readOnly={text !== body}
        revision={{ headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion }}
        margin={props.margin} onRequestNativeSelection={showArtifactPassageRefineSheet} scope={props.lifetime?.scope} />;
}
