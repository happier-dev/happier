import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ProjectSourceRepositorySelectorV1Schema, type ProjectSourceRepositorySelectorV1 } from '../projects/sources/projectSourceV1.js';
import { z } from '../zodRuntimePolicy.js';

/**
 * What an encrypted Environment's secrets are saved for. The value is known only to people and computers that can
 * open the Environment. A secret, a platform target and a deployment each carry a mark made from it, so a computer
 * uses them together only with the content they were saved for. Plain and hosted Environments have none.
 */
export const EnvironmentSecretAnchorV1Schema = lazyZodSchema(() => z.strictObject({
    value: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/)),
    /** The Project's repository when the variables were last saved. Another commit of it stays free. */
    repository: z.optional(ProjectSourceRepositorySelectorV1Schema),
    /** Digest of the deployment that was running when the value was started. It has no mark and stays usable. */
    runningDeployment: z.optional(z.string().check(z.regex(/^[a-f0-9]{64}$/))),
}));
export type EnvironmentSecretAnchorV1 = z.infer<typeof EnvironmentSecretAnchorV1Schema>;

/** One-way and different for each use: a grant's mark is readable by the Home and must not help with the other two. */
export function environmentSecretMarkV1(anchor: EnvironmentSecretAnchorV1, use: 'grant' | 'target' | 'deployment'): string {
    return computeSha256HexDigest(`happier:environment-secret-mark:v1\0${use}\0${anchor.value}`);
}

export function sameEnvironmentSecretRepositoryV1(saved: ProjectSourceRepositorySelectorV1, current: ProjectSourceRepositorySelectorV1): boolean {
    return saved.provider.kind === current.provider.kind && saved.provider.baseUrl === current.provider.baseUrl
        && saved.repository.nameWithOwner === current.repository.nameWithOwner
        && saved.repository.cloneUrl === current.repository.cloneUrl && saved.repository.sshUrl === current.repository.sshUrl;
}
