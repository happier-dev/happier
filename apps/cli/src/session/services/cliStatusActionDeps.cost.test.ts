import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { MachinesAgentsListOutputSchema } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createCliSessionStatusActionDeps } from './cliStatusActionDeps';

beforeEach(() => {
  vi.spyOn(axios, 'patch').mockResolvedValue({ status: 400, data: {} });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('cliStatusActionDeps credential readiness cost contract', () => {
  it('queries exact resourceId in 1 call (not N-page whole-inventory scan) and overlaps daemon describe + team credential read', async () => {
    const sessionId = 'c123456789012345678901234';
    const targetResourceId = 'res-page-20';
    const row = createSessionRecordFixture({
      id: sessionId,
      active: false,
      encryptionMode: 'plain',
      metadata: JSON.stringify({ machineId: 'machine-1', flavor: 'codex', path: '/workspace' }),
      effectiveAccess: {
        v: 1,
        level: 'owner',
        sources: [],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }),
      },
    });

    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: row } };
      if (path === '/v1/machines/machine-1') {
        return {
          status: 200,
          data: {
            machine: {
              id: 'machine-1',
              active: true,
              revokedAt: null,
              replacedByMachineId: null,
              access: {
                custodian: { accountId: 'owner', displayName: 'Owner' },
                role: 'manage',
                resourceMode: 'plain',
                accessState: 'ready',
              },
            },
          },
        };
      }
      throw new Error(`Unexpected HTTP read ${path}`);
    });

    let activeIo = 0;
    let maxConcurrentIo = 0;
    const enterIo = async () => {
      activeIo += 1;
      maxConcurrentIo = Math.max(maxConcurrentIo, activeIo);
      await new Promise((resolve) => setTimeout(resolve, 25));
      activeIo -= 1;
    };

    const entitledListCalls: Array<Record<string, unknown>> = [];
    const targetResource = {
      id: targetResourceId,
      teamId: 'team-big',
      resourceRevision: 3,
      displayName: 'Target',
      sourceOwnerDisplayName: null,
      readiness: { kind: 'available' as const },
      recoveryAction: null,
      mayBroker: true,
      mayReceiveDirect: false,
      allowedRoutes: ['brokered' as const],
      directMaterialState: 'never_delivered' as const,
      sessionUsePolicy: null,
      sourcePresentation: null,
      providerModels: [],
      connectedServiceSelections: [],
    };

    const homeDomainAction = vi.fn(async (req: any) => {
      await enterIo();
      if (req.actionId === 'teams.credentials.entitled.list') {
        entitledListCalls.push(req.input);
        if (req.input.resourceId === targetResourceId) {
          return { v: 1, teamId: 'team-big', resources: [targetResource], nextCursor: null };
        }
        // Unfiltered scan: 20 pages, target only on page 20
        const pageNum = req.input.cursor ? Number(req.input.cursor) : 1;
        if (pageNum < 20) {
          return { v: 1, teamId: 'team-big', resources: [], nextCursor: String(pageNum + 1) };
        }
        return { v: 1, teamId: 'team-big', resources: [targetResource], nextCursor: null };
      }
      throw new Error(`Unexpected homeDomainAction ${req.actionId}`);
    });

    const callMachineAction = vi.fn(async () => {
      await enterIo();
      return {
        protocolVersion: 1,
        projection: {
          v: 2,
          generation: 1,
          familiesById: {},
        },
      };
    });

    const deps = createCliSessionStatusActionDeps(
      {
        token: 'token',
        credentials: { token: 'token', encryption: null },
        mode: 'plain',
        ctx: null,
      } as any,
      {
        assertProjectRequesterCurrent: async () => {},
        callMachineAction: callMachineAction as any,
        callResolvedSessionRpc: async () => ({}),
        executionRunActionFailure: (code, message) => ({ ok: false, errorCode: code, error: message ?? code }),
        homeAccountId: 'owner',
        isSameActionHomeId: () => true,
        projectAccountAdmission: async () => null,
        projectHomeId: 'home-1',
        projectRowsAuthority: (() => ({})) as any,
        readServerFeaturesSnapshot: async () => undefined,
        resolveProjectHomeIdentity: async () => 'home-1',
        resolveServerRequestHeaders: () => ({ Authorization: 'Bearer token' }),
        withProjectHome: async (fn) => await fn(),
        machinesAgentsList: async () => MachinesAgentsListOutputSchema.parse({
          items: [{
            agentId: 'codex',
            title: 'Codex',
            installed: true,
            version: null,
            latestVersion: null,
            update: { supported: false, command: null },
            signIn: { status: 'signedIn', loginSupport: 'login_terminal' },
            platform: { supported: true },
            dependencies: [],
            install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null },
          }],
        }),
        readHomeDomainAction: () => homeDomainAction as any,
      },
    );

    const result = await deps.sessionStatusGet!({
      sessionId,
      live: false,
      readiness: true,
      operation: 'credential',
      credentialPurpose: { consumer: { pluginId: 'provider.test', localId: 'gateway' }, purpose: 'inference' },
      credentialTeamSelection: {
        teamId: 'team-big',
        selection: { kind: 'team_resource', resourceId: targetResourceId },
      } as any,
      context: { surface: 'cli' } as any,
    });

    expect((result as any).ok).toBe(true);
    // Must pass exact resourceId and complete in 1 call (NOT 20-page scan!)
    expect(entitledListCalls).toHaveLength(1);
    expect(entitledListCalls[0]).toMatchObject({ teamId: 'team-big', resourceId: targetResourceId });
    // Daemon projection describe and team credential read must overlap concurrently
    expect(maxConcurrentIo).toBeGreaterThanOrEqual(2);
  });
});
