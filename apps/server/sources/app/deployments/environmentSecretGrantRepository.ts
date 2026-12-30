import { z } from 'zod/mini';
import { createHash } from 'node:crypto';
import { EnvironmentVariableBindingGrantReferenceV1Schema } from '@happier-dev/deployments/contracts/v1';
import { MachineSecretGrantV1Schema, MachineSecretGrantStoredReadV1Schema, machineSecretGrantSubjectKey,
    readEnvironmentMachineSecretGrantEnvelope, type MachineSecretGrantIssuerV1, type MachineSecretGrantV1,
    type MachineSecretGrantSubjectV1, type MachineSecretGrantSubjectStoredReadV1, type MachineConnectorSecretGrantSubjectV1,
    type MachineSessionSecretGrantSubjectV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { projectEnvironmentSecretBindingRequiredUsesV1, selectEnvironmentSecretCapturePurposesV1,
    type EnvironmentSecretRequiredUseV1 } from '@happier-dev/deployments';
import type { DeploymentBindingSavedSecretRevisionV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import type { Tx } from '@/storage/inTx';
import { deploymentInProgressStates, readDeploymentAcceptedExecution } from './deploymentAcceptedExecution';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { ProjectSourceOwnerV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { storageSql } from '@/storage/storageSql';
import { deploymentFailure, type DeploymentFailure } from './deploymentAdmission';

type GrantRow = NonNullable<Awaited<ReturnType<Tx['machineSecretGrant']['findUnique']>>>;
type Installation = Readonly<{ machineId: string; installationId: string }>;
type MachineConnectorSecretGrant = Extract<MachineSecretGrantV1, { kind: 'connectorToken' }>;

function invalidGrant(): never {
    throw Object.assign(new Error('An exact Environment installation grant is unavailable'), { code: 'secret_missing' });
}

function matchesGrantIssuer(grant: MachineSecretGrantV1, issuer: MachineSecretGrantIssuerV1): boolean {
    const admitted = readEnvironmentMachineSecretGrantEnvelope(grant.sealedContent)?.issuer;
    return admitted?.homeId === issuer.homeId && admitted.accountId === issuer.accountId;
}

/** Index encoding only; the public canonical subject remains the grant identity. */
export function machineSecretGrantStorageKey(grant: MachineSecretGrantSubjectStoredReadV1 | MachineSessionSecretGrantSubjectV1): string {
    return createHash('sha256').update(machineSecretGrantSubjectKey(grant)).digest('hex');
}

/** Environment read admission may inspect exact grant coverage, never its sealed material. */
export async function readEnvironmentSecretGrantCoverageInTx<T extends EnvironmentSecretRequiredUseV1>(tx: Tx, input: Readonly<{
    environmentId: string;
    requiredSecretUses: readonly T[];
}>): Promise<Readonly<{ requiredGrantCount: number; missingGrantCount: number; missingUses: readonly T[] }>> {
    const missingUses = new Map(input.requiredSecretUses.map(use => [machineSecretGrantStorageKey({
        v: 1, kind: 'secret', environmentId: input.environmentId, ...use,
    }), use]));
    const requiredGrantCount = missingUses.size;
    for (const chunk of portableQueryChunks({ values: [...missingUses.keys()], bindingsPerValue: 1 })) {
        for (const row of await tx.machineSecretGrant.findMany({
            where: { subjectKey: { in: [...chunk] } }, select: { subjectKey: true },
        })) missingUses.delete(row.subjectKey);
    }
    return { requiredGrantCount, missingGrantCount: missingUses.size, missingUses: [...missingUses.values()] };
}

/** P21's admitted configure lifecycle is the Machine-scoped writer of the same installation table. */
export async function setMachineConnectorSecretGrantInTx(tx: Tx, input: Readonly<{
    subject: MachineConnectorSecretGrantSubjectV1;
}> & (Readonly<{ grant: MachineSecretGrantV1; issuer: MachineSecretGrantIssuerV1 }> | Readonly<{ grant: null }>)):
    Promise<MachineConnectorSecretGrant | null> {
    const subjectKey = machineSecretGrantStorageKey(input.subject);
    if (!input.grant) {
        await tx.machineSecretGrant.deleteMany({ where: { subjectKey } });
        return null;
    }
    const parsed = MachineSecretGrantV1Schema.safeParse(input.grant);
    if (!parsed.success || parsed.data.kind !== 'connectorToken' || !matchesGrantIssuer(parsed.data, input.issuer)
        || machineSecretGrantSubjectKey(parsed.data) !== machineSecretGrantSubjectKey(input.subject)) return invalidGrant();
    const previous = await tx.machineSecretGrant.findUnique({ where: { subjectKey } });
    if (!previous) await tx.machineSecretGrant.create({ data: grantRow(parsed.data), select: { subjectKey: true } });
    else if (storedGrant(previous).sealedContent !== parsed.data.sealedContent) {
        await tx.machineSecretGrant.update({
            where: { subjectKey },
            data: { contentEnvelope: parsed.data.sealedContent },
            select: { subjectKey: true },
        });
    }
    return parsed.data;
}

/** Exact Machine/installation/provider/connector demand only, never an inventory or Environment alias. */
export async function readMachineConnectorSecretGrantInTx(tx: Tx,
    subject: MachineConnectorSecretGrantSubjectV1,
): Promise<MachineConnectorSecretGrant | null> {
    const row = await tx.machineSecretGrant.findUnique({ where: { subjectKey: machineSecretGrantStorageKey(subject) } });
    if (!row) return null;
    const grant = storedGrant(row);
    if (grant.kind !== 'connectorToken') return invalidGrant();
    return grant;
}

function storedGrant(row: GrantRow): MachineSecretGrantV1 {
    const common = { v: 1, kind: row.kind, machineId: row.machineId,
        installationId: row.installationId, sealedContent: row.contentEnvelope };
    const parsed = MachineSecretGrantStoredReadV1Schema.safeParse(row.kind === 'secret'
        ? { ...common, environmentId: row.environmentId, resourceId: row.resourceId, resourceRevision: row.resourceRevision }
        : row.kind === 'environmentValues'
            // UUID references and legacy env identifiers have disjoint syntax. Reads
            // preserve old name subjects; new writes accept only the opaque arm.
            ? { ...common, environmentId: row.environmentId, binding: { purpose: 'variable', phase: row.phase,
                ...(EnvironmentVariableBindingGrantReferenceV1Schema.safeParse(row.name).success
                    ? { grantRef: row.name } : { name: row.name }) } }
            : { ...common, provider: row.providerPluginId === null
                ? { kind: 'builtin', id: row.providerLocalId }
                : { pluginId: row.providerPluginId, localId: row.providerLocalId }, connectorId: row.connectorId });
    if (!parsed.success || machineSecretGrantStorageKey(parsed.data) !== row.subjectKey) return invalidGrant();
    return parsed.data;
}

function grantRow(grant: z.infer<typeof MachineSecretGrantV1Schema>) {
    return {
        subjectKey: machineSecretGrantStorageKey(grant), kind: grant.kind, machineId: grant.machineId, installationId: grant.installationId,
        environmentId: grant.kind === 'connectorToken' ? null : grant.environmentId,
        resourceId: grant.kind === 'secret' ? grant.resourceId : null,
        resourceRevision: grant.kind === 'secret' ? grant.resourceRevision : null,
        phase: grant.kind === 'environmentValues' ? grant.binding.phase : null,
        // No plaintext environment-variable name is stored in the grant row.
        name: grant.kind === 'environmentValues' ? grant.binding.grantRef : null,
        // A null plugin id distinguishes a built-in reference in the existing columns.
        providerPluginId: grant.kind === 'connectorToken' && !('kind' in grant.provider) ? grant.provider.pluginId : null,
        providerLocalId: grant.kind === 'connectorToken'
            ? 'kind' in grant.provider ? grant.provider.id : grant.provider.localId : null,
        connectorId: grant.kind === 'connectorToken' ? grant.connectorId : null,
        contentEnvelope: grant.sealedContent,
    };
}

export function isBuildOnlyEnvironmentSavedSecretCapture(capture: DeploymentBindingSavedSecretRevisionV1): boolean {
    return capture.requiredBindings?.every(binding => binding.purpose === 'variable' && binding.phase === 'build') === true;
}

/** Called only inside the sole bindings/content CAS after current capture admission. */
export async function syncEnvironmentSecretGrantsInTx(tx: Tx, input: Readonly<{
    environmentId: string;
    issuer: MachineSecretGrantIssuerV1;
    grants: readonly MachineSecretGrantV1[];
    /** Already-read current grants from the same locked Environment transaction. */
    existingGrants?: readonly MachineSecretGrantV1[];
    /** The current build recipient and the Saved Secrets still routed to its build. */
    build?: Readonly<{ recipient: Installation; savedSecrets: ReadonlySet<string> }>;
    /** The semantic writer has proved unchanged immutable content and captures. */
    protectAcceptedBuildSeals?: true;
    /** A serving deployment can still need earlier seals on its runtime installations. */
    serving?: Readonly<{ installations: readonly Installation[]; secretRevisions: ReadonlyMap<string, number> }>;
    /** The public semantic writer admits an actual seal mutation, not equal-seal maintenance. */
    admitMutation?: () => Promise<DeploymentFailure | null>;
}>): Promise<boolean | null | DeploymentFailure> {
    const desired = new Map<string, z.infer<typeof MachineSecretGrantV1Schema>>();
    for (const grant of input.grants) {
        const parsed = MachineSecretGrantV1Schema.safeParse(grant);
        if (!parsed.success || parsed.data.kind === 'connectorToken' || parsed.data.environmentId !== input.environmentId) return invalidGrant();
        const key = machineSecretGrantStorageKey(parsed.data);
        if (desired.has(key)) return invalidGrant();
        desired.set(key, parsed.data);
    }
    const existing = input.existingGrants
        ? new Map(input.existingGrants.map(grant => [machineSecretGrantStorageKey(grant), grant]))
        : new Map((await tx.machineSecretGrant.findMany({ where: { environmentId: input.environmentId } }))
            .map(row => [row.subjectKey, storedGrant(row)]));
    const installationKey = ({ machineId, installationId }: Installation) => JSON.stringify([machineId, installationId]);
    const isBuildGrant = (grant: MachineSecretGrantV1) => grant.kind === 'secret'
        || (grant.kind === 'environmentValues' && grant.binding.phase === 'build');
    const hasCurrentBuildSubject = (grant: MachineSecretGrantV1) => input.build
        && isBuildGrant(grant)
        && (grant.kind !== 'secret' || input.build.savedSecrets.has(grant.resourceId))
        && desired.has(machineSecretGrantStorageKey({ ...grant, ...input.build.recipient }));
    const needsAcceptedBuilders = [...existing].some(([key, grant]) => {
        const current = desired.get(key);
        return current ? input.protectAcceptedBuildSeals && isBuildGrant(grant) && current.sealedContent !== grant.sealedContent
            : hasCurrentBuildSubject(grant);
    });
    const acceptedBuilders = new Set((needsAcceptedBuilders ? await tx.deployment.findMany({
        where: { environmentId: input.environmentId, state: { in: deploymentInProgressStates() }, cancelRequestedAt: null },
        select: { acceptedControllerMachineId: true, acceptedControllerInstallationId: true,
            acceptedBuildMachineId: true, acceptedBuildInstallationId: true },
    }) : []).flatMap(row => {
        const accepted = readDeploymentAcceptedExecution(row);
        return accepted?.builder ? [installationKey(accepted.builder)] : [];
    }));
    const servingInstallations = new Set(input.serving?.installations.map(installationKey));
    const toCreate: ReturnType<typeof grantRow>[] = [];
    const toDelete: string[] = [];
    // Accepted custody has no historical ciphertext fallback. Partition and
    // refuse every same-subject conflict before admission or any write.
    for (const [subjectKey, grant] of desired) {
        const previous = existing.get(subjectKey);
        if (!previous) {
            if (!matchesGrantIssuer(grant, input.issuer)) return deploymentFailure('deployment_conflict');
            toCreate.push(grantRow(grant));
        }
        else if (previous.sealedContent !== grant.sealedContent) {
            if (!matchesGrantIssuer(grant, input.issuer)) return deploymentFailure('deployment_conflict');
            if (input.protectAcceptedBuildSeals && isBuildGrant(previous) && acceptedBuilders.has(installationKey(previous))
                && readEnvironmentMachineSecretGrantEnvelope(previous.sealedContent)) return null;
            toDelete.push(subjectKey);
            toCreate.push(grantRow(grant));
        }
    }
    for (const [subjectKey, grant] of existing) {
        if (desired.has(subjectKey)) continue;
        // A running build keeps its original seal only for an exact subject still routed to the build.
        if (acceptedBuilders.has(installationKey(grant)) && hasCurrentBuildSubject(grant)) continue;
        if (grant.kind === 'secret' && servingInstallations.has(installationKey(grant))) {
            const wanted = input.serving?.secretRevisions.get(grant.resourceId);
            if (wanted !== undefined && grant.resourceRevision < wanted
                && desired.has(machineSecretGrantStorageKey({ ...grant, resourceRevision: wanted }))) continue;
        }
        toDelete.push(subjectKey);
    }
    if (!toCreate.length && !toDelete.length) return false;
    if (input.admitMutation) {
        const denied = await input.admitMutation();
        if (denied) return denied;
    }
    for (const keys of portableQueryChunks({ values: toDelete, bindingsPerValue: 1 })) {
        await tx.machineSecretGrant.deleteMany({ where: { subjectKey: { in: [...keys] } } });
    }
    for (const rows of portableQueryChunks({ values: toCreate, bindingsPerValue: Object.keys(toCreate[0] ?? {}).length || 1 })) {
        await tx.machineSecretGrant.createMany({ data: [...rows] });
    }
    return true;
}

/** The source backup uses one installation opens to read a copy. The copy read and the copy seal writer share it;
 * unknown routing stays incomplete and cannot be guessed from possession of an installation seal. */
export function readEnvironmentCopySourceRequiredUses(referencedSavedSecretRevisions: unknown,
    installation: Readonly<{ machineId: string; installationId: string }>): readonly EnvironmentSecretRequiredUseV1[] | null {
    const backupCaptures = selectEnvironmentSecretCapturePurposesV1(referencedSavedSecretRevisions, ['backupDestination']);
    const required = projectEnvironmentSecretBindingRequiredUsesV1({ referencedSavedSecretRevisions: backupCaptures,
        runtimeInstallations: [{ machineId: installation.machineId, installationId: installation.installationId }] });
    return required.status === 'complete' ? required.requiredSecretUses : null;
}

/** Installed delivery spends only the repository captures already written for the admitted managed link. */
export function readEnvironmentManagedBackupRequiredUses(referencedSavedSecretRevisions: unknown,
    installation: Readonly<{ machineId: string; installationId: string }>,
    targetLinkId: string): readonly EnvironmentSecretRequiredUseV1[] | null {
    const backupCaptures = selectEnvironmentSecretCapturePurposesV1(referencedSavedSecretRevisions, ['backupDestination'], targetLinkId);
    const required = projectEnvironmentSecretBindingRequiredUsesV1({ referencedSavedSecretRevisions: backupCaptures,
        runtimeInstallations: null, managedBackupInstallations: new Map([[targetLinkId, installation]]) });
    return required.status === 'complete' ? required.requiredSecretUses : null;
}

/** A cross-Machine copy restore's own seal of the source backup credential: the required uses for one admitted
 * recipient installation. It creates missing subjects or replaces a pre-cutover seal. A current seal stays with its
 * issuing owner so a copy into an installation already serving another role cannot displace its custody. */
export async function setEnvironmentCopyRestoreSealInTx(tx: Tx, input: Readonly<{
    environmentId: string;
    issuer: MachineSecretGrantIssuerV1;
    recipient: Readonly<{ machineId: string; installationId: string }>;
    requiredSecretUses: readonly EnvironmentSecretRequiredUseV1[];
    grants: readonly MachineSecretGrantV1[];
}>): Promise<boolean> {
    const required = new Set(input.requiredSecretUses.map(use => machineSecretGrantStorageKey({ v: 1, kind: 'secret', environmentId: input.environmentId, ...use })));
    const desired = new Map<string, Extract<MachineSecretGrantV1, { kind: 'secret' }>>();
    for (const grant of input.grants) {
        const parsed = MachineSecretGrantV1Schema.safeParse(grant);
        if (!parsed.success || parsed.data.kind !== 'secret' || !matchesGrantIssuer(parsed.data, input.issuer)
            || parsed.data.environmentId !== input.environmentId
            || parsed.data.machineId !== input.recipient.machineId || parsed.data.installationId !== input.recipient.installationId) return false;
        const key = machineSecretGrantStorageKey(parsed.data);
        if (!required.has(key) || desired.has(key)) return false;
        desired.set(key, parsed.data);
    }
    if (desired.size !== required.size) return false;
    const present = new Map<string, string>();
    for (const chunk of portableQueryChunks({ values: [...desired.keys()], bindingsPerValue: 1 })) {
        (await tx.machineSecretGrant.findMany({ where: { subjectKey: { in: [...chunk] } }, select: { subjectKey: true, contentEnvelope: true } }))
            .forEach(row => present.set(row.subjectKey, row.contentEnvelope));
    }
    const toCreate: ReturnType<typeof grantRow>[] = [];
    const toUpdate: Array<Readonly<{ subjectKey: string; previous: string; sealedContent: string }>> = [];
    for (const [subjectKey, grant] of desired) {
        const previous = present.get(subjectKey);
        if (previous === undefined) toCreate.push(grantRow(grant));
        else if (!readEnvironmentMachineSecretGrantEnvelope(previous)) {
            toUpdate.push({ subjectKey, previous, sealedContent: grant.sealedContent });
        }
    }
    if (toUpdate.length > 1 && typeof (tx as Partial<Pick<Tx, '$executeRaw'>>).$executeRaw === 'function') {
        const { sql, identifier } = storageSql();
        const table = identifier('MachineSecretGrant');
        const subjectKeyCol = identifier('subjectKey');
        const contentEnvelopeCol = identifier('contentEnvelope');
        for (const chunk of portableQueryChunks({ values: toUpdate, bindingsPerValue: 4, fixedBindings: 0 })) {
            const cases = sql.join(
                chunk.map(item => sql.sql`WHEN ${item.subjectKey} THEN ${item.sealedContent}`),
                ' ',
            );
            const predicates = sql.join(
                chunk.map(item => sql.sql`(${subjectKeyCol} = ${item.subjectKey} AND ${contentEnvelopeCol} = ${item.previous})`),
                ' OR ',
            );
            await tx.$executeRaw(sql.sql`
                UPDATE ${table}
                SET ${contentEnvelopeCol} = CASE ${subjectKeyCol} ${cases} ELSE ${contentEnvelopeCol} END
                WHERE ${predicates}
            `);
        }
    } else {
        for (const item of toUpdate) {
            await tx.machineSecretGrant.updateMany({
                where: { subjectKey: item.subjectKey, contentEnvelope: item.previous },
                data: { contentEnvelope: item.sealedContent },
            });
        }
    }
    for (const rows of portableQueryChunks({ values: toCreate, bindingsPerValue: Object.keys(toCreate[0] ?? {}).length || 1 })) {
        await tx.machineSecretGrant.createMany({ data: [...rows] });
    }
    return true;
}

/** Private target read; authorization is established by the owning deployment admission. */
export async function readEnvironmentMachineSecretGrantsInTx(tx: Tx, input: Readonly<{
    environmentId: string;
    secret?: Readonly<{ resourceId: string; resourceRevision: number }>;
} & ({ machineId: string; installationId: string } | { machineId?: never; installationId?: never })>): Promise<MachineSecretGrantV1[]> {
    const { secret, ...subject } = input;
    return (await tx.machineSecretGrant.findMany({ where: { ...subject, ...(secret ? { kind: 'secret', ...secret } : {}) },
        orderBy: { subjectKey: 'asc' } })).map(storedGrant);
}

/** Batched read of Environment grants across several Environments in one transaction. */
export async function readEnvironmentsMachineSecretGrantsInTx(
    tx: Tx,
    environmentIds: readonly string[],
): Promise<Map<string, MachineSecretGrantV1[]>> {
    const uniqueIds = [...new Set(environmentIds)];
    const grantsByEnvironment = new Map<string, MachineSecretGrantV1[]>(uniqueIds.map(id => [id, []]));
    for (const chunk of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1 })) {
        const rows = await tx.machineSecretGrant.findMany({
            where: { environmentId: { in: [...chunk] } },
            orderBy: { subjectKey: 'asc' },
        });
        for (const row of rows) {
            const grant = storedGrant(row);
            if (row.environmentId) grantsByEnvironment.get(row.environmentId)?.push(grant);
        }
    }
    return grantsByEnvironment;
}

/**
 * A Session's row stays without content so its person's device can seal the changed value again.
 * Environment seals remain usable by the exact installed subject until delivery is withdrawn.
 */
export async function retireObsoleteSavedSecretGrantsInTx(tx: Tx, input: Readonly<{
    resourceId: string;
    revision: number;
    /** All of them, or only those whose access came through an Account or Team that just lost the secret. */
    dropEnvironmentGrants: boolean | Readonly<{
        accountIds: ReadonlySet<string>;
        teamIds: ReadonlySet<string>;
        /** Everybody who may still use the secret. Whoever left the Team earlier is in none of these sets. */
        retainedAccountIds: ReadonlySet<string>;
    }>;
}>): Promise<void> {
    const obsolete = { resourceId: input.resourceId, resourceRevision: { lt: input.revision } };
    const withdrawal = input.dropEnvironmentGrants;
    const secretGrants = { kind: 'secret' as const, ...obsolete };
    if (withdrawal === true) {
        await tx.machineSecretGrant.deleteMany({ where: secretGrants });
    } else if (withdrawal) {
        const rows = await tx.machineSecretGrant.findMany({ where: secretGrants,
            select: { subjectKey: true, contentEnvelope: true, environment: { select: { projectSource: { select: { owner: true } } } } },
        });
        const revoked = rows.filter(row => {
            const issuer = readEnvironmentMachineSecretGrantEnvelope(row.contentEnvelope)?.issuer.accountId;
            if (issuer && withdrawal.accountIds.has(issuer)) return true;
            const source = ProjectSourceOwnerV1Schema.safeParse(row.environment?.projectSource.owner).data;
            // A Team keeps its seals when the person who bound them leaves; a person's own Project has only that person's access.
            return source?.kind === 'team' ? withdrawal.teamIds.has(source.teamId)
                : source?.kind === 'account' && (withdrawal.accountIds.has(source.accountId)
                    || issuer !== undefined && !withdrawal.retainedAccountIds.has(issuer));
        }).map(row => row.subjectKey);
        for (const chunk of portableQueryChunks({ values: revoked, bindingsPerValue: 1 })) {
            await tx.machineSecretGrant.deleteMany({ where: { subjectKey: { in: [...chunk] } } });
        }
    }
    await tx.machineSecretGrant.updateMany({ where: { kind: 'session', ...obsolete }, data: { contentEnvelope: '' } });
}

/** Disposition withdraws future delivery custody; shared surviving installations keep their exact grants. */
export async function withdrawEnvironmentSecretGrantsInTx(tx: Tx, input: Readonly<{
    environmentId: string;
    withdrawnInstallations?: readonly Readonly<{ machineId: string; installationId: string }>[];
    retainedInstallations?: readonly Readonly<{ machineId: string; installationId: string }>[];
    retainedSubjectKeys?: ReadonlySet<string>;
}>): Promise<void> {
    if (!input.withdrawnInstallations && !input.retainedSubjectKeys?.size) {
        await tx.machineSecretGrant.deleteMany({ where: { environmentId: input.environmentId } });
        return;
    }
    const identity = (member: Readonly<{ machineId: string; installationId: string }>) => JSON.stringify([member.machineId, member.installationId]);
    const removed = input.withdrawnInstallations && new Set(input.withdrawnInstallations.map(identity));
    const retained = new Set((input.retainedInstallations ?? []).map(identity));
    const rows = await tx.machineSecretGrant.findMany({ where: { environmentId: input.environmentId },
        select: { subjectKey: true, machineId: true, installationId: true } });
    const keys = rows.filter(row => !input.retainedSubjectKeys?.has(row.subjectKey)
        && (!removed || removed.has(identity(row))) && !retained.has(identity(row))).map(row => row.subjectKey);
    for (const chunk of portableQueryChunks({ values: keys, bindingsPerValue: 1 })) {
        await tx.machineSecretGrant.deleteMany({ where: { subjectKey: { in: [...chunk] } } });
    }
}
