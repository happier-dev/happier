import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { openProtectedSqliteDatabaseSync } from '@/daemon/persistence/sqliteSync';
import { prepareScanBaseline } from './scan/scanIndexHistory';
import { scanIndexSchema } from './scan/scanIndexSchema';
import { nativeRefusalCode } from '@/daemon/computer/driver/nativeTransport';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI_SRC = resolve(HERE, '..');
const REPO_ROOT = resolve(CLI_SRC, '../../..');

describe('W59-C CLI & Agents Pass #4 cold-import and runtime hot-path cost contracts', () => {
  it('reverses the 49ea5d12d90 enrollmentV1 static import regression in machineRegistrationStore and cuts actions/actionSpecs barrels', () => {
    const regStoreSrc = readFileSync(resolve(CLI_SRC, 'daemon/machineIdentity/machineRegistrationStore.ts'), 'utf8');
    expect(regStoreSrc).not.toMatch(/^import\s+[^;]*@happier-dev\/protocol\/machines\/enrollmentV1/m);
    expect(regStoreSrc).toMatch(/await\s+import\(['"]@happier-dev\/protocol\/machines\/enrollmentV1['"]\)/);

    const reviewStartSrc = readFileSync(resolve(CLI_SRC, 'cli/commands/session/review/start.ts'), 'utf8');
    expect(reviewStartSrc).not.toMatch(/from\s+['"]@happier-dev\/protocol\/actions['"]/);

    const actionOpTypesSrc = readFileSync(resolve(CLI_SRC, 'daemon/actionOperations/actionOperationTypes.ts'), 'utf8');
    expect(actionOpTypesSrc).not.toMatch(/['"]@happier-dev\/protocol\/actions['"]/);

    const browserExtSrc = readFileSync(resolve(CLI_SRC, 'daemon/browser/extensions/service.ts'), 'utf8');
    expect(browserExtSrc).not.toMatch(/from\s+['"]@happier-dev\/protocol\/actions['"]/);

    const mcpServerSrc = readFileSync(resolve(CLI_SRC, 'mcp/createHappierMcpServer.ts'), 'utf8');
    expect(mcpServerSrc).not.toMatch(/^import\s+\{[^}]*PUBLIC_ACTION_OUTPUT_SCHEMAS[^}]*\}\s+from\s+['"]@happier-dev\/protocol\/actions\/actionSpecs['"]/m);
    expect(mcpServerSrc).not.toMatch(/^import\s+\{[^}]*executeAccountPluginAction[^}]*\}\s+from\s+['"]@\/session\/actions\/executeAccountPluginAction['"]/m);
    expect(mcpServerSrc).not.toMatch(/^import\s+\{[^}]*executeContributedAction[^}]*\}\s+from\s+['"]@\/plugins\/runtime\/invocation\/actions\/executeContributedAction['"]/m);

    const sshBootstrapSrc = readFileSync(resolve(REPO_ROOT, 'packages/cli-common/src/systemTasks/kinds/remoteSshBootstrapMachineKind.ts'), 'utf8');
    expect(sshBootstrapSrc).not.toMatch(/from\s+['"]@happier-dev\/protocol\/machines\/managed\/managedMachineV1['"]/);
    expect(sshBootstrapSrc).toMatch(/from\s+['"]@happier-dev\/protocol\/machines\/managed\/enrollmentIdentityV1['"]/);
  });

  it('eliminates @happier-dev/protocol root-barrel value imports across clean deployments, publishProject, and installApprovalPreview files', () => {
    const protocolFiles = [
      'deployments/actions/dataProjectTeardown.ts',
      'deployments/actions/dataTeardown.ts',
      'deployments/actions/projectReadiness.ts',
      'deployments/createDaemonDeploymentActionDeps.ts',
      'deployments/daemonDeploymentNativeSnapshot.ts',
      'deployments/deploymentChild.ts',
      'deployments/pendingDeploy.ts',
      'deployments/preparePromotionForHost.ts',
      'deployments/prepareRollbackForHost.ts',
      'deployments/prepareTargetLinkForHost.ts',
      'deployments/resolveEnvironmentCreateCopyForHost.ts',
      'deployments/targets/contributedDomainActionsForHost.ts',
      'deployments/targets/domainDnsActionsForHost.ts',
      'deployments/targets/ownServer/dataRoleBindings.ts',
      'deployments/targets/ownServer/ownServerDeploymentExecutor.ts',
      'deployments/targets/ownServer/ownServerDomainDnsPreview.ts',
      'deployments/targets/ownServer/privateServicePublication.ts',
      'deployments/targets/ownServer/restoreOwnServerServicesForHost.ts',
      'deployments/targets/ownServer/teardown.ts',
      'deployments/targets/platformVariablesForHost.ts',
      'plugins/devLoop/installApprovalPreview.ts',
      'workspaces/publishProject.ts',
    ];
    for (const rel of protocolFiles) {
      const src = readFileSync(resolve(CLI_SRC, rel), 'utf8');
      const valueRootImports = src.match(/^import\s+(?!type\b)[^;]*\sfrom\s+['"]@happier-dev\/protocol['"]/gm) ?? [];
      expect(valueRootImports, `Expected 0 @happier-dev/protocol root value imports in ${rel}`).toEqual([]);
    }
  });

  it('eliminates @happier-dev/agents and @happier-dev/plugin-sdk root-barrel value imports in converted clean CLI/daemon/terminal/storage/LSP/provider files', () => {
    const agentsFiles = [
      'agent/acp/acpForkEligibility.ts',
      'agent/runtime/createRuntimeOverrideSynchronizers.ts',
      'cli/output/session/buildCliSessionRowModel.ts',
      'daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions.ts',
      'daemon/sessions/runtimeSnapshot/respawn.ts',
      'daemon/spawn/admitOrganizationPolicyLaunch.ts',
      'integrations/herdrCore/adapter.ts',
      'integrations/terminalHost/controlTypes.ts',
      'integrations/zellij/adapter.ts',
      'plugins/projection/registry/resolveContributionCatalogAgentId.ts',
      'providers/sessions/sessionModelTransitionCoordinator.ts',
      'settings/profiles/profileListProjection.ts',
      'storage/agentSessions/discoverSources.ts',
      'storage/agentSessions/inventory.ts',
      'storage/agentSessions/keptSessions.ts',
      'storage/categories/agentSessions.ts',
    ];
    for (const rel of agentsFiles) {
      const src = readFileSync(resolve(CLI_SRC, rel), 'utf8');
      const valueRootImports = src.match(/^import\s+(?!type\b)[^;]*\sfrom\s+['"]@happier-dev\/agents['"]/gm) ?? [];
      expect(valueRootImports, `Expected 0 @happier-dev/agents root value imports in ${rel}`).toEqual([]);
    }

    const pluginSdkErrorFiles = [
      'terminal/pty/serviceProcess.ts',
      'lsp/managedProtocol.ts',
      'lsp/projectCheck.ts',
      'lsp/serverSession.ts',
      'providers/broker/providerBrokerTransportFailure.ts',
      'providers/runtimeServices.ts',
      'rpc/handlers/daemonHostResourceRead.ts',
      'rpc/handlers/sessionUserMessageSend.ts',
      'workspaces/projectSetup/projectAgentNativeLaunch.ts',
    ];
    for (const rel of pluginSdkErrorFiles) {
      const src = readFileSync(resolve(CLI_SRC, rel), 'utf8');
      const valueRootImports = src.match(/^import\s+(?!type\b)[^;]*\sfrom\s+['"]@happier-dev\/plugin-sdk['"]/gm) ?? [];
      expect(valueRootImports, `Expected 0 @happier-dev/plugin-sdk root value imports in ${rel}`).toEqual([]);
    }
  });

  it('prepareScanBaseline copies SQLite scan rows with zero per-row Zod schema construction or z.record parsing', async () => {
    const historySrc = readFileSync(resolve(CLI_SRC, 'storage/scan/scanIndexHistory.ts'), 'utf8');
    expect(historySrc).not.toMatch(/z\.record\(/);
    expect(historySrc).not.toMatch(/\.some\([^)]*z\.object\(/);
    expect(historySrc).not.toMatch(/\.map\([^)]*z\.object\(/);

    const dir = await mkdtemp(join(tmpdir(), 'w59c-scan-baseline-'));
    const db = openProtectedSqliteDatabaseSync(join(dir, 'scan.sqlite'));
    try {
      db.exec(`
        ${scanIndexSchema()}
        CREATE TABLE IF NOT EXISTS dirs(id TEXT PRIMARY KEY, parent TEXT, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS coverage(path TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS boundaries(path TEXT PRIMARY KEY, data TEXT NOT NULL);
      `);
      const insertPath = db.prepare('INSERT INTO paths (ref, path, rawSort) VALUES (?, ?, NULL)');
      const insertEntry = db.prepare('INSERT INTO entries (ref, parent, name, kind, allocated, changed, items, visible, data, seen, retained) VALUES (?, NULL, ?, ?, ?, 1, 1, 1, ?, 1, 0)');
      const rowCount = 400;
      db.exec('BEGIN');
      for (let i = 1; i <= rowCount; i += 1) {
        insertPath.run(i, `/tmp/f-${i}`);
        insertEntry.run(i, `f-${i}`, 'file', i * 16, JSON.stringify({ id: `/tmp/f-${i}` }));
      }
      db.exec('COMMIT');

      const completeState = JSON.stringify({
        v: 1,
        scanId: 'scan-1',
        status: 'complete',
        volumeId: 'vol-1',
        target: { volumeId: 'vol-1' },
        root: '/tmp',
        startedAtMs: 1,
        updatedAtMs: 2,
        completedAtMs: 2,
        progress: { sizedBytes: 100, items: rowCount },
        fullDiskAccess: { state: 'not_applicable' },
      });

      let yielded = 0;
      const retained = await prepareScanBaseline(db, { volumeId: 'vol-1' }, { completeState, status: 'complete' }, async () => {
        yielded += 1;
      });
      expect(retained).toBe(completeState);
      expect(yielded).toBe(rowCount * 2);
      expect((db.prepare('SELECT COUNT(*) AS count FROM baseline_paths').get() as { count: number }).count).toBe(rowCount);
      expect((db.prepare('SELECT COUNT(*) AS count FROM baseline_entries').get() as { count: number }).count).toBe(rowCount);
    } finally {
      db.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('hoists per-call Zod schemas in computer drivers, public preview routes, workspaceSync, and filesystemEffectEntries and removes O(N^2) pile/source scans', () => {
    expect(nativeRefusalCode({ structuredContent: { refusal: { code: 'stale_token' } } })).toBe('stale_token');
    expect(nativeRefusalCode({ structuredContent: { error: { code: 'perm_denied' } } })).toBe('perm_denied');
    expect(nativeRefusalCode({ structuredContent: { code: 'fallback_code' } })).toBe('fallback_code');
    expect(nativeRefusalCode({ structuredContent: {} })).toBe('driver_refused');

    const nativeTransportSrc = readFileSync(resolve(CLI_SRC, 'daemon/computer/driver/nativeTransport.ts'), 'utf8');
    expect(nativeTransportSrc).not.toMatch(/const refusal = z\.object\(/);
    expect(nativeTransportSrc).not.toMatch(/const error = z\.object\(/);

    const agentDesktopSrc = readFileSync(resolve(CLI_SRC, 'daemon/computer/driver/agentDesktopDriver.ts'), 'utf8');
    expect(agentDesktopSrc).not.toMatch(/const windows = async \(\) => z\.array\(windowSchema\)/);
    expect(agentDesktopSrc).not.toMatch(/const image = z\.object\(/);

    const managedComputerSrc = readFileSync(resolve(CLI_SRC, 'daemon/computer/driver/managedComputerDriver.ts'), 'utf8');
    expect(managedComputerSrc).not.toMatch(/const permissions = z\.object\(/);
    expect(managedComputerSrc).not.toMatch(/const evidence = z\.array\(z\.object\(/);

    const applyPileSrc = readFileSync(resolve(CLI_SRC, 'storage/applyPile.ts'), 'utf8');
    expect(applyPileSrc).not.toMatch(/acted\.includes\(/);
    expect(applyPileSrc).not.toMatch(/movedEntries\.find\(/);

    const discoverSourcesSrc = readFileSync(resolve(CLI_SRC, 'storage/agentSessions/discoverSources.ts'), 'utf8');
    expect(discoverSourcesSrc).not.toMatch(/agents\.find\(/);
    expect(discoverSourcesSrc).toMatch(/Promise\.all\(configured\.map\(/);

    const routesSrc = readFileSync(resolve(CLI_SRC, 'daemon/local/services/public/routes.ts'), 'utf8');
    expect(routesSrc).not.toMatch(/policy:\s*LocalServicePublicPolicyV1Schema\.parse\(\{\}\)/);
    expect(routesSrc).toMatch(/PUBLIC_PREVIEW_NOT_FOUND_BODY_SCHEMA/);

    const workspaceSyncSrc = readFileSync(resolve(CLI_SRC, 'api/machine/rpcHandlers.workspaceSync.ts'), 'utf8');
    expect((workspaceSyncSrc.match(/z\.array\(ProjectWorkerDependencyV1Schema\)/g) ?? []).length).toBe(1);

    const fsEffectSrc = readFileSync(resolve(CLI_SRC, 'rpc/handlers/fileSystem/filesystemEffectEntries.ts'), 'utf8');
    expect(fsEffectSrc).not.toMatch(/const request = z\.strictObject\(/);
    expect(fsEffectSrc).not.toMatch(/const payloads = z\.array\(z\.strictObject\(/);
  });
});
