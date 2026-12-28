import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

/** A server decision projected for presentation; mutation authority is always rechecked. */
export const SessionAccessCapabilitiesV1Schema = lazyZodSchema(() => z.strictObject({
  readTranscript: z.boolean(),
  submitAgentInput: z.boolean(),
  editSessionRecords: z.boolean(),
  approveRuntimePermissions: z.boolean(),
  manageAccess: z.boolean(),
  managePermissionDelegation: z.boolean(),
  managePublicLink: z.boolean(),
  archiveSession: z.boolean(),
  renameSession: z.boolean(),
  assignResponsibility: z.boolean(),
  stopSession: z.boolean(),
  deleteSession: z.boolean(),
}));
export type SessionAccessCapabilitiesV1 = z.infer<typeof SessionAccessCapabilitiesV1Schema>;

export const SessionAccessSourceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('owner') }),
  z.strictObject({ kind: z.literal('direct'), shareId: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('team'), teamId: z.string().check(z.minLength(1)), requiredByTeamPolicy: z.boolean() }),
  z.strictObject({ kind: z.literal('group'), teamId: z.string().check(z.minLength(1)), groupId: z.string().check(z.minLength(1)) }),
]));
export type SessionAccessSourceV1 = z.infer<typeof SessionAccessSourceV1Schema>;

const audienceTeam = { kind: z.literal('team'), teamId: z.string().check(z.minLength(1)) };
const audienceGroup = { kind: z.literal('group'), teamId: z.string().check(z.minLength(1)), groupId: z.string().check(z.minLength(1)) };

/**
 * The Team or Group a row names, never an authorization input. `others` holds the further ones that apply to this
 * person and is absent when there are none, so filters know every Team this person may see on the Session.
 */
export const SessionAudienceContextV1Schema = lazyZodSchema(() => {
  const others = z.optional(z.array(z.discriminatedUnion('kind', [z.strictObject(audienceTeam), z.strictObject(audienceGroup)])));
  return z.discriminatedUnion('kind', [z.strictObject({ ...audienceTeam, others }), z.strictObject({ ...audienceGroup, others })]);
});
export type SessionAudienceContextV1 = z.infer<typeof SessionAudienceContextV1Schema>;

export const SessionEffectiveAccessV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  level: z.enum(['view', 'edit', 'admin', 'owner']),
  sources: z.array(SessionAccessSourceV1Schema),
  capabilities: SessionAccessCapabilitiesV1Schema,
  audienceContext: z.optional(z.nullable(SessionAudienceContextV1Schema)),
  /** Authored organizational context never establishes a grant or audience match. */
  primaryTeamId: z.optional(z.nullable(z.string().check(z.minLength(1)))),
}));
export type SessionEffectiveAccessV1 = z.infer<typeof SessionEffectiveAccessV1Schema>;

export type EffectiveSessionAccessLevelV1 = SessionEffectiveAccessV1['level'];
export type SessionCapabilityV1 = keyof SessionAccessCapabilitiesV1;

export type SessionAccessProjectionRoleV1 = 'owner' | 'recipient' | 'unavailable';

/** Role of an already-validated current access level. */
export function sessionAccessProjectionRoleFromLevelV1(level: EffectiveSessionAccessLevelV1): 'owner' | 'recipient' {
  return level === 'owner' ? 'owner' : 'recipient';
}

/**
 * Canonical role classification for current Session projections and the
 * released owner/direct compatibility marker. This is representation
 * normalization only: it never decides authorization.
 */
export function readSessionAccessProjectionRoleV1(input: Readonly<{
  effectiveAccess?: unknown;
  share?: unknown;
  metadataLayoutVersion?: unknown;
}>): SessionAccessProjectionRoleV1 {
  if (input.effectiveAccess !== undefined) {
    const parsed = SessionEffectiveAccessV1Schema.safeParse(input.effectiveAccess);
    if (!parsed.success) return 'unavailable';
    return sessionAccessProjectionRoleFromLevelV1(parsed.data.level);
  }
  if (input.share === null) return 'owner';
  if (input.share !== undefined) return 'recipient';
  return input.metadataLayoutVersion === undefined || input.metadataLayoutVersion === 0
    ? 'owner'
    : 'unavailable';
}

/**
 * The Home names a Session's computer only to a guest it is shared with. Without that name nothing that runs there,
 * a Run's next message included, can be reached for them. Every surface asks here instead of deciding it again.
 */
export function isSessionMachineNotSharedV1(input: Readonly<{ role: SessionAccessProjectionRoleV1; machineId: string | null | undefined }>): boolean {
  return input.role === 'recipient' && !input.machineId;
}

export const SESSION_MACHINE_NOT_SHARED_ERROR_CODE_V1 = 'session_machine_not_shared';
export function refuseSessionMachineNotSharedV1() {
  return { ok: false, errorCode: SESSION_MACHINE_NOT_SHARED_ERROR_CODE_V1,
    error: 'This runs on the Session owner\u2019s computer, which isn\u2019t shared with you. Ask the Session owner to do it.' } as const;
}

export const SESSION_CAPABILITY_RULES = {
    readTranscript: { level: "view", delegation: false },
    submitAgentInput: { level: "edit", delegation: false },
    editSessionRecords: { level: "edit", delegation: false },
    approveRuntimePermissions: { level: "edit", delegation: true },
    manageAccess: { level: "admin", delegation: false },
    managePermissionDelegation: { level: "admin", delegation: true },
    managePublicLink: { level: "owner", delegation: false },
    archiveSession: { level: "admin", delegation: false },
    renameSession: { level: "admin", delegation: false },
    assignResponsibility: { level: "admin", delegation: false },
    stopSession: { level: "owner", delegation: false },
    deleteSession: { level: "owner", delegation: false },
} as const satisfies Record<SessionCapabilityV1, Readonly<{
  level: EffectiveSessionAccessLevelV1;
  delegation: boolean;
}>>;
export const SESSION_ACCESS_LEVEL_ORDER: readonly EffectiveSessionAccessLevelV1[] = ["view", "edit", "admin", "owner"];

export type SessionAccessGrantCapabilityValueV1 = Readonly<{
  accessLevel: Exclude<EffectiveSessionAccessLevelV1, 'owner'>;
  canApprovePermissions: boolean;
}>;

/** Each capability must be supported by one qualifying grant, including delegation. */
export function projectSessionAccessCapabilitiesV1(input: {
  owner: boolean;
  grants: readonly SessionAccessGrantCapabilityValueV1[];
}): SessionAccessCapabilitiesV1 {
  return Object.fromEntries(Object.entries(SESSION_CAPABILITY_RULES).map(([capability, rule]) => [
    capability,
    input.owner || input.grants.some(grant =>
      SESSION_ACCESS_LEVEL_ORDER.indexOf(grant.accessLevel) >= SESSION_ACCESS_LEVEL_ORDER.indexOf(rule.level)
      && (!rule.delegation || grant.canApprovePermissions)),
  ])) as SessionAccessCapabilitiesV1;
}

/**
 * Whether replacing one explicit grant row would newly supply any capability
 * whose canonical rule requires permission delegation.
 *
 * This is the shared stored-to-requested transition decision used by mutation
 * admission and by grant-row presentation. Retaining or reducing authority is
 * deliberately not treated as a gain.
 */
export function gainsSessionAccessDelegationCapabilityV1(
  previous: SessionAccessGrantCapabilityValueV1 | null,
  next: SessionAccessGrantCapabilityValueV1,
): boolean {
  const before = projectSessionAccessCapabilitiesV1({
    owner: false,
    grants: previous ? [previous] : [],
  });
  const after = projectSessionAccessCapabilitiesV1({ owner: false, grants: [next] });
  return (Object.keys(SESSION_CAPABILITY_RULES) as SessionCapabilityV1[])
    .some((capability) => SESSION_CAPABILITY_RULES[capability].delegation
      && !before[capability]
      && after[capability]);
}

/** Compatibility presentation for released owner/direct envelopes without effectiveAccess. */
export function projectLegacySessionAccessCapabilitiesV1(input: {
  level: EffectiveSessionAccessLevelV1;
  canApprovePermissions?: boolean;
}): SessionAccessCapabilitiesV1 {
  return projectSessionAccessCapabilitiesV1({
    owner: input.level === 'owner',
    grants: input.level === 'owner' ? [] : [{ accessLevel: input.level, canApprovePermissions: input.canApprovePermissions === true }],
  });
}
