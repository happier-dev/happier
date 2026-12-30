import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { repoRootDir } from './paths';

describe('packed SDK external Actions E2E source readiness', () => {
  it('prepares the workspace CLI entrypoint before Home setup and transfers it to the daemon', async () => {
    const source = await readFile(resolve(
      repoRootDir(),
      'packages/tests/suites/core-e2e/externalActions.dualOrigin.packedSdk.slow.e2e.test.ts',
    ), 'utf8');

    const resolveIndex = source.indexOf('await resolveCliTestLaunchSpec(');
    const serverIndex = source.indexOf('server = await startServerLight(');
    const ownershipTransferIndex = source.indexOf('pendingDaemonLaunchSpec = null;', serverIndex);
    const daemonIndex = source.indexOf('daemon = await startTestDaemon(');

    expect(resolveIndex).toBeGreaterThan(-1);
    expect(serverIndex).toBeGreaterThan(resolveIndex);
    expect(ownershipTransferIndex).toBeGreaterThan(serverIndex);
    expect(daemonIndex).toBeGreaterThan(ownershipTransferIndex);
    expect(source.slice(daemonIndex, daemonIndex + 500)).toContain('cliLaunchSpec: daemonLaunchSpec');
    expect(source).toContain('.then(() => pendingDaemonLaunchSpec?.cleanup?.())');
    const candidatePreparation = source.slice(resolveIndex, serverIndex);
    expect(candidatePreparation).toContain('preferSourceEntrypoint: true');
    expect(candidatePreparation).toContain('HAPPIER_E2E_CLI_SNAPSHOT_NODE_MODULES_MODE: undefined');
  });

  it('keeps first-class CLI and raw Action HTTP probes inside the prepared live candidate', async () => {
    const source = await readFile(resolve(
      repoRootDir(),
      'packages/tests/suites/core-e2e/externalActions.dualOrigin.packedSdk.slow.e2e.test.ts',
    ), 'utf8');

    const daemonIndex = source.indexOf('daemon = await startTestDaemon(');
    const cliFlowIndex = source.indexOf('await runFirstClassCliSessionFlow(');
    const serverRawProbeIndex = source.indexOf('const serverRawBackends = await requestRawExternalAction(');
    const daemonRawProbeIndex = source.indexOf('const daemonRawBackends = await requestRawExternalAction(');
    const serverStopIndex = source.indexOf('await server.stop();');

    expect(daemonIndex).toBeGreaterThan(-1);
    expect(cliFlowIndex).toBeGreaterThan(daemonIndex);
    expect(serverRawProbeIndex).toBeGreaterThan(daemonIndex);
    expect(daemonRawProbeIndex).toBeGreaterThan(serverRawProbeIndex);
    expect(serverStopIndex).toBeGreaterThan(Math.max(cliFlowIndex, daemonRawProbeIndex));

    const cliFlow = source.slice(cliFlowIndex, source.indexOf('\n    });', cliFlowIndex));
    expect(cliFlow).toContain('cliLaunchSpec: daemonLaunchSpec');
    expect(cliFlow).toContain('serverUrl: server.baseUrl');
    expect(cliFlow).toContain('token: sessionPat.token');
    expect(cliFlow).toContain('machineId: seeded.machineId');

    const serverRawProbe = source.slice(serverRawProbeIndex, source.indexOf('\n    });', serverRawProbeIndex));
    expect(serverRawProbe).toContain('token: primaryPat.token');
    expect(serverRawProbe).toContain("actionId: 'agents.backends.list'");
    expect(serverRawProbe).toContain("target: { kind: 'machine', machineId: seeded.machineId }");

    const daemonRawProbe = source.slice(daemonRawProbeIndex, source.indexOf('\n    });', daemonRawProbeIndex));
    expect(daemonRawProbe).toContain('token: primaryPat.token');
    expect(daemonRawProbe).toContain("actionId: 'agents.backends.list'");
    expect(daemonRawProbe).toContain('input: { includeDisabled: true }');
    expect(daemonRawProbe).not.toContain("target: { kind: 'machine'");
    expect(source).toContain('EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1');
  });

  it('keeps the packed Run journey and first-class CLI probes in the prepared candidate', async () => {
    const source = await readFile(resolve(
      repoRootDir(),
      'packages/tests/suites/core-e2e/externalActions.dualOrigin.packedSdk.slow.e2e.test.ts',
    ), 'utf8');

    const driverStart = source.indexOf('async function writePackedSdkDriver(');
    const driverEnd = source.indexOf('async function installPackedSdkConsumer(', driverStart);
    const cliFlowStart = source.indexOf('async function runFirstClassCliSessionFlow(');
    const cliFlowEnd = source.indexOf('async function requestRawExternalAction(', cliFlowStart);

    expect(driverStart).toBeGreaterThan(-1);
    expect(driverEnd).toBeGreaterThan(driverStart);
    expect(cliFlowStart).toBeGreaterThan(-1);
    expect(cliFlowEnd).toBeGreaterThan(cliFlowStart);

    const driver = source.slice(driverStart, driverEnd);
    const driverLines = driver.split(/\r?\n/u).map((line) => line.trim());
    const cleanupStart = driverLines.indexOf("'    } finally {',");
    expect(cleanupStart).toBeGreaterThan(-1);
    expect(driverLines.slice(cleanupStart, cleanupStart + 4)).toEqual([
      "'    } finally {',",
      "'      await session.stop();',",
      "'    }',",
      "'  } else {',",
    ]);
    expect(driverLines[cleanupStart + 1]).not.toBe("'    } finally {',");
    expect(driver).toContain('execution.run.start');
    expect(driver).toContain('session.runs.get(startedRun.runId)');
    expect(driver).toContain('await run.sendAndWait(');
    expect(driver).toContain('await run.history(');

    const cliFlow = source.slice(cliFlowStart, cliFlowEnd);
    expect(cliFlow).toContain('parseSingleJsonRecord');
    expect(cliFlow).toContain("['history', '--help']");
    expect(cliFlow).toContain("'cli-first-class-history-compact'");
    expect(cliFlow).toContain("'cli-first-class-delegate'");
    expect(cliFlow).toContain("'--api-token'");
    expect(cliFlow).toContain('const uniqueSessionPrefix');
    expect(cliFlow).toContain('uniqueSessionPrefix,');
    expect(source).toContain('...consumer.logPaths');
  });

  it('uses the exact release candidate on both origins and runs its installed basic example locally', async () => {
    const source = await readFile(resolve(
      repoRootDir(),
      'packages/tests/suites/core-e2e/externalActions.dualOrigin.packedSdk.slow.e2e.test.ts',
    ), 'utf8');

    const installStart = source.indexOf('async function installPackedSdkConsumer(');
    const basicExampleStart = source.indexOf('async function runPackedSdkBasicExample(', installStart);
    const candidateModeStart = source.indexOf('const sdkCandidateTarballPath = sourceRetryOnly ? null : resolveReleaseValidationSdkTarball();');
    const localExampleStart = source.indexOf('await runPackedSdkBasicExample(', candidateModeStart);

    expect(source).toContain('HAPPIER_RELEASE_VALIDATION_SDK_TARBALL');
    expect(installStart).toBeGreaterThan(-1);
    expect(basicExampleStart).toBeGreaterThan(installStart);
    expect(candidateModeStart).toBeGreaterThan(basicExampleStart);
    expect(localExampleStart).toBeGreaterThan(candidateModeStart);

    const install = source.slice(installStart, basicExampleStart);
    expect(install).toContain('params.sdkCandidateTarballPath ??');
    expect(install).toContain('exportPackSandboxTarball');

    const basicExample = source.slice(basicExampleStart, source.indexOf('function createFakeClaudeSessionTurnSentinel', basicExampleStart));
    expect(basicExample).toContain("'examples'");
    expect(basicExample).toContain("'basic'");
    expect(basicExample).toContain("'index.ts'");
    expect(basicExample).toContain("'--import'");

    const candidateExamples = source.slice(candidateModeStart, localExampleStart);
    expect(candidateExamples).toContain("logPrefix: 'server-basic'");
    expect(candidateExamples).toContain("logPrefix: 'local-basic'");
    expect(candidateExamples).toContain('if (consumer.sdkCandidateTarballPath)');
    const localExample = source.slice(localExampleStart, source.indexOf('\n      });', localExampleStart));
    expect(localExample).toContain('endpoint: localEndpoint');
    expect(localExample).toContain("logPrefix: 'local-shipped-basic-example'");
  });
});
