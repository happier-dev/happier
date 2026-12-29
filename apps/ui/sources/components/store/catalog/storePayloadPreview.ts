import { WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { readPortableCrewV1, type PortableCrewV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import {
  PromptBundleBodyV1Schema,
  readSkillBundleContentV1,
} from '@happier-dev/protocol/prompts/library/promptBundleShapeV1';
import {
  isWave2CommunityArtifactKindV1,
  materializeRegistryWorkflowV1,
  type Wave2CommunityArtifactKindV1,
  type RegistryItemPayloadV1,
} from '@happier-dev/protocol/registries';

import type { ArtifactReadOnlyPreviewSource } from '@/components/artifacts/ArtifactReadOnlyPreview';

/** The Store kinds whose frozen payload is a public copy of a private Artifact (Publish and the Community detail). */
export type StoreArtifactPayload =
  | Extract<RegistryItemPayloadV1, { kind: 'workflow' | 'designTemplate' }>
  | Extract<RegistryItemPayloadV1, { kind: 'designSystem'; state: 'published' }>;

/** The payloads a Store detail can review; Git-sourced System listings carry no frozen copy. */
export function isStoreArtifactPayload(
  payload: RegistryItemPayloadV1,
): payload is StoreArtifactPayload {
  return (
    payload.kind === 'workflow' ||
    payload.kind === 'designTemplate' ||
    (payload.kind === 'designSystem' && payload.state === 'published')
  );
}

type StoreExactDocumentPayload = Extract<RegistryItemPayloadV1, { kind: Wave2CommunityArtifactKindV1 | 'theme' }>;

export function isStoreExactDocumentPayload(payload: RegistryItemPayloadV1): payload is StoreExactDocumentPayload {
  return payload.kind === 'theme' || isWave2CommunityArtifactKindV1(payload.kind);
}

/** A Store Crew's own copy, so a surface can show who is in it. Null for another kind, or a body that is not a portable Crew. */
export function openStoreCrewCopy(payload: RegistryItemPayloadV1): PortableCrewV1 | null {
  if (payload.kind !== 'crew') return null;
  try {
    return readPortableCrewV1(JSON.parse(payload.body));
  } catch {
    return null;
  }
}

export type StorePayloadPreview = Readonly<{
  /** The frozen copy as the shared read-only viewer opens it; null when the kind has no viewer. */
  artifact: ArtifactReadOnlyPreviewSource | null;
  binaryBytes?: Uint8Array;
  /** The exact public text: every prompt, parameter and literal that leaves the Account. */
  exactText: string;
}>;

function previewArtifact(
  id: string,
  title: string,
  header: Readonly<Record<string, unknown>>,
  body: ArtifactReadOnlyPreviewSource['body'],
): ArtifactReadOnlyPreviewSource {
  return { id, title, rawHeader: header, body, headerVersion: 1, bodyVersion: 1 };
}

const bundleTextDecoder = new TextDecoder();

export function readStoreBundleText(document: Readonly<{ header: unknown; body: string }>) {
  const skill = readSkillBundleContentV1(document);
  const { entries, ...metadata } = skill?.body ?? PromptBundleBodyV1Schema.parse(JSON.parse(document.body));
  const files = entries.flatMap(({ path, contentKind, contentBase64 }) => {
    if (contentKind !== 'utf8') return [];
    const text = path === 'SKILL.md' && skill ? skill.skillMd : bundleTextDecoder.decode(decodeBase64(contentBase64));
    return [`${path}\n\n${text}`];
  });
  return { files, metadata, entries };
}

/**
 * One reading of a frozen Store payload for review: the Publish sheet before the copy leaves, and the listing detail
 * after. It opens only the bytes in hand (no network) through each kind's own viewer input owner.
 */
export async function openStorePayloadPreview(
  payload: StoreArtifactPayload | StoreExactDocumentPayload,
  title: string,
): Promise<StorePayloadPreview | null> {
  if (payload.kind === 'promptBundle') {
    const { body, ...publication } = payload;
    // Publication also accepts generic bundles and text without Skill frontmatter.
    const { files, metadata: bundle, entries } = readStoreBundleText(payload);
    const inventory = entries.map(({ contentBase64: _bytes, ...entry }) => entry);
    const metadata = JSON.stringify({ ...publication, body: { ...bundle, entries: inventory } }, null, 2);
    return { artifact: null, exactText: [...files, metadata].join('\n\n') };
  }
  if (isStoreExactDocumentPayload(payload)) return { artifact: null, exactText: JSON.stringify(payload, null, 2) };
  const id = `store-preview:${payload.kind}:${payload.version}`;
  if (payload.kind === 'workflow') {
    // Member links stay on their frozen keys; the viewer draws them as nested steps and never opens them.
    const definition =
      'format' in payload
        ? materializeRegistryWorkflowV1(
            payload,
            new Map(
              (payload.members ?? []).map((member) => [member.key, member.key]),
            ),
          )?.definition
        : payload.definition;
    if (!definition) return null;
    return {
      artifact: previewArtifact(
        id,
        title,
        { kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 },
        JSON.stringify({
          kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
          definition,
        }),
      ),
      exactText: JSON.stringify(payload, null, 2),
    };
  }
  const { openPublishedDesignPreviewV1 } =
    await import('@happier-dev/plugins-design/published-content');
  const { snapshot, preview } = openPublishedDesignPreviewV1(
    payload.kind,
    decodeBase64(payload.contentBase64),
  );
  return {
    artifact: preview
      ? previewArtifact(id, title, preview.header, preview.body)
      : null,
    ...(preview?.bytes ? { binaryBytes: preview.bytes } : {}),
    exactText: snapshot,
  };
}
