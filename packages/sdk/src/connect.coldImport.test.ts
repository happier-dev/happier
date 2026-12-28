import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ExternalActionTargetV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

import { connect, isHappierActionApprovalRequestCreated } from './index.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SDK_INDEX_SOURCE_URL = new URL('./index.ts', import.meta.url).href;
const TEST_TOKEN = 'hap_v1_123e4567-e89b-42d3-a456-426614174000_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

describe('SDK cold-import cost contract', () => {
  it('imports @happier-dev/sdk without eagerly loading actionSpecs, json-schema validation, encryption, or live session controller', () => {
    const code = [
      'import { registerHooks } from "node:module";',
      'const loaded = [];',
      'registerHooks({ load(url, context, nextLoad) { loaded.push(url); return nextLoad(url, context); } });',
      `const mod = await import(${JSON.stringify(SDK_INDEX_SOURCE_URL)});`,
      'console.log(JSON.stringify({',
      '  exports: Object.keys(mod).sort(),',
      '  loadedCount: loaded.length,',
      '  loadedActionSpecs: loaded.some(u => u.endsWith("/actionSpecs.ts") || u.endsWith("/actionSpecs.js")),',
      '  loadedSyncFamilies: loaded.some(u => u.includes("actionSpecFamilies.generated.")),',
      '  loadedActionIds: loaded.some(u => u.endsWith("/actionIds.ts") || u.endsWith("/actionIds.js")),',
      '  loadedExternalActionApi: loaded.some(u => u.endsWith("/externalActionApi.ts") || u.endsWith("/externalActionApi.js")),',
      '  loadedExternalActionEncryption: loaded.some(u => u.endsWith("/externalActionEncryption.ts") || u.endsWith("/externalActionEncryption.js")),',
      '  loadedJsonSchemaValidation: loaded.some(u => u.includes("actionInputJsonSchemaValidation")),',
      '  loadedSessionController: loaded.some(u => u.includes("sessionController")),',
      '  loadedSessionCore: loaded.some(u => u.includes("packages/session-core")),',
      '  loadedSyncClient: loaded.some(u => u.includes("packages/sync-client")),',
      '}));',
    ].join('\n');

    const output = execFileSync(
      process.execPath,
      ['--conditions=happier-source', '--import', 'tsx', '--input-type=module', '-e', code],
      { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 16 << 20 },
    );
    const report = JSON.parse(output.trim().split('\n').at(-1)!) as Record<string, unknown>;
    expect(report).toMatchObject({
      loadedActionSpecs: false,
      loadedSyncFamilies: false,
      loadedActionIds: false,
      loadedExternalActionApi: false,
      loadedExternalActionEncryption: false,
      loadedJsonSchemaValidation: false,
      loadedSessionController: false,
      loadedSessionCore: false,
      loadedSyncClient: false,
    });
    expect(report.exports).toEqual([
      'HappierActionError',
      'HappierAgentUnavailableError',
      'HappierClientClosedError',
      'HappierSessionInitialInputError',
      'HappierSessionSpawnError',
      'HappierTransportError',
      'connect',
      'isHappierActionApprovalRequestCreated',
    ]);
  }, 60_000);

  it('executes a public Action by loading only its declaring family without loading actionSpecs or unrelated families', () => {
    const code = [
      'import { createServer } from "node:http";',
      'import { registerHooks } from "node:module";',
      'const loaded = [];',
      'registerHooks({ load(url, context, nextLoad) { loaded.push(url); return nextLoad(url, context); } });',
      'const server = createServer((req, res) => {',
      '  res.writeHead(200, { "content-type": "application/json" });',
      '  res.end(JSON.stringify({ v: 1, actionId: "machines.list", execution: { ok: true, result: [] } }));',
      '});',
      'await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));',
      `const { connect } = await import(${JSON.stringify(SDK_INDEX_SOURCE_URL)});`,
      `const client = connect({ endpoint: \`http://127.0.0.1:\${server.address().port}\`, token: ${JSON.stringify(TEST_TOKEN)} });`,
      'let result;',
      'try {',
      '  result = await client.actions.execute("machines.list", {});',
      '} finally {',
      '  await client.close();',
      '  server.close();',
      '}',
      'console.log(JSON.stringify({',
      '  result,',
      '  loadedActionSpecs: loaded.some(u => u.endsWith("/actionSpecs.ts") || u.endsWith("/actionSpecs.js")),',
      '  loadedSyncFamilies: loaded.some(u => u.includes("actionSpecFamilies.generated.")),',
      '  loadedUnrelatedTeams: loaded.some(u => u.endsWith("/specs/teams.ts") || u.endsWith("/specs/teams.js")),',
      '  loadedUnrelatedScmGit: loaded.some(u => u.includes("scmGitActionSpecs")),',
      '  loadedMachineDiscovery: loaded.some(u => u.includes("specs/machine/discovery")),',
      '}));',
    ].join('\n');

    const output = execFileSync(
      process.execPath,
      ['--conditions=happier-source', '--import', 'tsx', '--input-type=module', '-e', code],
      { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 16 << 20 },
    );
    const report = JSON.parse(output.trim().split('\n').at(-1)!) as Record<string, unknown>;
    expect(report).toEqual({
      result: [],
      loadedActionSpecs: false,
      loadedSyncFamilies: false,
      loadedUnrelatedTeams: false,
      loadedUnrelatedScmGit: false,
      loadedMachineDiscovery: true,
    });
  }, 60_000);

  it('keeps isHappierActionApprovalRequestCreated in exact parity with ActionApprovalRequestCreatedResultSchema', () => {
    const samples: unknown[] = [
      null,
      undefined,
      'approval_request_created',
      [],
      {},
      { kind: 'approval_request_created' },
      { kind: 'approval_request_created', artifactId: 'a1', actionId: 'session.stop' },
      { kind: 'approval_request_created', artifactId: 'a1', actionId: 'browser.submit',
        browserForm: { destination: 'https://example.test/submit', control: 'Send', fields: [{ label: 'Name', value: 'Example' }] } },
      { kind: 'approval_request_created', artifactId: '   ', actionId: 'session.stop' },
      { kind: 'approval_request_created', artifactId: 'a1', actionId: '' },
      { kind: 'approval_request_created', artifactId: 'a1', actionId: 'session.stop', extra: true },
      { kind: 'other', artifactId: 'a1', actionId: 'session.stop' },
    ];
    for (const sample of samples) {
      expect(isHappierActionApprovalRequestCreated(sample)).toBe(
        ActionApprovalRequestCreatedResultSchema.safeParse(sample).success,
      );
    }
  });

  it('keeps synchronous machine() validation in exact parity with ExternalActionTargetV1Schema', () => {
    const client = connect({ endpoint: 'http://127.0.0.1:1', token: TEST_TOKEN });
    const ids = ['', ' ', ' machine-1', 'machine-1 ', 'machine-1', 'm'.repeat(256), 'm'.repeat(257)];
    for (const id of ids) {
      const expected = ExternalActionTargetV1Schema.safeParse({ kind: 'machine', machineId: id }).success;
      if (expected) {
        expect(() => client.machine(id)).not.toThrow();
      } else {
        expect(() => client.machine(id)).toThrow(TypeError);
      }
    }
    void client.close();
  });
});
