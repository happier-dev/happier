import {
    PluginInstallationPublisherProofError,
    readPluginInstallationPublisherHeader,
    resolvePluginInstallationPublisherProofExpiresAt,
    verifyPluginInstallationPublisherHeader,
    type VerifiedPluginInstallationPublisher,
    type VerifiedPluginInstallationPublisherMachine,
} from "@/app/plugins/installations/publisherProof";
import { db } from '@/storage/db';

export const AUTOMATION_WORKER_CLAIM_HTTP_PATH = "/v3/automations/runs/claim";

type AutomationWorkerVerifiedPublisher = VerifiedPluginInstallationPublisher & Readonly<{
    /** Test seams may project the already-verified signed request identity. */
    requestNonce?: string;
    proofExpiresAt?: Date;
}>;

export type AutomationWorkerPublisherDependencies = Readonly<{
    verifyPublisher: (params: Parameters<typeof verifyPluginInstallationPublisherHeader>[0]) =>
        Promise<AutomationWorkerVerifiedPublisher | null>;
}>;

export const DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES: AutomationWorkerPublisherDependencies = {
    verifyPublisher: verifyPluginInstallationPublisherHeader,
};

export type ExactAutomationWorkerPublisher = Readonly<{
    kind: "publisherProof";
    machineId: string;
    machineInstallationId: string;
    requestNonce: string;
    proofExpiresAt: Date;
    verifiedMachine?: VerifiedPluginInstallationPublisherMachine & Readonly<{ installationId: string }>;
}>;

async function resolveExactVerifiedPublisher(params: Readonly<{
    dependencies: AutomationWorkerPublisherDependencies;
    accountId: string | null;
    onResolvedMachineAccountId?: (accountId: string) => void;
    captureVerifiedMachine?: boolean;
    request: Readonly<{
        method?: string;
        headers?: Record<string, string | string[] | undefined>;
        body?: unknown;
    }>;
    path: string;
    machineId: string;
}>): Promise<ExactAutomationWorkerPublisher | null> {
    try {
        let resolvedVerifiedMachine: VerifiedPluginInstallationPublisherMachine | undefined;
        const publisher = await params.dependencies.verifyPublisher({
            accountId: params.accountId,
            expectedMachineId: params.machineId,
            ...(params.onResolvedMachineAccountId ? { onResolvedMachineAccountId: params.onResolvedMachineAccountId } : {}),
            ...(params.captureVerifiedMachine
                ? {
                    onResolvedVerifiedMachine: (machine) => {
                        resolvedVerifiedMachine = machine;
                    },
                }
                : {}),
            request: params.request,
            path: params.path,
            required: true,
        });
        if (publisher?.machineId !== params.machineId) return null;
        const header = publisher.requestNonce && publisher.proofExpiresAt
            ? null
            : readPluginInstallationPublisherHeader(params.request.headers);
        if (
            header
            && (
                header.proof.machineId !== publisher.machineId
                || header.proof.installationId !== publisher.installationId
            )
        ) return null;
        const requestNonce = publisher.requestNonce ?? header?.proof.nonce;
        const proofExpiresAt = publisher.proofExpiresAt
            ?? (header ? resolvePluginInstallationPublisherProofExpiresAt(header.proof) : undefined);
        if (!requestNonce || !proofExpiresAt) return null;
        return {
            kind: "publisherProof",
            machineId: publisher.machineId,
            machineInstallationId: publisher.installationId,
            requestNonce,
            proofExpiresAt,
            ...(resolvedVerifiedMachine
                ? {
                    verifiedMachine: {
                        ...resolvedVerifiedMachine,
                        installationId: publisher.installationId,
                    },
                }
                : {}),
        };
    } catch (error) {
        if (error instanceof PluginInstallationPublisherProofError) {
            return null;
        }
        throw error;
    }
}

/**
 * Binds one worker HTTP request to the exact current machine-installation
 * publisher. Missing or invalid proof never establishes worker authority.
 */
export async function resolveExactAutomationWorkerPublisher(params: Readonly<{
    dependencies: AutomationWorkerPublisherDependencies;
    accountId: string;
    captureVerifiedMachine?: boolean;
    request: Readonly<{
        method?: string;
        headers?: Record<string, string | string[] | undefined>;
        body?: unknown;
    }>;
    path: string;
    machineId: string;
}>): Promise<ExactAutomationWorkerPublisher | null> {
    return resolveExactVerifiedPublisher(params);
}

/** Locates the requester for an exact installation assignment. The start transaction checks the arm. */
export async function readTeamArmedWorkflowRunRequester(
    runId: string,
    publisher: ExactAutomationWorkerPublisher,
): Promise<string | null> {
    const assignment = await db.automationRunAssignment.findFirst({ where: {
        runId, machineId: publisher.machineId, admittedMachineInstallationId: publisher.machineInstallationId,
        run: { originKind: 'automation', managedCreationId: null },
    }, select: { run: { select: { accountId: true } } } });
    return assignment?.run.accountId ?? null;
}

async function resolvePublisherWithMachineAccount(params: Parameters<typeof resolveExactAutomationWorkerPublisher>[0]): Promise<Readonly<{
    publisher: ExactAutomationWorkerPublisher;
    machineAccountId: string;
}> | null> {
    let resolvedMachineAccountId: string | undefined;
    const publisher = await resolveExactVerifiedPublisher({
        ...params,
        accountId: null,
        onResolvedMachineAccountId: (accountId) => {
            resolvedMachineAccountId = accountId;
        },
    });
    if (!publisher) return null;
    if (resolvedMachineAccountId === undefined) {
        // Fallback only for injected test verifier mocks that ignore `onResolvedMachineAccountId`.
        const machine = await db.machine.findUnique({
            where: { id: publisher.machineId },
            select: { accountId: true },
        });
        if (!machine) return null;
        resolvedMachineAccountId = machine.accountId;
    }
    return { publisher, machineAccountId: resolvedMachineAccountId };
}

/** The requester bearer owns content; the admitted installation supplies executor identity. */
export async function resolveWorkflowAutomationWorkerPublisher(params: Parameters<typeof resolveExactAutomationWorkerPublisher>[0] & Readonly<{
    runId?: string;
    purpose?: 'admission' | 'claim' | 'custody_refusal' | 'first_start';
}>): Promise<ExactAutomationWorkerPublisher | null> {
    const verified = await resolvePublisherWithMachineAccount(params);
    if (!verified) return null;
    const { publisher, machineAccountId } = verified;
    if (params.purpose === 'admission' || params.purpose === 'claim') return publisher;
    const custodyRefusal = params.purpose === 'custody_refusal';
    if (custodyRefusal && params.accountId !== machineAccountId) return null;
    if (!params.runId) return machineAccountId === params.accountId && !custodyRefusal ? publisher : null;
    const assignment = await db.automationRunAssignment.findFirst({ where: {
        machineId: params.machineId,
        runId: params.runId,
        OR: [{ admittedMachineInstallationId: publisher.machineInstallationId },
            ...(!custodyRefusal && machineAccountId === params.accountId
                ? [{ admittedMachineInstallationId: null }] : [])],
        run: { ...(custodyRefusal ? {} : { accountId: params.accountId }),
            // The first-start transaction decides whether this assigned Run may adopt
            // Workflow custody. Reading or settling effects still requires that custody.
            ...(params.purpose === 'first_start' ? {} : { workflowCustodyState: { not: null } }) },
    }, select: { runId: true } });
    return assignment ? publisher : null;
}

/** Legacy recipes retain their incumbent worker boundary; Workflows use their admitted assignment. */
export async function resolveAutomationRunWorkerPublisher(params: Parameters<typeof resolveExactAutomationWorkerPublisher>[0] & Readonly<{
    runId: string;
}>): Promise<ExactAutomationWorkerPublisher | null> {
    const verified = await resolvePublisherWithMachineAccount(params);
    if (!verified) return null;
    const { publisher, machineAccountId } = verified;
    if (machineAccountId !== params.accountId) {
        const assignment = await db.automationRunAssignment.findFirst({
            where: {
                runId: params.runId,
                machineId: params.machineId,
                admittedMachineInstallationId: publisher.machineInstallationId,
                run: { accountId: params.accountId, workflowCustodyState: { not: null } },
            },
            select: { runId: true },
        });
        return assignment ? publisher : null;
    }
    // Same custodian account: allow legacy Runs and missing-Run 404 pass-through;
    // reject only an active Workflow Run whose assignment does not match this installation.
    const deniedWorkflowRun = await db.automationRun.findFirst({
        where: {
            id: params.runId,
            accountId: params.accountId,
            workflowCustodyState: { not: null },
            assignments: {
                none: {
                    machineId: params.machineId,
                    OR: [
                        { admittedMachineInstallationId: publisher.machineInstallationId },
                        { admittedMachineInstallationId: null },
                    ],
                },
            },
        },
        select: { id: true },
    });
    return deniedWorkflowRun ? null : publisher;
}
