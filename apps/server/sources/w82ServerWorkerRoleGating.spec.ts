import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { createStartServerHarness } from "@/testkit/startServerHarness";
import {
  createStartServerDbMocks,
  installStartServerDbModuleMock,
} from "@/testkit/startServerMocks";

const authInitMock = vi.hoisted(() => vi.fn(async () => {}));
const preparePresenceTimeoutsMock = vi.hoisted(() => vi.fn(() => ({
  start: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
})));
const readHomeConfigEnvMock = vi.hoisted(() => vi.fn(async () => ({ ...process.env })));
const evalCounts = vi.hoisted(() => ({
  api: 0,
  auth: 0,
  presenceTimeout: 0,
  serverFeatureGate: 0,
  homeSettings: 0,
  serverRoleWork: 0,
  voiceBridgeInternalApi: 0,
  hostedVoiceLeaseSweeper: 0,
  automationScheduleWorker: 0,
  automationReplyHandoffWorker: 0,
  workerSocket: 0,
  growthWorker: 0,
}));

function installMocks(): void {
  vi.doMock("@/app/api/api", () => {
    evalCounts.api += 1;
    return {
      startApi: vi.fn(async () => ({
        getDecorator: () => 3005,
        server: { address: () => ({ address: "127.0.0.1", family: "IPv4", port: 3005 }) },
      })),
    };
  });
  vi.doMock("@/app/auth/auth", () => {
    evalCounts.auth += 1;
    return { auth: { init: authInitMock, verifyToken: vi.fn() } };
  });
  vi.doMock("@/app/presence/timeout", () => {
    evalCounts.presenceTimeout += 1;
    return {
      preparePresenceTimeouts: preparePresenceTimeoutsMock,
    };
  });
  vi.doMock("@/app/features/catalog/serverFeatureGate", () => {
    evalCounts.serverFeatureGate += 1;
    return { isServerFeatureEnabledForRequest: vi.fn(() => false) };
  });
  vi.doMock("@/app/home/settings/homeSettings", async () => {
    evalCounts.homeSettings += 1;
    return {
      readHomeConfigEnv: readHomeConfigEnvMock,
      readStoredHomeSettingsForStartup: vi.fn(async () => ({ values: {}, secrets: {} })),
    };
  });
  vi.doMock("@/app/api/voiceBridgeInternalApi", () => {
    evalCounts.voiceBridgeInternalApi += 1;
    return { startVoiceBridgeInternalApi: vi.fn(async () => null) };
  });
  vi.doMock("@/app/voice/hostedVoiceLeaseSweeper", () => {
    evalCounts.hostedVoiceLeaseSweeper += 1;
    return { startHostedVoiceLeaseSweeper: vi.fn(() => ({ wake: vi.fn(), stop: vi.fn(async () => {}) })) };
  });
  vi.doMock("@/app/automations/automationScheduleWorker", () => {
    evalCounts.automationScheduleWorker += 1;
    return { startAutomationScheduleWorker: vi.fn(() => ({ stop: vi.fn(async () => {}) })) };
  });
  vi.doMock("@/app/automations/automationReplyHandoffWorker", () => {
    evalCounts.automationReplyHandoffWorker += 1;
    return { startAutomationReplyHandoffWorker: vi.fn(() => ({ stop: vi.fn(async () => {}) })) };
  });
  vi.doMock("@/app/api/socket/workerSocket", () => {
    evalCounts.workerSocket += 1;
    return {
      automationWorkerRuntimeFromApi: vi.fn(() => ({
        readMachinePresence: vi.fn(),
        forwardRpcForUser: vi.fn(),
        dispatchReplyHandoff: vi.fn(),
      })),
      connectAutomationWorkerRuntime: vi.fn(() => ({
        readMachinePresence: vi.fn(),
        forwardRpcForUser: vi.fn(),
        dispatchReplyHandoff: vi.fn(),
      })),
      createWorkerSocketClient: vi.fn(() => vi.fn(async () => ({ kind: "unavailable" as const }))),
      startAutomationWorkerSocket: vi.fn(async () => async () => {}),
      startWorkerSocket: vi.fn(async () => async () => {}),
    };
  });
  vi.doMock("@/app/workers/growthWorker", () => {
    evalCounts.growthWorker += 1;
    return { startGrowthWorker: vi.fn(() => ({ stop: vi.fn(async () => {}) })) };
  });
  vi.doMock("@/app/home/settings/authDiagnosticsFlag", () => ({
    refreshAuthDiagnosticsLogsFlag: vi.fn(async () => {}),
    readAuthDiagnosticsLogsEnabled: vi.fn(() => false),
    readSocketMessageDiagnosticsLogsEnabled: vi.fn(() => false),
  }));
  vi.doMock("@/app/iroh/startup", () => ({
    prepareHomeIrohStartup: vi.fn(() => vi.fn(async () => {})),
  }));
  vi.doMock("@/app/features/homeConnectionDescriptorContinuity", () => ({
    createHomeConnectionDescriptorContinuityStoreForServer: vi.fn(() => ({})),
  }));
}

const dbMocks = createStartServerDbMocks({ getDbProviderFromEnv: () => "pglite" });
installStartServerDbModuleMock(dbMocks);
vi.mock("@/storage/redis/redis", () => {
  const subscriber = Object.assign(new EventEmitter(), {
    status: "connecting",
    disconnect: () => {},
    subscribe: async () => 1,
    unsubscribe: async () => 1,
  });
  const publisher = Object.assign(new EventEmitter(), {
    status: "ready",
    ping: async () => "PONG",
    publish: async () => 1,
    duplicate: () => subscriber,
  });
  return { getRedisClient: () => publisher };
});

function resetCounts(): void {
  authInitMock.mockClear();
  preparePresenceTimeoutsMock.mockClear();
  readHomeConfigEnvMock.mockClear();
  for (const key of Object.keys(evalCounts) as Array<keyof typeof evalCounts>) {
    evalCounts[key] = 0;
  }
}

describe("W82 M5 Server worker role-gating contracts", () => {
  const harness = createStartServerHarness({
    HAPPIER_SOCKET_ADAPTER: "redis-streams",
    REDIS_URL: "redis://localhost:6379",
  });

  afterEach(harness.restore);

  it("keeps heavy API, auth, presence, feature-gate, home-settings, and root protocol imports out of startServer.ts, serverRoleWork.ts, and plansConfig.ts", () => {
    const startServerSource = readFileSync(resolve(import.meta.dirname, "startServer.ts"), "utf8");
    expect(startServerSource).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["\x27]@\/app\/api\/api["\x27]/m);
    expect(startServerSource).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["\x27]@\/app\/auth\/auth["\x27]/m);
    expect(startServerSource).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["\x27]@\/app\/presence\/timeout["\x27]/m);
    expect(startServerSource).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["\x27]@\/app\/features\/catalog\/serverFeatureGate["\x27]/m);
    expect(startServerSource).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["\x27]@\/app\/home\/settings\/homeSettings["\x27]/m);

    const roleWorkSource = readFileSync(resolve(import.meta.dirname, "app/workers/serverRoleWork.ts"), "utf8");
    expect(roleWorkSource).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["\x27]@\/app\/api\/voiceBridgeInternalApi["\x27]/m);
    expect(roleWorkSource).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["\x27]@\/app\/api\/socket\/workerSocket["\x27]/m);
    expect(roleWorkSource).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["\x27]@\/app\/voice\/hostedVoiceLeaseSweeper["\x27]/m);
    expect(roleWorkSource).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["\x27]@\/app\/automations\/automationScheduleWorker["\x27]/m);
    expect(roleWorkSource).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["\x27]@\/app\/automations\/automationReplyHandoffWorker["\x27]/m);

    const plansConfigSource = readFileSync(resolve(import.meta.dirname, "app/plans/plansConfig.ts"), "utf8");
    expect(plansConfigSource).not.toMatch(/^\s*import\s+(?!type\b)[^;\n]*from\s+["\x27]@happier-dev\/protocol["\x27]/m);
  });

  it("SERVER_ROLE=worker (growth) boots with health/metrics and growthWorker while loading 0 API, auth, presence, homeSettings, featureGate, or voice/automation modules", async () => {
    dbMocks.reset();
    resetCounts();
    harness.prepareImport({ SERVER_ROLE: "worker", HAPPIER_WORKER_ROLES: "growth" });
    installMocks();
    const { startServer } = await import("@/startServer");
    const { initiateShutdown } = await import("@/utils/process/shutdown");
    const { log } = await import("@/utils/logging/log");
    const { startMetricsServer } = await import("@/app/monitoring/metrics");

    expect(evalCounts.api).toBe(0);
    expect(evalCounts.auth).toBe(0);
    expect(evalCounts.presenceTimeout).toBe(0);
    expect(evalCounts.serverFeatureGate).toBe(0);
    expect(evalCounts.homeSettings).toBe(0);

    const running = startServer("light");
    try {
      await Promise.race([running, vi.waitFor(() => expect(log).toHaveBeenCalledWith("Ready"), { timeout: 60_000 })]);
      expect(startMetricsServer).toHaveBeenCalledTimes(1);
      expect(evalCounts.growthWorker).toBe(1);
      expect(evalCounts.api).toBe(0);
      expect(authInitMock).not.toHaveBeenCalled();
      expect(preparePresenceTimeoutsMock).not.toHaveBeenCalled();
      expect(readHomeConfigEnvMock).not.toHaveBeenCalled();
      expect(evalCounts.voiceBridgeInternalApi).toBe(0);
      expect(evalCounts.hostedVoiceLeaseSweeper).toBe(0);
      expect(evalCounts.automationScheduleWorker).toBe(0);
      expect(evalCounts.automationReplyHandoffWorker).toBe(0);
      expect(evalCounts.workerSocket).toBe(0);
    } finally {
      await initiateShutdown("test");
      await running;
    }
  }, 90_000);

  it("SERVER_ROLE=api boots startApi + auth + presenceTimeout + homeSettings without loading worker-only voice or automation modules", async () => {
    dbMocks.reset();
    resetCounts();
    harness.prepareImport({ SERVER_ROLE: "api" });
    installMocks();
    const { startServer } = await import("@/startServer");
    const { initiateShutdown } = await import("@/utils/process/shutdown");
    const { log } = await import("@/utils/logging/log");

    const running = startServer("light");
    try {
      await Promise.race([running, vi.waitFor(() => expect(log).toHaveBeenCalledWith("Ready"), { timeout: 60_000 })]);
      expect(evalCounts.api).toBe(1);
      expect(evalCounts.auth).toBeGreaterThanOrEqual(1);
      expect(authInitMock).toHaveBeenCalledTimes(1);
      expect(preparePresenceTimeoutsMock).toHaveBeenCalledTimes(1);
      expect(readHomeConfigEnvMock).toHaveBeenCalledTimes(1);
      expect(evalCounts.voiceBridgeInternalApi).toBe(0);
      expect(evalCounts.hostedVoiceLeaseSweeper).toBe(0);
      expect(evalCounts.automationScheduleWorker).toBe(0);
      expect(evalCounts.automationReplyHandoffWorker).toBe(0);
      expect(evalCounts.growthWorker).toBe(0);
    } finally {
      await initiateShutdown("test");
      await running;
    }
  }, 90_000);

  it("prepareServerRoleWork for runtime_worker without VOICE_BRIDGE_INTERNAL_PORT starts sweeper without loading voiceBridgeInternalApi or automation workers", async () => {
    resetCounts();
    vi.resetModules();
    installMocks();
    const { prepareServerRoleWork } = await import("@/app/workers/serverRoleWork");
    const roleWork = prepareServerRoleWork({
      env: {},
      role: "worker",
      roles: new Set(["runtime_worker"]),
    });
    const stop = await roleWork.start();
    try {
      expect(evalCounts.hostedVoiceLeaseSweeper).toBe(1);
      expect(evalCounts.voiceBridgeInternalApi).toBe(0);
      expect(evalCounts.automationScheduleWorker).toBe(0);
      expect(evalCounts.automationReplyHandoffWorker).toBe(0);
      expect(evalCounts.workerSocket).toBe(0);
    } finally {
      await stop();
    }
  });
});
