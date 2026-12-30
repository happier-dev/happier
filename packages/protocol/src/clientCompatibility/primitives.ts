export const SESSION_SYNC_PROTOCOL_VERSION_RUNTIME_ACTIVITY = 2 as const;
export const SESSION_SYNC_PROTOCOL_VERSION_PUBLISHER_AUTHORITY_CHECK = 3 as const;
export const PENDING_INPUT_PROTOCOL_VERSION_V1 = 1 as const;
export const PENDING_INPUT_PROTOCOL_VERSION_V2 = 2 as const;
export const PENDING_INPUT_PROTOCOL_VERSION_V3 = 3 as const;
/** Identity-bound reset holds, installed Machine release and waiting metadata reads. */
export const PENDING_INPUT_PROTOCOL_VERSION_V4 = 4 as const;
/** Current-publisher retained next-turn context may accompany a later input claim. */
export const PENDING_INPUT_PROTOCOL_VERSION_V5 = 5 as const;
/** Home can retain an admitted native Session response when its publisher is unreachable. */
export const PENDING_INPUT_PROTOCOL_VERSION_V6 = 6 as const;
/** Run claims distinguish already waiting send-now inputs from new interrupts. */
export const PENDING_INPUT_PROTOCOL_VERSION_V7 = 7 as const;
/** The current turn can accept compatible waiting inputs through conditional steering. */
export const PENDING_INPUT_PROTOCOL_VERSION_V8 = 8 as const;
export const CURRENT_PENDING_INPUT_PROTOCOL_VERSION = PENDING_INPUT_PROTOCOL_VERSION_V8;
export const EXTERNAL_SESSION_IMPORT_PUBLICATION_FENCE_VERSION_V1 = 1 as const;
export const EXTERNAL_SESSION_HOSTED_ADMISSION_VERSION_V2 = 2 as const;
export const EXTERNAL_SESSION_RUNTIME_BOUND_ADMISSION_VERSION_V3 = 3 as const;
export const CURRENT_EXTERNAL_SESSION_IMPORT_PUBLICATION_FENCE_VERSION =
  EXTERNAL_SESSION_RUNTIME_BOUND_ADMISSION_VERSION_V3;
