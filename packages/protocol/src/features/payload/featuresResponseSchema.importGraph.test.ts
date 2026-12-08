import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { FeaturesResponseSchema } from './featuresResponseSchema.js';

const PROTOCOL_SRC_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

function collectRuntimeRelativeImports(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, false);
  const resolved: string[] = [];

  for (const statement of source.statements) {
    let specifier: string | null = null;
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const clause = statement.importClause;
      if (clause?.isTypeOnly) continue;
      if (
        clause
        && !clause.name
        && clause.namedBindings
        && ts.isNamedImports(clause.namedBindings)
        && clause.namedBindings.elements.length > 0
        && clause.namedBindings.elements.every((element) => element.isTypeOnly)
      ) {
        continue;
      }
      specifier = statement.moduleSpecifier.text;
    } else if (
      ts.isExportDeclaration(statement)
      && statement.moduleSpecifier
      && ts.isStringLiteral(statement.moduleSpecifier)
      && !statement.isTypeOnly
    ) {
      if (
        statement.exportClause
        && ts.isNamedExports(statement.exportClause)
        && statement.exportClause.elements.length > 0
        && statement.exportClause.elements.every((element) => element.isTypeOnly)
      ) {
        continue;
      }
      specifier = statement.moduleSpecifier.text;
    }

    if (!specifier || !specifier.startsWith('.')) continue;
    let target = resolve(dirname(file), specifier.replace(/\.js$/u, '.ts'));
    if (!existsSync(target) && existsSync(target.replace(/\.ts$/u, '/index.ts'))) {
      target = target.replace(/\.ts$/u, '/index.ts');
    }
    if (existsSync(target)) {
      resolved.push(target);
    }
  }

  return resolved;
}

function collectReachableProtocolModules(entryFile: string): Set<string> {
  const visited = new Set<string>();
  const stack = [entryFile];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const next of collectRuntimeRelativeImports(current)) {
      if (!visited.has(next)) stack.push(next);
    }
  }
  return visited;
}

describe('FeaturesResponseSchema import graph boundary', () => {
  it('stays decoupled from the protocol action/workflow/deployment/plugin SCC', () => {
    const entryFile = fileURLToPath(new URL('./featuresResponseSchema.ts', import.meta.url));
    const reachable = collectReachableProtocolModules(entryFile);
    const reachableRelative = new Set(
      [...reachable].map((file) => relative(PROTOCOL_SRC_ROOT, file).replaceAll('\\', '/')),
    );

    const forbiddenHeavyModules = [
      'actions/externalActionApi.ts',
      'actions/operations/v1.ts',
      'actions/actionExecutionResult.ts',
      'machines/managed/actionsV1.ts',
      'machines/managed/providerFactsV1.ts',
      'workflows/workflowV1.ts',
      'deployments/deploymentActionsV1.ts',
      'daemon/contributionRegistryProjection.ts',
      'plugins/availability/v1.ts',
      'activity/live/remoteUpdates.ts',
      'browser/target/v1.ts',
      'browser/context/v1.ts',
      'browser/recording/v1.ts',
      'browser/automation/v1.ts',
      'local/services/actions/v1.ts',
      'local/services/public/v1.ts',
      'local/services/launcher/v1.ts',
      'teams/credentials/externalProviderApiV1.ts',
      'teams/credentials/resourceV1.ts',
      'teams/credentials/externalApiKeyV1.ts',
      'devices/simulator/operationsV1.ts',
      'devices/simulator/runtimeActionBacking.ts',
      'machines/peer/mediation/stream/v1.ts',
      'browser/diagnostics/v1.ts',
      'local/services/preview/diagnostics/v1.ts',
    ];

    const leaked = forbiddenHeavyModules.filter((mod) => reachableRelative.has(mod));
    expect(leaked).toEqual([]);
    // Previously 1,479 protocol TS modules (1,838 runtime ESM modules).
    // Keep the entire /v1/features schema closure bounded and lightweight (currently 134 TS modules).
    expect(reachableRelative.size).toBeLessThanOrEqual(150);
  });

  it('preserves capability parsing across extracted leaf schemas', () => {
    const parsed = FeaturesResponseSchema.parse({
      features: {},
      capabilities: {
        plugins: {
          uiArtifactHosting: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 },
        },
        browser: {
          viewTargets: { enabled: true, supportedTargetKinds: ['localServicePreview', 'externalUrl'] },
          context: { enabled: true, supportedContextKinds: ['browserPageReference', 'browserScreenshot'] },
          automation: {
            enabled: true,
            supportedActions: ['snapshot', 'click'],
            supportedFidelities: ['cdp'],
          },
          recording: {
            enabled: true,
            supportedCaptureKinds: ['cdpScreencast'],
            supportedRetentionClasses: ['preSend'],
          },
        },
        localServices: {
          launcher: { supportedSources: ['package_script', 'managed_service'] },
          actions: { supportedKinds: ['copy_url', 'open_preview', 'stop_managed'] },
          publicPreview: { enabled: true, allowedModes: ['people', 'secret_link'] },
        },
        teams: {
          credentialResources: {
            externalApi: { available: false, reason: 'feature_disabled' },
          },
        },
        guestCli: {
          source: 'public-release',
          line: '0.3',
          channel: 'stable',
        },
      },
    });

    expect(parsed.capabilities.plugins.uiArtifactHosting).toEqual({
      enabled: true,
      maxArtifactBytes: 1024,
      maxAccountBytes: 2048,
    });
    expect(parsed.capabilities.browser.viewTargets.supportedTargetKinds).toEqual([
      'localServicePreview',
      'externalUrl',
    ]);
    expect(parsed.capabilities.localServices.launcher.supportedSources).toEqual([
      'package_script',
      'managed_service',
    ]);
    expect(parsed.capabilities.teams?.credentialResources.externalApi).toEqual({
      available: false,
      reason: 'feature_disabled',
    });
    expect(parsed.capabilities.guestCli?.channel).toBe('stable');
  });
});
