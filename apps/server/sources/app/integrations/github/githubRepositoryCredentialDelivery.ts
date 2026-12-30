import { randomBytes } from 'node:crypto';

import { GITHUB_APP_CLONE_CREDENTIAL_PATH_V1, GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1,
    type GitHubChannelRepositoryCredentialV1 } from '@happier-dev/protocol/identity/githubApps';
import { type MachineInstallationBindingPayloadV1, verifyMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';

type RepositoryCredentialPurpose = 'clone' | 'channels';
type RepositoryCredentialOutcome<Code extends string> =
    | Readonly<{ ok: true; credential: GitHubChannelRepositoryCredentialV1 }>
    | Readonly<{ ok: false; code: Code }>;

/** The caller supplies the installation facts and Account key from its admitted request. */
export async function issueGitHubRepositoryCredentialToInstallation<Code extends string>(input: Readonly<{
    purpose: RepositoryCredentialPurpose;
    recipient: Readonly<{
        binding: unknown;
        expected: MachineInstallationBindingPayloadV1;
        accountMlDsa65Pk: string;
    }>;
    issue: (machineId: string, purpose: RepositoryCredentialPurpose) => Promise<RepositoryCredentialOutcome<Code>>;
}>) {
    const recipient = await verifyMachineInstallationBindingV1(input.recipient);
    if (!recipient) return { ok: false as const, code: 'target_unavailable' as const };

    const issued = await input.issue(recipient.machineId, input.purpose);
    if (!issued.ok) return issued;

    const path = input.purpose === 'clone' ? GITHUB_APP_CLONE_CREDENTIAL_PATH_V1 : GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1;
    return sealGitHubRepositoryCredential({ credential: issued.credential, path,
        recipientPublicKey: Buffer.from(recipient.installationXWingPk, 'base64url') });
}

/** Seal a token after the caller has verified its receiving installation. */
export async function sealGitHubRepositoryCredential(input: Readonly<{
    credential: GitHubChannelRepositoryCredentialV1;
    path: typeof GITHUB_APP_CLONE_CREDENTIAL_PATH_V1 | typeof GITHUB_CHANNEL_REPOSITORY_CREDENTIAL_PATH_V1;
    recipientPublicKey: Uint8Array;
}>) {
    const plaintext = Buffer.from(JSON.stringify(input.credential));
    try {
        const bundle = sealXWingBoxV1({
            plaintext, recipientPublicKey: input.recipientPublicKey, randomBytes, kem: await loadXWingDraft11(),
            purpose: 'team-credential', context: new TextEncoder().encode(input.path),
        });
        return { ok: true as const, sealedCredential: Buffer.from(bundle).toString('base64') };
    } finally {
        plaintext.fill(0);
    }
}
