import { createTerminalPairingClaim } from "@/testkit/terminalPairingHome.testkit";
import { randomUUID } from "node:crypto";
import * as privacyKit from "privacy-kit";
import nacl from "tweetnacl";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from "@happier-dev/protocol";
import {
    DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
} from "@happier-dev/protocol/artifacts/deploymentArtifactKindsV1";

import { createArtifact } from "@/app/artifacts/artifactWriteService";
import { createProjectSourceInTx } from "@/app/projects/sources/projectSourceService";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

import {
    listDeploymentDataPageInTx,
    listDeploymentDomainPageInTx,
} from "./deploymentAccountPageReadService";
import {
    admitDeploymentAppEnrollmentInTx,
    linkDeploymentAppEnrollmentInTx,
} from "./deploymentAppEnrollment";
import {
    listDeploymentEnvironmentsInTx,
    listDeploymentReceiptsInTx,
    readDeploymentReceiptInTx,
} from "./deploymentReadService";

type ObservedPrismaQuery = Readonly<{
    model?: string;
    action: string;
}>;

const RUNNING_HOSTED_OPERATION_SENTINEL = "large-hosted-op-running";

const EXCLUDED_DEPLOYMENT_COLUMNS = [
    "acceptedHostedOperation",
    "teardownProof",
] as const;

const EXCLUDED_ENVIRONMENT_COLUMNS = [
    "pendingDeployContent",
    "referencedSavedSecretRevisions",
    "telemetryTokenHash",
    "telemetryPendingTokenHash",
    "telemetryPendingTargetLinkId",
    "telemetryPendingTargetLinkRevision",
    "telemetryMetricsEnabled",
    "telemetryAppLlmCostEnabled",
    "telemetryExceptionsEnabled",
    "analyticsPublicKeyHash",
] as const;

const EXCLUDED_MACHINE_COLUMNS = [
    "metadata",
    "metadataBytes",
    "daemonState",
    "daemonStateBytes",
    "dataEncryptionKey",
] as const;

const EXCLUDED_TERMINAL_AUTH_COLUMNS = [
    "authenticationEvidence",
    "installationBindingCandidate",
    "installationBinding",
] as const;

function isDeploymentSelectSql(sql: string): boolean {
    return /\bSELECT\b[\s\S]*?\bFROM\s+(?:["`]?main["`]?\.)?["`]?Deployment["`]?(?![A-Za-z0-9_])/i.test(sql);
}

function isDeploymentEnvironmentSelectSql(sql: string): boolean {
    return /\bSELECT\b[\s\S]*?\bFROM\s+(?:["`]?main["`]?\.)?["`]?DeploymentEnvironment["`]?(?![A-Za-z0-9_])/i.test(sql);
}

function isMachineSql(sql: string): boolean {
    return /\b(?:SELECT|UPDATE)\b[\s\S]*?(?:FROM|UPDATE)\s+(?:["`]?main["`]?\.)?["`]?Machine["`]?(?![A-Za-z0-9_])/i.test(sql);
}

function isTerminalAuthRequestSql(sql: string): boolean {
    return /\b(?:SELECT|UPDATE)\b[\s\S]*?(?:FROM|UPDATE)\s+(?:["`]?main["`]?\.)?["`]?TerminalAuthRequest["`]?(?![A-Za-z0-9_])/i.test(sql);
}

function findExcludedColumnsInSql(statements: readonly string[], excludedColumns: readonly string[]): string[] {
    const violations: string[] = [];
    for (const sql of statements) {
        for (const column of excludedColumns) {
            if (new RegExp(`\\b${column}\\b`, "i").test(sql)) {
                violations.push(`${column} in: ${sql}`);
            }
        }
    }
    return violations;
}

describe("W8-3 — Lean column projections on Deployment reads, account pages, and app enrollment (SQLite integration)", () => {
    const serverId = `srv_${"e".repeat(32)}`;
    let harness: LightSqliteHarness | undefined;
    let captureSql = false;
    let observedSql: string[] = [];

    async function observeOperation<T>(run: () => Promise<T>) {
        observedSql = [];
        const queries: ObservedPrismaQuery[] = [];
        const stop = observeSqliteRequests({
            before: ({ model, action }) => {
                queries.push({ model, action });
            },
        });
        captureSql = true;
        try {
            const result = await run();
            return { result, queries, sqlStatements: [...observedSql] };
        } finally {
            captureSql = false;
            stop();
        }
    }

    async function createStoredContent(ownerId: string, storedKind: string, title: string) {
        const shortKind = storedKind.replace(/^v1:other:/, "");
        const created = await createArtifact({
            actorUserId: ownerId,
            artifactId: randomUUID(),
            kind: storedKind,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: shortKind, title })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: "{}" })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!created.ok) throw new Error(created.error);
        return {
            contentArtifactId: created.artifact.id,
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
        };
    }

    async function seedDeploymentFixture() {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain" },
            select: { id: true },
        });
        const source = await inTx((tx) => createProjectSourceInTx(tx, owner.id, {
            serverId,
            requestKey: randomUUID(),
            name: "W8-3 Lean Projection Source",
            audience: [],
        }));
        if (!source.ok) throw new Error(source.error);

        const controllerInstallationId = randomUUID();
        const controllerMachine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                metadata: JSON.stringify({ host: "controller-sentinel", blob: "x".repeat(512) }),
                metadataBytes: Buffer.from("controller-metadata-bytes"),
                daemonState: JSON.stringify({ status: "online", blob: "y".repeat(512) }),
                daemonStateBytes: Buffer.from("controller-daemon-bytes"),
                dataEncryptionKey: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]),
                installationId: controllerInstallationId,
            },
            select: { id: true, installationId: true },
        });

        const envContent = await createStoredContent(owner.id, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, "Env Header");
        const environment = await db.deploymentEnvironment.create({
            data: {
                id: randomUUID(),
                projectSourceId: source.source.id,
                createdByAccountId: owner.id,
                revision: 1,
                protection: "nonProduction",
                purpose: "standard",
                deployerMode: "managers",
                dataEditorMode: "off",
                dataAgentAccess: "read",
                controllerMachineId: controllerMachine.id,
                telemetryMachineId: null,
                telemetryTokenHash: "tok-hash-excluded",
                telemetryPendingTokenHash: "pending-tok-hash-excluded",
                telemetryPendingTargetLinkId: "pending-link-excluded",
                telemetryPendingTargetLinkRevision: 2,
                telemetryMetricsEnabled: true,
                telemetryAppLlmCostEnabled: true,
                telemetryExceptionsEnabled: true,
                telemetryEventsEnabled: true,
                analyticsPublicKeyHash: "analytics-pk-hash-excluded",
                pendingDeployContent: { sentinel: "large-pending-deploy-payload" },
                referencedSavedSecretRevisions: [{ resourceId: "sec-1", revision: 1 }],
                ...envContent,
            },
            select: { id: true },
        });

        const linkContent = await createStoredContent(owner.id, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, "Runtime Link");
        const runtimeLink = await db.deploymentTargetLink.create({
            data: {
                id: randomUUID(),
                environmentId: environment.id,
                createdByAccountId: owner.id,
                revision: 1,
                role: "runtime",
                sourceKind: "host",
                hostTargetId: "own-server",
                targetKind: "ownServer",
                state: "deployed",
                machines: { create: { machineId: controllerMachine.id, installationId: controllerInstallationId, position: 0, state: "active" } },
                ...linkContent,
            },
            select: { id: true },
        });

        const domainContent = await createStoredContent(owner.id, DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, "Live Domain");
        const domain = await db.deploymentDomain.create({
            data: {
                id: randomUUID(),
                environmentId: environment.id,
                targetLinkId: runtimeLink.id,
                createdByAccountId: owner.id,
                revision: 1,
                state: "active",
                ...domainContent,
            },
            select: { id: true, contentArtifactId: true },
        });

        const receipt1Content = await createStoredContent(owner.id, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, "Serving Receipt");
        const servingDeployment = await db.deployment.create({
            data: {
                id: randomUUID(),
                environmentId: environment.id,
                targetLinkId: runtimeLink.id,
                revision: 1,
                operation: "deploy",
                state: "succeeded",
                requestKey: `deploy-serving-${randomUUID()}`,
                requestedByAccountId: owner.id,
                actionOperationId: `op-serving-${randomUUID()}`,
                acceptedControllerMachineId: controllerMachine.id,
                acceptedControllerInstallationId: controllerInstallationId,
                acceptedHostedOperation: { sentinel: "large-hosted-op-serving" },
                teardownProof: { sentinel: "large-teardown-proof-serving" },
                requestedAt: new Date(1_700_000_001_000),
                settledAt: new Date(1_700_000_002_000),
                ...receipt1Content,
            },
            select: { id: true, actionOperationId: true },
        });

        const teardownRequestKey = `teardown-req-${randomUUID()}`;
        const receipt2Content = await createStoredContent(owner.id, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, "Teardown Receipt");
        const teardownDeployment = await db.deployment.create({
            data: {
                id: randomUUID(),
                environmentId: environment.id,
                targetLinkId: runtimeLink.id,
                revision: 1,
                operation: "teardown",
                state: "failed",
                requestKey: teardownRequestKey,
                requestedByAccountId: owner.id,
                actionOperationId: `op-teardown-${randomUUID()}`,
                acceptedControllerMachineId: controllerMachine.id,
                acceptedControllerInstallationId: controllerInstallationId,
                acceptedHostedOperation: { sentinel: "large-hosted-op-teardown" },
                teardownProof: { sentinel: "large-teardown-proof-teardown" },
                requestedAt: new Date(1_700_000_003_000),
                settledAt: new Date(1_700_000_004_000),
                ...receipt2Content,
            },
            select: { id: true, requestKey: true },
        });

        const receipt3Content = await createStoredContent(owner.id, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, "Running Receipt");
        const runningDeployment = await db.deployment.create({
            data: {
                id: randomUUID(),
                environmentId: environment.id,
                targetLinkId: runtimeLink.id,
                revision: 1,
                operation: "deploy",
                state: "running",
                requestKey: `deploy-running-${randomUUID()}`,
                requestedByAccountId: owner.id,
                actionOperationId: `op-running-${randomUUID()}`,
                acceptedControllerMachineId: controllerMachine.id,
                acceptedControllerInstallationId: controllerInstallationId,
                acceptedHostedOperation: { sentinel: RUNNING_HOSTED_OPERATION_SENTINEL },
                teardownProof: { sentinel: "large-teardown-proof-running" },
                requestedAt: new Date(1_700_000_005_000),
                startedAt: new Date(1_700_000_006_000),
                ...receipt3Content,
            },
            select: { id: true, actionOperationId: true },
        });

        await db.deploymentTargetLink.update({
            where: { id: runtimeLink.id },
            data: { activeDeploymentId: servingDeployment.id },
        });
        await db.deploymentEnvironment.update({
            where: { id: environment.id },
            data: { runtimeTargetLinkId: runtimeLink.id },
        });

        return {
            owner,
            source: source.source,
            controllerMachine,
            controllerInstallationId,
            environment,
            runtimeLink,
            domain,
            servingDeployment,
            teardownDeployment,
            teardownRequestKey,
            runningDeployment,
        };
    }

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-deployment-lean-select-",
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId },
            onSqliteStatementAttempt: (sql) => {
                if (captureSql) observedSql.push(sql);
            },
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    it("keeps receipt reads and lists lean while keeping stored hosted operations out of the response", async () => {
        const f = await seedDeploymentFixture();

        // 1. readDeploymentReceiptInTx
        const receiptRead = await observeOperation(() => inTx((tx) =>
            readDeploymentReceiptInTx(tx, f.owner.id, {
                serverId,
                deploymentId: f.runningDeployment.id,
            }),
        ));
        expect(receiptRead.result).toMatchObject({
            ok: true,
            cancellable: true,
            deployment: {
                id: f.runningDeployment.id,
                environmentId: f.environment.id,
                targetLinkId: f.runtimeLink.id,
                operation: "deploy",
                state: "running",
                acceptedExecution: {
                    v: 1,
                    controller: {
                        machineId: f.controllerMachine.id,
                        installationId: f.controllerInstallationId,
                    },
                },
            },
        });
        expect(JSON.stringify(receiptRead.result)).not.toContain(RUNNING_HOSTED_OPERATION_SENTINEL);
        const receiptReadDeploymentSql = receiptRead.sqlStatements.filter(isDeploymentSelectSql);
        expect(receiptReadDeploymentSql.length).toBeGreaterThanOrEqual(1);
        // The single receipt reads the hosted operation to compute cancellable.
        const excludedReceiptReadColumns = EXCLUDED_DEPLOYMENT_COLUMNS.filter((column) => column !== "acceptedHostedOperation");
        expect(findExcludedColumnsInSql(receiptReadDeploymentSql, excludedReceiptReadColumns)).toEqual([]);

        // 2. listDeploymentReceiptsInTx (full list)
        const receiptList = await observeOperation(() => inTx((tx) =>
            listDeploymentReceiptsInTx(tx, f.owner.id, {
                serverId,
                environmentId: f.environment.id,
            }),
        ));
        expect(receiptList.result).toMatchObject({
            ok: true,
            nextCursor: null,
        });
        if (!receiptList.result.ok) throw new Error(receiptList.result.error);
        expect(receiptList.result.items.map((item) => item.id)).toEqual([
            f.runningDeployment.id,
            f.teardownDeployment.id,
            f.servingDeployment.id,
        ]);
        const receiptListDeploymentSql = receiptList.sqlStatements.filter(isDeploymentSelectSql);
        expect(receiptListDeploymentSql.length).toBeGreaterThanOrEqual(1);
        expect(findExcludedColumnsInSql(receiptListDeploymentSql, EXCLUDED_DEPLOYMENT_COLUMNS)).toEqual([]);

        // 3. listDeploymentReceiptsInTx (inProgressOnly)
        const busyList = await observeOperation(() => inTx((tx) =>
            listDeploymentReceiptsInTx(tx, f.owner.id, {
                serverId,
                environmentId: f.environment.id,
                inProgressOnly: true,
            }),
        ));
        expect(busyList.result).toMatchObject({
            ok: true,
            items: [{ id: f.runningDeployment.id, state: "running" }],
            nextCursor: null,
        });
        const busyDeploymentSql = busyList.sqlStatements.filter(isDeploymentSelectSql);
        expect(busyDeploymentSql.length).toBeGreaterThanOrEqual(1);
        expect(findExcludedColumnsInSql(busyDeploymentSql, EXCLUDED_DEPLOYMENT_COLUMNS)).toEqual([]);

        // 4. listDeploymentReceiptsInTx (teardownRequestKey)
        const teardownList = await observeOperation(() => inTx((tx) =>
            listDeploymentReceiptsInTx(tx, f.owner.id, {
                serverId,
                environmentId: f.environment.id,
                teardownRequestKey: f.teardownRequestKey,
            }),
        ));
        expect(teardownList.result).toMatchObject({
            ok: true,
            items: [{ id: f.teardownDeployment.id, operation: "teardown", state: "failed" }],
            nextCursor: null,
        });
        const teardownDeploymentSql = teardownList.sqlStatements.filter(isDeploymentSelectSql);
        expect(teardownDeploymentSql.length).toBeGreaterThanOrEqual(1);
        expect(findExcludedColumnsInSql(teardownDeploymentSql, EXCLUDED_DEPLOYMENT_COLUMNS)).toEqual([]);

        // 5. listDeploymentEnvironmentsInTx (environment headers + nested latest deployment + activeDeployment)
        const envList = await observeOperation(() => inTx((tx) =>
            listDeploymentEnvironmentsInTx(tx, f.owner.id, {
                serverId,
                projectSourceId: f.source.id,
            }),
        ));
        expect(envList.result).toMatchObject({
            ok: true,
            items: [{
                id: f.environment.id,
                projectSourceId: f.source.id,
                controllerMachineId: f.controllerMachine.id,
                runtimeTargetLinkId: f.runtimeLink.id,
                telemetryPlacement: "hosted",
            }],
            currentDeployments: [{ id: f.runningDeployment.id, state: "running" }],
            servingDeployments: [{ id: f.servingDeployment.id, state: "succeeded" }],
            liveAddressDomains: [{ id: f.domain.id, state: "active" }],
            runtimeTargetLinks: [{ id: f.runtimeLink.id, activeDeploymentId: f.servingDeployment.id }],
        });
        const envListEnvironmentSql = envList.sqlStatements.filter(isDeploymentEnvironmentSelectSql);
        const envListDeploymentSql = envList.sqlStatements.filter(isDeploymentSelectSql);
        expect(envListEnvironmentSql.length).toBeGreaterThanOrEqual(1);
        expect(envListDeploymentSql.length).toBeGreaterThanOrEqual(1);
        expect(findExcludedColumnsInSql(envListEnvironmentSql, EXCLUDED_ENVIRONMENT_COLUMNS)).toEqual([]);
        expect(findExcludedColumnsInSql(envListDeploymentSql, EXCLUDED_DEPLOYMENT_COLUMNS)).toEqual([]);
    });

    it("omits DeploymentEnvironment JSON and unused telemetry columns on Account Domains and Data pages", async () => {
        const f = await seedDeploymentFixture();

        // 1. Account Domains page
        const domainPage = await observeOperation(() => inTx((tx) =>
            listDeploymentDomainPageInTx(tx, f.owner.id, {
                serverId,
                projectSourceId: f.source.id,
            }),
        ));
        expect(domainPage.result).toMatchObject({
            ok: true,
            coverage: "complete",
            projectSources: [{ id: f.source.id, name: f.source.name }],
            items: [{
                domain: { id: f.domain.id, state: "active" },
                environment: {
                    id: f.environment.id,
                    projectSourceId: f.source.id,
                    telemetryPlacement: "hosted",
                },
            }],
        });
        const domainPageEnvSql = domainPage.sqlStatements.filter(isDeploymentEnvironmentSelectSql);
        expect(domainPageEnvSql.length).toBeGreaterThanOrEqual(1);
        expect(findExcludedColumnsInSql(domainPageEnvSql, EXCLUDED_ENVIRONMENT_COLUMNS)).toEqual([]);

        // 2. Account Data page
        const dataPage = await observeOperation(() => inTx((tx) =>
            listDeploymentDataPageInTx(tx, f.owner.id, {
                serverId,
                projectSourceId: f.source.id,
            }),
        ));
        expect(dataPage.result).toMatchObject({
            ok: true,
            coverage: "complete",
            projectSources: [{ id: f.source.id, name: f.source.name }],
            items: [{
                environment: {
                    id: f.environment.id,
                    projectSourceId: f.source.id,
                    runtimeTargetLinkId: f.runtimeLink.id,
                    telemetryPlacement: "hosted",
                },
            }],
            runtimeTargetLinks: [{ id: f.runtimeLink.id }],
        });
        const dataPageEnvSql = dataPage.sqlStatements.filter(isDeploymentEnvironmentSelectSql);
        expect(dataPageEnvSql.length).toBeGreaterThanOrEqual(1);
        expect(findExcludedColumnsInSql(dataPageEnvSql, EXCLUDED_ENVIRONMENT_COLUMNS)).toEqual([]);
    });

    it("omits wide Machine, Deployment, and TerminalAuthRequest columns during app enrollment admission and linking", async () => {
        const f = await seedDeploymentFixture();
        const existingChildInstallationId = randomUUID();
        const existingChildMachine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: f.owner.id,
                installationId: existingChildInstallationId,
                deploymentAppDeploymentId: f.servingDeployment.id,
                metadata: JSON.stringify({ host: "existing-child", blob: "m".repeat(512) }),
                metadataBytes: Buffer.from("existing-child-meta-bytes"),
                daemonState: JSON.stringify({ status: "online", blob: "d".repeat(512) }),
                daemonStateBytes: Buffer.from("existing-child-daemon-bytes"),
                dataEncryptionKey: Buffer.from([9, 8, 7, 6, 5, 4, 3, 2]),
            },
            select: { id: true },
        });

        const freshChildInstallationId = randomUUID();
        const freshChildMachine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: f.owner.id,
                installationId: freshChildInstallationId,
                deploymentAppDeploymentId: null,
                signInId: null,
                metadata: JSON.stringify({ host: "fresh-child", blob: "n".repeat(512) }),
                metadataBytes: Buffer.from("fresh-child-meta-bytes"),
                daemonState: JSON.stringify({ status: "online", blob: "e".repeat(512) }),
                daemonStateBytes: Buffer.from("fresh-child-daemon-bytes"),
                dataEncryptionKey: Buffer.from([2, 3, 4, 5, 6, 7, 8, 9]),
            },
            select: { id: true },
        });

        const pairKeyPair = nacl.box.keyPair();
        const pairingPublicKey = privacyKit.encodeBase64(pairKeyPair.publicKey);
        const authRequest = await db.terminalAuthRequest.create({
            data: {
                publicKey: privacyKit.encodeHex(new Uint8Array(pairKeyPair.publicKey)),
                claimSecretHash: createTerminalPairingClaim().claimSecretHash,
                responseAccountId: f.owner.id,
                response: "sentinel-response-payload",
                authenticationEvidence: { sentinel: "large-auth-evidence" },
                installationBindingCandidate: { sentinel: "large-binding-candidate" },
                installationBinding: { sentinel: "large-binding" },
            },
            select: { id: true },
        });

        const enrollment = {
            source: "deploymentApp" as const,
            homeId: serverId,
            environmentId: f.environment.id,
            deploymentId: f.runningDeployment.id,
            actionOperationId: f.runningDeployment.actionOperationId,
            controller: {
                machineId: f.controllerMachine.id,
                installationId: f.controllerInstallationId,
            },
        };
        const publisher = {
            machineId: f.controllerMachine.id,
            installationId: f.controllerInstallationId,
        };

        // 1. admitDeploymentAppEnrollmentInTx with existingMachineId
        const admitExisting = await observeOperation(() => inTx((tx) =>
            admitDeploymentAppEnrollmentInTx(tx, enrollment, publisher, {
                existingMachineId: existingChildMachine.id,
            }),
        ));
        expect(admitExisting.result).toEqual({
            ok: true,
            enrollment,
            enrollmentAccountId: f.owner.id,
            machineId: existingChildMachine.id,
        });
        expect(await db.machine.findUnique({
            where: { id: existingChildMachine.id },
            select: { deploymentAppDeploymentId: true },
        })).toEqual({ deploymentAppDeploymentId: f.runningDeployment.id });
        const admitExistingDeploymentSql = admitExisting.sqlStatements.filter(isDeploymentSelectSql);
        const admitExistingMachineSql = admitExisting.sqlStatements.filter(isMachineSql);
        expect(admitExistingDeploymentSql.length).toBeGreaterThanOrEqual(1);
        expect(admitExistingMachineSql.length).toBeGreaterThanOrEqual(1);
        expect(findExcludedColumnsInSql(admitExistingDeploymentSql, EXCLUDED_DEPLOYMENT_COLUMNS)).toEqual([]);
        expect(findExcludedColumnsInSql(admitExistingMachineSql, EXCLUDED_MACHINE_COLUMNS)).toEqual([]);

        // 2. admitDeploymentAppEnrollmentInTx with pairingPublicKey
        const admitPairing = await observeOperation(() => inTx((tx) =>
            admitDeploymentAppEnrollmentInTx(tx, enrollment, publisher, {
                pairingPublicKey,
            }),
        ));
        expect(admitPairing.result).toEqual({
            ok: true,
            enrollment,
            enrollmentAccountId: f.owner.id,
        });
        expect(await db.terminalAuthRequest.findUnique({
            where: { id: authRequest.id },
            select: { deploymentAppEnrollment: true },
        })).toEqual({ deploymentAppEnrollment: enrollment });
        const admitPairingDeploymentSql = admitPairing.sqlStatements.filter(isDeploymentSelectSql);
        const admitPairingAuthSql = admitPairing.sqlStatements.filter(isTerminalAuthRequestSql);
        expect(admitPairingDeploymentSql.length).toBeGreaterThanOrEqual(1);
        expect(admitPairingAuthSql.length).toBeGreaterThanOrEqual(1);
        expect(findExcludedColumnsInSql(admitPairingDeploymentSql, EXCLUDED_DEPLOYMENT_COLUMNS)).toEqual([]);
        expect(findExcludedColumnsInSql(admitPairingAuthSql, EXCLUDED_TERMINAL_AUTH_COLUMNS)).toEqual([]);

        // 3. linkDeploymentAppEnrollmentInTx (fresh link + idempotent replay)
        const linkFresh = await observeOperation(() => inTx((tx) =>
            linkDeploymentAppEnrollmentInTx(tx, enrollment, f.owner.id, freshChildMachine.id, authRequest.id),
        ));
        expect(await db.machine.findUnique({
            where: { id: freshChildMachine.id },
            select: { deploymentAppDeploymentId: true, signInId: true },
        })).toEqual({
            deploymentAppDeploymentId: f.runningDeployment.id,
            signInId: authRequest.id,
        });
        const linkFreshMachineSql = linkFresh.sqlStatements.filter(isMachineSql);
        expect(linkFreshMachineSql.length).toBeGreaterThanOrEqual(1);
        expect(findExcludedColumnsInSql(linkFreshMachineSql, EXCLUDED_MACHINE_COLUMNS)).toEqual([]);

        const linkReplay = await observeOperation(() => inTx((tx) =>
            linkDeploymentAppEnrollmentInTx(tx, enrollment, f.owner.id, freshChildMachine.id, authRequest.id),
        ));
        const linkReplayMachineSql = linkReplay.sqlStatements.filter(isMachineSql);
        expect(linkReplayMachineSql.length).toBeGreaterThanOrEqual(1);
        expect(findExcludedColumnsInSql(linkReplayMachineSql, EXCLUDED_MACHINE_COLUMNS)).toEqual([]);
    });
});
