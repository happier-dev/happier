import { Buffer } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import { DeploymentTargetPreparationBaseV1ProtocolSchema } from '@happier-dev/plugin-sdk';
import { DatabaseReadStatementInputV1Schema } from '@happier-dev/plugin-sdk/database';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import { neonDatabaseRuntime } from './database.js';
import { createBranch } from './provider.js';

const credentialRef = { service: { pluginId: 'happier.deploy.neon', localId: 'neon' }, accountId: 'connected' };
const preparation = DeploymentTargetPreparationBaseV1ProtocolSchema.parse({
  v: 1,
  serverId: 'home',
  environmentId: 'env-1',
  expectedRevision: 1,
  targetLinkId: 'data-link',
  expectedTargetLinkRevision: 1,
  credentialRef,
  credentialPrincipal: {
    kind: 'account',
    accountId: 'owner',
    purpose: { consumer: { pluginId: credentialRef.service.pluginId, localId: 'database' }, purpose: 'deploy-manage' },
    target: { kind: 'account', account: credentialRef },
  },
  providerIdentity: { providerAccountId: 'org-1', providerResourceId: 'proj-1', providerEnvironment: 'br-main' },
  providerEnvironment: { kind: 'native', selection: { branchId: 'br-main' } },
});

const target = {
  kind: 'managed_deployment' as const,
  environment: { serverId: 'home', projectSourceId: 'proj-1', environmentId: 'env-1' },
  targetLinkId: 'data-link',
  contribution: { pluginId: credentialRef.service.pluginId, contributionId: 'database' },
  platformProjectId: 'proj-1',
  branchId: 'br-main',
  database: 'neondb',
};

describe('deployment-neon performance cost contracts', () => {
  it('encodes binary bytea SQL parameters natively without per-byte JS hex string allocations (65,536 -> 0)', async () => {
    const payload = new Uint8Array(64 * 1024);
    for (let i = 0; i < payload.length; i += 1) payload[i] = i & 0xff;
    const expectedHex = `\\x${Buffer.from(payload).toString('hex')}`;

    let capturedParam: unknown;
    const http = createPluginHttpFixture({
      async request(req: HttpRequest) {
        const path = new URL(req.url).pathname;
        if (path.endsWith('/endpoints')) {
          return {
            status: 200,
            headers: {},
            body: new TextEncoder().encode(JSON.stringify({
              endpoints: [{ id: 'ep-1', project_id: 'proj-1', branch_id: 'br-main', type: 'read_write', host: 'ep-1.us-east-2.aws.neon.tech', disabled: false }],
            })),
          };
        }
        if (path.endsWith('/databases')) {
          return {
            status: 200,
            headers: {},
            body: new TextEncoder().encode(JSON.stringify({
              databases: [{ name: 'neondb', branch_id: 'br-main' }],
            })),
          };
        }
        const parsed = JSON.parse(new TextDecoder().decode(req.body)) as { queries: Array<{ params: unknown[] }> };
        capturedParam = parsed.queries[1]?.params[0];
        return {
          status: 200,
          headers: {},
          body: new TextEncoder().encode(JSON.stringify({
            results: [
              { command: 'DO', fields: [], rows: [], rowCount: null, rowAsArray: true },
              { command: 'SELECT', fields: [{ name: 'ok', dataTypeID: 25 }], rows: [['1']], rowCount: 1, rowAsArray: true },
            ],
          })),
        };
      },
    });

    const context = {
      signal: new AbortController().signal,
      services: {
        http,
        secrets: {
          async readDataRole() { return 'fixture-password'; },
        },
      },
    } as unknown as PluginAccountActionContext;

    const opened = await neonDatabaseRuntime.open({
      preparation,
      target,
      access: 'read',
      placement: { serverId: 'home', accountId: 'owner', machineId: 'm1', installationId: 'i1' },
    }, context);

    const operand = DatabaseReadStatementInputV1Schema.parse({
      operation: 'statement.run',
      mode: 'read',
      target,
      statement: {
        sql: 'SELECT $1::bytea AS payload',
        parameters: [{ type: 'binary', encoding: 'base64', value: Buffer.from(payload).toString('base64') }],
      },
    });

    let hexToStringCalls = 0;
    const realNumToString = Number.prototype.toString;
    const spy = vi.spyOn(Number.prototype, 'toString').mockImplementation(function (this: number, radix?: number) {
      if (radix === 16) hexToStringCalls += 1;
      return realNumToString.call(this, radix);
    });

    try {
      const result = await opened.connection.execute(operand, context.signal);
      expect(result).toMatchObject({ ok: true, operation: 'statement.run' });
      expect(capturedParam).toBe(expectedHex);
      expect(hexToStringCalls).toBe(0);
    } finally {
      spy.mockRestore();
      await opened.connection.close();
    }
  });

  it('precomputes expected annotation entries once during recoverBranch across 100 branches (100+ -> <=2 Object.entries calls)', async () => {
    const branches = Array.from({ length: 100 }, (_, index) => ({
      id: `br-${index}`,
      project_id: 'proj-1',
      parent_id: index === 99 ? undefined : 'br-main',
      init_source: 'parent-schema',
      name: 'Preview 17',
      current_state: 'ready',
      default: false,
      protected: false,
    }));
    const annotations: Record<string, unknown> = {};
    for (let i = 0; i < 99; i += 1) {
      annotations[`br-${i}`] = {
        object: { id: `br-${i}` },
        value: {
          'happier.environment': 'env-1',
          'happier.scm.kind': 'github',
          'happier.scm.deployment': 'https://github.com',
          'happier.scm.repository': 'org/repo',
          'happier.pullRequest': `other-${i}`,
        },
      };
    }
    annotations['br-99'] = {
      object: { id: 'br-99' },
      value: {
        'happier.environment': 'env-1',
        'happier.scm.kind': 'github',
        'happier.scm.deployment': 'https://github.com',
        'happier.scm.repository': 'org/repo',
        'happier.pullRequest': '17',
        'happier.sourceBranch': 'br-main',
      },
    };

    const http = createPluginHttpFixture({
      async request() {
        return {
          status: 200,
          headers: {},
          body: new TextEncoder().encode(JSON.stringify({ branches, annotations, pagination: {} })),
        };
      },
    });

    let objectEntriesCalls = 0;
    const realObjectEntries = Object.entries;
    const spy = vi.spyOn(Object, 'entries').mockImplementation(((targetObj: object) => {
      objectEntriesCalls += 1;
      return realObjectEntries(targetObj);
    }) as typeof Object.entries);

    try {
      const recovered = await createBranch({
        ...preparation,
        name: 'Preview 17',
        initialization: 'parent-schema',
        recover: true,
        correlation: {
          repository: { kind: 'github', deployment: 'https://github.com', repository: 'org/repo' },
          pullRequestId: '17',
        },
      }, { signal: new AbortController().signal, services: { http } });

      expect(recovered).toMatchObject({ status: 'provisioned', branchId: 'br-99', recovered: true });
      // BEFORE: >= 100 Object.entries() calls inside matches() across 100 branches.
      // AFTER: precomputed once before the branch scan (<= 2).
      expect(objectEntriesCalls).toBeLessThanOrEqual(2);
    } finally {
      spy.mockRestore();
    }
  });
});
