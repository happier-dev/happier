import { execFile } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { describe, it } from 'vitest';

// This test intentionally pays the full startup cost of a fresh `node --import tsx` process.
// Keep ample headroom so full-suite lane contention does not look like an import-cycle regression.
const MODULE_IMPORT_TIMEOUT_MS = 60_000;
const execFileAsync = promisify(execFile);

async function importInFreshProcess(relativeEntryPath: string, afterImport = '', sourceRuntime = false): Promise<void> {
  const entryUrl = pathToFileURL(path.join(__dirname, relativeEntryPath)).href;
  const script = `await import(${JSON.stringify(entryUrl)}); ${afterImport}`;

  // Keep Vitest's worker responsive while the full native graph initializes.
  // execFile rejects on a nonzero exit, signal or timeout with child diagnostics.
  const loader = sourceRuntime
    ? ['--conditions=happier-source', '--import', path.join(__dirname, '../../cli-common/registerSourceRuntime.mjs')]
    : ['--import', 'tsx'];
  await execFileAsync(process.execPath, [...loader, '--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: MODULE_IMPORT_TIMEOUT_MS,
  });
}

describe('protocol ESM import safety', () => {
  it('initializes the owner compatibility view after loading External Session operations first', async () => {
    const metadataUrl = pathToFileURL(path.join(__dirname, 'sessions/metadata/sessionMetadataSchemasV1.ts')).href;
    await importInFreshProcess('sessions/external/operationV1.ts', `
      const { strict: assert } = await import('node:assert');
      const { projectSessionOwnerCompatibilityViewV1 } = await import(${JSON.stringify(metadataUrl)});
      const view = projectSessionOwnerCompatibilityViewV1({
        sharedMetadata: { v: 1 },
        ownerMetadata: { v: 1, runtime: { lifecycleState: 'active' } },
      });
      assert.equal(view.lifecycleState, 'active');
    `, true);
  }, MODULE_IMPORT_TIMEOUT_MS + 5_000);

  it('reads terminal source turns with Follow frontier loaded first', async () => {
    const occurrenceUrl = pathToFileURL(path.join(__dirname, 'sessions/follow/sessionFollowSourceOccurrenceV1.ts')).href;
    await importInFreshProcess('sessions/follow/sessionFollowFrontierV1.ts', `
      const { strict: assert } = await import('node:assert');
      const { SessionFollowSourceTurnV1Schema: schema } = await import(${JSON.stringify(occurrenceUrl)});
      const terminal = { id: 'turn-1', status: 'completed' };
      assert.deepEqual(schema.parse(terminal), terminal);
      assert.equal(schema.safeParse({ ...terminal, status: 'waiting' }).success, false);
    `, true);
  }, MODULE_IMPORT_TIMEOUT_MS + 5_000);

  it('loads Workflow trigger Actions first under the native source runtime', async () => {
    await importInFreshProcess('workflows/triggers/workflowTriggerActionsV1.ts', '', true);
  }, MODULE_IMPORT_TIMEOUT_MS + 5_000);

  it('loads Workflow experiment rules first under the native source runtime', async () => {
    await importInFreshProcess('workflows/workflowExperimentV1.ts', '', true);
  }, MODULE_IMPORT_TIMEOUT_MS + 5_000);

  it('loads deployment failure recovery first under the native source runtime', async () => {
    await importInFreshProcess('deployments/deploymentFailureRecoveryV1.ts', '', true);
  }, MODULE_IMPORT_TIMEOUT_MS + 5_000);

  it.each([
    'connect/multiProviderPoolV1.ts',
    'sessions/creation/sessionPlacementSelectionV1.ts',
    'scm/repositoryClone.ts',
  ])('loads Session start dependencies with %s first under the native source runtime', async (entryPath) => {
    await importInFreshProcess(entryPath, '', true);
  }, MODULE_IMPORT_TIMEOUT_MS + 5_000);

  it.each(['reviews/comments/actions.ts', 'reviews/comments/mutation.ts'])(
    'reads stored work boards with %s first under the native source runtime',
    async (entryPath) => {
      const boardUrl = pathToFileURL(path.join(__dirname, 'boards/workBoardV1.ts')).href;
      await importInFreshProcess(entryPath, `
        const { strict: assert } = await import('node:assert');
        const { WorkBoardV1Schema } = await import(${JSON.stringify(boardUrl)});
        const board = WorkBoardV1Schema.parse({ id: 'cold-import', name: 'Cold import', source: { picked: [] } });
        assert.equal(board.id, 'cold-import');
        assert.deepEqual(board.source.picked, []);
        assert.equal(board.mode, 'canvas');
      `, true);
    },
    MODULE_IMPORT_TIMEOUT_MS + 5_000,
  );

  it('loads selected pull-request review scopes with the SCM reference owner first', async () => {
    const scopeUrl = pathToFileURL(path.join(__dirname, 'reviews/scmPullRequestScope.ts')).href;
    await importInFreshProcess('scm/pullRequests.ts', `
      const { strict: assert } = await import('node:assert');
      const { ScmPullRequestReviewScopeV1Schema } = await import(${JSON.stringify(scopeUrl)});
      const scope = {
        kind: 'scm_pull_request_review_scope.v1',
        account: { service: { pluginId: 'happier.scm-github', localId: 'github' }, accountId: 'account-1' },
        pullRequest: { number: 1 },
        observed: { baseSha: 'base', headSha: 'head', nativeRevision: 'revision', observedAtMs: 1 },
      };
      assert.deepEqual(JSON.parse(JSON.stringify(ScmPullRequestReviewScopeV1Schema.parse(scope))), scope);
    `, true);
  }, MODULE_IMPORT_TIMEOUT_MS + 5_000);

  it('loads every public Protocol subpath in fresh processes with different entry orders', async () => {
    const root = path.join(__dirname, '..');
    const matcher = pathToFileURL(path.join(__dirname, '../../cli-common/packageExportMatch.cjs')).href;
    for (const order of ['ascending', 'descending', 'middle-first']) {
      await importInFreshProcess('zodRuntimePolicy.ts', `
        const { readdirSync, readFileSync } = await import('node:fs');
        const { pathToFileURL } = await import('node:url');
        const { default: { matchPackageExport, substitutePackageExportTarget } } = await import(${JSON.stringify(matcher)});
        const root = ${JSON.stringify(root)};
        const exports = JSON.parse(readFileSync(root + '/package.json', 'utf8')).exports;
        const subpaths = new Set(Object.keys(exports).filter(key => !key.includes('*')));
        for (const file of readdirSync(root + '/src', { recursive: true })) {
          if (file.endsWith('.ts') && !file.endsWith('.d.ts')) subpaths.add('./' + file.replaceAll('\\\\', '/').slice(0, -3));
        }
        let entries = [...subpaths].sort().flatMap(subpath => {
          const match = matchPackageExport(exports, subpath);
          const target = match?.declaration?.['happier-source'];
          return typeof target === 'string' ? [substitutePackageExportTarget(target, match.replacement)] : [];
        });
        if (${JSON.stringify(order)} === 'descending') entries.reverse();
        if (${JSON.stringify(order)} === 'middle-first') {
          const middle = Math.floor(entries.length / 2);
          entries = [...entries.slice(middle), ...entries.slice(0, middle)];
        }
        for (const entry of entries) {
          try { await import(pathToFileURL(root + '/' + entry).href); }
          catch (error) { throw new Error(${JSON.stringify(order)} + ' entry ' + entry, { cause: error }); }
        }
        if (!entries.length) throw new Error('No public Protocol entries discovered');
      `, true);
    }
  }, 3 * MODULE_IMPORT_TIMEOUT_MS + 5_000);

  it('reads machine widget descriptors with machine access first in a fresh native process', async () => {
    const widgets = pathToFileURL(path.join(__dirname, 'widgets/builtinWidgetDescriptorV1.ts')).href;
    await importInFreshProcess('machines/machineAccessV1.ts', `
      const { strict: assert } = await import('node:assert');
      const { BUILTIN_WIDGET_DESCRIPTORS_V1, readBuiltinWidgetDescriptorV1 } = await import(${JSON.stringify(widgets)});
      const descriptor = readBuiltinWidgetDescriptorV1({ kind: 'builtin', id: 'machine_vitals' });
      assert.ok(descriptor);
      assert.equal(BUILTIN_WIDGET_DESCRIPTORS_V1.find(row => row.definition.id === 'machine_vitals'), descriptor);
      assert.equal(readBuiltinWidgetDescriptorV1({ kind: 'builtin', id: 'machine_vitals' }), descriptor);
      assert.deepEqual(Object.keys(descriptor.inputSchema.properties.machine.properties).sort(), ['machineId', 'serverId']);
    `, true);
  }, MODULE_IMPORT_TIMEOUT_MS + 5_000);

  it('parses strict public-link creation with the public-share owner first under the native source runtime', async () => {
    const artifacts = pathToFileURL(path.join(__dirname, 'artifacts/artifactActionsV1.ts')).href;
    await importInFreshProcess('sharing/storedContentPublicShareV1.ts', `
      const { strict: assert } = await import('node:assert');
      const { ArtifactPublicLinkCreateInputV1Schema: schema } = await import(${JSON.stringify(artifacts)});
      const anonymous = { artifactId: 'artifact-1', expiresAt: 1000, maxUses: 2, isConsentRequired: true, networkOff: true };
      assert.deepEqual(schema.parse(anonymous), anonymous);
      const signedIn = { artifactId: 'artifact-1', audience: 'signed_in', preserveExisting: true };
      assert.deepEqual(schema.parse(signedIn), signedIn);
      assert.equal(schema.safeParse({ ...signedIn, maxUses: 2 }).success, false);
      assert.equal(schema.safeParse({ ...anonymous, preserveExisting: true }).success, false);
      assert.equal(schema.safeParse({ ...anonymous, unknown: true }).success, false);
    `, true);
  }, MODULE_IMPORT_TIMEOUT_MS + 5_000);

  it.each([
    'machines/managed/providerFactsV1.ts',
    'plugins/contributions/machineProvisioners.ts',
    'index.ts',
  ])('consumes snapshot price facts with %s first under the native source runtime', async (entryPath) => {
    const provisioners = pathToFileURL(path.join(__dirname, 'plugins/contributions/machineProvisioners.ts')).href;
    await importInFreshProcess(entryPath, `
      const { strict: assert } = await import('node:assert');
      const { MachineProvisionerSnapshotResultV1Schema } = await import(${JSON.stringify(provisioners)});
      const result = { kind: 'confirmed', snapshotId: 'snapshot-1',
        coverage: { rootDisk: true, attachedVolumes: false },
        cost: { kind: 'billed', source: 'provider', price: {
          amount: '0.02', currency: 'USD', unit: 'hour', source: 'provider', observedAt: 1,
        } }, consistency: 'stopped' };
      assert.deepEqual(JSON.parse(JSON.stringify(MachineProvisionerSnapshotResultV1Schema.parse(result))), result);
      assert.equal(MachineProvisionerSnapshotResultV1Schema.safeParse({ ...result,
        cost: { ...result.cost, price: { ...result.cost.price, amount: 'invalid' } } }).success, false);
    `, true);
  }, MODULE_IMPORT_TIMEOUT_MS + 5_000);

  it.each([
    'automations/automationActionSpecsV1.ts',
    'automations/automationEventV1.ts',
  ])('imports Event HTTP schemas with %s first under the native source runtime', async (entryPath) => {
    await importInFreshProcess(entryPath, '', true);
  }, MODULE_IMPORT_TIMEOUT_MS + 5_000);

  it.each([
    'sessions/pending/pendingRequestedActionV1.ts',
    'sessions/messages/sessionPendingMachineAdmissionV1.ts',
    'account/publicProfilePublication.ts',
    'account/publicProfileIntents.ts',
    'actions/projectActionFamily.ts',
  ])('consumes the Action catalog with %s first under the native source runtime', async (entryPath) => {
    const catalog = pathToFileURL(path.join(__dirname, 'actions/actionSpecs.ts')).href;
    const projects = pathToFileURL(path.join(__dirname, 'actions/projectActionFamily.ts')).href;
    await importInFreshProcess(entryPath, `
      const { strict: assert } = await import('node:assert');
      const { ACTION_SPECS, getActionSpec } = await import(${JSON.stringify(catalog)});
      const { PROJECT_ACTION_SPECS_V1 } = await import(${JSON.stringify(projects)});
      for (const spec of PROJECT_ACTION_SPECS_V1) assert.equal(getActionSpec(spec.id).id, spec.id);
      assert.equal(new Set(ACTION_SPECS.map(spec => spec.id)).size, ACTION_SPECS.length);
    `, true);
  }, MODULE_IMPORT_TIMEOUT_MS + 5_000);

  it.each(['actions/operations/v1.ts', 'actions/specs/actionOperations.ts', 'plugins/contributions/v2.ts', 'plugins/contributions/machineProvisioners.ts'])(
    'projects Action operations with %s first under the fresh public CLI source runtime', async (entryPath) => {
      const specs = pathToFileURL(path.join(__dirname, 'actions/specs/actionOperations.ts')).href;
      const projector = pathToFileURL(path.join(__dirname, 'actions/actionInputJsonSchema.ts')).href;
      await importInFreshProcess(entryPath, `
        const { strict: assert } = await import('node:assert');
        const { ACTION_OPERATION_ACTION_SPECS } = await import(${JSON.stringify(specs)});
        const { zodSchemaToJsonSchemaObject } = await import(${JSON.stringify(projector)});
        for (const spec of ACTION_OPERATION_ACTION_SPECS) {
          assert.ok(spec.inputSchema, spec.id + ' input');
          assert.ok(spec.outputSchema, spec.id + ' output');
          zodSchemaToJsonSchemaObject(spec.inputSchema);
          zodSchemaToJsonSchemaObject(spec.outputSchema);
        }
        assert.equal(ACTION_OPERATION_ACTION_SPECS.find(spec => spec.id === 'action.operations.cancel').bindings.rpcMethod,
          'actionOperation.cancel.v1');
      `, true);
    }, MODULE_IMPORT_TIMEOUT_MS + 5_000);

  it.each([
    'actions/actionIds.ts',
    'actions/pluginActionSurface.ts',
    'index.ts',
    'actions/npmRegistryProfileActionFamily.ts',
    'plugins/contributions/ui/v2.ts',
    'deployments/deploymentDomainV1.ts',
  ])(
    'imports %s in a fresh process without Action catalog initialization errors',
    async (entryPath) => {
      await importInFreshProcess(entryPath);
    },
    MODULE_IMPORT_TIMEOUT_MS + 5_000,
  );

  it('imports the Stack browser worker before parsing machine-pool authoring intent', async () => {
    const authoring = pathToFileURL(path.join(__dirname, 'sessions/authoring/fieldCatalog.ts')).href;
    await importInFreshProcess('../../../apps/stack/scripts/utils/dev_targets/qa_browser.mjs', `
      const { strict: assert } = await import('node:assert');
      const { SessionAuthoringExecutionTargetV2Schema: schema } = await import(${JSON.stringify(authoring)});
      const target = { kind: 'machine', target: { serverId: 'home', machineId: 'machine' } };
      const selectionOrigin = { kind: 'machine_pool', poolId: '247ac4cf-6709-4440-b415-38698cb33004' };
      assert.deepEqual(schema.parse(target), target);
      assert.deepEqual(schema.parse({ ...target, selectionOrigin }), { ...target, selectionOrigin });
      assert.equal(schema.safeParse({ ...target, selectionOrigin: { ...selectionOrigin, poolId: 'invalid' } }).success, false);
    `, true);
  }, MODULE_IMPORT_TIMEOUT_MS + 5_000);

  it(
    'imports executionRuns under node + tsx without initialization errors',
    async () => {
      await importInFreshProcess('execution/runs/index.ts');
    },
    MODULE_IMPORT_TIMEOUT_MS + 5_000
  );

  it.each([
    'connect/connectedAccountPurposes.ts',
    'connect/connectedServiceSchemas.ts',
  ])(
    'imports %s in a fresh process without connected-service initialization errors',
    async (entryPath) => {
      await importInFreshProcess(entryPath);
    },
    MODULE_IMPORT_TIMEOUT_MS + 5_000,
  );
});
