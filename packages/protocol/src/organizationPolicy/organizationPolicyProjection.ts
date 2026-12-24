import { lazyZodSchema } from "../lazyZodSchema.js";
import { z } from "../zodRuntimePolicy.js";
import { OrganizationPolicyV1Schema, OrganizationPolicySourceSchema, OrganizationPolicyLimitsV3Schema,
  OrganizationPolicyVersionSchema, OrganizationPolicySignInMethodSchema, OrganizationPolicyClientCertificateSelectorSchema,
  ORGANIZATION_POLICY_LOCKED_FIELDS, getOrganizationPolicyDisplaySupportUrl, getOrganizationPolicyLimits,
  getOrganizationPolicyLockedFields, getOrganizationPolicyPlugins, OrganizationPolicyPluginsSchema, getOrganizationPolicySessionDefaults, projectOrganizationPolicyDiagnostic,
  type OrganizationPolicyLoadResult } from "./organizationPolicyV1.js";

const sourceSchema = lazyZodSchema(() => z.strictObject({
  ...OrganizationPolicySourceSchema.shape,
  kind: z.union([OrganizationPolicySourceSchema.shape.kind, z.literal("draft")]),
}));
const endpointSchema = lazyZodSchema(() => z.strictObject({
  origin: z.string(),
  locked: z.boolean(),
  signInMethod: z.optional(OrganizationPolicySignInMethodSchema),
  clientCertificate: z.optional(z.omit(OrganizationPolicyClientCertificateSelectorSchema, { reference: true })),
}));
export const OrganizationPolicyDiagnosticSchema = lazyZodSchema(() => z.strictObject({ path: z.string(), issueCode: z.string() }));
export const OrganizationPolicyProjectionSchema = lazyZodSchema(() => z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("absent") }),
  z.strictObject({
    status: z.literal("invalid"),
    source: z.optional(sourceSchema),
    error: OrganizationPolicyDiagnosticSchema,
  }),
  z.strictObject({
    status: z.literal("loaded"),
    source: z.optional(sourceSchema),
    policy: z.strictObject({
      schemaVersion: OrganizationPolicyVersionSchema,
      organization: z.string(),
      supportUrl: z.optional(z.string()),
      features: OrganizationPolicyV1Schema.shape.features,
      accountService: z.optional(endpointSchema),
      home: z.optional(z.strictObject({ ...endpointSchema.shape, team: z.optional(z.string()) })),
      personalHome: OrganizationPolicyV1Schema.shape.personalHome,
      relays: z.optional(z.strictObject({
        policy: OrganizationPolicyV1Schema.shape.relays._zod.def.innerType.shape.policy,
        urlCount: z.number().check(z.int(), z.nonnegative()),
      })),
      sessionDefaults: z.optional(z.strictObject({ locked: z.boolean(), fields: z.array(z.string()) })),
      limits: z.optional(OrganizationPolicyLimitsV3Schema),
      plugins: z.optional(z.strictObject({
        catalogOrigin: z.optional(z.string()),
        required: OrganizationPolicyPluginsSchema.shape.required,
        blocked: OrganizationPolicyPluginsSchema.shape.blocked,
      })),
      lockedFields: z.array(z.enum(ORGANIZATION_POLICY_LOCKED_FIELDS)),
    }),
  }),
]));
export type OrganizationPolicyProjection = z.infer<typeof OrganizationPolicyProjectionSchema>;

/** Project schema facts and endpoint origins without exposing raw input or paths. */
export function projectOrganizationPolicy(result: OrganizationPolicyLoadResult, draft = false): OrganizationPolicyProjection {
  if (result.status === "absent") return result;
  const source = draft ? { kind: "draft" as const, shadowedFile: false } : result.source;
  if (result.status === "invalid") {
    return {
      status: "invalid", source,
      error: projectOrganizationPolicyDiagnostic(result.error),
    };
  }
  const { policy } = result;
  const plugins = getOrganizationPolicyPlugins(result);
  const defaults = getOrganizationPolicySessionDefaults(result);
  const endpoint = (value: typeof policy.home | typeof policy.accountService) => {
    if (!value) return undefined;
    return {
      origin: new URL(value.url).origin,
      locked: value.locked,
      ...('signInMethod' in value && value.signInMethod !== undefined ? { signInMethod: value.signInMethod } : {}),
      ...('clientCertificate' in value && value.clientCertificate
        ? { clientCertificate: { locked: value.clientCertificate.locked } } : {}),
    };
  };
  return {
    status: "loaded", source,
    policy: {
      schemaVersion: policy.schemaVersion,
      organization: policy.organization,
      supportUrl: getOrganizationPolicyDisplaySupportUrl(result),
      features: policy.features,
      accountService: endpoint(policy.accountService),
      home: policy.home && { ...endpoint(policy.home)!, ...('team' in policy.home && policy.home.team ? { team: policy.home.team } : {}) },
      personalHome: policy.personalHome,
      relays: policy.relays && { policy: policy.relays.policy, urlCount: policy.relays.urls?.length ?? 0 },
      sessionDefaults: defaults ? { locked: defaults.locked, fields: Object.keys(defaults.values).sort() } : undefined,
      limits: getOrganizationPolicyLimits(result),
      plugins: plugins && {
        ...(plugins.catalog ? { catalogOrigin: new URL(plugins.catalog.url).origin } : {}),
        required: plugins.required, blocked: plugins.blocked,
      },
      lockedFields: getOrganizationPolicyLockedFields(result),
    },
  };
}
