import type { DeploymentEnvironmentDetailV1, DeploymentOwnServerContentV1 } from '@happier-dev/deployments/contracts/v1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { deriveKey } from '@happier-dev/protocol/crypto/keyDerivation';
import { createDeploymentProjectRepositoryChangedRefusalV1, createDeploymentSecretsSavedForRefusalV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { environmentSecretMarkV1, sameEnvironmentSecretRepositoryV1, type EnvironmentSecretAnchorV1 } from '@happier-dev/protocol/deployments/environmentSecretAnchorV1';
import type { ProjectSourceRepositorySelectorV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { readEnvironmentMachineSecretGrantEnvelope, type MachineSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { encodeBase64 } from '@/api/encryption';
import { hasResourceContentRoot, withResourceContentRoot } from '@/api/encryption/resourceDataKey';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import type { OpenedDeploymentEnvironmentDetailV1 } from '../readEnvironmentForHost';

/**
 * The value an encrypted Environment's secrets are saved for, made from the saving person's own Account key. Only the
 * Environment's owner, or a member of the Team that owns it, starts one; everybody else keeps the one they opened.
 */
export function createEnvironmentSecretAnchorForHost(input: Readonly<{
    credentials: StoredCredentials; mode: 'plain' | 'e2ee' | 'unknown'; owner: ArtifactOwnerV1; environmentId: string;
}>): EnvironmentSecretAnchorV1 | undefined {
    const { encryption, token } = input.credentials;
    if (input.mode !== 'e2ee' || !encryption || !hasResourceContentRoot(encryption)
        || input.owner.kind !== 'team' && input.owner.accountId !== readAccountIdFromToken(token)) return undefined;
    return { value: withResourceContentRoot(encryption, root => {
        const value = deriveKey(root, 'Happier Environment secrets', [input.environmentId]);
        try { return encodeBase64(value, 'base64url'); } finally { value.fill(0); }
    }) };
}

type SecretTarget = Readonly<{ targetLink: Pick<DeploymentEnvironmentDetailV1['targetLinks'][number]['targetLink'], 'id' | 'source'> }>
    & Pick<DeploymentEnvironmentDetailV1['targetLinks'][number], 'content' | 'savedFor'>;

/** A platform target gets secrets only for the Environment it was linked for. This Account's own save proves it too. */
export function requireTargetLinkSavedForEnvironment(anchor: EnvironmentSecretAnchorV1 | undefined, target: SecretTarget | undefined): void {
    if (!anchor || !target?.content || target.targetLink.source.kind !== 'plugin') return;
    if (target.savedFor?.ownAccount || target.savedFor?.secretMark === environmentSecretMarkV1(anchor, 'target')) return;
    throw createActionExecuteFailureError(createDeploymentSecretsSavedForRefusalV1('target'));
}

/**
 * The one place where secrets meet the Environment they are used for. A grant without a mark was saved before the
 * Environment had one. The mark is part of what the grant was sealed with, so changing it makes the grant unusable.
 */
export function requireSecretsSavedForEnvironment(input: Readonly<{
    environment: Readonly<{ content: Pick<NonNullable<DeploymentEnvironmentDetailV1['content']>, 'secretAnchor'> | null;
        targetLinks?: readonly SecretTarget[] }>;
    targetLinkId?: string;
    grants: readonly MachineSecretGrantV1[];
}>): void {
    const anchor = input.environment.content?.secretAnchor;
    const mark = anchor && environmentSecretMarkV1(anchor, 'grant');
    if (input.grants.some(grant => {
        const saved = readEnvironmentMachineSecretGrantEnvelope(grant.sealedContent)?.secretMark;
        return saved !== undefined && saved !== mark;
    })) throw createActionExecuteFailureError(createDeploymentSecretsSavedForRefusalV1('variables'));
    requireTargetLinkSavedForEnvironment(anchor, input.environment.targetLinks?.find(item => item.targetLink.id === input.targetLinkId));
}

type DeploymentRun = Pick<DeploymentOwnServerContentV1, 'sourceIntent' | 'images' | 'services' | 'domainUrlFacts' | 'ownServer'>;

/** What a settled deployment runs, without what is observed about it later. */
export function runningDeploymentDigestForEnvironment({ sourceIntent, images, services, domainUrlFacts, ownServer }: DeploymentRun): string {
    return computeSha256HexDigest(createCanonicalJsonSigningInput(JSON.parse(JSON.stringify(
        { sourceIntent, images, services, domainUrlFacts, inputBasis: ownServer?.approvedInputBasis }))));
}

/**
 * Code runs with an Environment's secrets only from a deployment that was prepared for it, or from the one that was
 * already running when the Environment's value was started.
 */
export function requireDeploymentSavedForEnvironment(anchor: EnvironmentSecretAnchorV1 | undefined,
    content: DeploymentRun & Pick<DeploymentOwnServerContentV1, 'secretMark'>): void {
    if (!anchor || (content.secretMark === undefined
        ? anchor.runningDeployment !== undefined && anchor.runningDeployment === runningDeploymentDigestForEnvironment(content)
        : content.secretMark === environmentSecretMarkV1(anchor, 'deployment'))) return;
    throw createActionExecuteFailureError(createDeploymentSecretsSavedForRefusalV1('deployment'));
}

export function deploymentSecretMarkForEnvironment(anchor: EnvironmentSecretAnchorV1 | undefined): Readonly<{ secretMark?: string }> {
    return anchor ? { secretMark: environmentSecretMarkV1(anchor, 'deployment') } : {};
}

/**
 * A deployment moves to an Environment with secrets only when it was really prepared for the Environment it comes from,
 * and from the repository the destination's variables were saved with.
 */
export async function requirePromotionSource(source: Readonly<{ secretAnchor?: EnvironmentSecretAnchorV1; trusted: boolean }>,
    receipt: DeploymentRun & Pick<DeploymentOwnServerContentV1, 'secretMark' | 'sourceRepository'>, destination: SecretEnvironment,
    readProjectRepository: () => Promise<ProjectSourceRepositorySelectorV1 | undefined>): Promise<void> {
    if (!source.trusted) throw createActionExecuteFailureError(createDeploymentSecretsSavedForRefusalV1('variables'));
    requireDeploymentSavedForEnvironment(source.secretAnchor, receipt);
    if (receipt.sourceIntent.kind !== 'repository' || !savedForAnotherRepository(destination, receipt.sourceRepository)) return;
    // Saving the variables again helps only if they are behind the Project. Otherwise the deployment is older than its repository.
    if (receipt.sourceRepository) requireRepositorySavedForEnvironment(destination, await readProjectRepository().catch(() => undefined));
    throw createActionExecuteFailureError(createDeploymentSecretsSavedForRefusalV1('deployment'));
}

type SecretEnvironment = Pick<OpenedDeploymentEnvironmentDetailV1, 'plainContent'>
    & Readonly<{ content: Pick<NonNullable<DeploymentEnvironmentDetailV1['content']>, 'secretAnchor' | 'bindings'> }>;

/** The repository the variables were saved for, if this is another one. */
function savedForAnotherRepository({ content, plainContent }: SecretEnvironment, repository: ProjectSourceRepositorySelectorV1 | undefined) {
    const saved = plainContent ? undefined : content.secretAnchor?.repository;
    return saved && content.bindings.some(binding => binding.source.kind === 'secret') && !(repository && sameEnvironmentSecretRepositoryV1(saved, repository))
        ? saved : undefined;
}

/**
 * Saved secrets go only to the repository the Project had when its variables were last saved. A deployment without one is
 * older. The Home can change plain content itself, so comparing would protect nothing there.
 */
export function requireRepositorySavedForEnvironment(environment: SecretEnvironment, repository: ProjectSourceRepositorySelectorV1 | undefined): void {
    const saved = savedForAnotherRepository(environment, repository);
    if (!saved) return;
    if (!repository) throw createActionExecuteFailureError(createDeploymentSecretsSavedForRefusalV1('deployment'));
    // Under the same name only the address changed, so the person has to see that.
    const { nameWithOwner, cloneUrl, sshUrl } = repository.repository;
    throw createActionExecuteFailureError(createDeploymentProjectRepositoryChangedRefusalV1(saved.repository.nameWithOwner !== nameWithOwner ? nameWithOwner
        : (saved.repository.cloneUrl !== cloneUrl ? cloneUrl : saved.repository.sshUrl !== sshUrl ? sshUrl : undefined) ?? repository.provider.baseUrl));
}
