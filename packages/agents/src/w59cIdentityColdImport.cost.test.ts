import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  normalizeBundledAgentRoutingId,
  resolveBundledAgentIdFromContributionIdentity,
} from './agentRoutingIdentity.js';
import {
  resolveAgentExecutionTargetFromSessionMetadata,
  resolveAgentIdFromSessionMetadata,
  resolveSessionMetadataAgentIdentity,
} from './resolveAgentIdFromSessionMetadata.js';
import { resolveSessionModeKind } from './sessionModes.js';
import { buildConfiguredAcpAgentSelectionV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';

const HERE = dirname(fileURLToPath(import.meta.url));

describe('W59-C @happier-dev/agents identity & sessionModes cold-import & hot-path cost contracts', () => {
  it('decouples agentRoutingIdentity, resolveAgentIdFromSessionMetadata, and sessionModes from heavy protocol monoliths', () => {
    const routingSrc = readFileSync(resolve(HERE, 'agentRoutingIdentity.ts'), 'utf8');
    expect(routingSrc).not.toMatch(/resolveAgentIdFromSessionMetadata/);

    const metadataSrc = readFileSync(resolve(HERE, 'resolveAgentIdFromSessionMetadata.ts'), 'utf8');
    expect(metadataSrc).not.toMatch(/from\s+['"]@happier-dev\/protocol\/sessions\/creation\/sessionCreationCorrespondenceV1['"]/);
    expect(metadataSrc).not.toMatch(/from\s+['"]\.\/types\.js['"]/);

    const sessionModesSrc = readFileSync(resolve(HERE, 'sessionModes.ts'), 'utf8');
    expect(sessionModesSrc).not.toMatch(/from\s+['"]@happier-dev\/protocol\/sessions\/metadata\/sessionMetadataSchemasV1['"]/);
    expect(sessionModesSrc).not.toMatch(/import\s+\{[^}]*AGENT_IDS[^}]*\}\s+from\s+['"]\.\/types\.js['"]/);
    expect(sessionModesSrc).not.toMatch(/from\s+['"]\.\/session\/state\/bindings\/intent\.js['"]/);
    expect(sessionModesSrc).toMatch(/from\s+['"]\.\/session\/state\/bindings\/sessionModeIntent\.js['"]/);

    const customAcpSrc = readFileSync(resolve(HERE, 'compat/customAcp.ts'), 'utf8');
    expect(customAcpSrc).not.toMatch(/import\s+\{[^}]*isBundledAgentId[^}]*\}\s+from\s+['"]\.\.\/types\.js['"]/);

    const flavorSrc = readFileSync(resolve(HERE, 'resolveAgentIdFromFlavor.ts'), 'utf8');
    expect(flavorSrc).not.toMatch(/import\s+\{[^}]*AGENT_IDS[^}]*\}\s+from\s+['"]\.\/types\.js['"]/);
  });

  it('resolveAgentIdFromSessionMetadata skips scanning all 25 vendor-resume-key metadata fields when runtimeDescriptorV1 or flavor already decides identity', () => {
    const readKeys: string[] = [];
    const trackedDeclared = new Proxy(
      { runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {} }, claudeSessionId: 'stale-claude' },
      {
        get(target, prop, receiver) {
          if (typeof prop === 'string') readKeys.push(prop);
          return Reflect.get(target, prop, receiver);
        },
      },
    );
    expect(resolveAgentIdFromSessionMetadata(trackedDeclared)).toBe('codex');
    expect(readKeys.filter((k) => k.endsWith('SessionId'))).toEqual([]);

    const flavorReadKeys: string[] = [];
    const trackedFlavor = new Proxy(
      { flavor: 'claude', codexSessionId: 'stale-codex' },
      {
        get(target, prop, receiver) {
          if (typeof prop === 'string') flavorReadKeys.push(prop);
          return Reflect.get(target, prop, receiver);
        },
      },
    );
    expect(resolveAgentIdFromSessionMetadata(trackedFlavor, null)).toBe('claude');
    expect(flavorReadKeys.filter((k) => k.endsWith('SessionId'))).toEqual([]);
  });

  it('preserves sessionModes V2, V1, and legacy acpSessionModesV1/provider parity without sessionMetadataSchemasV1', () => {
    expect(resolveSessionModeKind({
      flavor: 'claude',
      sessionModesV2: {
        v: 2,
        agentId: 'claude',
        updatedAt: 10,
        currentModeId: 'plan',
        availableModes: [{ id: 'plan', name: 'Plan' }],
        retiredExtraField: true,
      },
    } as never)).toBe('plan');

    // Legacy acpSessionModesV1 with predecessor `provider` key
    expect(resolveSessionModeKind({
      flavor: 'claude',
      acpSessionModesV1: {
        v: 1,
        provider: 'claude',
        updatedAt: 10,
        currentModeId: 'plan',
        availableModes: [{ id: 'plan', name: 'Plan' }],
      },
    } as never)).toBe('plan');

    // Mismatched agentId fails closed
    expect(resolveSessionModeKind({
      flavor: 'claude',
      sessionModesV2: {
        v: 2,
        agentId: 'codex',
        updatedAt: 10,
        currentModeId: 'plan',
        availableModes: [{ id: 'plan', name: 'Plan' }],
      },
    } as never)).toBeNull();

    // Null currentModeId in V2 returns null (does not fall back to V1)
    expect(resolveSessionModeKind({
      flavor: 'claude',
      sessionModesV2: {
        v: 2,
        agentId: 'claude',
        updatedAt: 20,
        currentModeId: null,
        availableModes: [{ id: 'plan', name: 'Plan' }],
      },
      sessionModesV1: {
        v: 1,
        agentId: 'claude',
        updatedAt: 10,
        currentModeId: 'plan',
        availableModes: [{ id: 'plan', name: 'Plan' }],
      },
    } as never)).toBeNull();
  });

  it('preserves canonical birth resolution, legacy 0.2 configuredAcpBackend stored reads, and fail-closed rejection', () => {
    const tag = deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'w59c-birth-parity' });
    const fullCorrespondence = buildSessionCreationCorrespondence({
      identity: { sessionCreationTag: tag },
      recipe: {
        execution: { machineId: 'machine-1', directory: { kind: 'path', path: '/tmp' } },
        organization: { folderId: null, tagIds: [] },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.ohmypi', localId: 'ohmypi' } },
      },
    });

    const bundledBirth = { sessionCreationCorrespondenceV1: fullCorrespondence };
    expect(resolveSessionMetadataAgentIdentity(bundledBirth)).toMatchObject({ agentId: 'ohMyPi', basis: 'birth' });
    expect(resolveAgentExecutionTargetFromSessionMetadata(bundledBirth)).toEqual({
      kind: 'agent',
      identity: { pluginId: 'happier.agent.ohmypi', localId: 'ohmypi' },
    });

    const legacyConfiguredBirth = {
      sessionCreationCorrespondenceV1: {
        ...fullCorrespondence,
        recipe: {
          ...fullCorrespondence.recipe,
          agentTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
        },
      },
    };
    expect(resolveAgentExecutionTargetFromSessionMetadata(legacyConfiguredBirth)).toEqual(
      buildConfiguredAcpAgentSelectionV1('review-bot').agentTarget,
    );

    expect(resolveAgentIdFromSessionMetadata({
      sessionCreationCorrespondenceV1: { ...fullCorrespondence, v: 2 },
    })).toBeNull();
    expect(resolveAgentIdFromSessionMetadata({
      sessionCreationCorrespondenceV1: { ...fullCorrespondence, sessionCreationTag: 'not-a-tag' },
    })).toBeNull();
    expect(resolveAgentIdFromSessionMetadata({
      sessionCreationCorrespondenceV1: {
        ...fullCorrespondence,
        recipe: { ...fullCorrespondence.recipe, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' } } },
      },
    })).toBeNull();

    expect(resolveBundledAgentIdFromContributionIdentity({ pluginId: 'happier.agent.ohmypi', localId: 'ohmypi' })).toBe('ohMyPi');
    expect(normalizeBundledAgentRoutingId('happier.agent.ohmypi/ohmypi')).toBe('ohMyPi');
  });
});
