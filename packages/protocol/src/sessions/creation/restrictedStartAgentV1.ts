import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { AcpCatalogDefinitionV1Schema, type AcpCatalogDefinitionV1 } from '../../acp/catalog/catalogSchemasV1.js';
import { listValueRefSecretIdsV1, resolveValueRefPlaintextV1, type ValueRefV1 } from '../../valueRefs/valueRefV1.js';
import { SECRET_ENVIRONMENT_VARIABLE_NAME_PATTERN } from '../../profiles/environmentVariables.js';

/** A secret typed in as text, not picked from the Saved Secrets. */
export function isPlainTextSecretV1(name: string, value: ValueRefV1): boolean {
  return SECRET_ENVIRONMENT_VARIABLE_NAME_PATTERN.test(name)
    && (value.t === 'literal' ? value.v !== '' : value.t === 'template' && listValueRefSecretIdsV1(value).length === 0);
}

const holdsSecret = (name: string, value: ValueRefV1) => listValueRefSecretIdsV1(value).length > 0 || isPlainTextSecretV1(name, value);

/** A person's own Agent as it goes to another person's computer: how it starts, without a secret or a reference to one. */
export const RestrictedStartAgentV1Schema = lazyZodSchema(() => AcpCatalogDefinitionV1Schema.check(z.refine(
  ({ env }) => !Object.entries(env).some(([name, value]) => holdsSecret(name, value)), 'Start values carry no secret value')));

/** The same Agent for a Run, which has no grants of its own: its secrets lie beside it in the Run's sealed content. */
export const RunOwnAgentV1Schema = lazyZodSchema(() => z.strictObject({
  definition: RestrictedStartAgentV1Schema,
  secretEnvironment: z.optional(z.record(z.string().check(z.minLength(1)), z.string())),
}));
export type RunOwnAgentV1 = Readonly<z.infer<typeof RunOwnAgentV1Schema>>;

/** Takes the variables that hold a secret out of the Agent. */
export function splitStartAgentSecretsV1(definition: AcpCatalogDefinitionV1): Readonly<{ agent: AcpCatalogDefinitionV1; secrets: ReadonlyMap<string, ValueRefV1> }> {
  const variables = Object.entries(definition.env);
  return { agent: { ...definition, env: Object.fromEntries(variables.filter(([name, value]) => !holdsSecret(name, value))) },
    secrets: new Map(variables.filter(([name, value]) => holdsSecret(name, value))) };
}

/** What those variables hold now, or the first that can't go along. `sendable`: the secret is this person's own, or that computer is. */
export async function readStartAgentSecretsV1(secrets: ReadonlyMap<string, ValueRefV1>,
  readSavedSecretValues: (refs: readonly string[]) => Promise<ReadonlyMap<string, Readonly<{ value: string; sendable: boolean }>>>):
  Promise<Readonly<{ ok: true; environment: Readonly<Record<string, string>> }>
    | Readonly<{ ok: false; name: string; reason: 'belongs_to_somebody_else' | 'unavailable' }>> {
  const refs = new Set([...secrets.values()].flatMap(listValueRefSecretIdsV1));
  const values = refs.size > 0 ? await readSavedSecretValues([...refs]) : null;
  const environment: Record<string, string> = {};
  for (const [name, ref] of secrets) {
    const value = resolveValueRefPlaintextV1(ref, secretId => values?.get(secretId)?.value ?? null);
    if (listValueRefSecretIdsV1(ref).some(secretId => values?.get(secretId)?.sendable === false)) return { ok: false, name, reason: 'belongs_to_somebody_else' };
    if (value === null) return { ok: false, name, reason: 'unavailable' };
    environment[name] = value;
  }
  return { ok: true, environment };
}
