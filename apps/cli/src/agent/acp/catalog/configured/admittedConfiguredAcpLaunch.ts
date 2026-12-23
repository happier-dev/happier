import { z } from 'zod/mini';

import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { AcpBackendCapabilitiesV1Schema, AcpConfiguredRuntimeV1Schema } from '@happier-dev/protocol/acp/catalog/settingsV1';
import { listValueRefSecretIdsV1 } from '@happier-dev/protocol/valueRefs/valueRefV1';

import type { ResolvedConfiguredAcpBackend } from './resolveBackend';
import type { AcpLaunchResolution } from './resolveAcpLaunch';

const text = z.string().check(z.minLength(1));
const environment = z.record(z.string(), z.string());

/**
 * What a protected runner needs to compose a daemon-admitted Account ACP definition. The
 * daemon projects it under the requester's operation; it never carries `env`, `launch` or `auth`
 * (an env value can be a literal secret), so it may travel in the private runner bootstrap.
 */
export const ConfiguredAcpLaunchFactsV1Schema = lazyZodSchema(() => z.strictObject({
  definitionId: text,
  backendId: text,
  name: text,
  title: text,
  description: z.optional(z.string()),
  capabilities: AcpBackendCapabilitiesV1Schema,
  defaultMode: z.optional(text),
  defaultModel: z.optional(text),
  runtime: z.optional(AcpConfiguredRuntimeV1Schema),
  registryRuntime: z.optional(z.literal('goose')),
}));
export type ConfiguredAcpLaunchFactsV1 = z.infer<typeof ConfiguredAcpLaunchFactsV1Schema>;

/**
 * The daemon's resolved launch for that definition, including materialized Saved Secret values.
 * It stays in daemon memory and reaches the claimed runner only as an admitted fact at Open.
 */
export const ConfiguredAcpLaunchMaterialV1Schema = lazyZodSchema(() => z.strictObject({
  command: text,
  args: z.array(z.string()),
  env: environment,
  runtimeEnv: z.optional(environment),
  launchEnv: environment,
}));
export type ConfiguredAcpLaunchMaterialV1 = z.infer<typeof ConfiguredAcpLaunchMaterialV1Schema>;

/** The daemon-admitted result of one configured ACP resolution under the requester. */
export type AdmittedConfiguredAcpLaunch = Readonly<{
  facts: ConfiguredAcpLaunchFactsV1;
  material: ConfiguredAcpLaunchMaterialV1;
  /** Values that came from Saved Secret references, for the launch's transcript redaction lease. */
  secretValues: readonly string[];
}>;

export function projectConfiguredAcpLaunchFacts(definitionId: string, backend: ResolvedConfiguredAcpBackend): ConfiguredAcpLaunchFactsV1 {
  return ConfiguredAcpLaunchFactsV1Schema.parse({
    definitionId, backendId: backend.backendId, name: backend.name, title: backend.title,
    ...(backend.description ? { description: backend.description } : {}),
    capabilities: backend.capabilities,
    ...(backend.defaultMode ? { defaultMode: backend.defaultMode } : {}),
    ...(backend.defaultModel ? { defaultModel: backend.defaultModel } : {}),
    ...(backend.runtime ? { runtime: backend.runtime } : {}),
    ...(backend.registryRuntime ? { registryRuntime: backend.registryRuntime } : {}),
  });
}

export function projectConfiguredAcpLaunchMaterial(
  resolved: Extract<AcpLaunchResolution, { kind: 'ready' }>,
  launchEnv: Readonly<Record<string, string>>,
): ConfiguredAcpLaunchMaterialV1 {
  return {
    command: resolved.command, args: [...resolved.args], env: { ...resolved.env },
    ...(resolved.runtimeEnv ? { runtimeEnv: { ...resolved.runtimeEnv } } : {}),
    launchEnv: { ...launchEnv },
  };
}

/** Only values materialized from Saved Secret references join the redaction lease. */
export function listConfiguredAcpLaunchSecretValues(
  backend: Pick<ResolvedConfiguredAcpBackend, 'env'>,
  launchEnv: Readonly<Record<string, string>>,
): readonly string[] {
  return Object.entries(backend.env)
    .filter(([key, value]) => listValueRefSecretIdsV1(value).length > 0 && (launchEnv[key] ?? '').length > 0)
    .map(([key]) => launchEnv[key]!);
}
