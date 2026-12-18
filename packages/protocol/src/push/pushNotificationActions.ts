export const PUSH_NOTIFICATION_CATEGORY_IDS = {
  permissionRequestV1: 'happier.permissionRequest.v1',
  permissionRequestStrictV1: 'happier.permissionRequestStrict.v1',
  userActionRequestV1: 'happier.userActionRequest.v1',
  questionChoices1V1: 'happier.questionChoices1.v1',
  questionChoices2V1: 'happier.questionChoices2.v1',
  questionChoices3V1: 'happier.questionChoices3.v1',
  questionTextV1: 'happier.questionText.v1',
} as const;

export const PUSH_NOTIFICATION_ACTION_IDS = {
  permissionAllowV1: 'HAPPIER_PERMISSION_ALLOW_V1',
  permissionDenyV1: 'HAPPIER_PERMISSION_DENY_V1',
  permissionViewDiffV1: 'HAPPIER_PERMISSION_VIEW_DIFF_V1',
  userActionOpenV1: 'HAPPIER_USER_ACTION_OPEN_V1',
  questionChoice1V1: 'HAPPIER_QUESTION_CHOICE_1_V1',
  questionChoice2V1: 'HAPPIER_QUESTION_CHOICE_2_V1',
  questionChoice3V1: 'HAPPIER_QUESTION_CHOICE_3_V1',
  questionTextV1: 'HAPPIER_QUESTION_TEXT_V1',
  readyQuickPrompt1V1: 'HAPPIER_READY_QUICK_PROMPT_1_V1',
  readyQuickPrompt2V1: 'HAPPIER_READY_QUICK_PROMPT_2_V1',
  readyQuickPrompt3V1: 'HAPPIER_READY_QUICK_PROMPT_3_V1',
} as const;

export const PUSH_NOTIFICATION_ANDROID_CHANNEL_IDS = {
  defaultV1: 'default',
  permissionRequestsV1: 'happier.permissionRequests.v1',
  userActionRequestsV1: 'happier.userActionRequests.v1',
} as const;

export const NOTIFICATION_READY_QUICK_PROMPTS_MAX = 3;
export const NOTIFICATION_READY_QUICK_PROMPT_MAX_CHARS = 200;

export const NOTIFICATION_READY_QUICK_PROMPT_ACTIONS = [
  { actionId: PUSH_NOTIFICATION_ACTION_IDS.readyQuickPrompt1V1 },
  { actionId: PUSH_NOTIFICATION_ACTION_IDS.readyQuickPrompt2V1 },
  { actionId: PUSH_NOTIFICATION_ACTION_IDS.readyQuickPrompt3V1 },
] as const;

export type NotificationReadyQuickPromptV1 = Readonly<{ label: string; prompt: string }>;

function normalizeQuickPromptText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim();
}

function fnv1a32Hex(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Category identifiers are derived from the exact button set, because Android
 * and iOS categories carry fixed button titles. Registering one category per
 * configured prompt set lets the pushed category show the user's own labels
 * while the CLI and the app derive the same identifier from the same prompts.
 */
export function resolveReadyQuickPromptCategoryId(prompts: unknown): string | null {
  const normalized = readNotificationReadyQuickPrompts(prompts);
  if (normalized.length === 0) return null;
  const material = normalized.map((entry) => `${entry.label}\u0000${entry.prompt}`).join('\u0001');
  return `happier.readyQuickPrompts.v1.${fnv1a32Hex(material)}.${normalized.length}`;
}

/**
 * Validate the prompt payload carried by a ready push. Prompt text is copied
 * into the notification response; callers must still treat it as untrusted
 * input and bound it before sending.
 */
export function readNotificationReadyQuickPrompts(value: unknown): readonly NotificationReadyQuickPromptV1[] {
  if (!Array.isArray(value)) return [];
  const prompts: NotificationReadyQuickPromptV1[] = [];
  for (const entry of value) {
    if (prompts.length >= NOTIFICATION_READY_QUICK_PROMPTS_MAX) break;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const label = normalizeQuickPromptText(record.label).slice(0, NOTIFICATION_READY_QUICK_PROMPT_MAX_CHARS);
    const prompt = normalizeQuickPromptText(record.prompt).slice(0, NOTIFICATION_READY_QUICK_PROMPT_MAX_CHARS);
    if (!label || !prompt) continue;
    prompts.push({ label, prompt });
  }
  return prompts;
}

export function isNotificationReadyQuickPromptAction(actionIdentifier: string): boolean {
  return NOTIFICATION_READY_QUICK_PROMPT_ACTIONS.some((entry) => entry.actionId === actionIdentifier);
}

export function readNotificationReadyQuickPrompt(
  prompts: unknown,
  actionIdentifier: string,
): NotificationReadyQuickPromptV1 | null {
  const index = NOTIFICATION_READY_QUICK_PROMPT_ACTIONS.findIndex((entry) => entry.actionId === actionIdentifier);
  if (index < 0) return null;
  return readNotificationReadyQuickPrompts(prompts)[index] ?? null;
}
