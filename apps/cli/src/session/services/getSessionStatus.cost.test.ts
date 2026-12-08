import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { MachinesAgentsListOutputSchema } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import type { TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { getSessionStatus } from './getSessionStatus';

beforeEach(() => {
  vi.spyOn(axios, 'patch').mockResolvedValue({ status: 400, data: {} });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('getSessionStatus cost contract', () => {
  it('opens rawSession.metadata only once instead of 3 times across presentation, ownerMetadata, and summary', async () => {
    const sessionId = 'c123456789012345678901234';
    const rawMetadataJson = JSON.stringify({
      machineId: 'machine-1',
      flavor: 'codex',
      path: '/workspace',
      name: 'Perf Session',
    });
    const row = createSessionRecordFixture({
      id: sessionId,
      active: true,
      encryptionMode: 'plain',
      metadata: rawMetadataJson,
    });

    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: row } };
      throw new Error(`Unexpected HTTP read ${path}`);
    });

    const originalJsonParse = JSON.parse;
    let metadataJsonParseCount = 0;
    const parseSpy = vi.spyOn(JSON, 'parse').mockImplementation((text, reviver) => {
      if (text === rawMetadataJson) metadataJsonParseCount += 1;
      return originalJsonParse(text, reviver);
    });

    try {
      const result = await getSessionStatus({
        credentials: { token: 'token', encryption: null },
        idOrPrefix: sessionId,
        live: false,
        resolveAuthorizationHeaders: () => ({ Authorization: 'Bearer token' }),
      });

      expect(result.ok).toBe(true);
      // Previously opened metadata 3 times (readSessionPresentationContent + tryDecryptSessionOwnerMetadataView + summarizeSessionRecord).
      // With readSessionMetadataViews + summarizeSessionRowWithMetadata, metadata is opened ONCE.
      expect(metadataJsonParseCount).toBe(1);
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('overlaps independent acceptedWorkspace, readiness inventory, team provider resources, and credential checks concurrently', async () => {
    const sessionId = 'c123456789012345678901234';
    const team = { teamId: 'team-1', resourceId: 'res-1', deliveryMode: 'brokered' } as const;
    const row = createSessionRecordFixture({
      id: sessionId,
      active: false,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        machineId: 'machine-1',
        flavor: 'codex',
        path: '/workspace',
        modelSelectionIntentV2: {
          v: 2,
          updatedAt: 10,
          ref: {
            source: 'team_resource',
            ...team,
            expectedResourceRevision: 1,
            agentTargetKey: 'agent:happier.agent.codex/codex',
            modelId: 'model-1',
          },
        },
      }),
      acceptedTeamCredentialBinding: { v: 1, slot: { kind: 'provider_model' }, ...team, expectedResourceRevision: 1 },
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

    let activeConcurrent = 0;
    let maxConcurrent = 0;
    const trackConcurrency = async <T,>(fn: () => Promise<T>): Promise<T> => {
      activeConcurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, activeConcurrent);
      try {
        await new Promise((resolve) => setTimeout(resolve, 25));
        return await fn();
      } finally {
        activeConcurrent -= 1;
      }
    };

    const inventory = MachinesAgentsListOutputSchema.parse({
      items: [{
        agentId: 'codex',
        title: 'Codex',
        installed: true,
        version: null,
        latestVersion: null,
        update: { supported: false, command: null },
        signIn: { status: 'signedOut', loginSupport: 'login_terminal' },
        platform: { supported: true },
        dependencies: [],
        install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null },
      }],
    });
    const resource: TeamCredentialResourceCatalogEntryV1 = {
      id: team.resourceId,
      teamId: team.teamId,
      resourceRevision: 1,
      displayName: null,
      sourceOwnerDisplayName: null,
      readiness: { kind: 'available' },
      recoveryAction: null,
      mayBroker: true,
      mayReceiveDirect: false,
      allowedRoutes: ['brokered'],
      directMaterialState: 'never_delivered',
      sessionUsePolicy: null,
      sourcePresentation: null,
      providerModels: [],
      connectedServiceSelections: [],
    };

    const result = await getSessionStatus({
      credentials: { token: 'token', encryption: null },
      idOrPrefix: sessionId,
      live: false,
      readiness: true,
      includeAcceptedWorkspace: true,
      resolveAuthorizationHeaders: () => ({ Authorization: 'Bearer token' }),
      readAcceptedWorkspaceContext: () => trackConcurrency(async () => ({ projectContextSource: { kind: 'unavailable' as const } })),
      readReadinessInventory: () => trackConcurrency(async () => inventory),
      readReadinessTeamProviderResources: () => trackConcurrency(async () => [resource]),
    });

    expect(result.ok).toBe(true);
    // Previously workspace -> inventory -> teamProviderResources ran sequentially (maxConcurrent === 1).
    // Independent IO must overlap concurrently (maxConcurrent >= 2).
    expect(maxConcurrent).toBeGreaterThanOrEqual(2);
  });
});
