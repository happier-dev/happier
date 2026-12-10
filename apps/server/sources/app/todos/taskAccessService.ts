import type { Prisma } from '@prisma/client';
import { readCurrentAccountResourceRecipientsInTx, type CurrentAccountResourceRecipient } from '@/app/encryption/accountContentKeyAdmission';
import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import * as privacyKit from 'privacy-kit';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ResourceRecipientKeyEnvelopeInputV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { listOwedResourceRecipientsV1, summarizeResourceRecipientReadinessV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import type { TaskAccessGrantSetRequestV1, TaskAccessGrantRemoveRequestV1, TaskAccessGrantsListResponseV1,
    TaskAccessGrantMutationResponseV1, TaskAccessRecipientCensusResponseV1, TaskRecipientKeyEnvelopeCommitInputV1,
    TaskRecipientKeyEnvelopeCommitResponseV1, TaskResourcePromotionV1, TaskAccessGrantRowV1, TaskOwedRecipientCensusPageV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { inTx, inReadSnapshot, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { applyUserKvMutationsInTx } from '@/app/kv/kvMutate';
import { assertAccountJsonKvMutationStoredContent,
    AccountJsonKvStoredContentModeMismatchError,
    type AccountJsonKvStoredContentClassification } from '@/app/kv/accountJsonKvStoredContent';
import { classicalRecipientEnvelopeWriteFilter, deriveAccountRecipientEnvelopeReadinessFromRow } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { RECIPIENT_READINESS_SELECT, type RecipientReadinessRow } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import { backgroundDeliveryAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { ACCOUNT_DISPLAY_PROFILE_SELECT, projectAccountDisplayProfileV1, resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import { applyResourceRecipientKeyEnvelopesInTx, mayManageResourceGrants, projectResourceRecipientCensus,
    projectResourceRecipientCensusRow, projectResourceRecipientEnvelope, projectCurrentResourceRecipientEnvelope, readResourceGrantPrincipalAudienceInTx,
    validateResourceGrantPrincipalInTx, validateResourceRecipientEnvelopeCommit, validateResourceRecipientKeyEnvelopes,
    resourceGrantRelationsSelect, projectResourceGrantRows, resolveResourceGrantAudienceFromFacts,
    type ResourceGrantAccessFacts, type ResourceRecipientEnvelopeStorageAdapter } from '@/app/teams/resourceGrantAccess';
import { resolveTaskGrantAdmissionsForRowsInTx, taskCredentialFactsSelect, taskGrantFacts, taskGrantStorageAdapter, taskRowsWhere } from './taskGrantStorageAdapter';
import { projectTeamGroupNameForRecipient } from '@/app/teams/groups/privateLabels';
import { lockTaskMutationDetailsInTx, projectTaskContent, resolveTaskContextInTx, type TaskActorInput, type TaskContext, type TaskResult } from './taskResourceService';
import { publishTaskAudienceChangedInTx, publishTaskChangedInTx } from './taskChanges';

/** Per-resource storage plumbing; recipient readiness and grant authority remain shared owners. */
export const taskRecipientEnvelopeStorageAdapter: ResourceRecipientEnvelopeStorageAdapter<ResourceRecipientKeyEnvelopeInputV1> = {
    ...taskGrantStorageAdapter,
    async writeRecipientEnvelopeInTx(tx, taskId, envelope) {
        const where = { taskId_recipientAccountId: { taskId, recipientAccountId: envelope.recipientAccountId } };
        const data = { encryptedDataKey: privacyKit.decodeBase64(envelope.encryptedDataKey),
            recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint };
        await tx.taskKeyEnvelope.upsert({ where, create: { ...where.taskId_recipientAccountId, ...data }, update: data });
    },
    async publishRecipientsChangedInTx(tx, resourceId, accountIds) {
        if (accountIds.length) await publishTaskChangedInTx(tx, resourceId);
    },
};

async function readPrincipalGrantInTx(tx: Tx, taskId: string, principal: PrincipalRefV1) {
    return principal.kind === 'account'
        ? tx.taskGrant.findUnique({ where: { taskId_accountId: { taskId, accountId: principal.accountId } } })
        : principal.kind === 'team'
            ? tx.taskGrant.findUnique({ where: { taskId_teamId: { taskId, teamId: principal.teamId } } })
            : tx.taskGrant.findUnique({ where: { taskId_teamGroupId: { taskId, teamGroupId: principal.groupId } } });
}

/** Census and roster share one captured readiness derivation and envelope load. */
async function readTaskRecipientFactsInTx(tx: Tx, taskId: string, audience: readonly string[]) {
    const uniqueAudience = [...new Set(audience)];
    const chunks = portableQueryChunks({ values: uniqueAudience, bindingsPerValue: 1, fixedBindings: 2 });
    const accounts: RecipientReadinessRow[] = [];
    for (const ids of chunks) {
        accounts.push(...await tx.account.findMany({
            where: { id: { in: [...ids] } },
            select: RECIPIENT_READINESS_SELECT,
            orderBy: { id: 'asc' },
        }));
    }
    if (chunks.length > 1) {
        accounts.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    }
    const envelopes = await tx.taskKeyEnvelope.findMany({ where: { taskId } });
    const projectedAccounts = await projectTaskRecipientAccountsInTx(tx, accounts, envelopes);
    return { projectedAccounts, envelopes };
}

type TaskKeyEnvelopeRow = Readonly<{
    taskId: string;
    recipientAccountId: string;
    encryptedDataKey: Uint8Array;
    recipientContentPublicKeyFingerprint: string;
}>;

function collectOtherTagRecipientAccountIds(
    envelopes: readonly Readonly<{ recipientAccountId: string; encryptedDataKey: Uint8Array }>[],
): ReadonlySet<string> {
    const accountIds = new Set<string>();
    for (const envelope of envelopes) {
        if (envelope.encryptedDataKey[0] === ENCRYPTED_DATA_KEY_OTHER_TAG) {
            accountIds.add(envelope.recipientAccountId);
        }
    }
    return accountIds;
}

function projectTaskRecipientAccountsFromLoaded(
    accounts: readonly RecipientReadinessRow[],
    envelopes: readonly Readonly<{ recipientAccountId: string; encryptedDataKey: Uint8Array }>[],
    readinessByAccountId: ReadonlyMap<string, ReturnType<typeof deriveAccountRecipientEnvelopeReadinessFromRow>>,
    currentRecipients: ReadonlyMap<string, CurrentAccountResourceRecipient> | undefined,
) {
    const currentEnvelopeAccounts = pqcWriterActivationEnabled ? null : collectOtherTagRecipientAccountIds(envelopes);
    return accounts.map(account => ({
        account,
        readiness: readinessByAccountId.get(account.id) ?? deriveAccountRecipientEnvelopeReadinessFromRow(account),
        currentRecipient: (pqcWriterActivationEnabled || currentEnvelopeAccounts!.has(account.id))
            ? currentRecipients?.get(account.id)
            : undefined,
    }));
}

async function projectTaskRecipientAccountsInTx(tx: Tx, accounts: readonly RecipientReadinessRow[],
    envelopes: readonly Readonly<{ recipientAccountId: string; encryptedDataKey: Uint8Array }>[]) {
    const currentEnvelopeAccounts = collectOtherTagRecipientAccountIds(envelopes);
    const accountIds = accounts.filter(account => pqcWriterActivationEnabled || currentEnvelopeAccounts.has(account.id)).map(account => account.id);
    const currentRecipients = accountIds.length ? await readCurrentAccountResourceRecipientsInTx(tx, accountIds) : undefined;
    const readinessByAccountId = new Map(accounts.map(account => [account.id, deriveAccountRecipientEnvelopeReadinessFromRow(account)]));
    return projectTaskRecipientAccountsFromLoaded(accounts, envelopes, readinessByAccountId, currentRecipients);
}

/** An admitted caller may inspect the explicit grant roster without receiving any content keys. */
export async function listTaskGrantsInTx(tx: Tx, input: TaskActorInput): Promise<TaskResult<TaskAccessGrantsListResponseV1>> {
    const resolved = await resolveTaskContextInTx(tx, input);
    if (!resolved.ok) return resolved;
    const context = resolved.value;
    const taskId = context.row.id;
    const relations = resourceGrantRelationsSelect();
    const storedGrants = await tx.taskGrant.findMany({ where: { taskId }, select: {
        ...relations.grants.select, createdByAccountId: true, createdAt: true,
        account: { select: { ...relations.grants.select.account.select, ...ACCOUNT_DISPLAY_PROFILE_SELECT } },
        team: { select: { ...relations.grants.select.team.select, name: true } },
        teamGroup: { select: { ...relations.grants.select.teamGroup.select, name: true, teamId: true } },
    } });
    const { accountGrants: accounts, teamGrants: teams, groupGrants: groups } = projectResourceGrantRows(storedGrants);
    const audienceFor = (facts: Partial<Pick<ResourceGrantAccessFacts, 'accountGrants' | 'teamGrants' | 'groupGrants'>>) =>
        resolveResourceGrantAudienceFromFacts({ ownerAccountId: context.access.ownerAccountId,
            encryptionMode: context.access.encryptionMode, accountGrants: [], teamGrants: [], groupGrants: [], ...facts })
            .filter(accountId => accountId !== context.access.ownerAccountId);
    const grantRows: Readonly<{ grant: TaskAccessGrantRowV1; audience: string[] }>[] = [
        ...accounts.map(row => { const profile = projectAccountDisplayProfileV1(row.account); return {
            grant: { principal: { kind: 'account' as const, accountId: row.accountId }, accessLevel: row.accessLevel,
                createdByAccountId: row.createdByAccountId, createdAt: row.createdAt.getTime(),
                display: { name: resolveAccountDisplayLabelV1(profile), username: profile.username } },
            audience: audienceFor({ accountGrants: [row] }),
        }; }),
        ...teams.map(row => ({ grant: { principal: { kind: 'team' as const, teamId: row.teamId }, accessLevel: row.accessLevel,
            createdByAccountId: row.createdByAccountId, createdAt: row.createdAt.getTime(), display: { name: row.team.name } },
            audience: audienceFor({ teamGrants: [row] }) })),
        ...groups.map(row => ({ grant: { principal: { kind: 'group' as const, teamId: row.teamGroup.teamId, groupId: row.teamGroupId }, accessLevel: row.accessLevel,
            createdByAccountId: row.createdByAccountId, createdAt: row.createdAt.getTime(), display: { name: null },
            groupName: projectTeamGroupNameForRecipient({ serialized: row.teamGroup.name, recipientAccountId: input.actorAccountId }) },
            audience: audienceFor({ groupGrants: [row] }) })),
    ];
    const audience = [...new Set(grantRows.flatMap(row => row.audience))];
    const { projectedAccounts, envelopes } = await readTaskRecipientFactsInTx(tx, taskId, audience);
    const ownerKey = envelopes.find(envelope => envelope.recipientAccountId === context.access.ownerAccountId)?.encryptedDataKey ?? new Uint8Array();
    const envelopesByAccountId = new Map(envelopes.map(envelope => [envelope.recipientAccountId, envelope]));
    const recipientsByAccountId = new Map(projectedAccounts.map(({ account, readiness, currentRecipient }) => [account.id,
        projectResourceRecipientCensusRow({ access: context.access, ownerDataEncryptionKey: ownerKey, account, readiness, currentRecipient,
            envelope: envelopesByAccountId.get(account.id) })]));
    const grants = grantRows.map(({ grant, audience }) => ({ ...grant, ...(context.access.encryptionMode === null ? {} : {
        // FK-backed grant Accounts and their readiness rows share this read snapshot.
        readiness: summarizeResourceRecipientReadinessV1(context.access.encryptionMode, audience.map(accountId => recipientsByAccountId.get(accountId)!)),
    }) }));
    return { ok: true, value: { ownerAccountId: input.ownerAccountId, taskId: input.taskId, access: context.access.level,
        ownerDisplayName: resolveAccountDisplayLabelV1(projectAccountDisplayProfileV1(context.row.account)), grants } };
}

function projectTaskRecipientCensusFromFacts(input: Readonly<{
    access: TaskContext['access'];
    taskId: string;
    actorAccountId: string;
    classification: AccountJsonKvStoredContentClassification;
    projectedAccounts: Awaited<ReturnType<typeof projectTaskRecipientAccountsInTx>>;
    envelopes: readonly Readonly<{ recipientAccountId: string; encryptedDataKey: Uint8Array; recipientContentPublicKeyFingerprint: string }>[];
}>): TaskResult<TaskAccessRecipientCensusResponseV1> {
    const { access, taskId, actorAccountId, classification, projectedAccounts, envelopes } = input;
    const ownerEnvelope = envelopes.find(envelope => envelope.recipientAccountId === access.ownerAccountId);
    const ownerKey = ownerEnvelope?.encryptedDataKey ?? new Uint8Array();
    const caller = projectedAccounts.find(item => item.account.id === actorAccountId);
    const callerEnvelope = envelopes.find(envelope => envelope.recipientAccountId === actorAccountId);
    const callerKey = caller && callerEnvelope ? projectResourceRecipientEnvelope(caller.account, callerEnvelope, caller.readiness, caller.currentRecipient) : null;
    if (access.encryptionMode === 'e2ee' && classification.domain !== 'generic'
        && classification.representation !== 'current_resource_encrypted' && access.level === 'owner') {
        return { ok: true, value: { ownerAccountId: access.ownerAccountId, taskId,
            access: access.level, encryptionMode: access.encryptionMode, dataEncryptionKey: null, callerDataEncryptionKey: null,
            recipients: projectedAccounts.map(({ account, readiness, currentRecipient }) => projectResourceRecipientCensusRow({
                access, ownerDataEncryptionKey: ownerKey, account, readiness, currentRecipient,
            })) } };
    }
    if (access.encryptionMode === 'e2ee' && (!ownerEnvelope || !callerKey)) return { ok: false, error: 'task_content_unavailable' };
    const census = projectResourceRecipientCensus({ access, ownerDataEncryptionKey: ownerKey,
        callerDataEncryptionKey: callerKey, accounts: projectedAccounts, envelopes });
    return census.ok ? { ok: true, value: { ...census.value, taskId } }
        : { ok: false, error: 'task_content_unavailable' };
}

async function readTaskRecipientCensusWithContextInTx(tx: Tx, input: TaskActorInput & Readonly<{
    principal?: PrincipalRefV1;
}>): Promise<TaskResult<Readonly<{
    census: TaskAccessRecipientCensusResponseV1;
    context: TaskContext;
    audience: readonly string[];
}>>> {
    const resolved = await resolveTaskContextInTx(tx, input, { includeFullAudience: true });
    if (!resolved.ok) return resolved;
    const context = resolved.value;
    const { access, row } = context;
    const projection = projectTaskContent(context);
    if (!access.encryptionMode || !projection) return { ok: false, error: 'task_content_unavailable' };
    let additional: string[] = [];
    if (input.principal) {
        if (!mayManageResourceGrants(access)) return { ok: false, error: 'task_access_forbidden' };
        const previous = await readPrincipalGrantInTx(tx, row.id, input.principal);
        const error = await validateResourceGrantPrincipalInTx(tx, { actorAccountId: input.actorAccountId,
            ownerAccountId: input.ownerAccountId, principal: input.principal, hasExistingGrant: previous !== null });
        if (error) return { ok: false, error: `task_${error}` };
        additional = await readResourceGrantPrincipalAudienceInTx(tx, { ownerAccountId: input.ownerAccountId, principal: input.principal });
    }
    const baseAudience = resolveResourceGrantAudienceFromFacts(taskGrantFacts(row));
    const audience = additional.length
        ? [...new Set([...baseAudience, ...additional])].sort()
        : baseAudience;
    const { projectedAccounts, envelopes } = await readTaskRecipientFactsInTx(tx, row.id, audience);
    const census = projectTaskRecipientCensusFromFacts({
        access,
        taskId: input.taskId,
        actorAccountId: input.actorAccountId,
        classification: projection.classification,
        projectedAccounts,
        envelopes,
    });
    if (!census.ok) return census;
    return { ok: true, value: { census: census.value, context, audience } };
}

/** A prospective census prepares keys before a grant exists; it never admits that grant. */
export async function readTaskRecipientCensusInTx(tx: Tx, input: TaskActorInput & Readonly<{
    principal?: PrincipalRefV1;
}>): Promise<TaskResult<TaskAccessRecipientCensusResponseV1>> {
    const result = await readTaskRecipientCensusWithContextInTx(tx, input);
    return result.ok ? { ok: true, value: result.value.census } : result;
}

type TaskPromotionContext = Readonly<{ row: Pick<TaskContext['row'], 'id' | 'key'>; access: TaskContext['access'] }>;

async function validatePromotionInTx(tx: Tx, context: TaskPromotionContext, promotion: TaskResourcePromotionV1): Promise<TaskResult<true>> {
    if (context.access.level !== 'owner') return { ok: false, error: 'task_access_forbidden' };
    if (promotion.ownerKeyEnvelope.recipientAccountId !== context.access.ownerAccountId) return { ok: false, error: 'task_invalid_recipient_envelope' };
    const inputs = [promotion.ownerKeyEnvelope, ...promotion.recipientKeyEnvelopes];
    if (new Set(inputs.map(envelope => envelope.recipientAccountId)).size !== inputs.length
        || (pqcWriterActivationEnabled && !validateResourceRecipientKeyEnvelopes(inputs))) {
        return { ok: false, error: 'task_invalid_recipient_envelope' };
    }
    const accountId = context.access.ownerAccountId;
    const account = await tx.account.findUnique({ where: { id: accountId,
        ...(!pqcWriterActivationEnabled && classicalRecipientEnvelopeWriteFilter()) }, select: RECIPIENT_READINESS_SELECT });
    const currentRecipient = pqcWriterActivationEnabled ? (await readCurrentAccountResourceRecipientsInTx(tx, [accountId])).get(accountId) : undefined;
    if (!account || (pqcWriterActivationEnabled && !currentRecipient)
        || !projectCurrentResourceRecipientEnvelope(account, { ...promotion.ownerKeyEnvelope,
            encryptedDataKey: privacyKit.decodeBase64(promotion.ownerKeyEnvelope.encryptedDataKey) }, undefined, currentRecipient)) {
        return { ok: false, error: 'task_invalid_recipient_envelope' };
    }
    return { ok: true, value: true };
}

const UTF8_ENCODER = new TextEncoder();

/** Promote the already locked Task, with optional grant admission before the recipient envelopes are written. */
export async function promoteTaskResourceInTx(tx: Tx, context: TaskPromotionContext, promotion: TaskResourcePromotionV1,
    grantChange?: Readonly<{ write: () => Promise<void>; previousAudience: readonly string[] }>,
): Promise<TaskResult<true>> {
    const { access, row } = context;
    if (access.encryptionMode !== 'e2ee') return { ok: false, error: 'task_encryption_mode_mismatch' };
    const valid = await validatePromotionInTx(tx, context, promotion);
    if (!valid.ok) return valid;
    const nextValue = UTF8_ENCODER.encode(JSON.stringify(promotion.content));
    try {
        const applied = await applyUserKvMutationsInTx(tx, { uid: access.ownerAccountId }, [{ key: row.key,
            version: promotion.expectedVersion, value: privacyKit.encodeBase64(nextValue) }], (mutation, existing) => {
            assertAccountJsonKvMutationStoredContent({ key: mutation.key, persistedValue: existing?.value ?? null, nextValue,
                accountMode: access.encryptionMode, supportsCurrentProtocol: true, usage: 'task_resource_promotion' });
        });
        if (!applied.success) return { ok: false, error: 'task_version_conflict' };
    } catch (cause) {
        if (cause instanceof AccountJsonKvStoredContentModeMismatchError) return { ok: false, error: 'task_encryption_mode_mismatch' };
        throw cause;
    }
    await grantChange?.write();
    await taskRecipientEnvelopeStorageAdapter.writeRecipientEnvelopeInTx(tx, row.id, promotion.ownerKeyEnvelope);
    // One publication covers the body, the recipient keys and any new grant.
    await applyResourceRecipientKeyEnvelopesInTx(tx, { ...taskRecipientEnvelopeStorageAdapter,
        publishRecipientsChangedInTx: async () => {} }, { resourceId: row.id,
        recipientKeyEnvelopes: promotion.recipientKeyEnvelopes });
    await publishTaskChangedInTx(tx, row.id, grantChange?.previousAudience);
    return { ok: true, value: true };
}

/** Plain sharing changes grants only. E2EE promotion commits body CAS, owner/recipient envelopes and grant together. */
export async function setTaskGrantInTx(tx: Tx, input: TaskActorInput & Readonly<{
    request: TaskAccessGrantSetRequestV1;
}>): Promise<TaskResult<TaskAccessGrantMutationResponseV1>> {
    if (!await lockTaskMutationDetailsInTx(tx, input, input.request.principal)) return { ok: false, error: 'task_not_found' };
    const resolved = await resolveTaskContextInTx(tx, input, { includeFullAudience: true });
    if (!resolved.ok) return resolved;
    const context = resolved.value;
    const { access, row } = context;
    const { principal, accessLevel, promotion } = input.request;
    if (!mayManageResourceGrants(access, accessLevel)) return { ok: false, error: 'task_access_forbidden' };
    const projection = projectTaskContent(context);
    if (!access.encryptionMode || !projection) return { ok: false, error: 'task_content_unavailable' };
    const previous = await readPrincipalGrantInTx(tx, row.id, principal);
    const error = await validateResourceGrantPrincipalInTx(tx, { actorAccountId: input.actorAccountId,
        ownerAccountId: input.ownerAccountId, principal, hasExistingGrant: previous !== null });
    if (error) return { ok: false, error: `task_${error}` };
    const { classification } = projection;
    if (access.encryptionMode === 'e2ee' && classification.domain !== 'generic'
        && classification.representation !== 'current_resource_encrypted' && !promotion) return { ok: false, error: 'task_promotion_required' };
    const previousAudience = resolveResourceGrantAudienceFromFacts(taskGrantFacts(row));
    const data = { accessLevel, createdByAccountId: input.actorAccountId };
    const changed = previous?.accessLevel !== accessLevel;
    const writeGrant = async () => {
        if (!changed) return;
        if (principal.kind === 'account') await tx.taskGrant.upsert({ where: { taskId_accountId: { taskId: row.id, accountId: principal.accountId } },
            create: { taskId: row.id, principalKind: principal.kind, accountId: principal.accountId, ...data }, update: data });
        else if (principal.kind === 'team') await tx.taskGrant.upsert({ where: { taskId_teamId: { taskId: row.id, teamId: principal.teamId } },
            create: { taskId: row.id, principalKind: principal.kind, teamId: principal.teamId, ...data }, update: data });
        else await tx.taskGrant.upsert({ where: { taskId_teamGroupId: { taskId: row.id, teamGroupId: principal.groupId } },
            create: { taskId: row.id, principalKind: principal.kind, teamGroupId: principal.groupId, ...data }, update: data });
    };
    if (promotion) {
        const promoted = await promoteTaskResourceInTx(tx, context, promotion, { write: writeGrant, previousAudience });
        if (!promoted.ok) return promoted;
    } else if (changed) {
        await writeGrant();
        await publishTaskChangedInTx(tx, row.id, previousAudience);
    }
    return { ok: true, value: { changed: changed || promotion !== undefined } };
}

/** Removal retires access at the next request; retained key copies are never authority. */
export async function removeTaskGrantInTx(tx: Tx, input: TaskActorInput & Readonly<{
    request: TaskAccessGrantRemoveRequestV1;
}>): Promise<TaskResult<TaskAccessGrantMutationResponseV1>> {
    if (!await lockTaskMutationDetailsInTx(tx, input)) return { ok: false, error: 'task_not_found' };
    const resolved = await resolveTaskContextInTx(tx, input, { includeFullAudience: true });
    if (!resolved.ok) return resolved;
    const context = resolved.value;
    if (!mayManageResourceGrants(context.access)) return { ok: false, error: 'task_access_forbidden' };
    const { principal } = input.request;
    if (principal.kind === 'group') {
        const group = await tx.teamGroup.findUnique({ where: { id: principal.groupId }, select: { teamId: true } });
        if (group?.teamId !== principal.teamId) return { ok: false, error: 'task_subject_not_found' };
    }
    const taskId = context.row.id;
    const previousAudience = resolveResourceGrantAudienceFromFacts(taskGrantFacts(context.row));
    const removed = principal.kind === 'account' ? await tx.taskGrant.deleteMany({ where: { taskId, accountId: principal.accountId } })
        : principal.kind === 'team' ? await tx.taskGrant.deleteMany({ where: { taskId, teamId: principal.teamId } })
            : await tx.taskGrant.deleteMany({ where: { taskId, teamGroupId: principal.groupId } });
    // Removing a grant can only shrink the audience, so remaining ∪ previous === previous.
    if (removed.count) {
        await publishTaskAudienceChangedInTx(tx, {
            ownerAccountId: context.row.accountId,
            taskId: input.taskId,
            audience: previousAudience,
        });
    }
    return { ok: true, value: { changed: removed.count > 0 } };
}

/** A holder's key repair uses the same expected-owner-key and recipient readiness decisions as other resources. */
export async function commitTaskRecipientKeyEnvelopesInTx(tx: Tx, input: TaskActorInput & Readonly<{
    request: TaskRecipientKeyEnvelopeCommitInputV1;
}>): Promise<TaskResult<TaskRecipientKeyEnvelopeCommitResponseV1>> {
    if (!await lockTaskMutationDetailsInTx(tx, input)) return { ok: false, error: 'task_not_found' };
    const censusResult = await readTaskRecipientCensusWithContextInTx(tx, input);
    if (!censusResult.ok) return censusResult;
    const { census, context, audience } = censusResult.value;
    if (census.encryptionMode !== 'e2ee' || !census.dataEncryptionKey) return { ok: false, error: 'task_encryption_mode_mismatch' };
    const invalid = validateResourceRecipientEnvelopeCommit({ ownerDataEncryptionKey: privacyKit.decodeBase64(census.dataEncryptionKey), ...input.request });
    if (invalid) return { ok: false, error: `task_${invalid}` };
    const admittedFacts = taskGrantFacts(context.row);
    const lockedAdapter: ResourceRecipientEnvelopeStorageAdapter<ResourceRecipientKeyEnvelopeInputV1> = {
        ...taskRecipientEnvelopeStorageAdapter,
        async readAccessFactsInTx() {
            return admittedFacts;
        },
        async publishRecipientsChangedInTx(publishTx, _resourceId, accountIds) {
            if (accountIds.length) {
                await publishTaskAudienceChangedInTx(publishTx, {
                    ownerAccountId: context.row.accountId,
                    taskId: input.taskId,
                    audience,
                });
            }
        },
    };
    return { ok: true, value: await applyResourceRecipientKeyEnvelopesInTx(tx, lockedAdapter,
        { resourceId: context.row.id, recipientKeyEnvelopes: input.request.recipientKeyEnvelopes }) };
}

/**
 * The owner's owed census (`GET /v1/tasks/recipients/owed`), read on the Team-change wake: all owned Tasks with
 * grants are loaded in one query, their audiences resolved in memory from the loaded grant graph, and recipient
 * readiness rows + key envelopes fetched in two batched queries regardless of N.
 */
const owedTaskCandidateFilter = { ...taskRowsWhere, grants: { some: {} } } as const;

export async function hasTaskEnvelopeRepairCandidatesInTx(tx: Tx, accountId: string): Promise<boolean> {
    return (await tx.userKVStore.findFirst({
        where: { accountId, account: { encryptionMode: { not: 'plain' } }, ...owedTaskCandidateFilter },
        select: { id: true },
    })) !== null;
}

const taskRecipientCensusRowSelect = () => ({ ...taskCredentialFactsSelect(), key: true, value: true } as const);
type TaskRecipientCensusGrantRow = Prisma.UserKVStoreGetPayload<{ select: ReturnType<typeof taskRecipientCensusRowSelect> }>;

/**
 * Canonical batch recipient census for loaded Task grant rows.
 * Batches Account readiness, key envelopes, and PQ current recipients once per batch,
 * while gating OTHER-tag currentRecipient projection strictly per Task.
 */
async function readTaskRecipientCensusesForRowsInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        rows: readonly TaskRecipientCensusGrantRow[];
        ownerOnly?: boolean;
    }>,
): Promise<ReadonlyMap<string, TaskResult<TaskAccessRecipientCensusResponseV1>>> {
    const results = new Map<string, TaskResult<TaskAccessRecipientCensusResponseV1>>();
    if (input.rows.length === 0) return results;

    const admissions = await resolveTaskGrantAdmissionsForRowsInTx(tx, input.rows, {
        actorAccountId: input.actorAccountId,
        authentication: backgroundDeliveryAuthentication(),
    });

    const eligible: Array<{
        row: TaskRecipientCensusGrantRow;
        access: TaskContext['access'];
        classification: AccountJsonKvStoredContentClassification;
        audience: readonly string[];
    }> = [];
    const audienceIdSet = new Set<string>();
    const eligibleTaskIds: string[] = [];

    for (const row of input.rows) {
        const admitted = admissions.get(row.id);
        if (!admitted) {
            results.set(row.id, { ok: false, error: 'task_not_found' });
            continue;
        }
        if (!admitted.ok) {
            results.set(row.id, admitted);
            continue;
        }
        const access = admitted.value;
        if (input.ownerOnly && access.level !== 'owner') {
            results.set(row.id, { ok: false, error: 'task_access_forbidden' });
            continue;
        }
        const projection = projectTaskContent({ row, access });
        if (!access.encryptionMode || !projection) {
            results.set(row.id, { ok: false, error: 'task_content_unavailable' });
            continue;
        }
        const audience = resolveResourceGrantAudienceFromFacts(taskGrantFacts(row));
        eligible.push({ row, access, classification: projection.classification, audience });
        eligibleTaskIds.push(row.id);
        for (const accountId of audience) audienceIdSet.add(accountId);
    }

    if (eligible.length === 0) return results;

    const allAudienceAccountIds = [...audienceIdSet];
    const accountChunks = portableQueryChunks({ values: allAudienceAccountIds, bindingsPerValue: 1, fixedBindings: 2 });
    const accounts: RecipientReadinessRow[] = [];
    for (const ids of accountChunks) {
        accounts.push(...await tx.account.findMany({
            where: { id: { in: [...ids] } },
            select: RECIPIENT_READINESS_SELECT,
            orderBy: { id: 'asc' },
        }));
    }
    if (accountChunks.length > 1) {
        accounts.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    }

    const allEnvelopes: TaskKeyEnvelopeRow[] = [];
    for (const ids of portableQueryChunks({ values: eligibleTaskIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        allEnvelopes.push(...await tx.taskKeyEnvelope.findMany({
            where: { taskId: { in: [...ids] } },
            select: {
                taskId: true,
                recipientAccountId: true,
                encryptedDataKey: true,
                recipientContentPublicKeyFingerprint: true,
            },
        }));
    }

    const batchOtherTagAccounts = collectOtherTagRecipientAccountIds(allEnvelopes);
    const currentRecipientAccountIds = accounts
        .filter(account => pqcWriterActivationEnabled || batchOtherTagAccounts.has(account.id))
        .map(account => account.id);
    const currentRecipients = currentRecipientAccountIds.length
        ? await readCurrentAccountResourceRecipientsInTx(tx, currentRecipientAccountIds)
        : undefined;

    const accountsById = new Map(accounts.map(account => [account.id, account]));
    const readinessByAccountId = new Map(accounts.map(account => [account.id, deriveAccountRecipientEnvelopeReadinessFromRow(account)]));
    const envelopesByTaskId = new Map<string, TaskKeyEnvelopeRow[]>();
    for (const envelope of allEnvelopes) {
        const list = envelopesByTaskId.get(envelope.taskId);
        if (list) list.push(envelope);
        else envelopesByTaskId.set(envelope.taskId, [envelope]);
    }

    for (const { row, access, classification, audience } of eligible) {
        const taskAccounts = audience
            .map(accountId => accountsById.get(accountId))
            .filter((account): account is RecipientReadinessRow => account !== undefined);
        const taskEnvelopes = envelopesByTaskId.get(row.id) ?? [];
        const projectedAccounts = projectTaskRecipientAccountsFromLoaded(
            taskAccounts,
            taskEnvelopes,
            readinessByAccountId,
            currentRecipients,
        );
        results.set(row.id, projectTaskRecipientCensusFromFacts({
            access,
            taskId: row.key.slice('todo.'.length),
            actorAccountId: input.actorAccountId,
            classification,
            projectedAccounts,
            envelopes: taskEnvelopes,
        }));
    }

    return results;
}

/** Batched canonical Task recipient census keyed by UserKVStore row id. */
export async function readTaskRecipientCensusesByRowIdsInTx(
    tx: Tx,
    input: Readonly<{
        actorAccountId: string;
        ownerAccountId: string;
        taskRowIds: readonly string[];
    }>,
): Promise<ReadonlyMap<string, TaskResult<TaskAccessRecipientCensusResponseV1>>> {
    const uniqueIds = [...new Set(input.taskRowIds)];
    if (uniqueIds.length === 0) return new Map();
    const select = taskRecipientCensusRowSelect();
    const rows: TaskRecipientCensusGrantRow[] = [];
    for (const ids of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 3 })) {
        rows.push(...await tx.userKVStore.findMany({
            where: { accountId: input.ownerAccountId, id: { in: [...ids] }, ...taskRowsWhere },
            select,
        }));
    }
    return readTaskRecipientCensusesForRowsInTx(tx, { actorAccountId: input.actorAccountId, rows });
}

export async function listOwedTaskRecipientCensusesInTx(tx: Tx, actorAccountId: string): Promise<TaskOwedRecipientCensusPageV1> {
    const candidates = await tx.userKVStore.findMany({
        where: { accountId: actorAccountId, ...owedTaskCandidateFilter },
        orderBy: { id: 'asc' },
        select: taskRecipientCensusRowSelect(),
    });
    if (candidates.length === 0) return { items: [], nextCursor: null };

    const censuses = await readTaskRecipientCensusesForRowsInTx(tx, {
        actorAccountId,
        rows: candidates,
        ownerOnly: true,
    });

    const items: TaskOwedRecipientCensusPageV1['items'] = [];
    for (const row of candidates) {
        const census = censuses.get(row.id);
        if (!census?.ok || census.value.access !== 'owner') continue;
        const owed = listOwedResourceRecipientsV1(census.value);
        if (owed.length) items.push({ ...census.value, recipients: owed });
    }
    return { items, nextCursor: null };
}

export const listTaskGrants = (input: TaskActorInput) => inReadSnapshot(tx => listTaskGrantsInTx(tx, input));
export const readTaskRecipientCensus = (input: Parameters<typeof readTaskRecipientCensusInTx>[1]) => inReadSnapshot(tx => readTaskRecipientCensusInTx(tx, input));
export const listOwedTaskRecipientCensuses = (actorAccountId: string) => inReadSnapshot(tx => listOwedTaskRecipientCensusesInTx(tx, actorAccountId));
export const setTaskGrant = (input: Parameters<typeof setTaskGrantInTx>[1]) => inTx(tx => setTaskGrantInTx(tx, input));
export const removeTaskGrant = (input: Parameters<typeof removeTaskGrantInTx>[1]) => inTx(tx => removeTaskGrantInTx(tx, input));
export const commitTaskRecipientKeyEnvelopes = (input: Parameters<typeof commitTaskRecipientKeyEnvelopesInTx>[1]) => inTx(tx => commitTaskRecipientKeyEnvelopesInTx(tx, input));
