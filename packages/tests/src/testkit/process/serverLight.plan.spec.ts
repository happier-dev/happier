import { mkdtempSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";
import {
  hasServerSharedDepsOutputs,
  ensureServerGeneratedProviderOutputs,
  renderServerLightSqliteDatabaseUrl,
  resolveServerLightDatabaseUrlEnv,
  resolveServerStartLaunchSpec,
  resolveServerLightTemplateCacheRoot,
  shouldRetryServerStartFromFailureContext,
  resolveSharedDepsBuildArgs,
  resolveTestDbProvider,
  resolveMigrateCommandArgs,
  resolveStartCommandArgs,
  shouldUseServerSourceEntrypoint,
  withServerSharedDepsBuildLock,
  type TestDbProvider,
} from "./serverLight";
import { resolveServerAppWorkspaceName } from "./serverWorkspaceName";

const normalizeForPathAssertions = (value: string): string => value.replace(/\\/g, "/");

describe("startServerLight planning helpers", () => {
  it("places the SQLite template cache beneath the configured scratch directory without changing the default", () => {
    const rootDir = tmpdir();
    try {
      vi.stubEnv("HAPPIER_E2E_SERVER_LIGHT_TEMPLATE_CACHE_DIR", undefined);
      expect(resolveServerLightTemplateCacheRoot(rootDir)).toBe(resolve(rootDir, ".project", "cache", "e2e", "server-light"));
      vi.stubEnv("HAPPIER_E2E_SERVER_LIGHT_TEMPLATE_CACHE_DIR", "   ");
      expect(resolveServerLightTemplateCacheRoot(rootDir)).toBe(resolve(rootDir, ".project", "cache", "e2e", "server-light"));
      const configuredRoot = resolve(rootDir, "happier-owned-template-cache");
      vi.stubEnv("HAPPIER_E2E_SERVER_LIGHT_TEMPLATE_CACHE_DIR", ` ${configuredRoot} `);
      expect(resolveServerLightTemplateCacheRoot(rootDir)).toBe(configuredRoot);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("defaults to pglite when HAPPIER_E2E_DB_PROVIDER is unset", () => {
    expect(resolveTestDbProvider({ NODE_ENV: "test" })).toBe("pglite");
  });

  it("accepts sqlite via HAPPIER_E2E_DB_PROVIDER", () => {
    expect(resolveTestDbProvider({ NODE_ENV: "test", HAPPIER_E2E_DB_PROVIDER: "sqlite" })).toBe("sqlite");
  });

  it("accepts postgres via HAPPIER_E2E_DB_PROVIDER", () => {
    expect(resolveTestDbProvider({ NODE_ENV: "test", HAPPIER_E2E_DB_PROVIDER: "postgres" })).toBe("postgres");
    expect(resolveTestDbProvider({ NODE_ENV: "test", HAPPIER_E2E_DB_PROVIDER: "postgresql" })).toBe("postgres");
  });

  it("accepts mysql via HAPPIER_E2E_DB_PROVIDER", () => {
    expect(resolveTestDbProvider({ NODE_ENV: "test", HAPPIER_E2E_DB_PROVIDER: "mysql" })).toBe("mysql");
  });

  it("allows a suite SQLite fallback without overriding an explicitly selected provider", () => {
    const options = { fallbackProvider: "sqlite" as const };

    expect(resolveTestDbProvider({ NODE_ENV: "test" }, options)).toBe("sqlite");
    expect(resolveTestDbProvider({ NODE_ENV: "test", HAPPIER_E2E_DB_PROVIDER: "pglite" }, options)).toBe("pglite");
    expect(resolveTestDbProvider({ NODE_ENV: "test", HAPPIER_E2E_DB_PROVIDER: "postgres" }, options)).toBe("postgres");
    expect(resolveTestDbProvider({ NODE_ENV: "test", HAPPIER_E2E_DB_PROVIDER: "mysql" }, options)).toBe("mysql");
  });

  it("preserves explicit sqlite DATABASE_URL for server launch env", () => {
    expect(
      resolveServerLightDatabaseUrlEnv({
        dbProvider: "sqlite",
        generatedSqliteUrl: "file:/generated.sqlite?connection_limit=1",
        explicitDatabaseUrl: "file:/custom.sqlite?connection_limit=4",
      }),
    ).toEqual({
      DATABASE_URL: "file:/custom.sqlite?connection_limit=4",
    });
  });

  it("uses the fixture SQLite file when the environment supplies a PostgreSQL service URL", () => {
    expect(
      resolveServerLightDatabaseUrlEnv({
        dbProvider: "sqlite",
        generatedSqliteUrl: "file:/generated.sqlite?connection_limit=1",
        explicitDatabaseUrl: "postgresql://localhost/happier_test",
      }),
    ).toEqual({
      DATABASE_URL: "file:/generated.sqlite?connection_limit=1",
    });
  });

  it("uses generated sqlite DATABASE_URL when no explicit DATABASE_URL is provided", () => {
    expect(
      resolveServerLightDatabaseUrlEnv({
        dbProvider: "sqlite",
        generatedSqliteUrl: "file:/generated.sqlite?connection_limit=1",
      }),
    ).toEqual({
      DATABASE_URL: "file:/generated.sqlite?connection_limit=1",
    });
  });

  it("renders generated server-light sqlite DATABASE_URL with the single-connection pool", () => {
    expect(renderServerLightSqliteDatabaseUrl({ dbPath: "/tmp/happier-e2e/happier-server-light.sqlite", platform: "linux" })).toBe(
      "file:/tmp/happier-e2e/happier-server-light.sqlite?socket_timeout=30&connection_limit=1",
    );
  });

  it.each<[TestDbProvider, string]>([
    ["pglite", "start:light"],
    ["sqlite", "start:light"],
    ["postgres", "start"],
    ["mysql", "start"],
  ])("uses the expected start command for %s", (provider, expectedScript) => {
    expect(resolveStartCommandArgs(provider)).toEqual(["--filter", resolveServerAppWorkspaceName(), "run", "--silent", expectedScript]);
  });

  it("uses the explicitly selected SQLite Home only with a matching revision and an existing entry", () => {
    const bundle = mkdtempSync(join(tmpdir(), "happier-journey-home-"));
    const serverDir = join(bundle, "apps/server");
    const entry = join(serverDir, "sources/main.mjs");
    const revision = "a".repeat(40);
    const env = {
      GITHUB_SHA: revision,
      HAPPIER_E2E_BUILT_HOME_DIR: bundle,
      HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: "1",
    };
    const plan = (overrides = {}) => resolveServerStartLaunchSpec({
      provider: "sqlite",
      env: { ...env, ...overrides },
    });
    try {
      expect(() => plan()).toThrow(/built Home.*missing/i);
      writeFileSync(join(bundle, "revision"), revision);
      expect(() => plan()).toThrow(/built Home.*missing/i);
      mkdirSync(join(serverDir, "sources"), { recursive: true });
      writeFileSync(entry, "export {};");
      expect(() => plan({ GITHUB_SHA: "b".repeat(40) })).toThrow(/built Home.*revision/i);
      expect(plan()).toMatchObject({ command: process.execPath, args: [entry], cwd: serverDir });
      expect(plan({ HAPPIER_E2E_BUILT_HOME_DIR: undefined }).args.at(-1)).toMatch(/main\.light\.ts$/);
    } finally {
      rmSync(bundle, { recursive: true, force: true });
    }
  });

  it("pins TSX_TSCONFIG_PATH for workspace-driven server launches", () => {
    const launch = resolveServerStartLaunchSpec({
      provider: "sqlite",
      env: { NODE_ENV: "test" },
    });

    expect(launch.command).toMatch(/pnpm(?:\.cmd)?$/);
    expect(launch.args).toEqual(["--filter", resolveServerAppWorkspaceName(), "run", "--silent", "start:light"]);
    expect(launch.cwd.length).toBeGreaterThan(0);
    expect(launch.env).toMatchObject({
      TSX_TSCONFIG_PATH: expect.stringContaining("tsconfig.exec.json"),
    });
    const tsconfigPath = launch.env?.TSX_TSCONFIG_PATH;
    expect(tsconfigPath).toBeDefined();
    expect(normalizeForPathAssertions(tsconfigPath ?? "")).toContain("/apps/server/tsconfig.exec.json");
  });

  it.each<[TestDbProvider, string]>([
    ["pglite", "migrate:light:deploy"],
    ["sqlite", "migrate:sqlite:deploy"],
    ["postgres", "migrate:full:deploy"],
    ["mysql", "migrate:mysql:deploy"],
  ])("uses the expected migration command for %s", (provider, expected) => {
    const args = resolveMigrateCommandArgs(provider).join(" ");
    expect(args).toContain(expected);
  });

  it("builds shared server dependencies before startup", () => {
    expect(resolveSharedDepsBuildArgs()).toEqual(["--filter", resolveServerAppWorkspaceName(), "run", "--silent", "build:shared", "--first-required-failure"]);
  });

  it("serializes shared deps builds across concurrent callers", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "happier-server-shared-deps-lock-"));
    const lockPath = resolve(rootDir, "server-shared-deps-build.lock");
    let releaseFirst = () => {};
    let secondEntered = false;

    const first = withServerSharedDepsBuildLock(
      async () =>
        await new Promise<void>((resolveFirst) => {
          releaseFirst = resolveFirst;
        }),
      {
        lockPath,
        timeoutMs: 5_000,
        pollIntervalMs: 10,
        staleAfterMs: 5_000,
      },
    );

    const second = withServerSharedDepsBuildLock(
      async () => {
        secondEntered = true;
      },
      {
        lockPath,
        timeoutMs: 5_000,
        pollIntervalMs: 10,
        staleAfterMs: 5_000,
      },
    );

    await sleep(50);
    expect(secondEntered).toBe(false);
    releaseFirst();

    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
    expect(secondEntered).toBe(true);
  });

  it("does not reclaim a shared deps build lock from a live owner solely because the owner file is old", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "happier-server-shared-deps-live-lock-"));
    const lockPath = resolve(rootDir, "server-shared-deps-build.lock");
    const ownerRaw = JSON.stringify({
      pid: process.pid,
      createdAtMs: Date.now() - 60_000,
    });
    writeFileSync(lockPath, ownerRaw, "utf8");

    let entered = false;
    try {
      await expect(
        withServerSharedDepsBuildLock(
          async () => {
            entered = true;
          },
          {
            lockPath,
            timeoutMs: 50,
            pollIntervalMs: 5,
            staleAfterMs: 1,
          },
        ),
      ).rejects.toThrow(/Timed out waiting for server shared deps build lock/);

      expect(entered).toBe(false);
      expect(readFileSync(lockPath, "utf8")).toBe(ownerRaw);
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("does not overwrite or unlink a successor shared deps build lock after ownership changes", async () => {
    const rootDir = mkdtempSync(join(tmpdir(), "happier-server-shared-deps-successor-lock-"));
    const lockPath = resolve(rootDir, "server-shared-deps-build.lock");
    const successorRaw = JSON.stringify({
      pid: process.pid,
      createdAtMs: Date.now(),
      owner: "successor",
    });

    try {
      await withServerSharedDepsBuildLock(
        async () => {
          unlinkSync(lockPath);
          writeFileSync(lockPath, successorRaw, "utf8");

          await sleep(600);
          expect(readFileSync(lockPath, "utf8")).toBe(successorRaw);
        },
        {
          lockPath,
          timeoutMs: 5_000,
          pollIntervalMs: 5,
          staleAfterMs: 1,
        },
      );

      expect(readFileSync(lockPath, "utf8")).toBe(successorRaw);
    } finally {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

	  it("detects when shared server dependency outputs already exist", () => {
	    const rootDir = mkdtempSync(join(tmpdir(), "happier-server-shared-deps-"));
	    expect(hasServerSharedDepsOutputs(rootDir)).toBe(false);

	    mkdirSync(resolve(rootDir, "packages", "agents", "dist"), { recursive: true });
	    writeFileSync(resolve(rootDir, "packages", "agents", "dist", "index.js"), "export {};\n", "utf8");
	    expect(hasServerSharedDepsOutputs(rootDir)).toBe(false);

	    mkdirSync(resolve(rootDir, "packages", "protocol", "dist"), { recursive: true });
	    writeFileSync(resolve(rootDir, "packages", "protocol", "dist", "index.js"), "export {};\n", "utf8");
	    expect(hasServerSharedDepsOutputs(rootDir)).toBe(false);

	    mkdirSync(resolve(rootDir, "packages", "cli-common", "dist", "tailscale"), { recursive: true });
	    writeFileSync(resolve(rootDir, "packages", "cli-common", "dist", "tailscale", "index.js"), "export {};\n", "utf8");
	    expect(hasServerSharedDepsOutputs(rootDir)).toBe(true);
	  });

  // Freshness and Prisma formatting belong to apps/server/scripts/generateClients.spec.ts.
  // This harness tests provider preparation/serialization below; the composed
  // Session journey consumes real producer-generated clients.
  it("serializes generation and rechecks each requested provider", async () => {
    const generated = new Set<TestDbProvider>();
    const calls: TestDbProvider[] = [];
    const generate = async (provider: TestDbProvider) => {
      calls.push(provider);
      await sleep(10);
      generated.add(provider);
    };

    await Promise.all([
      ensureServerGeneratedProviderOutputs({
        dbProvider: "sqlite",
        hasOutputs: async (provider) => generated.has(provider),
        generate,
      }),
      ensureServerGeneratedProviderOutputs({
        dbProvider: "postgres",
        hasOutputs: async (provider) => generated.has(provider),
        generate,
      }),
    ]);

    expect(calls).toEqual(["sqlite", "postgres"]);
    expect(generated).toEqual(new Set<TestDbProvider>(["sqlite", "postgres"]));
  });

  it("retries server start when startup failure tail contains EADDRINUSE", () => {
    const retry = shouldRetryServerStartFromFailureContext({
      attempt: 1,
      maxAttempts: 5,
      preflightPortAvailable: true,
      error: new Error("server-light exited before /health was ready (code=1)"),
      stderrTail: "Error: listen EADDRINUSE: address already in use 127.0.0.1:58786",
      stdoutTail: "",
    });
    expect(retry).toBe(true);
  });

  it("retries server start when auth initialization stalls before health is ready", () => {
    const retry = shouldRetryServerStartFromFailureContext({
      attempt: 1,
      maxAttempts: 5,
      preflightPortAvailable: true,
      error: new Error("Timed out waiting for /health at http://127.0.0.1:50133 | lastStatus=none | lastBodyStatus=none | lastError=fetch failed"),
      stderrTail: "",
      stdoutTail: "[16:04:06.479] INFO: Initializing auth module...",
    });
    expect(retry).toBe(true);
  });

  it("retries server start when health never becomes reachable and the process only emitted Node warnings", () => {
    const retry = shouldRetryServerStartFromFailureContext({
      attempt: 1,
      maxAttempts: 5,
      preflightPortAvailable: true,
      error: new Error("Timed out waiting for /health at http://127.0.0.1:57300 | lastStatus=none | lastBodyStatus=none | lastError=fetch failed"),
      stderrTail: [
        "(node:79199) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.",
        "(Use `node --trace-warnings ...` to show where the warning was created)",
      ].join("\n"),
      stdoutTail: "",
    });
    expect(retry).toBe(true);
  });

  it("retries server start when health never becomes reachable and stdout only contains the Yarn script echo", () => {
    const retry = shouldRetryServerStartFromFailureContext({
      attempt: 1,
      maxAttempts: 5,
      preflightPortAvailable: true,
      error: new Error("Timed out waiting for /health at http://127.0.0.1:40550 | lastStatus=none | lastBodyStatus=none | lastError=fetch failed"),
      stderrTail: "",
      stdoutTail: "$ node ./scripts/runTsx.mjs --tsconfig ./tsconfig.json ./sources/main.light.ts\n",
    });
    expect(retry).toBe(true);
  });

  it("retries when Home has initialized auth but timed out before serving health", () => {
    const retry = shouldRetryServerStartFromFailureContext({
      attempt: 1,
      maxAttempts: 5,
      preflightPortAvailable: true,
      error: new Error("Timed out waiting for /health at http://127.0.0.1:24943 | lastStatus=none | lastBodyStatus=none | lastError=fetch failed"),
      stderrTail: "",
      stdoutTail: [
        "[00:17:11.741] INFO: Initializing auth module...",
        "[00:17:12.105] INFO: Auth module initialized",
        "[00:17:12.106] INFO: Metrics server disabled",
      ].join("\n"),
    });
    expect(retry).toBe(true);
  });

  it("does not retry a health timeout when the Yarn script echo is followed by substantive server stdout", () => {
    const retry = shouldRetryServerStartFromFailureContext({
      attempt: 1,
      maxAttempts: 5,
      preflightPortAvailable: true,
      error: new Error("Timed out waiting for /health at http://127.0.0.1:40550 | lastStatus=none | lastBodyStatus=none | lastError=fetch failed"),
      stderrTail: "",
      stdoutTail: [
        "$ node ./scripts/runTsx.mjs --tsconfig ./tsconfig.json ./sources/main.light.ts",
        "Fatal startup configuration error",
      ].join("\n"),
    });
    expect(retry).toBe(false);
  });

  it("supports explicit server source-entrypoint mode flags", () => {
    expect(shouldUseServerSourceEntrypoint({ NODE_ENV: "test" })).toBe(false);
    expect(shouldUseServerSourceEntrypoint({ NODE_ENV: "test", HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: "1" })).toBe(true);
    expect(shouldUseServerSourceEntrypoint({ NODE_ENV: "test", HAPPY_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: "yes" })).toBe(true);
  });

  it.each<[
    TestDbProvider,
    string,
  ]>([
    ["sqlite", "main.light.ts"],
    ["pglite", "main.light.ts"],
    ["postgres", "main.ts"],
  ])("uses the direct server source entrypoint for %s when enabled", (provider, expectedEntrypoint) => {
    const launch = resolveServerStartLaunchSpec({
      provider,
      env: { NODE_ENV: "test", HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: "1" },
    });

    expect(launch.command).toBe(process.execPath);
    expect(normalizeForPathAssertions(launch.cwd)).toContain(`/apps/server`);
    expect(launch.args.at(-1)).toEqual(expect.stringContaining(expectedEntrypoint));
    expect(launch.env).toMatchObject({
      TSX_TSCONFIG_PATH: expect.stringContaining("tsconfig.exec.json"),
    });
    const tsconfigPath = launch.env?.TSX_TSCONFIG_PATH;
    expect(tsconfigPath).toBeDefined();
    expect(normalizeForPathAssertions(tsconfigPath ?? "")).toContain("/apps/server/tsconfig.exec.json");
  });

  it("loads server runtime package exports instead of declaration-only modules", () => {
    const launch = resolveServerStartLaunchSpec({
      provider: "sqlite",
      env: { NODE_ENV: "test", HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: "1" },
    });
    const output = execFileSync(launch.command, [
      ...launch.args.slice(0, -1), "--input-type=module", "--eval",
      'import { PUBLIC_PROFILE_TYPOGRAPHY } from "./sources/app/account/profile/render/publicProfileEnvironment.ts"; console.log(typeof PUBLIC_PROFILE_TYPOGRAPHY.body.fontSize);',
    ], { cwd: launch.cwd, env: { ...process.env, ...launch.env }, encoding: "utf8" });
    expect(output.trim()).toBe("number");
  });

  it("loads current workspace exports in server source mode", () => {
    const launch = resolveServerStartLaunchSpec({
      provider: "sqlite",
      env: { NODE_ENV: "test", HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: "1" },
    });
    const output = execFileSync(launch.command, [
      ...launch.args.slice(0, -1), "--input-type=module", "--eval",
      'import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds"; console.log(JSON.stringify({ source: import.meta.resolve("@happier-dev/protocol/actions/actionIds").endsWith("/src/actions/actionIds.ts"), actionId: SESSION_SPAWN_NEW_ACTION_ID_V1 }));',
    ], { cwd: launch.cwd, env: { ...process.env, NODE_OPTIONS: undefined, ...launch.env }, encoding: "utf8" });
    expect(JSON.parse(output)).toEqual({ source: true, actionId: 'session.spawn_new' });
  });
});
