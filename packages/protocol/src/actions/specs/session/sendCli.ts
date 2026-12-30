import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';

import { parseAgentPermissionIntentV1Alias } from '../../../runtime/permissionIntentV1.js';
import { actionCliDerivedDefault, type ActionCliBindContext, type ActionCliProjection } from '../../actionCliProjection.js';
import { actionInputRefinementMessage } from '../../executor/actionInputValidation.js';
import type { ActionInputHints } from '../../metadata.js';

/**
 * The explicit Agent-native model source. The Action contract represents it as a
 * null connection id; `native` is only the caller's spelling for it.
 */
export const SESSION_SEND_NATIVE_PROVIDER_CONNECTION_TOKEN = 'native';

/** The caller spelling `--model default` uses to clear a session model override. */
export const SESSION_SEND_DEFAULT_MODEL_TOKEN = 'default';

/** The established CLI budget for plain sends and the --wait shorthand. */
export const SESSION_SEND_DEFAULT_TIMEOUT_SECONDS = 300;

/**
 * The caller shape `happier send` accepts.
 *
 * It differs from canonical `session.message.send` input in exactly the places
 * where the command line has an established shorthand: `--run` instead of a
 * structured recipient, `--permission-mode` aliases, `--model default`,
 * `--provider-connection native`. Everything else is the canonical field under
 * its canonical name, and the canonical schema still validates what the binder
 * below emits.
 */
export const SessionSendCliInputSchema = lazyZodSchema(() => z.strictObject({
  sessionId: z.string().check(z.trim(), z.minLength(1)),
  /**
   * Authored content. It is deliberately not trimmed: the caller's exact argv
   * bytes — leading whitespace, newlines, quotes, Unicode — reach the Action.
   * Only blankness is rejected, the same way the incumbent command rejects it.
   */
  message: z.string().check(z.refine((value) => value.trim().length > 0, actionInputRefinementMessage('must not be blank'))),
  /** The Session-owned interactive Execution Run this input targets. */
  run: z.optional(z.string().check(z.trim(), z.minLength(1))),
  permissionMode: z.optional(z.string().check(z.trim(), z.minLength(1), z.refine((value) => parseAgentPermissionIntentV1Alias(value) !== null, actionInputRefinementMessage('Invalid permission mode')))),
  model: z.optional(z.string().check(z.trim(), z.minLength(1))),
  providerConnection: z.optional(z.string().check(z.trim(), z.minLength(1))),
  localId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  wait: z.optional(z.boolean()),
  reply: z.optional(z.enum(['none', 'wait', 'return'])),
  timeoutSeconds: z.optional(z.number().check(z.int(), z.minimum(1))),
  kind: z.optional(z.enum(['user', 'notice'])),
  /** `--no-deliver` is the short spelling of `--kind notice`. */
  deliver: z.optional(z.boolean()),
  from: z.optional(z.string().check(z.trim(), z.minLength(1))),
}).check(z.superRefine((value, ctx) => {
  if (value.reply !== undefined && value.wait !== undefined) {
    ctx.addIssue({ code: 'custom', ...actionInputRefinementMessage('reply and legacy wait cannot be combined', ['reply']) });
  }
  const notice = isNoticeCliInput(value);
  if (value.kind !== undefined && value.deliver !== undefined && notice === value.deliver
    || (notice ? [value.run, value.permissionMode, value.model, value.providerConnection, value.wait, value.reply, value.timeoutSeconds]
      .some(option => option !== undefined) : value.from !== undefined)) {
    ctx.addIssue({ code: 'custom', ...actionInputRefinementMessage(
      'A note (--kind notice or --no-deliver) goes only with --from and --local-id, and --from only with a note', ['kind']) });
    return;
  }
  // The canonical schema owns the same rule, but it can only name the canonical
  // field. Naming the caller's flags keeps the established diagnostic.
  if (value.providerConnection === undefined) return;
  if (
    value.model === undefined
    || (value.providerConnection !== SESSION_SEND_NATIVE_PROVIDER_CONNECTION_TOKEN
      && value.model === SESSION_SEND_DEFAULT_MODEL_TOKEN)
  ) {
    ctx.addIssue({
      code: "custom",
      ...actionInputRefinementMessage('--provider-connection requires --model <model-id>'),
    });
  }
})));

export type SessionSendCliInput = z.infer<typeof SessionSendCliInputSchema>;

function isNoticeCliInput(value: Readonly<{ kind?: 'user' | 'notice'; deliver?: boolean }>): boolean {
  return value.kind === 'notice' || value.kind === undefined && value.deliver === false;
}

export const SessionSendCliInputHints: ActionInputHints = {
  title: 'Send a message',
  fields: [
    { path: 'sessionId', title: 'Session id or prefix', widget: 'text', required: true },
    { path: 'message', title: 'Message', widget: 'textarea', required: true },
    { path: 'run', title: 'Target execution run id (optional)', widget: 'text' },
    { path: 'permissionMode', title: 'Permission mode override (optional)', widget: 'text' },
    { path: 'model', title: 'Model override, or "default" (optional)', widget: 'text' },
    { path: 'providerConnection', title: 'Provider connection id, or "native" (optional)', widget: 'text' },
    { path: 'localId', title: 'Durable input identity for a safe retry (optional)', widget: 'text' },
    { path: 'wait', title: 'Shorthand for --reply wait', widget: 'boolean' },
    { path: 'reply', title: 'Reply mode (optional)', widget: 'select', options: [
      { value: 'none', label: 'No reply' }, { value: 'wait', label: 'Wait' }, { value: 'return', label: 'Return later' },
    ] },
    { path: 'timeoutSeconds', title: 'Wait timeout in seconds (optional)', widget: 'text' },
    { path: 'kind', title: 'notice leaves a note without waking the Agent (optional)', widget: 'select', options: [
      { value: 'user', label: 'Message' }, { value: 'notice', label: 'Note' },
    ] },
    { path: 'deliver', title: '--no-deliver is the same as --kind notice', widget: 'boolean' },
    { path: 'from', title: 'Name shown before a note (optional)', widget: 'text' },
  ],
};

/**
 * Pure caller-shape projection. It authorizes nothing, resolves nothing and
 * reaches nothing: an omitted `run` constructs no recipient and keeps the
 * main-Session fast path, and an explicit one becomes the strict recipient the
 * canonical Session-input owner then admits or refuses.
 */
export function bindSessionSendCliInput(
  value: Readonly<Partial<SessionSendCliInput>>,
  context: ActionCliBindContext,
): Readonly<Record<string, unknown>> {
  const localId = value.localId ?? actionCliDerivedDefault(context.invocationId);
  if (isNoticeCliInput(value)) {
    return { kind: 'notice', localId,
      ...(value.sessionId === undefined ? {} : { sessionId: value.sessionId }),
      ...(value.message === undefined ? {} : { message: value.message }),
      ...(value.from === undefined ? {} : { from: value.from }) };
  }
  const permissionModeOverride = value.permissionMode === undefined
    ? undefined
    : parseAgentPermissionIntentV1Alias(value.permissionMode) ?? undefined;
  const modelOverride = value.model === undefined
    ? undefined
    : value.model === SESSION_SEND_DEFAULT_MODEL_TOKEN ? null : value.model;
  const providerConnectionId = value.providerConnection === undefined
    ? undefined
    : value.providerConnection === SESSION_SEND_NATIVE_PROVIDER_CONNECTION_TOKEN
      ? null
      : value.providerConnection;
  const reply = value.reply ?? (value.wait ? 'wait' : undefined);
  // Over canonical whole-input JSON this binder sees only the caller fields the
  // caller actually typed, so each projection is conditional on its source.
  return {
    ...(value.sessionId === undefined ? {} : { sessionId: value.sessionId }),
    ...(value.message === undefined ? {} : { message: value.message }),
    ...(value.run === undefined ? {} : { recipient: { kind: 'execution_run' as const, runId: value.run } }),
    ...(permissionModeOverride ? { permissionModeOverride } : {}),
    ...(modelOverride !== undefined ? { modelOverride } : {}),
    ...(providerConnectionId !== undefined ? { providerConnectionId } : {}),
    // The durable identity this send is keyed by. Retrying with it rejoins the
    // exact pending input instead of queueing a second message, so one is always
    // retained — an identity minted out of the caller's reach cannot be named in
    // the failure guidance.
    localId,
    ...(reply === undefined ? {} : { reply }),
    ...(value.timeoutSeconds === undefined
      ? value.reply === undefined && context.canonicalInput?.kind !== 'notice'
        ? { timeoutSeconds: actionCliDerivedDefault(SESSION_SEND_DEFAULT_TIMEOUT_SECONDS) }
        : {}
      : { timeoutSeconds: value.timeoutSeconds }),
  };
}

/**
 * The three friendly spellings of one canonical send.
 *
 * `session run send SESSION RUN MESSAGE` is a compatibility argv alias: it binds
 * the same caller field `run` positionally and reaches the same canonical Action
 * input, with no parser, delivery policy or executor of its own.
 */
export const SESSION_SEND_CLI_PROJECTION: ActionCliProjection = {
  acceptsServerId: true,
  commands: [
    { path: ['session', 'send'], positionals: ['sessionId', 'message'], visibility: 'canonical' },
    { path: ['send'], positionals: ['sessionId', 'message'], visibility: 'alias' },
    {
      path: ['session', 'run', 'send'],
      positionals: ['sessionId', 'run', 'message'],
      visibility: 'alias',
      deprecated: {
        replacement: 'happier send <session> <message> --run <run>',
        removalCondition: 'the approved 0.3 CLI compatibility window has ended',
      },
    },
  ],
  inputSchema: SessionSendCliInputSchema,
  inputHints: SessionSendCliInputHints,
  flagAliases: [
    { path: 'message', aliases: ['--prompt'] },
    { path: 'timeoutSeconds', aliases: ['--timeout'] },
  ],
  bindInput: (value, context) => bindSessionSendCliInput(value as Partial<SessionSendCliInput>, context),
};
