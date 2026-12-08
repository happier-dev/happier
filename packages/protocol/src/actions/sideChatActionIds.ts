export const SIDE_CHAT_ACTION_IDS = {
  open: 'ui.side_chat.open',
  close: 'ui.side_chat.close',
  focus: 'ui.side_chat.focus',
  switch: 'ui.side_chat.switch',
  list: 'ui.side_chat.list',
} as const;

export type SideChatActionId = typeof SIDE_CHAT_ACTION_IDS[keyof typeof SIDE_CHAT_ACTION_IDS];

const actionIds = new Set<string>(Object.values(SIDE_CHAT_ACTION_IDS));
export function isSideChatActionId(actionId: string): actionId is SideChatActionId {
  return actionIds.has(actionId);
}
