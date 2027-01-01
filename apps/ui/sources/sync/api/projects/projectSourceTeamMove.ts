import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { isApiTokenGrantRestrictedV1 } from '@happier-dev/protocol/auth/apiTokenGrantSchemaV1';
import { withApiTokenApprovalSettingsV1 } from '@happier-dev/protocol/auth/apiTokenChildStatementV1';
import { isActionOutcomeUnknownErrorCodeV1,
    type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { PROJECT_SOURCE_MOVE_CONTINUITY_FAILURES_V1, ProjectSourcesUpdateOutputV1Schema,
    type ProjectSourcesMoveToTeamOutputV1, type ProjectSourceV1, type ProjectSourceMoveResourceEffectsV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { DeploymentBindingsSetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { MachineAccessGrantsListResultV1Reader, MachineAccessMutationResultV1Reader } from '@happier-dev/protocol/machines/machineAccessV1';
import { ArtifactAccessGrantMutationResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { accountApiTokenLabelBindingV1, AccountApiTokensCreateActionOutputV1AnswerSchema,
    AccountApiTokensRevokeActionOutputV1AnswerSchema, formatAccountApiTokenCredentialV1,
    type AccountApiTokenSummaryV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { encodeBase64 } from '@/encryption/base64';
import { prepareApiTokenEncryptionAccess } from '@/sync/ops/account/prepareApiTokenEncryptionAccess';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { copyUsedSavedSecretResourcesToTeam } from '@/sync/ops/settings/savedSecretResourceTeamCopy';
import type { SavedSecretAdmittedMutationExecute } from '@/sync/ops/settings/savedSecretResourceOperations';
import { classifyHomeActionOutcome } from '@/sync/ops/home/homeActionOutcome';
import { randomUUID } from '@/platform/randomUUID';
import { createPrivateLabelClientForActionAccountContext } from '@/sync/ops/privateLabels/privateLabelClient';
import { createProjectSourceActionDeps } from './projectSourceActions';
import { canAdmitProjectSourceTeamMoveV1, moveFailure, ProjectSourceTeamMoveReadFailure, createProjectSourceTeamMovePreparation, type ProjectSourceTeamMoveReadPorts } from './projectSourceTeamMovePreparation';

class MoveStopped extends Error {
    readonly code: string;
    constructor(readonly kind: 'held' | 'outcome_unknown' | 'failed', readonly failure?: ActionExecuteFailure) {
        super('project_source_move_stopped');
        this.code = failure?.errorCode ?? (kind === 'outcome_unknown' ? 'outcome_unknown' : 'deployment_content_unavailable');
    }
}
type MoveDeps = Pick<ActionExecutorDeps, 'prepareHostReviewedChildren' | 'projectSourcesMoveToTeam'> & Readonly<{
    buildApprovalPreview(raw: unknown, context: ActionExecutorContext, defaultPreview: unknown): Promise<unknown>;
}>;

export type ProjectSourceTeamMoveReissuedApiToken = Readonly<{
    token: string;
    label: string;
    apiToken: AccountApiTokenSummaryV1;
    replacedTokenId: string;
}>;
export type ProjectSourceTeamMoveRevealApiToken = (
    input: ProjectSourceTeamMoveReissuedApiToken,
    context: ActionExecutorContext,
) => Promise<boolean>;
export type ProjectSourceTeamMovePorts = ProjectSourceTeamMoveReadPorts & Readonly<{
    canRevealApiToken?: (context: ActionExecutorContext) => boolean | Promise<boolean>;
    revealApiToken?: ProjectSourceTeamMoveRevealApiToken;
}>;

/** The existing Action invocation owns this preparation and releases it with its captured Account. */
export function createProjectSourceTeamMoveDeps(account: LazyActionAccountContext, ports: ProjectSourceTeamMovePorts): MoveDeps {
    const { prepare, prepareFailure, prepareHostReviewedChildren, buildApprovalPreview } = createProjectSourceTeamMovePreparation(account, ports);
    const role = (kind: string, id: string) => `${kind}:${id}`;
    const teamPrincipal = (teamId: string) => ({ kind: 'team' as const, teamId });
    return { prepareHostReviewedChildren, buildApprovalPreview,
        projectSourcesMoveToTeam: async (input, context): Promise<ProjectSourcesMoveToTeamOutputV1 | ActionExecuteFailure> => {
            let source: ProjectSourceV1 | undefined;
            let documentRecipientsAwaitingSignIn: Extract<ProjectSourcesMoveToTeamOutputV1, { kind: 'completed' }>['documentRecipientsAwaitingSignIn'];
            let changed = false;
            const childOperations: Extract<ProjectSourcesMoveToTeamOutputV1, { kind: 'completed' }>['childOperations'] = [];
            const resourceEffects: ProjectSourceMoveResourceEffectsV1 = {
                machineGrants: [], secretCopies: [], artifacts: [], bindingArtifacts: [], bindings: [], renewedTokenIds: [], renewedTriggers: [],
            };
            const runChild = async (action: ActionId, childRole: string, raw: unknown) => {
                context.signal?.throwIfAborted();
                if (!context.hostReviewedChild) throw new MoveStopped('held');
                return context.hostReviewedChild.invoke({ action, role: childRole, input: StrictJsonValueSchema.parse(raw) });
            };
            const invoke = async (action: ActionId, childRole: string, raw: unknown) => {
                const result = await runChild(action, childRole, raw);
                if (!result.ok) throw new MoveStopped(isActionOutcomeUnknownErrorCodeV1(result.errorCode) ? 'outcome_unknown' : 'failed', result);
                if (ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) throw new MoveStopped('held');
                return result.result;
            };
            try {
                const inventory = await prepare(input, context);
                const current = await createProjectSourceActionDeps(account).projectSourcesRead({ serverId: input.serverId, sourceId: input.sourceId }, context);
                if (!current.ok) return current;
                source = current.source;
                if (!canAdmitProjectSourceTeamMoveV1(current, account.accountId, input.teamId)) return { ok: false, error: 'source_access_denied' };
                if (source.revision !== input.expectedRevision) return { ok: false, error: 'source_conflict', current: source };
                for (const machine of inventory.machines) {
                    const result = MachineAccessMutationResultV1Reader.parse(await invoke('machines.access.grant.set', role('machine', machine.machineId), {
                        serverId: input.serverId, machineId: machine.machineId, principal: teamPrincipal(input.teamId), level: 'admin',
                    }));
                    if (result.kind !== 'saved') throw new MoveStopped('failed', moveFailure(result.kind === 'refused' ? result.code : 'invalid_action_output'));
                    resourceEffects.machineGrants.push({ ...result.grant, readiness: result.readiness });
                    changed = true;
                    if (result.readiness !== 'refused') continue;
                    // Home aggregates the grant across the roster. A plaintext recipient cannot use
                    // this encrypted Machine, even when the grant is effective for its custodian.
                    const rosterResult = await ports.machineAccessAction({
                        actionId: 'machines.access.grants.list', input: { serverId: input.serverId, machineId: machine.machineId },
                        context, ...(context.signal ? { signal: context.signal } : {}),
                    }).catch(prepareFailure);
                    const failure = readActionFailureEnvelope(rosterResult);
                    if (failure) throw new MoveStopped('held', failure);
                    const parsed = MachineAccessGrantsListResultV1Reader.safeParse(rosterResult);
                    if (!parsed.success) throw new MoveStopped('held', moveFailure('invalid_action_output'));
                    const roster = parsed.data;
                    if ('kind' in roster) throw new MoveStopped('held', moveFailure(roster.code));
                    const grant = roster.machineId === machine.machineId && roster.canManage
                        ? roster.grants.find(row => row.principal.kind === 'team' && row.principal.teamId === input.teamId
                            && row.level === result.grant.level)
                        : undefined;
                    const unavailable = grant?.audience.filter(member => member.readiness !== 'ready') ?? [];
                    const blocker = unavailable.find(member =>
                        member.readiness !== 'refused' || member.reason !== 'recipient_encryption_incompatible');
                    if (grant?.readiness === 'refused' && unavailable.length && !blocker
                        && roster.access.resourceMode === 'e2ee' && roster.custodian.accountId === account.accountId
                        && roster.access.accessState === 'ready') continue;
                    throw new MoveStopped('held', moveFailure(blocker?.reason ?? unavailable[0]?.reason
                        ?? 'deployment_content_unavailable'));
                }
                let copiedIndex = 0;
                let copyFailure: MoveStopped | undefined;
                const executeAdmittedMutation: SavedSecretAdmittedMutationExecute = async params => {
                    try {
                        const result = await runChild(params.actionId, role('secret', String(copiedIndex++)), params.input);
                        const outcome = classifyHomeActionOutcome(result, params.actionId);
                        if (outcome.kind === 'failed') {
                            copyFailure = new MoveStopped(outcome.failure.kind === 'outcome_unknown' ? 'outcome_unknown' : 'failed', result.ok ? undefined : result);
                            // Preserve the create owner's exact-id reconciliation after an
                            // unknown ACK; it must receive its normal failure result.
                            return outcome;
                        }
                        if (outcome.kind === 'approval_pending') throw new MoveStopped('held');
                        const value = params.parse(outcome.result);
                        changed = true;
                        return { kind: 'succeeded', value };
                    }
                    catch (error) { if (error instanceof MoveStopped) copyFailure = error; throw error; }
                };
                const copied = await copyUsedSavedSecretResourcesToTeam({ scope: account.accountLifetime.scope, teamId: input.teamId,
                    references: inventory.usedSecrets, executeAdmittedMutation, signal: context.signal });
                resourceEffects.secretCopies.push(...copied.copies);
                changed ||= copied.copies.length > 0;
                if (!copied.ok) throw copyFailure ?? new MoveStopped(copied.reason === 'outcome_unknown' ? 'outcome_unknown' : 'held');
                const withdrawArtifacts: string[] = [];
                const share = async (artifactId: string, childRole: string) => {
                    const result = ArtifactAccessGrantMutationResponseV1Schema.parse(await invoke('artifact.access.grants.set', childRole,
                        { artifactId, principal: teamPrincipal(input.teamId), accessLevel: 'admin' }).catch(error => {
                        if (!(error instanceof MoveStopped) || error.failure?.effectAttempted !== true) throw error;
                        // The Team has access, but not the key yet. Show the saved access with the rest of the partial move.
                        resourceEffects.artifacts.push({ artifactId, preparation: { status: 'pending' } });
                        changed = true;
                        throw new MoveStopped('held', error.failure);
                    }));
                    resourceEffects.artifacts.push({ artifactId: result.artifactId,
                        ...(result.preparation ? { preparation: result.preparation } : {}) });
                    changed ||= result.changed;
                    if (result.preparation?.status === 'pending') throw new MoveStopped('held');
                    if (result.grants.some(grant => grant.principal.kind === 'account' && grant.principal.accountId === account.accountId)) withdrawArtifacts.push(artifactId);
                };
                for (const artifactId of inventory.artifacts) await share(artifactId, role('artifact', artifactId));
                for (const detail of inventory.environments) {
                    const { content } = detail;
                    if (detail.environment.deletedAtMs !== undefined || !content) continue;
                    const bindings = content.bindings.filter(binding => binding.source.kind === 'secret').map(binding => {
                        const source = binding.source;
                        if (source.kind !== 'secret') return binding;
                        const copy = copied.copies.find(copy => copy.sourceRef === source.ref && copy.sourceRevision === source.resourceRevision);
                        if (!copy) throw new MoveStopped('held');
                        return { ...binding, source: { kind: 'secret' as const, ref: copy.ref, resourceRevision: copy.resourceRevision } };
                    });
                    if (!bindings.length) continue;
                    const written = DeploymentBindingsSetResultV1Schema.parse(await invoke('deployments.bindings.set', role('bindings', detail.environment.id), {
                        serverId: input.serverId, environmentId: detail.environment.id, expectedRevision: detail.environment.revision,
                        set: bindings, remove: [],
                    }));
                    if (!written.ok) throw new MoveStopped('held');
                    resourceEffects.bindings.push({ environmentId: written.environmentId, revision: written.revision });
                    changed = true;
                    if (!written.preparedArtifact) throw new MoveStopped('held');
                    resourceEffects.bindingArtifacts.push({ environmentId: written.environmentId, ...written.preparedArtifact });
                    await share(written.preparedArtifact.contentArtifactId, role('binding-artifact', detail.environment.id));
                }
                if (source.owner?.kind !== 'team' || source.owner.teamId !== input.teamId) {
                    const owner = ProjectSourcesUpdateOutputV1Schema.parse(await invoke('projects.sources.update', 'source-owner', {
                        serverId: input.serverId, sourceId: input.sourceId, expectedRevision: input.expectedRevision, patch: { owner: teamPrincipal(input.teamId) },
                    }));
                    if (!owner.ok) {
                        if (!changed && !PROJECT_SOURCE_MOVE_CONTINUITY_FAILURES_V1.some(code => code === owner.error)) return owner;
                        return { kind: changed ? 'partial' : 'held', source: owner.current ?? source, childOperations, resourceEffects,
                            failure: { ...moveFailure(owner.error),
                                ...(owner.effectAttempted === undefined ? {} : { effectAttempted: owner.effectAttempted }),
                                ...(owner.details ? { details: owner.details } : {}) } };
                    }
                    changed = true;
                    source = owner.source;
                    documentRecipientsAwaitingSignIn = owner.documentRecipientsAwaitingSignIn;
                }
                if (inventory.ciTokens.length > 0) {
                    if (!ports.revealApiToken || (ports.canRevealApiToken && !await ports.canRevealApiToken(context))) {
                        throw new MoveStopped('held');
                    }
                    const contentEncryptionMode = await account.resolveAccountMode(context.signal);
                    const labelClient = createPrivateLabelClientForActionAccountContext(account);
                    const readPolicy = { kind: 'account-owned' as const, contentEncryptionMode };
                    const needsEncryptionAccess = inventory.ciTokens.some(token => token.hasEncryptionAccess);
                    const encryptionCurrentness = needsEncryptionAccess
                        ? await account.readBorrowedAccountEncryptionCurrentness(context.signal)
                        : null;
                    const reissuedTokenIds = new Map<string, string>();
                    for (const token of inventory.ciTokens) {
                        const openedLabel = await labelClient.open({
                            binding: accountApiTokenLabelBindingV1(token.tokenId),
                            label: token.label,
                            readPolicy,
                            signal: context.signal,
                        });
                        if (!openedLabel) throw new MoveStopped('held');
                        const expectedParentTokenId = token.parentTokenId
                            ? (reissuedTokenIds.get(token.parentTokenId) ?? token.parentTokenId)
                            : null;
                        const newTokenId = randomUUID();
                        let prepared: Awaited<ReturnType<typeof prepareApiTokenEncryptionAccess>> | null = null;
                        let credential: string;
                        let created: ReturnType<typeof AccountApiTokensCreateActionOutputV1AnswerSchema.parse>;
                        try {
                            if (token.hasEncryptionAccess) {
                                if (expectedParentTokenId || !account.serverIdentityId || !encryptionCurrentness) {
                                    throw new MoveStopped('held');
                                }
                                try {
                                    prepared = await prepareApiTokenEncryptionAccess({
                                        credentials: account.credentials,
                                        currentness: encryptionCurrentness,
                                        serverId: account.serverId,
                                        serverUrl: account.endpointUrl,
                                        serverIdentityId: account.serverIdentityId,
                                        accountId: account.accountId,
                                        tokenId: newTokenId,
                                        // The Home's row alone never becomes a signed rule: a limited token is replaced by its own statement.
                                        ...(token.embedSessionRecipient || token.embedConfig || isApiTokenGrantRestrictedV1(token.grant) ? { limited: {
                                            expiresAt: token.expiresAt, request: account.request,
                                            replaces: { tokenId: token.tokenId, binding: token.embedSessionRecipient?.binding },
                                            grant: token.embedConfig ? withApiTokenApprovalSettingsV1(token.grant) : token.grant } } : {}),
                                        signal: context.signal,
                                    });
                                } catch {
                                    throw new MoveStopped('held');
                                }
                            }
                            created = AccountApiTokensCreateActionOutputV1AnswerSchema.parse(await invoke('account.apiTokens.create', role('token-create', token.tokenId), {
                                tokenId: newTokenId,
                                label: openedLabel,
                                authorizeUnattendedTeamAccess: true,
                                grant: token.grant,
                                ...(prepared ? { encryption: { access: prepared.encryptionAccess } } : {}),
                                ...(expectedParentTokenId ? { parentTokenId: expectedParentTokenId } : {}),
                                ...(token.expiresAt ? { expiresAt: token.expiresAt } : {}),
                                ...(token.embedConfig ? { embedConfig: token.embedConfig } : {}),
                            }));
                            if (created.apiToken.tokenId !== newTokenId
                                || created.apiToken.tokenId === token.tokenId
                                || !created.apiToken.hasUnattendedTeamAccess
                                || created.apiToken.hasEncryptionAccess !== token.hasEncryptionAccess
                                || created.apiToken.parentTokenId !== expectedParentTokenId
                                || !sameStrictJsonValue(created.apiToken.grant, token.grant)) throw new MoveStopped('held');
                            credential = prepared && account.serverIdentityId
                                ? formatAccountApiTokenCredentialV1({
                                    bearer: created.token,
                                    wrappingSecret: encodeBase64(prepared.wrappingSecret, 'base64url'),
                                    serverIdentityId: account.serverIdentityId,
                                    accountId: account.accountId,
                                    contentPublicKey: prepared.encryptionAccess.contentPublicKey,
                                    ...(prepared.encryptionAccess.v === 2
                                        ? { accountXWingPublicKey: prepared.encryptionAccess.accountXWingPublicKey }
                                        : {}),
                                    ...(prepared.permissionKeyHash ? { permissionKeyHash: prepared.permissionKeyHash } : {}),
                                })
                                : created.token;
                        } finally {
                            prepared?.wrappingSecret.fill(0);
                        }
                        changed = true;
                        resourceEffects.renewedTokenIds.push(created.apiToken.tokenId);
                        reissuedTokenIds.set(token.tokenId, created.apiToken.tokenId);
                        const revealed = await ports.revealApiToken({
                            token: credential,
                            label: openedLabel,
                            apiToken: created.apiToken,
                            replacedTokenId: token.tokenId,
                        }, context).catch(() => false);
                        if (!revealed) throw new MoveStopped('held');
                    }
                    // The reviewed retirement plan is child-first. Every replacement has been revealed.
                    for (const oldTokenId of inventory.retiringCiTokenIds) {
                        AccountApiTokensRevokeActionOutputV1AnswerSchema.parse(await invoke('account.apiTokens.revoke', role('token-revoke', oldTokenId), {
                            tokenId: oldTokenId,
                        }));
                    }
                }
                const revisions = new Map<string, number>();
                for (const trigger of inventory.triggers) {
                    const written = WorkflowTriggerWriteResultV1Schema.parse(await invoke('workflow.trigger.update', role('trigger', `${trigger.automationId}/${trigger.triggerId}`), {
                        automationId: trigger.automationId, triggerId: trigger.triggerId,
                        expectedRevision: revisions.get(trigger.automationId) ?? trigger.revision, patch: { actionApproval: 'automatic' },
                    }));
                    if (!written.set.context?.actionApprovals?.some(approval => approval.triggerId === trigger.triggerId)) throw new MoveStopped('held');
                    resourceEffects.renewedTriggers.push({ automationId: written.set.automationId, triggerId: trigger.triggerId, revision: written.set.revision });
                    revisions.set(trigger.automationId, written.set.revision);
                }
                for (const artifactId of withdrawArtifacts) {
                    // Newly-created binding Artifacts have no explicit old grant; their creator
                    // attribution is intrinsic and is not a removable workload authority.
                    if (!inventory.artifacts.includes(artifactId)) continue;
                    const removed = ArtifactAccessGrantMutationResponseV1Schema.parse(await invoke('artifact.access.grants.remove', role('withdraw-artifact', artifactId),
                        { artifactId, principal: { kind: 'account', accountId: account.accountId } }));
                    if (removed.preparation?.status === 'pending') throw new MoveStopped('held');
                }
                for (const machine of inventory.machines) if (machine.withdrawDirectGrant) {
                    const removed = MachineAccessMutationResultV1Reader.parse(await invoke('machines.access.grant.remove', role('withdraw-machine', machine.machineId), {
                        serverId: input.serverId, machineId: machine.machineId, principal: { kind: 'account', accountId: account.accountId },
                    }));
                    if (removed.kind !== 'removed') throw new MoveStopped('held');
                }
                if (source.audience.some(grant => grant.principal.kind === 'account' && grant.principal.accountId === account.accountId)) {
                    const removed = ProjectSourcesUpdateOutputV1Schema.parse(await invoke('projects.sources.update', 'withdraw-source-audience', {
                        serverId: input.serverId, sourceId: input.sourceId, expectedRevision: source.revision,
                        patch: { audience: source.audience.filter(grant => grant.principal.kind !== 'account' || grant.principal.accountId !== account.accountId) },
                    }));
                    if (!removed.ok) return { kind: 'partial', source: removed.current ?? source, childOperations, resourceEffects };
                    source = removed.source;
                }
                if (source.owner?.kind !== 'team' || source.owner.teamId !== input.teamId) throw new MoveStopped('held');
                return { kind: 'completed', source: { ...source, owner: source.owner }, childOperations, resourceEffects,
                    ...(documentRecipientsAwaitingSignIn ? { documentRecipientsAwaitingSignIn } : {}) };
            } catch (error) {
                if (error instanceof ProjectSourceTeamMoveReadFailure) return error.result;
                if (error instanceof MoveStopped) {
                    if (!changed && error.kind === 'failed' && error.failure) return error.failure;
                    return { kind: error.kind === 'outcome_unknown' ? 'outcome_unknown' : changed ? 'partial' : 'held',
                        ...(source ? { source } : {}), childOperations, resourceEffects, ...(error.failure ? { failure: error.failure } : {}) };
                }
                if (changed) return { kind: 'partial', ...(source ? { source } : {}), childOperations, resourceEffects, failure: prepareFailure(error) };
                return context.signal?.aborted ? moveFailure('cancelled') : prepareFailure(error);
            }
        },
    };
}
