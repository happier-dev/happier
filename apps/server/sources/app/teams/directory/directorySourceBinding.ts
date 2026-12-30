import { isDeepStrictEqual } from "node:util";
import { z } from "zod/mini";
import type { WorkosReadBinding } from "@/app/integrations/workos/workosBrokerHome";
import type { ManagedIdentityProviderKindV1 } from "@happier-dev/protocol/home/governance";
import { computeCanonicalDomainSeparatedDigest } from "@happier-dev/protocol/crypto/canonicalDigest";

import { WorkosDirectoryBrokerBindingSchema } from "@/app/integrations/workos/workosDirectoryAdapter";

const ExactExternalIdSchema = z.string().check(z.minLength(1), z.maxLength(512));
const TeamDirectoryBindingConfigV1Schema = z.discriminatedUnion("kind", [
    z.strictObject({
        v: z.literal(1),
        kind: z.literal("workos_directory"),
        workosDirectoryId: z.string().check(z.minLength(1), z.maxLength(256)),
        broker: z.optional(WorkosDirectoryBrokerBindingSchema),
    }).check(z.refine(binding => binding.broker === undefined || binding.broker.link.directoryId === binding.workosDirectoryId)),
    z.strictObject({
        v: z.literal(1),
        kind: z.literal("github_organization"),
        githubOrganizationLogin: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
    }),
]);

export type TeamDirectoryBindingConfigV1 = z.infer<typeof TeamDirectoryBindingConfigV1Schema>;

export function workosDirectoryBindingMatchesPlatform(
    binding: Pick<Extract<TeamDirectoryBindingConfigV1, { kind: "workos_directory" }>, "broker">,
    mode: "direct" | "broker" | undefined,
    organizationId: string,
    permit?: WorkosReadBinding["permit"],
): boolean {
    return mode === "broker"
        ? binding.broker?.link.organizationId === organizationId && isDeepStrictEqual(permit, { v: 1, ...binding.broker.permission })
        : binding.broker === undefined;
}

export const DIRECTORY_SOURCE_PROVIDER_KINDS = {
    workos_directory: "workos_sso",
    github_organization: "github_app_identity",
} as const satisfies Readonly<Record<TeamDirectoryBindingConfigV1["kind"], ManagedIdentityProviderKindV1>>;

export const DIRECTORY_SOURCE_KINDS = Object.keys(DIRECTORY_SOURCE_PROVIDER_KINDS) as TeamDirectoryBindingConfigV1["kind"][];

export function parseTeamDirectoryBindingConfigV1(value: unknown): TeamDirectoryBindingConfigV1 {
    return TeamDirectoryBindingConfigV1Schema.parse(value);
}

function deriveExternalSourceKey(kind: TeamDirectoryBindingConfigV1["kind"], parts: readonly string[]): string {
    for (const part of parts) ExactExternalIdSchema.parse(part);
    return `${kind}:${computeCanonicalDomainSeparatedDigest(`happier.${kind}.source.v1`, parts)}`;
}

export function deriveWorkosDirectoryExternalSourceKey(params: Readonly<{
    organizationId: string;
    directoryId: string;
}>): string {
    return deriveExternalSourceKey("workos_directory", [params.organizationId, params.directoryId]);
}

export function deriveGithubDirectoryExternalSourceKey(params: Readonly<{
    registrationId: string;
    installationId: bigint;
    organizationId: bigint;
}>): string {
    return deriveExternalSourceKey("github_organization", [
        params.registrationId,
        params.installationId.toString(),
        params.organizationId.toString(),
    ]);
}
