import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { generateConnectedServiceMaterializationIdentityV1 as generateMaterializationIdentity } from '@happier-dev/agents/session/state/metadataWriters';

import { ConnectedServiceMaterializationIdentityV1Schema, readConnectedServiceMaterializationIdentityV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/connectedServiceMaterializationIdentityV1';
import type { ConnectedServiceMaterializationIdentityV1 } from '@happier-dev/protocol';

import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import {
  HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY,
  parseSessionConnectedServiceMaterializationIdentityJson,
  serializeSessionConnectedServiceMaterializationIdentityForEnv,
} from '@/agent/runtime/sessionConnectedServiceMaterializationIdentityEnv';

type SpawnOptionsWithMaterializationIdentity = SpawnSessionOptions & Readonly<{
  connectedServiceMaterializationIdentityV1?: unknown;
}>;

export function readConnectedServiceMaterializationIdentityFromSpawnOptions(
  options: SpawnSessionOptions | null | undefined,
): ConnectedServiceMaterializationIdentityV1 | null {
  if (!options) return null;
  const candidate = options as SpawnOptionsWithMaterializationIdentity;
  const parsed = ConnectedServiceMaterializationIdentityV1Schema.safeParse(
    candidate.connectedServiceMaterializationIdentityV1,
  );
  return parsed.success ? parsed.data : null;
}

export function readConnectedServiceMaterializationIdentityFromEnvironment(
  env: Readonly<Record<string, string | undefined>> | null | undefined,
): ConnectedServiceMaterializationIdentityV1 | null {
  if (!env) return null;
  return parseSessionConnectedServiceMaterializationIdentityJson(
    env[HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY] ?? null,
  );
}

export function readConnectedServiceMaterializationIdentityFromMetadata(
  metadata: unknown,
): ConnectedServiceMaterializationIdentityV1 | null {
  return readConnectedServiceMaterializationIdentityV1FromMetadata(metadata);
}

/** An admitted materialization identity keeps the existing native home across resumes. */
export function resolveSessionMaterializationKey(
  identity: ConnectedServiceMaterializationIdentityV1 | null,
  fallbackKey: string,
): string {
  return identity?.id ?? fallbackKey;
}

export function generateConnectedServiceMaterializationIdentityV1(params?: Readonly<{
  now?: () => number;
  randomBytes?: (length: number) => Uint8Array;
}>): ConnectedServiceMaterializationIdentityV1 {
  return generateMaterializationIdentity({ now: params?.now, randomBytes: params?.randomBytes ?? nodeRandomBytes });
}

export function resolveConnectedServiceMaterializationIdentityForSpawn(params: Readonly<{
  options: SpawnSessionOptions;
  previousMaterializationKey?: string;
  now?: () => number;
  randomBytes?: (length: number) => Uint8Array;
}>): ConnectedServiceMaterializationIdentityV1 {
  const kept = readConnectedServiceMaterializationIdentityFromSpawnOptions(params.options)
    ?? readConnectedServiceMaterializationIdentityFromEnvironment(params.options.environmentVariables);
  if (kept) return kept;

  const minted = generateConnectedServiceMaterializationIdentityV1({ now: params.now, randomBytes: params.randomBytes });
  if (params.previousMaterializationKey === undefined) return minted;
  // A scoped Session without a connected account already has a private Agent home at this key.
  const previous = ConnectedServiceMaterializationIdentityV1Schema.safeParse({ ...minted, id: params.previousMaterializationKey });
  return previous.success ? previous.data : minted;
}

export function withConnectedServiceMaterializationIdentityEnv(
  env: Readonly<Record<string, string>> | null | undefined,
  identity: ConnectedServiceMaterializationIdentityV1,
): Record<string, string> {
  const serialized = serializeSessionConnectedServiceMaterializationIdentityForEnv(identity);
  return {
    ...(env ?? {}),
    ...(serialized
      ? { [HAPPIER_SESSION_CONNECTED_SERVICE_MATERIALIZATION_IDENTITY_ENV_KEY]: serialized }
      : {}),
  };
}
