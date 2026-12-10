import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { connect } from './index.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SDK_INDEX_SOURCE_URL = new URL('./index.ts', import.meta.url).href;
const TEST_TOKEN = 'hap_v1_123e4567-e89b-42d3-a456-426614174000_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

describe('SDK W74 cold-import & lazy client actions cost contract', () => {
  it('cold-imports @happier-dev/sdk without loading external daemonRpcV1 or actionIds', () => {
    const code = [
      'import { registerHooks } from "node:module";',
      'const loaded = [];',
      'registerHooks({ load(url, context, nextLoad) { loaded.push(url); return nextLoad(url, context); } });',
      `await import(${JSON.stringify(SDK_INDEX_SOURCE_URL)});`,
      'console.log(JSON.stringify({',
      '  loadedCount: loaded.length,',
      '  loadedDaemonRpcV1: loaded.some(u => u.includes("sessions/external/daemonRpcV1")),',
      '  loadedActionIds: loaded.some(u => u.endsWith("/actionIds.ts") || u.endsWith("/actionIds.js")),',
      '}));',
    ].join('\n');

    const output = execFileSync(
      process.execPath,
      ['--conditions=happier-source', '--import', 'tsx', '--input-type=module', '-e', code],
      { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 16 << 20 },
    );
    const report = JSON.parse(output.trim().split('\n').at(-1)!) as {
      loadedCount: number;
      loadedDaemonRpcV1: boolean;
      loadedActionIds: boolean;
    };
    expect(report.loadedDaemonRpcV1).toBe(false);
    expect(report.loadedActionIds).toBe(false);
  }, 60_000);

  it('defers generated actions tree allocation until client.actions or machine.actions is first read', async () => {
    const client = connect({ endpoint: 'http://127.0.0.1:1', token: TEST_TOKEN });
    const machine = client.machine('machine-1');
    try {
      expect(Object.isFrozen(client)).toBe(true);
      expect(Object.isFrozen(machine)).toBe(true);
      expect(Object.keys(client)).toContain('actions');
      expect(Object.keys(machine)).toContain('actions');

      expect(typeof Object.getOwnPropertyDescriptor(client, 'actions')?.get).toBe('function');
      expect(typeof Object.getOwnPropertyDescriptor(machine, 'actions')?.get).toBe('function');

      const firstClientActions = client.actions;
      expect(client.actions).toBe(firstClientActions);
      expect(typeof firstClientActions.execute).toBe('function');
      expect(typeof firstClientActions.session.list).toBe('function');

      const firstMachineActions = machine.actions;
      expect(machine.actions).toBe(firstMachineActions);
      expect(typeof firstMachineActions.execute).toBe('function');
    } finally {
      await client.close();
    }
  });
});
