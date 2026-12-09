import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { getServerRoleFromEnv } from "./startServer";
import { resolve } from "node:path";

import { createStartServerHarness } from "@/testkit/startServerHarness";
import {
  createStartServerDbMocks,
  installStartServerCommonWiringMocks,
  installStartServerDbModuleMock,
} from "@/testkit/startServerMocks";

const moduleEvalCounts = vi.hoisted(() => ({
  api: 0,
  growthWorker: 0,
  homeMonitorWorker: 0,
  deploymentWorker: 0,
  hostedPresetWorker: 0,
  billingReconciliationWorker: 0,
  retentionWorker: 0,
  homeDiscordGateway: 0,
}));

installStartServerCommonWiringMocks();

function installRoleEvalMocks(): void {
  vi.doMock("@/app/api/api", () => {
    moduleEvalCounts.api += 1;
    return {
      startApi: vi.fn(async () => ({
        getDecorator: () => 3005,
        server: { address: () => ({ address: "127.0.0.1", family: "IPv4", port: 3005 }) },
      })),
    };
  });
  vi.doMock("@/app/workers/growthWorker", () => {
    moduleEvalCounts.growthWorker += 1;
    return { startGrowthWorker: vi.fn(() => ({ stop: vi.fn(async () => {}) })) };
  });
  vi.doMock("@/app/workers/homeMonitorWorker", () => {
    moduleEvalCounts.homeMonitorWorker += 1;
    return { startHomeMonitorWorker: vi.fn(() => ({ stop: vi.fn(async () => {}) })) };
  });
  vi.doMock("@/app/workers/deploymentWorker", () => {
    moduleEvalCounts.deploymentWorker += 1;
    return { startDeploymentWorker: vi.fn(() => ({ stop: vi.fn(async () => {}) })) };
  });
  vi.doMock("@/app/workers/hostedPresetWorker", () => {
    moduleEvalCounts.hostedPresetWorker += 1;
    return {
      createHostedPresetSandboxProvisioner: vi.fn(() => vi.fn()),
      startHostedPresetWorker: vi.fn(() => ({ stop: vi.fn(async () => {}) })),
    };
  });
  vi.doMock("@/app/billing/billingReconciliationWorker", () => {
    moduleEvalCounts.billingReconciliationWorker += 1;
    return { startBillingReconciliationWorker: vi.fn(() => null) };
  });
  vi.doMock("@/app/retention/runtime/startRetentionWorker", () => {
    moduleEvalCounts.retentionWorker += 1;
    return { startRetentionWorker: vi.fn(() => null) };
  });
  vi.doMock("@/app/plugins/webhooks/homeDiscordGateway", () => {
    moduleEvalCounts.homeDiscordGateway += 1;
    return { startHomeDiscordGateway: vi.fn(() => null) };
  });
}

const dbMocks = createStartServerDbMocks({ getDbProviderFromEnv: () => "pglite" });
installStartServerDbModuleMock(dbMocks);
vi.mock("@/storage/redis/redis", () => {
  const subscriber = {
    status: "connecting",
    on: () => {},
    disconnect: () => {},
    subscribe: async () => 1,
    unsubscribe: async () => 1,
  };
  return {
    getRedisClient: () => ({
      ping: async () => "PONG",
      publish: async () => 1,
      duplicate: () => subscriber,
    }),
  };
});

function resetEvalCounts(): void {
  for (const key of Object.keys(moduleEvalCounts) as Array<keyof typeof moduleEvalCounts>) {
    moduleEvalCounts[key] = 0;
  }
}

describe("W55-A H1 Server role-gated dynamic imports in startServer.ts", () => {
  const harness = createStartServerHarness({
    HAPPIER_SOCKET_ADAPTER: "redis-streams",
    REDIS_URL: "redis://localhost:6379",
  });

  afterEach(harness.restore);

  it("contains zero static value imports for startApi or role-gated background workers", () => {
    expect(getServerRoleFromEnv({})).toBe("all");
    const source = readFileSync(resolve(import.meta.dirname, "startServer.ts"), "utf8");
    expect(source).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["']@\/app\/api\/api["']/m);
    expect(source).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["']@\/app\/workers\/growthWorker["']/m);
    expect(source).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["']@\/app\/workers\/homeMonitorWorker["']/m);
    expect(source).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["']@\/app\/workers\/deploymentWorker["']/m);
    expect(source).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["']@\/app\/workers\/hostedPresetWorker["']/m);
    expect(source).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["']@\/app\/billing\/billingReconciliationWorker["']/m);
    expect(source).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["']@\/app\/retention\/runtime\/startRetentionWorker["']/m);
    expect(source).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["']@\/app\/plugins\/webhooks\/homeDiscordGateway["']/m);
  });

  it("SERVER_ROLE=worker with HAPPIER_WORKER_ROLES=growth loads only growthWorker and never loads startApi or unselected workers", async () => {
    dbMocks.reset();
    resetEvalCounts();
    harness.prepareImport({ SERVER_ROLE: "worker", HAPPIER_WORKER_ROLES: "growth" });
    installRoleEvalMocks();
    const { startServer } = await import("@/startServer");
    const { initiateShutdown } = await import("@/utils/process/shutdown");
    const { log } = await import("@/utils/logging/log");

    // Importing startServer alone evaluates 0 role modules
    expect(moduleEvalCounts.api).toBe(0);
    expect(moduleEvalCounts.growthWorker).toBe(0);

    const running = startServer("light");
    try {
      await Promise.race([running, vi.waitFor(() => expect(log).toHaveBeenCalledWith("Ready"), { timeout: 15_000 })]);
      expect(moduleEvalCounts.api).toBe(0);
      expect(moduleEvalCounts.growthWorker).toBe(1);
      expect(moduleEvalCounts.homeMonitorWorker).toBe(0);
      expect(moduleEvalCounts.deploymentWorker).toBe(0);
      expect(moduleEvalCounts.hostedPresetWorker).toBe(0);
      expect(moduleEvalCounts.billingReconciliationWorker).toBe(0);
      expect(moduleEvalCounts.retentionWorker).toBe(0);
      expect(moduleEvalCounts.homeDiscordGateway).toBe(0);
    } finally {
      await initiateShutdown("test");
      await running;
    }
  }, 60_000);

  it("SERVER_ROLE=api loads startApi and never loads any background worker module", async () => {
    dbMocks.reset();
    resetEvalCounts();
    harness.prepareImport({ SERVER_ROLE: "api" });
    installRoleEvalMocks();
    const { startServer } = await import("@/startServer");
    const { initiateShutdown } = await import("@/utils/process/shutdown");
    const { log } = await import("@/utils/logging/log");

    expect(moduleEvalCounts.api).toBe(0);

    const running = startServer("light");
    try {
      await Promise.race([running, vi.waitFor(() => expect(log).toHaveBeenCalledWith("Ready"), { timeout: 15_000 })]);
      expect(moduleEvalCounts.api).toBe(1);
      expect(moduleEvalCounts.growthWorker).toBe(0);
      expect(moduleEvalCounts.homeMonitorWorker).toBe(0);
      expect(moduleEvalCounts.deploymentWorker).toBe(0);
      expect(moduleEvalCounts.hostedPresetWorker).toBe(0);
      expect(moduleEvalCounts.billingReconciliationWorker).toBe(0);
      expect(moduleEvalCounts.retentionWorker).toBe(0);
      expect(moduleEvalCounts.homeDiscordGateway).toBe(0);
    } finally {
      await initiateShutdown("test");
      await running;
    }
  }, 60_000);
});
