import { DeploymentTeardownProofV1Schema } from '@happier-dev/protocol';
import { DEPLOYMENT_SKIPPED_STATE_V1 } from '@happier-dev/protocol/deployments/deploymentStateV1';
import type { Deployment } from '@prisma/client';
import { getDbProviderFromEnv, resolveDbSqlDialect } from '@/config/databaseProvider';
import { getActivePrismaRuntime } from '@/storage/prisma';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readDeploymentAcceptedExecution } from './deploymentAcceptedExecution';

type TeardownAttempt = Pick<Deployment, 'id' | 'targetLinkId' | 'operation' | 'state' | 'requestedAt' | 'startedAt' | 'settledAt'
    | 'teardownProof' | 'acceptedControllerMachineId' | 'acceptedControllerInstallationId'
    | 'acceptedBuildMachineId' | 'acceptedBuildInstallationId'>;

function projectLatestTeardown(latest: TeardownAttempt | null) {
    const accepted = latest ? readDeploymentAcceptedExecution(latest) : null;
    const parsed = DeploymentTeardownProofV1Schema.safeParse(latest?.teardownProof);
    return { latest, accepted, proof: latest?.operation === 'teardown' && latest.state === 'succeeded'
        && latest.settledAt && accepted && parsed.success ? parsed.data : null };
}

export function isNewerDeploymentAttempt(candidate: TeardownAttempt, previous: TeardownAttempt): boolean {
    const timeDiff = candidate.requestedAt.getTime() - previous.requestedAt.getTime();
    return timeDiff > 0 || (timeDiff === 0 && candidate.id > previous.id);
}

const noAttempt = { ...projectLatestTeardown(null), hasEarlierNonSkipped: false };
export type LatestDeploymentTeardowns = ReadonlyMap<string, typeof noAttempt>;

/** Index already-loaded Environment receipts once with the same ordering as the scoped SQL read. */
export function indexLatestDeploymentTeardowns(deployments: readonly TeardownAttempt[],
    targetLinkIds: readonly string[],
): LatestDeploymentTeardowns {
    const attempts = new Map<string, { latest: TeardownAttempt; hasEarlierNonSkipped: boolean }>();
    for (const row of deployments) {
        if (row.state === DEPLOYMENT_SKIPPED_STATE_V1) continue;
        const previous = attempts.get(row.targetLinkId);
        attempts.set(row.targetLinkId, {
            latest: !previous || isNewerDeploymentAttempt(row, previous.latest) ? row : previous.latest,
            hasEarlierNonSkipped: previous !== undefined,
        });
    }
    return new Map(targetLinkIds.map(id => {
        const attempt = attempts.get(id);
        return [id, attempt ? { ...projectLatestTeardown(attempt.latest), hasEarlierNonSkipped: attempt.hasEarlierNonSkipped } : noAttempt];
    }));
}

export const TEARDOWN_ATTEMPT_SELECT = {
    id: true,
    targetLinkId: true,
    operation: true,
    state: true,
    requestedAt: true,
    startedAt: true,
    settledAt: true,
    teardownProof: true,
    acceptedControllerMachineId: true,
    acceptedControllerInstallationId: true,
    acceptedBuildMachineId: true,
    acceptedBuildInstallationId: true,
} as const;

/** A newer attempt supersedes cleanup evidence even when it leaves U unchanged. */
export async function readLatestDeploymentTeardownInTx(tx: Tx, link: Readonly<{ id: string; environmentId: string }>) {
    return projectLatestTeardown(await tx.deployment.findFirst({ where: { environmentId: link.environmentId, targetLinkId: link.id,
        state: { not: DEPLOYMENT_SKIPPED_STATE_V1 } }, orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }], select: TEARDOWN_ATTEMPT_SELECT }));
}

export async function readLatestDeploymentTeardownsInTx(tx: Tx, environmentId: string, targetLinkIds: readonly string[]) {
    const uniqueTargetLinkIds = [...new Set(targetLinkIds)];
    const teardowns = new Map(uniqueTargetLinkIds.map(id => [id, noAttempt]));
    const { sql, raw, join } = getActivePrismaRuntime();
    const quote = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'sqlite')) === 'mysql' ? '`' : '"';
    const identifier = (name: string) => raw(`${quote}${name}${quote}`);
    // Rank only the requested links and return one row per link, regardless of receipt history.
    for (const ids of portableQueryChunks({ values: uniqueTargetLinkIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.$queryRaw<Array<TeardownAttempt & { attempt_count: number | bigint | string }>>(sql`
            SELECT d.id, d.${identifier('targetLinkId')}, d.operation, d.state, d.${identifier('startedAt')},
                d.${identifier('settledAt')}, d.${identifier('requestedAt')}, d.${identifier('teardownProof')}, d.${identifier('acceptedControllerMachineId')},
                d.${identifier('acceptedControllerInstallationId')}, d.${identifier('acceptedBuildMachineId')},
                d.${identifier('acceptedBuildInstallationId')}, latest.attempt_count
            FROM ${identifier('Deployment')} d
            JOIN (
                SELECT id,
                    ROW_NUMBER() OVER (
                        PARTITION BY ${identifier('targetLinkId')} ORDER BY ${identifier('requestedAt')} DESC, id DESC
                    ) AS attempt_rank,
                    COUNT(*) OVER (
                        PARTITION BY ${identifier('targetLinkId')}
                    ) AS attempt_count
                FROM ${identifier('Deployment')}
                WHERE ${identifier('environmentId')} = ${environmentId} AND ${identifier('targetLinkId')} IN (${join([...ids])})
                    AND state <> ${DEPLOYMENT_SKIPPED_STATE_V1}
            ) latest ON latest.id = d.id AND latest.attempt_rank = 1
        `);
        for (const row of rows) {
            teardowns.set(row.targetLinkId, {
                ...projectLatestTeardown(row),
                hasEarlierNonSkipped: Number(row.attempt_count) > 1,
            });
        }
    }
    return teardowns;
}

type Teardown = ReturnType<typeof projectLatestTeardown>;
type TeardownSubject = Readonly<{ targetLinkRevision: number; teardownDeploymentIds?: readonly string[];
    machines: readonly Readonly<{ machineId: string; installationId: string }>[] }>;

export function matchesDeploymentTeardownProof({ latest, proof }: Teardown, input: TeardownSubject): boolean {
    return !!latest && !!proof
        && (input.teardownDeploymentIds === undefined || input.teardownDeploymentIds.includes(latest.id))
        && proof.targetLinkRevision === input.targetLinkRevision && proof.machines.length === input.machines.length
        && input.machines.every(member => proof.machines.some(proved => proved.machineId === member.machineId
            && proved.installationId === member.installationId));
}

/** New disposition consumes cleanup proof for installations that are still current. */
export async function hasCurrentDeploymentTeardownProofInTx(tx: Tx, teardown: Teardown, input: TeardownSubject,
    readInstallations = () => readDeploymentTeardownInstallationsInTx(tx, input.machines.map(member => member.machineId)),
) {
    if (!matchesDeploymentTeardownProof(teardown, input)) return false;
    const currentInstallations = await readInstallations();
    return input.machines.every(member => currentInstallations.get(member.machineId) === member.installationId);
}

export async function readDeploymentTeardownInstallationsInTx(tx: Tx, machineIds: readonly string[]) {
    const currentInstallations = new Map<string, string | null>();
    for (const ids of portableQueryChunks({ values: [...new Set(machineIds)], bindingsPerValue: 1 })) {
        const machines = await tx.machine.findMany({ where: { id: { in: [...ids] } }, select: { id: true, installationId: true } });
        for (const machine of machines) currentInstallations.set(machine.id, machine.installationId);
    }
    return currentInstallations;
}
