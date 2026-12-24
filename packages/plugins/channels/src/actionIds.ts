/**
 * Plugin-owned Action ids declared by Channels outside the cross-plugin
 * `@happier-dev/channels-protocol` management catalog.
 */
export const CONVERSATION_BINDING_BATCH_READ_ACTION_ID = 'binding/batch-read-v1' as const;

/** Channels run under this built-in Machine role: without it a machine takes in no messages and answers nobody. */
export const WORK_INTAKE_ROLE_ID = 'intake';
