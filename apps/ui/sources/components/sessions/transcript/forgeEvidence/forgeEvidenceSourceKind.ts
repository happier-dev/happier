import type { SessionInputForgeEvidenceV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { t } from '@/text';

export type ForgeEvidenceSourceKind = SessionInputForgeEvidenceV1['items'][number]['source']['kind'];

/** How a person reads where outside evidence came from. */
export function forgeEvidenceSourceKindLabel(kind: ForgeEvidenceSourceKind): string {
  switch (kind) {
    case 'pullRequest':
      return t('message.forgeEvidence.kind.pullRequest');
    case 'hostedCi':
      return t('message.forgeEvidence.kind.hostedCi');
    case 'releaseNotes':
      return t('message.forgeEvidence.kind.releaseNotes');
    case 'alert':
      return t('message.forgeEvidence.kind.alert');
    case 'localTerminal':
      return t('message.forgeEvidence.kind.localTerminal');
    case 'entry':
      return t('message.forgeEvidence.kind.entry');
    case 'databaseFinding':
      return t('message.forgeEvidence.kind.databaseFinding');
  }
}
