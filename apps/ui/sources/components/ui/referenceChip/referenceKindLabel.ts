import { parseMentionRefV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { INLINE_REFERENCE_ATTACHMENT_SCHEME_V1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';

import { t } from '@/text';

/** What kind of thing a reference points at, in one word; null when its identity names no kind people know. */
export function resolveReferenceKindLabel(ref: string): string | null {
  const parsed = parseMentionRefV1(ref);
  switch (parsed?.scheme) {
    case 'file':
      return parsed.opaque.endsWith('/') ? t('composerReferences.kindFolder') : t('composerReferences.kindFile');
    case INLINE_REFERENCE_ATTACHMENT_SCHEME_V1:
      return t('composerReferences.kindFile');
    case 'session':
      return t('composerReferences.kindSession');
    case 'skill':
      return t('composerReferences.kindSkill');
    case 'vendorPlugin':
      return t('composerReferences.kindPlugin');
    case 'workflow':
      return t('composerReferences.kindWorkflow');
    case 'widget':
      return t('composerReferences.kindWidget');
    default:
      return null;
  }
}
