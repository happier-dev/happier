import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { snapshotActivatedPluginRuntimeAuthority } from '@/plugins/runtime/lifecycle/activation/runtimeAuthority';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../../..');

describe('W58-D orchestration, MCP & session cold-import and runtime cost contracts', () => {
  it('severs @happier-dev/plugin-sdk root barrel from resolveRunnerMcpServers and session modules', () => {
    const pluginSdkCutFiles = [
      'apps/cli/src/mcp/runtime/resolveRunnerMcpServers.ts',
      'apps/cli/src/session/attachments/materializePluginSessionAttachment.ts',
      'apps/cli/src/session/composer/admitPluginSessionInputAttachmentsV1.ts',
      'apps/cli/src/session/composer/prepareComposerAttachmentDraftsForSendV1.ts',
      'apps/cli/src/session/services/executePluginSessionMessageAction.ts',
      'apps/cli/src/session/services/pluginSessionHandleCapabilities.ts',
      'apps/cli/src/session/services/pluginSessionsInventoryObservation.ts',
      'apps/cli/src/session/subagents/pluginSubagentsService.ts',
      'apps/cli/src/session/subagents/serverPluginSubagentDurableCustody.ts',
      'apps/cli/src/session/systemRecords/pluginSessionSystemRecordsService.ts',
      'apps/cli/src/session/external/configuredSourceMaterializer.ts',
      'apps/cli/src/session/external/contextualTakeoverAdmission.ts',
      'apps/cli/src/session/external/currentGlobalAuthorService.ts',
      'apps/cli/src/session/external/followFailureDiagnostic.ts',
      'apps/cli/src/session/external/followHostOperation.ts',
      'apps/cli/src/session/external/hostOperationOwner.ts',
      'apps/cli/src/session/external/pluginExternalSessionsAdapter.ts',
      'apps/cli/src/session/external/pluginOperationDurableKey.ts',
      'apps/cli/src/session/actions/externalSessions/managedSessionHookFiles.ts',
    ];
    for (const rel of pluginSdkCutFiles) {
      const src = readFileSync(resolve(repoRoot, rel), 'utf8');
      expect(src, `${rel} must not value-import @happier-dev/plugin-sdk root barrel`).not.toMatch(
        /^\s*import\s+(?!type\b)[^;]*?from\s+['"]@happier-dev\/plugin-sdk['"]/mu,
      );
    }
  });

  it('severs @happier-dev/agents and @happier-dev/protocol root barrels from daemon workflow & session control files', () => {
    const agentsCutFiles = [
      'apps/cli/src/daemon/workflows/invocationRecoveryObserver.ts',
      'apps/cli/src/daemon/workflows/workflowSessionStartup.ts',
      'apps/cli/src/session/actions/externalSessions/candidateAnnotations.ts',
      'apps/cli/src/session/actions/lifecycle/fork/attemptNativeForkOpen.ts',
      'apps/cli/src/session/agentTransition/multiProviderPoolTransitionSelection.ts',
      'apps/cli/src/session/agentTransition/sessionContinuationInspection.ts',
      'apps/cli/src/session/attach/resolveCliSessionAttachBackendId.ts',
      'apps/cli/src/session/catalogControls/sessionCatalogControlRouter.ts',
      'apps/cli/src/session/fork/backendTarget.ts',
      'apps/cli/src/session/goalControls/happierSessionGoalControlAdapter.ts',
      'apps/cli/src/session/goalControls/sessionGoalControlRouter.ts',
      'apps/cli/src/session/handoff/agentBundle/memberRuntime.ts',
    ];
    for (const rel of agentsCutFiles) {
      const src = readFileSync(resolve(repoRoot, rel), 'utf8');
      expect(src, `${rel} must not value-import @happier-dev/agents root barrel`).not.toMatch(
        /^\s*import\s+(?!type\b)[^;]*?from\s+['"]@happier-dev\/agents['"]/mu,
      );
    }

    const protocolCutFiles = [
      'apps/cli/src/daemon/workflows/createWorkflowCodeModeConnection.ts',
      'apps/cli/src/session/actions/externalSessions/managedSessionHookFiles.ts',
      'apps/server/sources/app/events/sessionDeliveryProjection.ts',
      'apps/server/sources/app/api/routes/actions/executeHomeAccountRead.ts',
    ];
    for (const rel of protocolCutFiles) {
      const src = readFileSync(resolve(repoRoot, rel), 'utf8');
      expect(src, `${rel} must not value-import @happier-dev/protocol root or actions barrel`).not.toMatch(
        /^\s*import\s+(?!type\b)[^;]*?from\s+['"]@happier-dev\/protocol(?:\/actions(?:\/actionSpecs)?)?['"]/mu,
      );
    }
  });

  it('hoists runtimeAuthority Zod schema to module scope and preserves sorted frozen snapshots', () => {
    const src = readFileSync(resolve(repoRoot, 'apps/cli/src/plugins/runtime/lifecycle/activation/runtimeAuthority.ts'), 'utf8');
    const fnIndex = src.indexOf('export function snapshotActivatedPluginRuntimeAuthority');
    const schemaIndex = src.indexOf('z.array(PluginRuntimeCapabilityFamilyV1Schema)');
    expect(fnIndex).toBeGreaterThan(0);
    expect(schemaIndex).toBeGreaterThan(0);
    expect(schemaIndex).toBeLessThan(fnIndex);

    const registry = {
      runtimeCapabilitiesByPluginId: new Map<string, ReadonlySet<string>>([
        ['plugin.test', new Set(['hooks', 'actions', 'resources'])],
      ]),
    };
    const snapshot = snapshotActivatedPluginRuntimeAuthority(registry, 'plugin.test');
    expect(snapshot?.runtimeCapabilities).toEqual(['actions', 'hooks', 'resources']);
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot?.runtimeCapabilities)).toBe(true);
  });

  it('hoists per-call Zod schemas out of machineControlLocality and agentExternalSessionsInvocation and parallelizes managed MCP relay registration', () => {
    const localitySrc = readFileSync(resolve(repoRoot, 'apps/cli/src/session/machineControlLocality.ts'), 'utf8');
    expect(localitySrc).not.toContain('z.object(ManagedWorkspaceAddressV2Schema.shape).parse(');

    const extSrc = readFileSync(resolve(repoRoot, 'apps/cli/src/session/external/agentExternalSessionsInvocation.ts'), 'utf8');
    expect(extSrc).not.toContain('parseSchema(z.strictObject({ removed: z.boolean() }))');
    expect(extSrc).not.toContain('parseSchema(z.strictObject({ roots: z.array(absolutePath) }))');

    const mcpSrc = readFileSync(resolve(repoRoot, 'apps/cli/src/mcp/runtime/resolveRunnerMcpServers.ts'), 'utf8');
    expect(mcpSrc).not.toMatch(/for\s*\(\s*const\s+name\s+of\s+customServers\.keys\(\)\s*\)\s*\{\s*if\s*\(onDemandNames\.has\(name\)\)\s*continue;\s*const\s+registration\s*=\s*await\s+register\(/s);
  });
});
