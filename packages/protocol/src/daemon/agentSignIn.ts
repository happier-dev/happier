import { createAnswerReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ConnectedAccountAttemptResponseSchema, ConnectedAccountDaemonCommandSchema, type ConnectedAccountAttemptResponse } from '../connect/connectedAccountDaemonRpcV1.js';
import { PluginAgentCliLoginLaunchSchema, type PluginAgentCliLoginLaunch } from '../plugins/contributions/agentCliMetadata.js';
import { DaemonTerminalLaunchIntentSchema, DaemonTerminalCloseResponseSchema } from './terminal.js';

export { AGENT_SIGN_IN_PREPARE_RPC_METHOD, AGENT_SIGN_IN_STATUS_RPC_METHOD } from './agentSignInMethods.js';

export const AgentSignInStatusRequestSchema = lazyZodSchema(() => z.strictObject({
  agentId: z.string().check(z.trim(), z.minLength(1)),
  definitionId: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export const AgentSignInPrepareRequestSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AgentSignInStatusRequestSchema, {
  method: z.optional(z.enum(['native', 'connected'])),
  serviceId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  launchId: z.optional(PluginAgentCliLoginLaunchSchema.shape.kind),
})).check(z.refine(
  ({ method, launchId }) => launchId === undefined || method === 'native',
  { path: ['launchId'], message: 'A launch ID requires the native sign-in method.' },
)));
/**
 * The OS user a native sign-in on this Machine signs in, as the caller's admission places it. `member` is the
 * requester's own user; `machineOwner` and `sharedAgent` are users other people's Sessions run as.
 */
export const AgentSignInScopeSchema = lazyZodSchema(() => z.enum(['machineOwner', 'member', 'sharedAgent']));
export type AgentSignInScope = z.output<typeof AgentSignInScopeSchema>;
/** A login made in a shared OS user is theirs to use too, so a person confirms it before it starts. */
export function isSharedAgentSignInScope(scope: AgentSignInScope | null | undefined): scope is 'machineOwner' | 'sharedAgent' {
  return scope === 'machineOwner' || scope === 'sharedAgent';
}
export const AgentSignInStatusResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  status: z.enum(['signedIn', 'signedOut', 'unknown']),
  /** Canonical executable presence; null or omission means it could not be established. */
  installed: z.optional(z.nullable(z.boolean())),
  accountLabel: z.optional(z.nullable(z.string())),
  /** Selected credential route, not an assertion that bound material is available. */
  credentialSource: z.optional(z.nullable(z.enum(['connectedAccount', 'machineLogin', 'none']))),
  signInScope: z.optional(AgentSignInScopeSchema),
  checkedAt: z.number(),
  nativeLogin: z.enum(['login_terminal', 'status_only', 'manual_only', 'unsupported']),
  connectedServices: z.array(z.strictObject({ serviceId: z.string(), title: z.string() })),
})));
export const AgentSignInPrepareResponseSchema = createAnswerReadSchema(lazyZodSchema(() => z.union([
  z.strictObject({ method: z.literal('native'), launch: exactAnswerPart(DaemonTerminalLaunchIntentSchema),
    /** The same scope the daemon's Status reports, from the same producer; absent when it reports none. */
    signInScope: z.optional(AgentSignInScopeSchema) }),
  z.strictObject({ method: z.literal('connected'), command: exactAnswerPart(ConnectedAccountDaemonCommandSchema) }),
  z.strictObject({ ok: z.literal(false), errorCode: z.enum(['agent_login_unsupported', 'connected_service_unsupported']), error: z.string() }),
])));
export const MachinesAgentsSignInStartInputSchema = lazyZodSchema(() => z.safeExtend(
  AgentSignInPrepareRequestSchema,
  { machineId: z.string().check(z.trim(), z.minLength(1)) },
));
export const MachinesAgentsSignInStatusInputSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AgentSignInStatusRequestSchema, { machineId: z.string().check(z.trim(), z.minLength(1)) })));
export const MachinesAgentsSignInCancelInputSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(MachinesAgentsSignInStatusInputSchema, { terminalId: z.string().check(z.minLength(1)) })));
export const MachinesAgentsSignInRestartInputSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(MachinesAgentsSignInCancelInputSchema, { launchId: AgentSignInPrepareRequestSchema.shape.launchId })));
export const MachinesAgentsSignInCancelOutputSchema = lazyZodSchema(() => z.union([
  DaemonTerminalCloseResponseSchema,
  z.strictObject({ ok: z.literal(false), errorCode: z.string(), error: z.string() }),
]));
export const MachinesAgentsSignInStartOutputSchema = lazyZodSchema(() => z.union([
  z.strictObject({ terminalKey: z.string().check(z.minLength(1)), terminalId: z.string().check(z.minLength(1)) }),
  ConnectedAccountAttemptResponseSchema,
  z.strictObject({ ok: z.literal(false), errorCode: z.string(), error: z.string() }),
]));
export type MachineCliCredentialSource = NonNullable<AgentSignInStatusResponse['credentialSource']>;
export type AgentSignInPrepareRequest = z.output<typeof AgentSignInPrepareRequestSchema>;
export type AgentSignInLaunchId = PluginAgentCliLoginLaunch['kind'];
export type AgentSignInPrepareResponse = z.output<typeof AgentSignInPrepareResponseSchema>;
export type AgentSignInStatusResponse = z.output<typeof AgentSignInStatusResponseSchema>;
export type MachinesAgentsSignInStartInput = z.output<typeof MachinesAgentsSignInStartInputSchema>;
export type MachinesAgentsSignInStatusInput = z.output<typeof MachinesAgentsSignInStatusInputSchema>;
export type MachinesAgentsSignInCancelInput = z.output<typeof MachinesAgentsSignInCancelInputSchema>;
export type MachinesAgentsSignInRestartInput = z.output<typeof MachinesAgentsSignInRestartInputSchema>;
export type MachinesAgentsSignInCancelOutput = z.output<typeof MachinesAgentsSignInCancelOutputSchema>;
// Retain the Connected Account owner's readonly response contract at this adapter seam.
export type MachinesAgentsSignInStartOutput =
  | Exclude<z.output<typeof MachinesAgentsSignInStartOutputSchema>, { status: string }>
  | ConnectedAccountAttemptResponse;

export function machineAgentSignInTerminalKey(machineId: string, agentId: string, definitionId?: string): string {
  return definitionId === undefined ? `provider-login:${machineId}:${agentId}`
    : `provider-login-definition:${JSON.stringify([machineId, definitionId])}`;
}
