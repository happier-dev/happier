import {
    readSessionMessageProvenance,
    type ContentProvenanceV1,
} from '@happier-dev/protocol/sessions/messages/sessionMessageProvenanceV1';

/** A plugin input identifies external content only when admission retained both external provenance facts. */
export function readExternalSessionInputProvenance(meta: unknown): Readonly<{
    sourceLabel: string | null;
    contentProvenance: ContentProvenanceV1;
}> | null {
    const provenance = readSessionMessageProvenance(meta, 'stored');
    if (provenance?.kind !== 'pluginSession' || !provenance.externalActor || !provenance.contentProvenance) return null;
    return {
        sourceLabel: provenance.displayNameSnapshot?.trim() || null,
        contentProvenance: provenance.contentProvenance,
    };
}
