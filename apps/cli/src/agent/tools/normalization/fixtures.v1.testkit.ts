import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ToolNormalizationSourceV3 } from '@happier-dev/protocol';

import { readToolTraceFixtures } from '../trace/extractToolTraceFixtures';
import type { ToolTraceEvent } from '../trace/toolTraceEvent';

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function asToolNormalizationProtocol(protocol: string): ToolNormalizationSourceV3['protocol'] {
  return protocol === 'acp' ? 'acp' : 'native';
}

export function toolNormalizationSource(protocol: string, provider: string): ToolNormalizationSourceV3 {
  return { protocol: asToolNormalizationProtocol(protocol), agent: { pluginId: `happier.agent.${provider}`, localId: provider } };
}

export function toolNormalizationSourceForTrace(event: ToolTraceEvent): ToolNormalizationSourceV3 {
  return event.v === 2 ? event.source : toolNormalizationSource(event.protocol, event.provider ?? 'unknown');
}

const fixturePath = path.join(path.dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'tool-trace-fixtures.v1.json');

export function loadToolTraceFixture(filePath = fixturePath) {
  const fixtures = readToolTraceFixtures(JSON.parse(readFileSync(filePath, 'utf8')));
  if (!fixtures) throw new Error(`Invalid tool trace fixture: ${filePath}`);
  return fixtures;
}

export function firstFixtureEvent(fixtures: ReturnType<typeof loadToolTraceFixture>, key: string): ToolTraceEvent | null {
  return fixtures.examples[key]?.[0] ?? null;
}
