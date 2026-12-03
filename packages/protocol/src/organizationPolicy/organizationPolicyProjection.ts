import { z } from 'zod';
import { OrganizationPolicyV1Schema, OrganizationPolicySourceSchema, OrganizationPolicyLimitsV3Schema, ORGANIZATION_POLICY_LOCKED_FIELDS, getOrganizationPolicyDisplaySupportUrl, getOrganizationPolicyLimits, getOrganizationPolicyLockedFields, getOrganizationPolicySessionDefaults, projectOrganizationPolicyDiagnostic, type OrganizationPolicyLoadResult } from './organizationPolicyV1.js';

const sourceSchema = OrganizationPolicySourceSchema.extend({
  kind: OrganizationPolicySourceSchema.shape.kind.or(z.literal('draft')),
});
const endpointSchema = z.object({ origin: z.string(), locked: z.boolean() }).strict();
export const OrganizationPolicyDiagnosticSchema = z.object({ path: z.string(), issueCode: z.string() }).strict();
export const OrganizationPolicyProjectionSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('absent') }).strict(),
  z.object({
    status: z.literal('invalid'),
    source: sourceSchema.optional(),
    error: OrganizationPolicyDiagnosticSchema,
  }).strict(),
  z.object({
    status: z.literal('loaded'),
    source: sourceSchema.optional(),
    policy: z.object({
      schemaVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]),
      organization: z.string(),
      supportUrl: z.string().optional(),
      features: OrganizationPolicyV1Schema.shape.features,
      accountService: endpointSchema.optional(),
      home: endpointSchema.optional(),
      personalHome: OrganizationPolicyV1Schema.shape.personalHome,
      relays: z.object({
        policy: OrganizationPolicyV1Schema.shape.relays.unwrap().shape.policy,
        urlCount: z.number().int().nonnegative(),
      }).strict().optional(),
      sessionDefaults: z.object({ locked: z.boolean(), fields: z.array(z.string()) }).strict().optional(),
      limits: OrganizationPolicyLimitsV3Schema.optional(),
      lockedFields: z.array(z.enum(ORGANIZATION_POLICY_LOCKED_FIELDS)),
    }).strict(),
  }).strict(),
]);
export type OrganizationPolicyProjection = z.infer<typeof OrganizationPolicyProjectionSchema>;

/** Project schema facts and endpoint origins without exposing raw input or paths. */
export function projectOrganizationPolicy(result: OrganizationPolicyLoadResult, draft = false): OrganizationPolicyProjection {
  if (result.status === 'absent') return result;
  const source = draft ? { kind: 'draft' as const, shadowedFile: false } : result.source;
  if (result.status === 'invalid') {
    return {
      status: 'invalid', source,
      error: projectOrganizationPolicyDiagnostic(result.error),
    };
  }
  const { policy } = result;
  const defaults = getOrganizationPolicySessionDefaults(result);
  const endpoint = (value: Readonly<{ url: string; locked: boolean }> | undefined) =>
    value && { origin: new URL(value.url).origin, locked: value.locked };
  return {
    status: 'loaded', source,
    policy: {
      schemaVersion: policy.schemaVersion,
      organization: policy.organization,
      supportUrl: getOrganizationPolicyDisplaySupportUrl(result),
      features: policy.features,
      accountService: endpoint(policy.accountService),
      home: endpoint(policy.home),
      personalHome: policy.personalHome,
      relays: policy.relays && { policy: policy.relays.policy, urlCount: policy.relays.urls?.length ?? 0 },
      sessionDefaults: defaults ? { locked: defaults.locked, fields: Object.keys(defaults.values).sort() } : undefined,
      limits: getOrganizationPolicyLimits(result),
      lockedFields: getOrganizationPolicyLockedFields(result),
    },
  };
}
