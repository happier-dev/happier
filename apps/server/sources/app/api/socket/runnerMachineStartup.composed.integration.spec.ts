import { join } from "node:path";

import { FeaturesResponseSchema } from "@happier-dev/protocol/features/payload/featuresResponseSchema";
import type { MachineInstallationProofV1 } from "@happier-dev/protocol";
import Fastify, { type FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { registerAccountEncryptionRoutes } from "@/app/api/routes/account/registerAccountEncryptionRoutes";
import { featuresRoutes } from "@/app/api/routes/features/featuresRoutes";
import { startSocket } from "@/app/api/socket";
import type { Fastify as AppFastify } from "@/app/api/types";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { createMaterializedEphemeralRunnerFixture } from "@/app/ephemeralRunner/materializedRunner.testkit";
import { getOrCreateServerIdentityId, initializeServerIdentityCache } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { createEnvPatcher } from "@/testkit/env";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

type RunnerMachineClient = Readonly<{ connect: () => Promise<void>; close: () => Promise<void> }>;

// The Runner's side is the real CLI source; a dynamic import keeps server typechecking in this package.
async function importCliModule<T>(specifier: string): Promise<T> {
    return import(specifier) as Promise<T>;
}

describe("a Session Runner starting up", () => {
    let harness: LightSqliteHarness | undefined;
    let home: FastifyInstance | undefined;
    const env = createEnvPatcher(["HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "HAPPIER_HOME_DIR"]);

    beforeAll(async () => {
        env.set("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-runner-startup-", initAuth: true, initEncrypt: true });
        // The Runner binds its private home before it loads configuration, so this comes before any CLI import.
        env.set("HAPPIER_HOME_DIR", join(harness.baseDir, "runner-home"));
    }, 120_000);

    afterAll(async () => {
        await home?.close().catch(() => undefined);
        process.exitCode = 0;
        await harness?.close();
        env.restore();
    }, 120_000);

    it("connects its Machine to the Home and tells it what that Machine can do", async () => {
        const serverIdentityId = await getOrCreateServerIdentityId();
        await initializeServerIdentityCache();
        const { createRestrictedMachineRpcClient } = await importCliModule<{
            createRestrictedMachineRpcClient: (input: Readonly<{ registerHandlers: (rpc: unknown) => void; installationProof: MachineInstallationProofV1 }> & Record<string, unknown>) => RunnerMachineClient;
        }>("../../../../../cli/src/ephemeralRunner/createRestrictedMachineRpcClient");
        const runner = await createMaterializedEphemeralRunnerFixture({ sessionActive: true });

        home = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        home.setValidatorCompiler(validatorCompiler);
        home.setSerializerCompiler(serializerCompiler);
        const app = home as unknown as AppFastify;
        enableAuthentication(app);
        featuresRoutes(app);
        registerAccountEncryptionRoutes(app);
        startSocket(app);
        const endpoint = await home.listen({ host: "127.0.0.1", port: 0 });

        const runnerMachine = createRestrictedMachineRpcClient({
            principal: {
                kind: "ephemeral_session_runner", authority: "session_runtime", accountId: runner.accountId,
                activationId: runner.activationId, sessionId: runner.sessionId, machineId: runner.machineId,
                installationId: runner.installationId, installationPublicKey: runner.installationPublicKey, creatorTokenEpoch: 0,
            },
            homeServerIdentityId: serverIdentityId,
            runtimeOrigin: endpoint,
            runtimeToken: runner.token,
            serverFeaturesSnapshot: { status: "ready", provenance: "authenticated", features: FeaturesResponseSchema.parse({ features: {} }) },
            transportEnvironment: {},
            installationProof: runner.installationProof,
            transport: { encryptionMode: "plain" },
            registerHandlers: () => undefined,
        });
        try {
            await expect(runnerMachine.connect()).resolves.toBeUndefined();
            await expect(db.machine.findUniqueOrThrow({
                where: { id: runner.machineId },
                select: { operationProtocolCapabilities: true },
            })).resolves.toMatchObject({ operationProtocolCapabilities: { finiteTransferRpc: { protocolVersions: [1] } } });
        } finally {
            await runnerMachine.close();
        }
    }, 120_000);
});
