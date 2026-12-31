import type { ArtifactBodyV1 } from '../../artifacts/artifactBinaryV1.js';
import type { ArtifactSharingKindAdapterV1, ArtifactSharingResourceV1 } from '../../artifacts/artifactSharingV1.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { BOT_TEMPLATE_ARTIFACT_KIND_V1, BotTemplateArtifactHeaderV1StoredSchema, projectPortableBotTemplateDraftV1,
  readBotTemplateArtifactV1 } from './botTemplateV1.js';

/** Editing a Team-owned draft admits the same portable content as creating it. */
export function canWriteTeamBotTemplateDraftV1(current: ArtifactSharingResourceV1,
  header: Readonly<Record<string, unknown>>, body: ArtifactBodyV1 | null): boolean {
  if (current.owner?.kind !== 'team' || current.header.kind !== BOT_TEMPLATE_ARTIFACT_KIND_V1
    || current.header.state !== 'draft' || current.publicAudience === 'retained') return false;
  const parsedHeader = BotTemplateArtifactHeaderV1StoredSchema.safeParse(header);
  if (!parsedHeader.success || parsedHeader.data.state !== 'draft') return false;
  try {
    const draft = readBotTemplateArtifactV1({ header, body });
    return draft?.state === 'draft' && sameStrictJsonValue(draft, projectPortableBotTemplateDraftV1(draft))
      && sameStrictJsonValue(parsedHeader.data.face ?? null, draft.content.identity.face ?? null);
  } catch { return false; }
}

/** Drafts and their revision history are always owner-private. Only the separate release can be granted. */
export const botTemplateArtifactSharingAdapterV1 = {
  kind: BOT_TEMPLATE_ARTIFACT_KIND_V1,
  canShare(resource) {
    try { return readBotTemplateArtifactV1(resource)?.state === 'released'; }
    catch { return false; }
  },
} satisfies ArtifactSharingKindAdapterV1;
