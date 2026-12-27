import type { Tx } from '@/storage/inTx';
import { getActivePrismaRuntime, getDbProviderFromEnv } from '@/storage/prisma';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { revokeMachineInTx } from '@/app/machines/machineMutations';
import { readAutomationMachinesAssignmentRemovalPublicationAudienceInTx } from '@/app/automations/automationMachineAssignmentRemoval';
import { readDeploymentEnvironmentAutomationDisableAudienceInTx } from '@/app/automations/automationDeploymentEnvironment';
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { resolveArtifactAudienceInTx, resolveArtifactPublicationAdmissionIntent } from '@/app/artifacts/artifactAccessService';
import { readMachineAudienceAccountIdsForMachinesInTx } from '@/app/machines/machineRecipientWork';
import { listAuthorizedAccountIdsForResourcesInTx } from '@/app/account/savedSecrets/savedSecretResourceService';

/** Disposition selects App children; the existing Machine owner withdraws their credentials and sockets. */
export async function prepareDeploymentAppMachineRevocationInTx(tx: Tx, input: Readonly<{
    environmentId: string; targetLinkId?: string;
    removedMachines?: readonly Readonly<{ machineId: string; installationId: string }>[];
    /** Earlier targets whose workload this target took over. Their Apps end only on the removed installations. */
    predecessors?: Readonly<{ targetLinkIds: ReadonlySet<string>;
        removedMachines: readonly Readonly<{ machineId: string; installationId: string }>[] }>;
    publicationAccountIds: readonly string[];
    contentArtifactId?: string;
    disableEnvironmentAutomations?: Readonly<{ observationOnly?: boolean }>;
    environmentRemoval?: Readonly<{ telemetryMachineId: string | null; savedSecretResourceIds: readonly string[] }>;
}>): Promise<() => Promise<void>> {
    if (input.removedMachines && input.removedMachines.length === 0) return async () => {};
    const { sql, raw, empty } = getActivePrismaRuntime();
    const quote = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'sqlite')) === 'mysql' ? '`' : '"';
    const identifier = (name: string) => raw(`${quote}${name}${quote}`);
    const rows = await tx.$queryRaw<Array<{
        id: string;
        accountId: string;
        targetLinkId: string;
        acceptedControllerMachineId: string | null;
        acceptedControllerInstallationId: string | null;
    }>>(sql`
        SELECT m.${identifier('id')}, m.${identifier('accountId')}, d.${identifier('targetLinkId')},
            d.${identifier('acceptedControllerMachineId')}, d.${identifier('acceptedControllerInstallationId')}
        FROM ${identifier('Machine')} m
        JOIN ${identifier('Deployment')} d ON d.${identifier('id')} = m.${identifier('deploymentAppDeploymentId')}
        WHERE m.${identifier('revokedAt')} IS NULL
            AND m.${identifier('deploymentAppDeploymentId')} IS NOT NULL
            AND d.${identifier('environmentId')} = ${input.environmentId}
            ${input.targetLinkId && !input.predecessors ? sql`AND d.${identifier('targetLinkId')} = ${input.targetLinkId}` : empty}
    `);
    const machines = rows
        .filter(row => {
            const own = !input.targetLinkId || row.targetLinkId === input.targetLinkId;
            if (!own && !input.predecessors?.targetLinkIds.has(row.targetLinkId)) return false;
            const removed = own ? input.removedMachines : input.predecessors?.removedMachines;
            return !removed || removed.some(member => member.machineId === row.acceptedControllerMachineId
                && member.installationId === row.acceptedControllerInstallationId);
        })
        .map(row => ({ id: row.id, accountId: row.accountId }));
    if (!machines.length) return async () => {};
    const audiences = [
        await readAutomationMachinesAssignmentRemovalPublicationAudienceInTx(tx, machines.map(machine => ({
            accountId: machine.accountId, machineId: machine.id,
        }))),
    ];
    if (input.disableEnvironmentAutomations) {
        audiences.push(await readDeploymentEnvironmentAutomationDisableAudienceInTx(tx, input.environmentId, {
            ...input.disableEnvironmentAutomations,
            ...(input.environmentRemoval ? { homeCheckAccountIds: input.publicationAccountIds } : {}),
        }));
    }
    const telemetryAudience = input.environmentRemoval?.telemetryMachineId
        ? await readMachineAudienceAccountIdsForMachinesInTx(tx, [input.environmentRemoval.telemetryMachineId]) : new Map<string, string[]>();
    // Nested Machine/Artifact owners must consume this complete publication cohort,
    // rather than establish the first child's narrower Account admission themselves.
    await acquireSessionAccountCursorLocksInTx(tx, audiences.flatMap(audience => audience.sessionIds), [
        ...input.publicationAccountIds, ...audiences.flatMap(audience => audience.accountIds), ...[...telemetryAudience.values()].flat(),
        ...input.contentArtifactId ? await resolveArtifactAudienceInTx(tx, input.contentArtifactId) : [],
        ...input.environmentRemoval ? await listAuthorizedAccountIdsForResourcesInTx(tx, input.environmentRemoval.savedSecretResourceIds) : [],
    ], { intent: input.contentArtifactId ? await resolveArtifactPublicationAdmissionIntent(tx) : 'content' });
    return async () => {
        for (const machine of machines) await revokeMachineInTx(tx, { accountId: machine.accountId, machineId: machine.id });
    };
}
