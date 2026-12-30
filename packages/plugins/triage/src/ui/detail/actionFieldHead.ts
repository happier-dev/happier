import type { usePluginTranslation } from '@happier-dev/plugin-ui';
import { TRIAGE_DEFAULT_INVESTIGATE_ACTION_ID_V1 } from '@happier-dev/triage-protocol/v1';
import { deriveTriageComposerEntryAttachmentKey } from '../../composer/attachmentValue.js';
import { planTriageEntryTaskTakeV1, type TriageEntrySessionStartRequestV1 } from '../../sessions/entrySessionStartController.js';
import { readTriageActionIntentV1, readTriageActionTitleKeyV1, type TriageActionV1 } from '../../settings/actions.js';

const KEY = 'plugins.triage.surface.detail.actionField';

/**
 * What the message field on an issue's page says over the message: the action with the issue, and what sending it means.
 * "Becomes your work" is said only when sending really takes the issue.
 */
export function readTriageActionFieldHeadV1(
  input: Readonly<{ action: TriageActionV1; item: string }>
    & Pick<TriageEntrySessionStartRequestV1, 'entryRef' | 'workflowSubject' | 'presentation'>,
  text: ReturnType<typeof usePluginTranslation>,
): Exclude<TriageEntrySessionStartRequestV1['pageOwned'], true | undefined> {
  const { action, item, entryRef } = input;
  const titleKey = readTriageActionTitleKeyV1(action);
  const intent = action.actionId === TRIAGE_DEFAULT_INVESTIGATE_ACTION_ID_V1 ? 'investigate' as const : readTriageActionIntentV1(action);
  const takes = planTriageEntryTaskTakeV1(action, input) != null;
  const title = titleKey === null ? text(`${KEY}.other`, '{action} {item}', { action: action.label, item })
    : intent === 'fix' ? text(`${KEY}.fix`, 'Fix {item}', { item })
    : intent === 'ask' ? text(`${KEY}.ask`, 'Ask about {item}', { item })
    : intent === 'investigate' ? text(`${KEY}.investigate`, 'Investigate {item}', { item })
    : text(`${KEY}.other`, '{action} {item}', { action: text(titleKey, action.label), item });
  const detail = takes ? text(`${KEY}.takes`, 'Becomes your work')
    : intent === 'ask' ? text(`${KEY}.answers`, 'Only an answer, nothing changes')
    : intent === 'investigate' ? text(`${KEY}.findsOut`, 'Only finds out, nothing changes')
    : undefined;
  return {
    title,
    ...(detail === undefined ? {} : { detail }),
    placeholder: intent === 'ask' ? text(`${KEY}.askPlaceholder`, 'Ask anything about it…')
      : intent === 'investigate' ? text(`${KEY}.investigatePlaceholder`, 'What do you want to know?')
      : text(`${KEY}.fixPlaceholder`, 'What should be done?'),
    brand: { pluginId: entryRef.source.pluginId },
    attachmentKey: deriveTriageComposerEntryAttachmentKey(entryRef),
  };
}
