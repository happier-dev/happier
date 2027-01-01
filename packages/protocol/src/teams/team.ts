import { lazyZodSchema } from '../lazyZodSchema.js';
import { ReviewRequiredReviewerAccountIdsV1Schema } from '../reviews/reviewCreationAudienceV1.js';
import {
  SessionHistoryAccessV1Schema,
  TeamRoleV1Schema,
  type SessionHistoryAccessV1,
  type TeamRoleV1,
} from './teamRolesV1.js';
export {
  SessionHistoryAccessV1Schema,
  TeamRoleV1Schema,
  type SessionHistoryAccessV1,
  type TeamRoleV1,
};
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { ManagedDefaultsV1Schema, ManagedSessionDefaultsV1Schema } from './managedDefaults.js';
import { LeveledSettingChoicesV1Schema } from './leveledSettingChoicesV1.js';
import { TeamUsageBudgetChangeV1Schema } from './teamUsageBudgetV1.js';
import { BrowserUserBrowserExtensionPolicyV1Schema } from '../browser/permissions/v1.js';
import { z } from '../zodRuntimePolicy.js';
import { HostedTermsAcceptanceSchema } from '../auth/hostedTermsAcceptance.js';

import {
  TeamAuthenticationPolicyV1Schema,
  TeamRestrictedAuthenticationPolicyV1Schema,
} from '../auth/teamAuthenticationPolicy.js';

/**
 * The Team role of one membership. Like the Home role this is a fixed,
 * scope-specific enum: holding a Home role never implies a Team role, and no
 * role authority is ever carried in a bearer token.
 *
 * `guest` is an active, rostered member with the ratified restricted meaning —
 * no governance capability and no Team-principal or Team-default resource
 * eligibility. Only a direct Account grant or an explicit Group grant can
 * authorize a guest, and no consumer may treat it as `member`.
 */
/** The roles that receive Team-principal (Team-default) eligibility downstream. */
export const TEAM_PRINCIPAL_ROLES_V1: readonly TeamRoleV1[] = Object.freeze(['owner', 'admin', 'member']);

/**
 * Whether a Team-principal expansion includes this role. Downstream access and
 * entitlement owners consume this single predicate rather than respelling the
 * guest exclusion, which is the failure the ratified decision exists to prevent.
 */
export function isTeamPrincipalRoleV1(role: TeamRoleV1): boolean {
  return TEAM_PRINCIPAL_ROLES_V1.includes(role);
}

/** Shared audience vocabulary; each resource reads its own independent Team preference. */
export const TeamResourceCreationPolicyV1Schema = lazyZodSchema(() => z.enum(['private_default', 'team_default', 'team_required']));
export type TeamResourceCreationPolicyV1 = z.infer<typeof TeamResourceCreationPolicyV1Schema>;
/** The initial/required Team audience intent for new Team-context Sessions. */
export const TeamSessionCreationPolicyV1Schema = TeamResourceCreationPolicyV1Schema;
export type TeamSessionCreationPolicyV1 = z.infer<typeof TeamSessionCreationPolicyV1Schema>;
/** The initial/required Team audience intent for new Team-context Reviews. */
export const TeamReviewCreationPolicyV1Schema = TeamResourceCreationPolicyV1Schema;
export type TeamReviewCreationPolicyV1 = z.infer<typeof TeamReviewCreationPolicyV1Schema>;

/** May only narrow external sharing; the Session owner still decides each share. */
export const TeamExternalSharingPolicyV1Schema = lazyZodSchema(() => z.enum(['allowed', 'team_admins_only', 'disabled']));
export type TeamExternalSharingPolicyV1 = z.infer<typeof TeamExternalSharingPolicyV1Schema>;

/**
 * The one shared Team/Group membership-history vocabulary. `all_existing` means
 * every otherwise applicable existing grant; `from_membership` means only grants
 * strictly after the actual activation cutoff minted by the membership owner.
 */
/** How members are admitted. This is admission intent, not accepted authentication. */
export const TeamAdmissionModeV1Schema = lazyZodSchema(() => z.enum(['invite_only', 'provisioned', 'jit']));
export type TeamAdmissionModeV1 = z.infer<typeof TeamAdmissionModeV1Schema>;

/**
 * The ratified default history horizon. A new member does not unexpectedly see
 * older Team Sessions; an authorized manager may still choose `all_existing`
 * for a concrete admission.
 */
export const TEAM_DEFAULT_SESSION_HISTORY_ACCESS_V1: SessionHistoryAccessV1 = 'from_membership';

export const TeamManagedDefaultsRevisionV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.minimum(0)));

/**
 * The complete Team policy projection: closed enums with named downstream
 * consumers and managed Session defaults. Group default entries retain their
 * existing Group identity; they confer no resource access.
 *
 * Authentication narrowing consumes the canonical Lane 03 selector codec.
 * Persisted null is inherit; projections retain that one representation.
 */
export const TeamPolicyV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  sessionCreationPolicy: TeamSessionCreationPolicyV1Schema,
  reviewCreationPolicy: z.optional(TeamReviewCreationPolicyV1Schema),
  requiredReviewerAccountIds: z.optional(ReviewRequiredReviewerAccountIdsV1Schema),
  externalSharingPolicy: TeamExternalSharingPolicyV1Schema,
  defaultSessionHistoryAccess: SessionHistoryAccessV1Schema,
  admissionMode: TeamAdmissionModeV1Schema,
  authenticationPolicy: z.nullable(TeamRestrictedAuthenticationPolicyV1Schema),
  /**
   * Malformed persisted policy is never reinterpreted as inheritance. Older
   * Team projections may omit this additive field; current servers always
   * publish it so an administrator can distinguish repair from Home-policy use.
   */
  authenticationPolicyStatus: z.optional(z.enum(['available', 'repair_required'])),
  managedDefaults: z.optional(z.nullable(ManagedDefaultsV1Schema)),
  managedDefaultsStatus: z.optional(z.enum(['available', 'repair_required'])),
  /** Only settings-aware Team reads and sparse saves request the revision. */
  managedDefaultsRevision: z.optional(TeamManagedDefaultsRevisionV1Schema),
  /** Whether this projection shows every Group choice or only this viewer's effective Groups. */
  managedDefaultsGroupReadScope: z.optional(z.enum(['all', 'applicable'])),
  userBrowserExtension: z.optional(BrowserUserBrowserExtensionPolicyV1Schema),
  /** Home-administered Session defaults, readable as a preselect by Team members. */
  homeDefaults: z.optional(z.nullable(ManagedSessionDefaultsV1Schema)),
}));
export type TeamPolicyV1 = z.infer<typeof TeamPolicyV1Schema>;

/**
 * Presentation bounds. These are display limits, not identity keys: two Teams
 * may hold the same name, and nothing derived from a name is ever used for
 * routing, uniqueness, or authorization.
 */
export const TEAM_NAME_MAX_LENGTH_V1 = 80;
export const TEAM_DESCRIPTION_MAX_LENGTH_V1 = 500;

// C0 and C1 control characters that survive whitespace collapsing. Tab, line
// feed, and friends are whitespace and are folded before this test runs.
const TEAM_CONTROL_CHARACTERS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u;

/**
 * The single Team display-name normalizer, shared by the server writer and the
 * client's live preview so both agree on the stored value. It normalizes to
 * NFC, collapses internal Unicode whitespace, and trims — it never folds case
 * or strips characters, because a normalized name is presentation and must not
 * become a uniqueness key.
 */
export function normalizeTeamNameV1(raw: string): string {
  return raw.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

export type TeamNameValidationV1 =
  | Readonly<{ status: 'ok'; name: string }>
  | Readonly<{ status: 'invalid'; reason: 'empty' | 'too_long' | 'control_characters' }>;

/** Normalizes, then admits or rejects with the precise reason the UI shows. */
export function validateTeamNameV1(raw: string): TeamNameValidationV1 {
  const name = normalizeTeamNameV1(raw);
  if (TEAM_CONTROL_CHARACTERS_RE.test(name)) return { status: 'invalid', reason: 'control_characters' };
  if (name.length === 0) return { status: 'invalid', reason: 'empty' };
  if (name.length > TEAM_NAME_MAX_LENGTH_V1) return { status: 'invalid', reason: 'too_long' };
  return { status: 'ok', name };
}

export type TeamDescriptionValidationV1 =
  | Readonly<{ status: 'ok'; description: string | null }>
  | Readonly<{ status: 'invalid'; reason: 'too_long' | 'control_characters' }>;

/**
 * Bounded plain presentation text. Internal line breaks are preserved because
 * a description is a paragraph, but it is never HTML and never authorization
 * metadata. A blank description stores `null` rather than an empty string, so
 * "absent" has one representation.
 */
export function normalizeTeamDescriptionV1(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const description = raw.normalize('NFC').replace(/\r\n?/gu, '\n').trim();
  return description.length === 0 ? null : description;
}

export function validateTeamDescriptionV1(raw: string | null | undefined): TeamDescriptionValidationV1 {
  const description = normalizeTeamDescriptionV1(raw);
  if (description === null) return { status: 'ok', description: null };
  if (TEAM_CONTROL_CHARACTERS_RE.test(description.replace(/\n/gu, ''))) {
    return { status: 'invalid', reason: 'control_characters' };
  }
  if (description.length > TEAM_DESCRIPTION_MAX_LENGTH_V1) return { status: 'invalid', reason: 'too_long' };
  return { status: 'ok', description };
}

const TeamIdV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(64)));
const TeamNameInputV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1), z.maxLength(TEAM_NAME_MAX_LENGTH_V1 * 4)));
const TeamDescriptionInputV1Schema = lazyZodSchema(() => z.string().check(z.maxLength(TEAM_DESCRIPTION_MAX_LENGTH_V1 * 4)));

/**
 * `teams.create`. `initialOwnerAccountId` is how a Home administrator creates a
 * managed Team for somebody else without implicitly becoming a member; when it
 * is absent the authenticated creator becomes the initial owner. Under a
 * `managed_only` Home creation policy the initial owner must be named
 * explicitly — omitting it is refused as `invalid_team_input` rather than
 * silently making the administrator the owner.
 *
 * `requestKey` is the caller's own retry identity, so a lost response cannot
 * create two Teams. It is scoped to actor, operation, and payload at the
 * existing idempotent domain transaction boundary — not a generic Action ledger.
 */
export const TeamCreateInputV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  name: TeamNameInputV1Schema,
  description: z.optional(z.nullable(TeamDescriptionInputV1Schema)),
  initialOwnerAccountId: z.optional(z.string().check(z.minLength(1))),
  requestKey: z.string().check(z.minLength(1), z.maxLength(128)),
  termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
}));
export type TeamCreateInputV1 = z.infer<typeof TeamCreateInputV1Schema>;

/**
 * `teams.update`. Metadata only, authorized by `manageSettings`. An omitted
 * field is unchanged; an explicit null description clears it.
 */
export const TeamUpdateInputV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  teamId: TeamIdV1Schema,
  name: z.optional(TeamNameInputV1Schema),
  description: z.optional(z.nullable(TeamDescriptionInputV1Schema)),
}).check(z.refine((input) => input.name !== undefined || input.description !== undefined, { message: 'Team metadata patch changes nothing' })));
export type TeamUpdateInputV1 = z.infer<typeof TeamUpdateInputV1Schema>;

/**
 * `teams.policy.set`. Omitted means unchanged; the patch commits wholly or not
 * at all so a permitted Session-default edit can never clear a field the actor
 * was not authorized to change.
 *
 * Authentication policy is independently authorized by `manageAuthentication`.
 */
export const TeamAuthenticationPolicyRepairBasisV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  status: z.literal('repair_required'),
}));
export type TeamAuthenticationPolicyRepairBasisV1 = z.infer<typeof TeamAuthenticationPolicyRepairBasisV1Schema>;

export const TeamAuthenticationPolicyComparisonBasisV1Schema = lazyZodSchema(() => z.union([
  TeamRestrictedAuthenticationPolicyV1Schema,
  TeamAuthenticationPolicyRepairBasisV1Schema,
  z.null(),
]));
export type TeamAuthenticationPolicyComparisonBasisV1 = z.infer<
  typeof TeamAuthenticationPolicyComparisonBasisV1Schema
>;

export function countTeamManagedDefaultsEditsV1(input: Readonly<{
  managedDefaults?: unknown;
  managedTeamDefaults?: unknown;
  managedGroupDefaults?: unknown;
  managedSettings?: unknown;
  managedFixedSetting?: unknown;
}>): number {
  return Number(input.managedDefaults !== undefined)
    + Number(input.managedTeamDefaults !== undefined)
    + Number(input.managedGroupDefaults !== undefined)
    + Number(input.managedSettings !== undefined)
    + Number(input.managedFixedSetting !== undefined);
}

const TeamFixedSettingEditV1Schema = lazyZodSchema(() => {
  const basis = { settingId: z.string().check(z.minLength(1)), expectedRevision: TeamManagedDefaultsRevisionV1Schema };
  return z.discriminatedUnion('mode', [
    z.strictObject({ ...basis, mode: z.literal('fixed'), value: StrictJsonValueSchema }),
    z.strictObject({ ...basis, mode: z.literal('member_choice') }),
  ]);
});
const LegacyTeamManagedDefaultsWriteV1Schema = lazyZodSchema(() =>
  z.extend(ManagedDefaultsV1Schema, { team: ManagedSessionDefaultsV1Schema }));

export const TeamPolicySetInputV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  teamId: TeamIdV1Schema,
  sessionCreationPolicy: z.optional(TeamSessionCreationPolicyV1Schema),
  reviewCreationPolicy: z.optional(TeamReviewCreationPolicyV1Schema),
  requiredReviewerAccountIds: z.optional(ReviewRequiredReviewerAccountIdsV1Schema),
  externalSharingPolicy: z.optional(TeamExternalSharingPolicyV1Schema),
  defaultSessionHistoryAccess: z.optional(SessionHistoryAccessV1Schema),
  admissionMode: z.optional(TeamAdmissionModeV1Schema),
  userBrowserExtension: z.optional(BrowserUserBrowserExtensionPolicyV1Schema),
  /** Owners only: every new seat is then charged at once, without a request to approve. */
  autoApproveSeats: z.optional(z.boolean()),
  /** Changed amounts only. They inform the Team's owners and admins and never stop any work. */
  usageBudgets: z.optional(z.array(TeamUsageBudgetChangeV1Schema).check(z.minLength(1))),
  previousAuthenticationPolicy: z.optional(TeamAuthenticationPolicyComparisonBasisV1Schema),
  authenticationPolicy: z.optional(z.nullable(TeamAuthenticationPolicyV1Schema)),
  managedDefaults: z.optional(z.nullable(LegacyTeamManagedDefaultsWriteV1Schema)),
  managedFixedSetting: z.optional(TeamFixedSettingEditV1Schema),
  managedTeamDefaults: z.optional(ManagedSessionDefaultsV1Schema),
  managedGroupDefaults: z.optional(z.strictObject({
    teamGroupId: TeamIdV1Schema,
    defaults: z.nullable(ManagedSessionDefaultsV1Schema),
  })),
  managedSettings: z.optional(z.strictObject({
    target: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('team') }),
      z.strictObject({ kind: z.literal('group'), groupId: TeamIdV1Schema }),
    ]),
    settings: LeveledSettingChoicesV1Schema,
    /** A single-setting Action changes only this key, including a retained fixed choice on reset. */
    settingId: z.optional(z.string().check(z.minLength(1))),
    expectedRevision: TeamManagedDefaultsRevisionV1Schema,
  })),
}).check(z.superRefine((input, context) => {
  if (countTeamManagedDefaultsEditsV1(input) > 1) {
    context.addIssue({ code: 'custom', message: 'Choose one member defaults edit', path: ['managedDefaults'] });
  }
  if ((input.authenticationPolicy !== undefined) !== (input.previousAuthenticationPolicy !== undefined)) {
    context.addIssue({
      code: "custom",
      message: 'Authentication policy edits require the previously read canonical value',
      path: ['previousAuthenticationPolicy'],
    });
  }
}), z.refine((input) => input.reviewCreationPolicy !== undefined
    || input.requiredReviewerAccountIds !== undefined
    || input.sessionCreationPolicy !== undefined
    || input.externalSharingPolicy !== undefined
    || input.defaultSessionHistoryAccess !== undefined
    || input.admissionMode !== undefined
    || input.userBrowserExtension !== undefined
    || input.autoApproveSeats !== undefined
    || input.usageBudgets !== undefined
    || countTeamManagedDefaultsEditsV1(input) > 0
    || input.authenticationPolicy !== undefined, { message: 'Team policy patch changes nothing' })));
export type TeamPolicySetInputV1 = z.infer<typeof TeamPolicySetInputV1Schema>;

/** `teams.archive`, `teams.restore`, `teams.logo.remove`. */
export const TeamRefInputV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  teamId: TeamIdV1Schema,
}));
export type TeamRefInputV1 = z.infer<typeof TeamRefInputV1Schema>;

export const TeamGetInputV1Schema = lazyZodSchema(() => z.extend(TeamRefInputV1Schema, {
  includeManagedDefaultsRevision: z.optional(z.literal(true)),
}));

/**
 * The client/navigation/cache identity. Home-local persistence and server API
 * never redundantly store `serverId`: one server database is one Home, and the
 * client is the only layer that must disambiguate several Homes.
 */
export type TeamAddressV1 = Readonly<{
  serverId: string;
  teamId: string;
}>;
