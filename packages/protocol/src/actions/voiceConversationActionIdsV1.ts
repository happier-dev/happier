
/** Action identity leaf: schema modules and the registry share these constants. */
export const VOICE_BRIEF_REQUEST_ACTION_ID_V1 = 'ui.voice_global.brief.request' as const;
export function isVoiceSayActionId(id: string): boolean {
  return id === 'ui.voice_global.say.start' || id === 'ui.voice_global.say.stop';
}

export function isVoiceBriefActionId(id: string): boolean {
  return id.startsWith('ui.voice_global.brief.');
}

export const VOICE_CONVERSATION_LIST_ACTION_ID_V1 = 'ui.voice_global.conversations.list' as const;

export const VOICE_QUESTION_REVIEW_ACTION_ID_V1 = 'ui.voice_global.questions.review' as const;

export const VOICE_END_ACTION_ID_V1 = 'ui.voice_global.end' as const;

export const VOICE_WATCH_GET_ACTION_ID_V1 = 'ui.voice_global.watch.get' as const;
export const VOICE_WATCH_START_ACTION_ID_V1 = 'ui.voice_global.watch.start' as const;
export const VOICE_WATCH_STOP_ACTION_ID_V1 = 'ui.voice_global.watch.stop' as const;

export function isVoiceWatchActionId(id: string): id is typeof VOICE_WATCH_GET_ACTION_ID_V1
  | typeof VOICE_WATCH_START_ACTION_ID_V1 | typeof VOICE_WATCH_STOP_ACTION_ID_V1 {
  return id === VOICE_WATCH_GET_ACTION_ID_V1 || id === VOICE_WATCH_START_ACTION_ID_V1 || id === VOICE_WATCH_STOP_ACTION_ID_V1;
}

export const VOICE_CONVERSATION_ACTION_IDS = [
  VOICE_QUESTION_REVIEW_ACTION_ID_V1,
  'ui.voice_global.say.start', 'ui.voice_global.say.stop',
  'ui.voice_global.get', 'ui.voice_global.start', VOICE_END_ACTION_ID_V1, 'ui.voice_global.set_muted',
  'ui.voice_global.new_conversation', 'ui.voice_global.continue_conversation',
  VOICE_CONVERSATION_LIST_ACTION_ID_V1, 'ui.voice_global.conversations.open',
  'ui.voice_global.recover', 'ui.voice_global.dismiss', 'ui.voice_global.turn_control',
  'ui.voice_global.hold_begin', 'ui.voice_global.hold_release', 'ui.voice_global.hold_cancel',
  VOICE_WATCH_GET_ACTION_ID_V1, VOICE_WATCH_START_ACTION_ID_V1, VOICE_WATCH_STOP_ACTION_ID_V1,
  VOICE_BRIEF_REQUEST_ACTION_ID_V1, 'ui.voice_global.brief.retry', 'ui.voice_global.brief.stop',
  'ui.voice_global.brief.close', 'ui.voice_global.glance.open', 'ui.voice_global.glance.close',
  'ui.voice_global.transcript.set_visible', 'ui.voice_global.companion.reveal', 'ui.voice_global.position.set',
  'ui.voice_global.setup.open', 'ui.voice_global.setup.close', 'ui.voice_global.open_conversation',
  'ui.voice_global.setup.microphone.permission.request', 'ui.voice_global.setup.system_settings.open',
  'ui.voice_global.dictation.start', 'ui.voice_global.dictation.finish',
  'ui.voice_global.dictation.cancel', 'ui.voice_global.dictation.dismiss',
  'ui.voice_global.dictation.retry',
  'ui.voice_global.history.search', 'ui.voice_global.history.load_older',
  'ui.voice_global.history.export', 'ui.voice_global.history.clear',
] as const;

/** Person-facing commands; gesture/field controls and raw read projections keep their own surfaces. */
export const VOICE_CONVERSATION_COMMAND_PALETTE_ACTION_IDS: readonly (typeof VOICE_CONVERSATION_ACTION_IDS)[number][] = [
  'ui.voice_global.say.start', 'ui.voice_global.say.stop',
  'ui.voice_global.get', 'ui.voice_global.start', VOICE_END_ACTION_ID_V1, 'ui.voice_global.set_muted',
  'ui.voice_global.new_conversation', 'ui.voice_global.continue_conversation', 'ui.voice_global.conversations.open',
  'ui.voice_global.recover', 'ui.voice_global.dismiss', 'ui.voice_global.turn_control',
  VOICE_BRIEF_REQUEST_ACTION_ID_V1, 'ui.voice_global.brief.retry', 'ui.voice_global.brief.stop', 'ui.voice_global.brief.close',
  'ui.voice_global.glance.open', 'ui.voice_global.glance.close', 'ui.voice_global.transcript.set_visible',
  'ui.voice_global.companion.reveal', 'ui.voice_global.setup.open', 'ui.voice_global.setup.close',
  'ui.voice_global.open_conversation', 'ui.voice_global.setup.microphone.permission.request',
  'ui.voice_global.setup.system_settings.open', 'ui.voice_global.history.export', 'ui.voice_global.history.clear',
];
