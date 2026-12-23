import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { ProviderUnderTest } from '../types';
import { repoRootDir } from '../../paths';
import { listProviderSpecFiles } from '../presets/presets.mjs';
import {
  E2eCliProviderScenarioRegistryV1Schema,
  E2eCliProviderSpecV1Schema,
  type E2eCliProviderScenarioRegistryV1,
  type E2eCliProviderSpecV1,
} from '@happier-dev/protocol';

export type CliProviderSpecV1 = E2eCliProviderSpecV1;
export type CliProviderScenarioRegistryV1 = E2eCliProviderScenarioRegistryV1;

type ProviderSpecRecord = {
  entryName: string;
  e2eDir: string;
  specPath: string;
  spec: CliProviderSpecV1;
};

function resolveCoverageExpectation(
  scenariosRegistry: CliProviderScenarioRegistryV1,
): ProviderUnderTest['coverageExpectation'] {
  if (scenariosRegistry.coverageExpectation) {
    return scenariosRegistry.coverageExpectation;
  }

  return {
    providerLaneScope: 'declared-scenarios',
    defaultRuntimePath: 'provider-lane',
    appServerCoverage: 'not-applicable',
  };
}

async function readJsonFile(path: string, parseErrorLabel: string): Promise<unknown> {
  const raw = await readFile(path, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${parseErrorLabel}: ${path} (${message})`);
  }
}

function parseProviderSpecJson(params: {
  entryName: string;
  specPath: string;
  json: unknown;
}): CliProviderSpecV1 {
  const parsed = E2eCliProviderSpecV1Schema.safeParse(params.json);
  if (!parsed.success) {
    throw new Error(`Invalid providerSpec.json (${params.entryName}): ${parsed.error.message}`);
  }
  return parsed.data;
}

function parseScenarioRegistryJson(params: {
  entryName: string;
  json: unknown;
}): CliProviderScenarioRegistryV1 {
  const parsed = E2eCliProviderScenarioRegistryV1Schema.safeParse(params.json);
  if (!parsed.success) {
    throw new Error(`Invalid providerScenarios.json (${params.entryName}): ${parsed.error.message}`);
  }
  return parsed.data;
}

async function loadProviderSpecRecordsFromRoot(rootDir: string): Promise<ProviderSpecRecord[]> {
  return Promise.all(listProviderSpecFiles(rootDir).map(async ({ entryName, e2eDir, specPath }) => ({
    entryName,
    e2eDir,
    specPath,
    spec: parseProviderSpecJson({
      entryName,
      specPath,
      json: await readJsonFile(specPath, `Failed to parse providerSpec.json (${entryName})`),
    }),
  })));
}

export async function loadCliProviderSpecsFromRoot(rootDir: string): Promise<CliProviderSpecV1[]> {
  const records = await loadProviderSpecRecordsFromRoot(rootDir);
  const seen = new Set<string>();
  const specs: CliProviderSpecV1[] = [];
  for (const record of records) {
    if (seen.has(record.spec.id)) continue;
    seen.add(record.spec.id);
    specs.push(record.spec);
  }
  return specs;
}

export function loadCliProviderSpecs(): Promise<CliProviderSpecV1[]> {
  return loadCliProviderSpecsFromRoot(repoRootDir());
}

export async function loadProvidersFromCliSpecsFromRoot(rootDir: string): Promise<ProviderUnderTest[]> {
  const records = await loadProviderSpecRecordsFromRoot(rootDir);

  const providers: ProviderUnderTest[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    if (seen.has(record.spec.id)) continue;
    seen.add(record.spec.id);

    const scenariosPath = join(record.e2eDir, 'providerScenarios.json');
    if (!existsSync(scenariosPath)) {
      throw new Error(`Missing providerScenarios.json (${record.entryName}): ${scenariosPath}`);
    }
    const scenariosJson = await readJsonFile(scenariosPath, `Failed to parse providerScenarios.json (${record.entryName})`);
    const scenariosRegistry = parseScenarioRegistryJson({ entryName: record.entryName, json: scenariosJson });
    const spec = record.spec;

    providers.push({
      id: spec.id,
      enableEnvVar: spec.enableEnvVar,
      protocol: spec.protocol,
      traceProvider: spec.traceProvider,
      coverageExpectation: resolveCoverageExpectation(scenariosRegistry),
      requiredEnv: spec.requiredEnv,
      auth: spec.auth,
      permissions: spec.permissions,
      scenarioRegistry: scenariosRegistry,
      requiresBinaries: spec.requiredBinaries,
      cli: spec.cli,
    });
  }

  return providers;
}

export function loadProvidersFromCliSpecs(): Promise<ProviderUnderTest[]> {
  return loadProvidersFromCliSpecsFromRoot(repoRootDir());
}
