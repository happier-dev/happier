import {
    RunnerPreparedAuthoringV1Schema,
    computeRunnerAuthoringCommitmentV1,
    type RunnerPreparedAuthoringV1,
    type RunnerReviewedFileV1,
} from '@happier-dev/protocol/ephemeralRunner/launchManifest';
import type { VerifiedRunnerArtifactV1 } from '@happier-dev/protocol/ephemeralRunner/runnerArtifact';
import type { ComposerSnapshotV1 } from '@happier-dev/protocol/plugins/ui/composer';
import type { ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { SessionAuthoringValueV1Schema, type SessionAuthoringValueV1 } from '@happier-dev/protocol/sessions/authoring/index';
import type { ExpectedMarketplaceListingV1 } from '@happier-dev/protocol/marketplace/internal';
import { RunnerEndpointFactsRecipientV1Schema, type RunnerEndpointFactsRecipientV1 } from '@happier-dev/protocol/ephemeralRunner/activation';
import type { RunnerMcpMaterialV1 } from '@happier-dev/protocol/ephemeralRunner/runnerMcpMaterial';

import { isTokenOnlyAuthCredentials, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveBundledAgentIdFromContributionIdentity } from '@/agents/catalog/catalog';
import type { RunnerActivationClient } from '@/sync/api/ephemeralRunner/runnerActivationClient';
import type { Encryption } from '@/sync/encryption/encryption';
import { waitForAccountPqSelfEnrollment } from '@/auth/flows/accountPqSelfEnrollment';
import { withRunnerCurrentAccountRecipient } from './runnerCurrentAccountRecipient';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { RunnerActivationKeyCustody } from './runnerActivationKeyCustody';
import {
    findRunnerUnsupportedAuthoringField,
    type RunnerUnsupportedAuthoringField,
} from './runnerAuthoringCompatibility';

export type PreparedTemporaryComputerActivation = Readonly<{
    request: Parameters<RunnerActivationClient['create']>[0];
    custody: RunnerActivationKeyCustody;
    preparedAuthoring: RunnerPreparedAuthoringV1;
}>;

export type RunnerAgentPluginDistributionErrorCode =
    /** The Agent comes from an installed plugin the endpoint cannot acquire exactly. */
    | 'runner_agent_plugin_distribution_unavailable'
    /** A distribution was supplied for an Agent the Runner artifact already carries. */
    | 'runner_agent_plugin_distribution_unexpected';

/**
 * A Temporary computer starts with only the bundled Runner generation. An
 * external Agent therefore reaches it exactly once — as the reviewed
 * distribution commitment the endpoint acquires through the canonical plugin
 * change owner. Neither half may be fabricated or omitted here.
 */
export class RunnerAgentPluginDistributionError extends Error {
    constructor(readonly code: RunnerAgentPluginDistributionErrorCode) {
        super(code);
        this.name = 'RunnerAgentPluginDistributionError';
    }
}

export type RunnerCreatorRecipientAuthorityErrorCode =
    | 'runner_creator_scope_mismatch'
    | 'runner_creator_recipient_mismatch'
    | 'runner_account_encryption_mismatch';

export class RunnerCreatorRecipientAuthorityError extends Error {
    constructor(readonly code: RunnerCreatorRecipientAuthorityErrorCode) {
        super(code);
        this.name = 'RunnerCreatorRecipientAuthorityError';
    }
}

/**
 * A selected ordinary authoring feature may reach Runner only after its
 * canonical owner can produce exact activation-scoped runtime material. The
 * endpoint deliberately has no Account settings or credential fallback.
 */
export class RunnerAuthoringIncompatibilityError extends Error {
    constructor(readonly field: RunnerUnsupportedAuthoringField) {
        super(`runner_authoring_${field}_unsupported`);
        this.name = 'RunnerAuthoringIncompatibilityError';
    }
}

function assertRunnerAuthoringMaterializationAvailable(
    authoring: SessionAuthoringValueV1,
    selectedAgentProviderOwnedEnvironmentKeys: readonly string[],
): void {
    const field = findRunnerUnsupportedAuthoringField(authoring, selectedAgentProviderOwnedEnvironmentKeys);
    if (field !== null) throw new RunnerAuthoringIncompatibilityError(field);
}

/**
 * A Temporary computer carries the bundled Runner generation and nothing else,
 * so provenance decides whether an acquisition commitment belongs in the sealed
 * submission: a bundled Agent must carry none, and an Agent contributed by an
 * installed plugin must carry exactly the one the creator resolved.
 */
function assertRunnerAgentPluginDistribution(
    agentTarget: SessionAuthoringValueV1['agentTarget'],
    distribution: ExpectedMarketplaceListingV1 | null,
): ExpectedMarketplaceListingV1 | null {
    // An absent Agent target is the reviewed submission's own error; it is
    // rejected by the strict schema below rather than misreported here.
    if (agentTarget === null) return null;
    if (resolveBundledAgentIdFromContributionIdentity(agentTarget.identity) !== null) {
        if (distribution !== null) {
            throw new RunnerAgentPluginDistributionError('runner_agent_plugin_distribution_unexpected');
        }
        return null;
    }
    if (distribution === null) {
        throw new RunnerAgentPluginDistributionError('runner_agent_plugin_distribution_unavailable');
    }
    return distribution;
}

/**
 * The Home carries the Account's own signed current key, and it is admitted here
 * only when this device holds the matching private key. A Home without such a key
 * refuses the read itself, before anything starts.
 */
async function assertCreatorEndpointFactsRecipient(input: Readonly<{
    scope: ServerAccountScope;
    credentials: AuthCredentials;
    encryption: Encryption | null;
    homeRecipient: RunnerEndpointFactsRecipientV1;
    homeServerIdentityId: string;
}>): Promise<void> {
    const { homeRecipient: recipient, scope, credentials, encryption } = input;
    if (recipient.creatorAccountId !== scope.accountId) {
        throw new RunnerCreatorRecipientAuthorityError('runner_creator_recipient_mismatch');
    }
    if (recipient.mode === 'plain') {
        if (!isTokenOnlyAuthCredentials(credentials) || encryption !== null) {
            throw new RunnerCreatorRecipientAuthorityError('runner_account_encryption_mismatch');
        }
        return;
    }
    if (!encryption || !await withRunnerCurrentAccountRecipient({
        envelopeRecipient: recipient, homeId: input.homeServerIdentityId, accountId: scope.accountId, credentials, encryption,
    }, () => true).catch(() => null)) {
        throw new RunnerCreatorRecipientAuthorityError('runner_creator_recipient_mismatch');
    }
}

/** Builds the one protocol-owned reviewed submission and binds its device-local key. */
export async function prepareTemporaryComputerActivation(input: Readonly<{
    client: RunnerActivationClient;
    /** Existing verified activation-local identity allocated before durable attachment staging. */
    custody: RunnerActivationKeyCustody;
    scope: ServerAccountScope;
    credentials: AuthCredentials;
    encryption: Encryption | null;
    draftId: string;
    homeServerIdentityId: string;
    artifact: VerifiedRunnerArtifactV1;
    /** The draft as authored; validated here. */
    authoring: object;
    composer: ComposerSnapshotV1;
    reviewComments?: RunnerPreparedAuthoringV1['reviewComments'];
    files: readonly RunnerReviewedFileV1[];
    attachmentDestination: RunnerPreparedAuthoringV1['attachmentDestination'];
    /** Exact normalized Account policy reviewed for this launch. */
    actionsSettings: ActionsSettingsV1;
    /** Explicit reviewed MCP material; null means no managed MCP servers. */
    mcpMaterial: RunnerMcpMaterialV1 | null;
    /** Canonical provider-owned keys declared by the exact selected Agent. */
    selectedAgentProviderOwnedEnvironmentKeys: readonly string[];
    /**
     * Exact reviewed distribution for an Agent contributed by an installed
     * external plugin, resolved from the marketplace index of the machine whose
     * Agent catalog the creator chose from. Omitted for a bundled Agent.
     */
    agentPluginDistribution?: ExpectedMarketplaceListingV1 | null;
    /** One-shot explicit creator consent for this exact activation only. */
    authorizeUnattendedTeamAccess?: boolean;
    /** Preparation cancellation. It reaches only the safe Home currentness read. */
    signal?: AbortSignal;
}>): Promise<PreparedTemporaryComputerActivation> {
    // The Runner's owner picks the folder, so this draft has none; the ordinary field stays out of the package below.
    const authoring = SessionAuthoringValueV1Schema.parse({ ...input.authoring, directory: '~' });
    assertRunnerAuthoringMaterializationAvailable(
        authoring,
        input.selectedAgentProviderOwnedEnvironmentKeys,
    );
    const agentPluginDistribution = assertRunnerAgentPluginDistribution(
        authoring.agentTarget,
        input.agentPluginDistribution ?? null,
    );
    const preparedAuthoring = RunnerPreparedAuthoringV1Schema.parse({
        v: 1,
        actionsSettings: input.actionsSettings,
        mcpMaterial: input.mcpMaterial,
        authoring: {
            targetType: authoring.targetType,
            executionTarget: authoring.executionTarget,
            agentTarget: authoring.agentTarget,
            permissionMode: authoring.permissionMode,
            modelSelection: authoring.modelSelection,
            // Its conversations go away with it, so a saved Direct starts with its messages on the Home.
            transcriptStorage: authoring.transcriptStorage === 'direct' ? 'persisted' : authoring.transcriptStorage,
            profileId: authoring.profileId,
            environmentVariables: authoring.environmentVariables,
            capabilitySelection: authoring.capabilitySelection,
            connectedServices: authoring.connectedServices,
            checkoutCreationDraft: authoring.checkoutCreationDraft,
            resumeSessionId: authoring.resumeSessionId,
            terminal: authoring.terminal,
            windowsRemoteSessionLaunchMode: authoring.windowsRemoteSessionLaunchMode,
            windowsRemoteSessionConsole: authoring.windowsRemoteSessionConsole,
            windowsTerminalWindowName: authoring.windowsTerminalWindowName,
            acpSessionModeId: authoring.acpSessionModeId,
            sessionConfigOptionOverrides: authoring.sessionConfigOptionOverrides,
            access: authoring.access,
            primaryTeamId: authoring.primaryTeamId,
            organizationPlacement: authoring.organizationPlacement,
        },
        agentPluginDistribution,
        composer: {
            text: input.composer.text,
            references: input.composer.references,
            attachments: input.composer.attachments.map(({ availability: _availability, content: _content, ...reviewed }) => reviewed),
        },
        reviewComments: input.reviewComments ?? null,
        files: input.files,
        attachmentDestination: input.attachmentDestination,
    });
    await waitForAccountPqSelfEnrollment(input.scope, { signal: input.signal });
    const recipient = RunnerEndpointFactsRecipientV1Schema.parse(await input.client.readCreatorRecipient(input.signal));
    await assertCreatorEndpointFactsRecipient({ ...input, homeRecipient: recipient });
    input.signal?.throwIfAborted();
    const executionTarget = preparedAuthoring.authoring.executionTarget;
    if (executionTarget?.kind !== 'temporary_computer') {
        throw new Error('runner_temporary_computer_execution_target_required');
    }
    return {
        custody: input.custody,
        preparedAuthoring,
        request: {
            v: 1,
            activationId: input.custody.activationId,
            draftId: input.draftId,
            ...(input.authorizeUnattendedTeamAccess ? { authorizeUnattendedTeamAccess: true as const } : {}),
            homeServerIdentityId: input.homeServerIdentityId,
            activationSigningPublicKey: input.custody.activationSigningPublicKey,
            // Absent expiry is the product default (Never). The author's
            // explicit absolute instant is carried by the reviewed
            // execution target, so the activation row and the reviewed
            // submission can never disagree about when the package dies.
            activationExpiresAt: authoring.executionTarget?.kind === 'temporary_computer'
                ? authoring.executionTarget.packageExpiresAt ?? null
                : null,
            workspace: executionTarget.workspace,
            authoringCommitment: computeRunnerAuthoringCommitmentV1(preparedAuthoring),
            artifact: input.artifact.identity,
            endpointFactsRecipient: recipient,
        },
    };
}
