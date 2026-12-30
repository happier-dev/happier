import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { ProviderDiscoveryCandidateV1Schema, createProviderDiscoveryCandidateIdV1 } from '@happier-dev/protocol/providers/detection/v1';
import { normalizeProviderEndpointUrlSyntax } from '@happier-dev/protocol/providers/safety/url';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { areProviderContributionKeysEqualV1 } from '@happier-dev/protocol/providers/contribution-identity';
import type { ProviderDiscoveryCandidateV1 } from '@happier-dev/protocol';
import type { DaemonProviderConnectionViewV1 } from '@happier-dev/protocol/rpc/providers';

import { resolveLocalServiceDialHost } from '@/daemon/local/services/inventory/dialHost';
import type { NormalizedLocalServiceInventorySnapshot } from '@/daemon/local/services/inventory/scanner';
import type { ProviderContributionRegistryView } from '@/providers/registry';
import { resolveHomeDirFromEnvironment } from '@/utils/path/expandHomeDirPath';

export type ProviderDiscoveryConnectionEndpointView = Readonly<{
  endpointTemplateId: string;
  baseUrl: DaemonProviderConnectionViewV1['endpoints'][number]['baseUrl'];
}>;

export type ProviderDiscoveryConnectionView = Readonly<{
  connectionId: string;
  contributionKey: string | null;
  role: 'default' | 'named';
  deployment: Readonly<{ kind: 'external' | 'managedLocal' }>;
  endpoints: readonly ProviderDiscoveryConnectionEndpointView[];
}>;

type CommandTokens = Readonly<{ executableBasename: string; argv: readonly string[] }>;

function tokenizeCommand(command: string): readonly string[] {
  if (command.length === 0) return [];
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index];
    if (quote) {
      if (character === quote) quote = null;
      else current += character;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (/\s/u.test(character ?? '')) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += character;
  }
  if (current) tokens.push(current);
  return tokens;
}

function commandTokens(command: string): CommandTokens | null {
  const tokens = tokenizeCommand(command);
  const executable = tokens[0];
  if (!executable) return null;
  const basename = executable.split(/[\\/]/u).at(-1);
  if (!basename) return null;
  return { executableBasename: basename.toLowerCase(), argv: tokens.slice(1) };
}

function matchesArgv(
  argv: readonly string[],
  rule: Readonly<{ mode: 'containsAll' | 'orderedSubsequence'; tokens: readonly string[] }> | undefined,
): boolean {
  if (!rule) return true;
  if (rule.mode === 'containsAll') return rule.tokens.every((token) => argv.includes(token));
  let cursor = 0;
  for (const token of argv) {
    if (token === rule.tokens[cursor]) cursor += 1;
    if (cursor === rule.tokens.length) return true;
  }
  return false;
}

function buildCandidateUrl(input: Readonly<{
  declaredUrl: string;
  observedHost: string;
  observedPort: number;
}>): string | null {
  try {
    const url = new URL(input.declaredUrl);
    url.hostname = input.observedHost.includes(':') ? `[${input.observedHost}]` : input.observedHost;
    url.port = String(input.observedPort);
    return normalizeProviderEndpointUrlSyntax(url.toString(), { allowQuery: false }).normalizedUrl;
  } catch {
    return null;
  }
}

function connectionState(input: Readonly<{
  contributionKey: string;
  endpointTemplateId: string;
  normalizedEndpointUrl: string;
  connections: readonly ProviderDiscoveryConnectionView[];
}>): ProviderDiscoveryCandidateV1['connection'] {
  const sameContribution = input.connections.filter((connection) =>
    connection.contributionKey !== null
    && areProviderContributionKeysEqualV1(connection.contributionKey, input.contributionKey));
  const exact = sameContribution.find((connection) => connection.deployment.kind === 'external'
    && connection.endpoints.some((endpoint) => endpoint.endpointTemplateId === input.endpointTemplateId
      && endpoint.baseUrl === input.normalizedEndpointUrl));
  if (exact) return { status: 'matched', connectionId: ProviderConnectionIdSchema.parse(exact.connectionId) };
  return sameContribution.some((connection) => connection.role === 'default')
    ? { status: 'requires_named_connection' }
    : { status: 'enable_default' };
}

async function readDeclaredLocalJsonPort(input: Readonly<{
  relativePath: string;
  homeDir: string;
}>): Promise<number | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(input.homeDir, input.relativePath), 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const property = Object.getOwnPropertyDescriptor(parsed, 'port');
    if (!property || !property.enumerable || !('value' in property)
      || typeof property.value !== 'number' || !Number.isInteger(property.value)
      || property.value < 1 || property.value > 65535) return null;
    return property.value;
  } catch {
    return null;
  }
}

export async function projectProviderDiscoveryCandidates(input: Readonly<{
  snapshot: NormalizedLocalServiceInventorySnapshot;
  registry: ProviderContributionRegistryView;
  connections?: readonly ProviderDiscoveryConnectionView[];
  homeDir?: string;
}>): Promise<readonly ProviderDiscoveryCandidateV1[]> {
  const connections = input.connections ?? [];
  const candidates: ProviderDiscoveryCandidateV1[] = [];
  for (const [contributionKey, contribution] of input.registry.providersByContributionKey) {
    const discovery = contribution.definition.discovery;
    if (!discovery) continue;
    const endpointTemplate = contribution.definition.endpointTemplates.find(
      (endpoint) => endpoint.id === discovery.availabilityProbe.endpointTemplateId,
    );
    const declaredUrl = endpointTemplate?.localUrlCandidates?.[0];
    if (!endpointTemplate || !declaredUrl) continue;
    const executableBasenames = new Set(discovery.listener.executableBasenames.map((entry) => entry.toLowerCase()));
    const observedEntries: Array<Readonly<{
      entry: NormalizedLocalServiceInventorySnapshot['entries'][number];
      evidence: ProviderDiscoveryCandidateV1['evidence'];
      host: string;
    }>> = [];
    const ipv4WildcardHostsByPort = new Map<number, string>();
    for (const entry of input.snapshot.entries) {
      if (entry.state !== 'listening') continue;
      const process = entry.provenance?.process;
      let evidence: ProviderDiscoveryCandidateV1['evidence'] | null = null;
      if (process) {
        const command = entry.listenerCommand && commandTokens(entry.listenerCommand);
        if (!command || !executableBasenames.has(command.executableBasename)
          || !matchesArgv(command.argv, discovery.listener.argvMatch)) {
          continue;
        }
        evidence = { kind: 'attributed_listener' };
      } else if (discovery.listener.defaultPorts.includes(entry.port)) {
        evidence = { kind: 'default_port_hint' };
      }
      if (!evidence) continue;
      const host = resolveLocalServiceDialHost(entry.address);
      if (entry.address.kind === 'wildcard' && host === '127.0.0.1') ipv4WildcardHostsByPort.set(entry.port, host);
      observedEntries.push({ entry, evidence, host });
    }
    const localJsonPortSource = discovery.listener.localJsonPortSource;
    const configuredPort = localJsonPortSource
      && observedEntries.some(({ evidence }) => evidence.kind === 'attributed_listener')
      ? await readDeclaredLocalJsonPort({
          ...localJsonPortSource,
          homeDir: input.homeDir ?? resolveHomeDirFromEnvironment(),
        })
      : null;
    const matchingConfiguredListener = configuredPort !== null
      && observedEntries.some(({ entry, evidence }) => evidence.kind === 'attributed_listener' && entry.port === configuredPort);
    for (const { entry, evidence, host } of observedEntries) {
      if (matchingConfiguredListener && entry.port !== configuredPort) continue;
      const normalizedEndpointUrl = buildCandidateUrl({
        declaredUrl,
        observedHost: entry.address.kind === 'wildcard' ? ipv4WildcardHostsByPort.get(entry.port) ?? host : host,
        observedPort: entry.port,
      });
      if (!normalizedEndpointUrl) continue;
      candidates.push(ProviderDiscoveryCandidateV1Schema.parse({
        v: 1,
        machineId: input.snapshot.machineId,
        contributionKey,
        providerName: contribution.definition.name,
        endpointTemplateId: endpointTemplate.id,
        normalizedEndpointUrl,
        candidateId: createProviderDiscoveryCandidateIdV1({
          machineId: input.snapshot.machineId,
          contributionKey,
          endpointTemplateId: endpointTemplate.id,
          normalizedEndpointUrl,
        }),
        evidence,
        ownership: 'adopted',
        connection: connectionState({
          contributionKey,
          endpointTemplateId: endpointTemplate.id,
          normalizedEndpointUrl,
          connections,
        }),
      }));
    }
  }
  const byIdentity = new Map<string, ProviderDiscoveryCandidateV1>();
  for (const candidate of candidates) {
    const identity = JSON.stringify([
      candidate.machineId,
      candidate.contributionKey,
      candidate.normalizedEndpointUrl,
    ]);
    const previous = byIdentity.get(identity);
    if (!previous || (previous.evidence.kind === 'default_port_hint'
      && candidate.evidence.kind === 'attributed_listener')) {
      byIdentity.set(identity, candidate);
    }
  }
  return [...byIdentity.values()].sort((left, right) =>
    left.providerName.localeCompare(right.providerName)
      || left.normalizedEndpointUrl.localeCompare(right.normalizedEndpointUrl)
      || left.contributionKey.localeCompare(right.contributionKey));
}
