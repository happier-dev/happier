import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { SessionEffectiveAccessV1Schema } from './sessionEffectiveAccessV1.js';
import { BrowserUserBrowserExtensionPolicyV1Schema } from '../../browser/permissions/v1.js';

export const SESSION_BROWSER_POLICY_PROJECTION = 'browser-policy';

/** An existing Session's policy, after Home admits the requester. Omission retains the personal default. */
export const AdmittedSessionBrowserPolicyV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: z.string().check(z.minLength(1)),
  userBrowserExtension: z.optional(BrowserUserBrowserExtensionPolicyV1Schema),
}));
export type AdmittedSessionBrowserPolicyV1 = z.infer<typeof AdmittedSessionBrowserPolicyV1Schema>;

/** Home-proven Session access, bound to its installed ephemeral Browser source. */
export const SocketRpcSessionBrowserAuthorizationContextSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('session.browser'),
  sessionId: z.string().check(z.minLength(1)),
  actorAccountId: z.string().check(z.minLength(1)),
  custodianAccountId: z.string().check(z.minLength(1)),
  machineId: z.string().check(z.minLength(1)),
  installationId: z.string().check(z.minLength(1)),
  effectiveAccess: SessionEffectiveAccessV1Schema,
  userBrowserExtension: z.optional(BrowserUserBrowserExtensionPolicyV1Schema),
}));

export type SocketRpcSessionBrowserAuthorizationContext = z.infer<typeof SocketRpcSessionBrowserAuthorizationContextSchema>;

export function isSocketRpcSessionBrowserAuthorizationContext(value: unknown): value is SocketRpcSessionBrowserAuthorizationContext {
  return SocketRpcSessionBrowserAuthorizationContextSchema.safeParse(value).success;
}
