import { z } from '../../zodRuntimePolicy.js';
import { computeSha256HexDigest } from '../../crypto/canonicalDigest.js';

import { lazyZodSchema } from '../../lazyZodSchema.js';
import { PluginManifestV2LoadSchema } from '../manifest/load.js';
import { PluginUiArtifactDigestV1Schema, type PluginUiArtifactDigestV1 } from '../ui/artifactIntegrity.js';
import {
  PluginMachineMaterializationSnapshotV1Schema,
  PluginMachineMaterializationV1Schema,
  PluginMachineUiArtifactV1Schema,
  PluginReleaseFactsV1Schema,
  type PluginMachineUiArtifactV1,
  type PluginReleaseFactsV1,
  type PluginMachineMaterializationV1,
  type PluginMachineMaterializationSnapshotV1,
} from './v1.js';

function replaceReadFields<T>(schema: z.ZodMiniType<T>, fields: Readonly<Record<string, z.core.$ZodType>>): z.ZodMiniType<T> {
  const definition = (schema as unknown as z.core.$ZodTypes)._zod.def;
  if (definition.type !== 'object') throw new TypeError('Availability read projection requires an object schema.');
  const readDefinition = { ...definition, shape: { ...definition.shape, ...fields } };
  return z.core.clone(schema, readDefinition);
}

/** Read-only variants preserve the canonical output; new publication stays strict. */
export const PluginReleaseFactsV1LoadSchema: z.ZodMiniType<PluginReleaseFactsV1> = lazyZodSchema(() => (
  replaceReadFields(PluginReleaseFactsV1Schema, {
    normalizedManifest: PluginManifestV2LoadSchema,
  })
));

export const PluginMachineMaterializationV1LoadSchema: z.ZodMiniType<PluginMachineMaterializationV1> = lazyZodSchema(() => (
  replaceReadFields(PluginMachineMaterializationV1Schema, {
    declaredManifest: z.optional(PluginManifestV2LoadSchema),
  })
));

export const PluginMachineMaterializationSnapshotV1LoadSchema: z.ZodMiniType<PluginMachineMaterializationSnapshotV1> = lazyZodSchema(() => (
  replaceReadFields(PluginMachineMaterializationSnapshotV1Schema, {
    materializations: z.readonly(z.array(PluginMachineMaterializationV1LoadSchema)),
  })
));

/**
 * Admitted Machine UI-artifact lists of a decoded `materializations.read`: each
 * distinct list is validated once, frozen and shared by every row naming it.
 */
const admittedUiArtifactSets = new WeakSet<object>();

const PluginMachineUiArtifactSetV1Schema = lazyZodSchema(() => z.readonly(z.array(PluginMachineUiArtifactV1Schema)));

function admitUiArtifactSet(list: readonly PluginMachineUiArtifactV1[]): readonly PluginMachineUiArtifactV1[] {
  const admitted = Object.freeze(list.map(artifact => Object.freeze({ ...artifact })));
  admittedUiArtifactSets.add(admitted);
  return admitted;
}

/** True for a list this decoder admitted: immutable and safe to share without copying. */
export function isAdmittedPluginMachineUiArtifactSetV1(value: unknown): value is readonly PluginMachineUiArtifactV1[] {
  return typeof value === 'object' && value !== null && admittedUiArtifactSets.has(value);
}

const PluginMachineMaterializationV1ReadSchema: z.ZodMiniType<PluginMachineMaterializationV1> = lazyZodSchema(() => (
  replaceReadFields(PluginMachineMaterializationV1LoadSchema, {
    uiArtifacts: z.custom<readonly PluginMachineUiArtifactV1[]>(isAdmittedPluginMachineUiArtifactSetV1),
    uiArtifactSetDigest: z.optional(PluginUiArtifactDigestV1Schema),
  }).check(z.refine(value => value.uiArtifactSetDigest === undefined
    || (value.sourceClass === 'bundledFirstParty' && !value.portableRelease && value.uiArtifacts.length === 0),
  { path: ['uiArtifactSetDigest'], message: 'Only a bundled non-portable census row can defer its slots.' }))
));

/** Decoded snapshot rows reference admitted lists; no per-row list copy or re-validation. */
export const PluginMachineMaterializationSnapshotV1ReadSchema: z.ZodMiniType<PluginMachineMaterializationSnapshotV1> = lazyZodSchema(() => (
  replaceReadFields(PluginMachineMaterializationSnapshotV1Schema, {
    materializations: z.readonly(z.array(PluginMachineMaterializationV1ReadSchema)),
  })
));

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const PLUGIN_AVAILABILITY_COMPACT_CENSUS_MEDIA_TYPE = 'application/vnd.happier.plugin-availability-census-v1+json';
export const PLUGIN_AVAILABILITY_INCLUDE_INTENT_CENSUS_QUERY = 'includeIntentCensus';
export const PLUGIN_AVAILABILITY_INVENTORY_FORMAT_QUERY = 'inventoryFormat';
export const PLUGIN_AVAILABILITY_SHARED_INVENTORY_FORMAT = '2';

const artifactSlotIdentityFields = [
  'contributionId', 'artifactId', 'tier', 'platform', 'artifactDigest', 'hostUiApiRange',
] as const satisfies readonly (keyof PluginMachineUiArtifactV1)[];

/** Set identity is independent of report ordering and JSON object field order. */
function artifactSetIdentity(artifacts: readonly PluginMachineUiArtifactV1[]): string {
  const slots = artifacts.map(slot => JSON.stringify(artifactSlotIdentityFields.map(field => slot[field]))).sort();
  return JSON.stringify(slots);
}

function digestArtifactSetIdentity(
  identity: string,
  sha256Hex: (identity: string) => string = computeSha256HexDigest,
): PluginUiArtifactDigestV1 {
  return `sha256:${sha256Hex(identity)}`;
}

export function digestPluginMachineUiArtifactSetV1(artifacts: readonly PluginMachineUiArtifactV1[]): PluginUiArtifactDigestV1 {
  return digestArtifactSetIdentity(artifactSetIdentity(artifacts));
}

function sameOrderedArtifactSlotIdentities(
  left: readonly PluginMachineUiArtifactV1[],
  right: readonly PluginMachineUiArtifactV1[],
): boolean {
  return left.length === right.length && left.every((slot, index) => {
    const candidate = right[index]!;
    return artifactSlotIdentityFields.every(field => slot[field] === candidate[field]);
  });
}

const materializationReferenceFields = ['serverIdentityId', 'machineId', 'materializationId', 'observedAt'] as const;

/** Optional transport dictionaries. Expanded rows still cross the canonical snapshot schema. */
export const PluginAccountAvailabilityMaterializationsReadWireEnvelopeV1Schema = lazyZodSchema(() => z.looseObject({
  snapshots: z.readonly(z.array(z.unknown())),
  uiArtifactSets: z.optional(z.readonly(z.array(z.union([PluginMachineUiArtifactSetV1Schema, PluginUiArtifactDigestV1Schema])))),
  materializationTemplates: z.optional(z.readonly(z.array(z.record(z.string(), z.unknown()).check(
    z.refine(template => materializationReferenceFields.every(field => !Object.hasOwn(template, field))),
  )))),
}));

/**
 * Expands indexed rows with their shared artifact list and snapshot identity.
 * Explicit identities on older rows still pass through the snapshot check.
 * Inline lists are admitted on their own, and invalid indices fail admission.
 */
export function expandPluginAccountAvailabilitySnapshotsV1(
  wire: z.infer<typeof PluginAccountAvailabilityMaterializationsReadWireEnvelopeV1Schema>,
): Record<string, unknown> {
  const sets = (wire.uiArtifactSets ?? []).map(set => typeof set === 'string' ? set : admitUiArtifactSet(set));
  const emptySlots = admitUiArtifactSet([]);
  const { uiArtifactSets: _sets, materializationTemplates, ...fields } = wire;
  return { ...fields, snapshots: wire.snapshots.map(snapshot => !isRecord(snapshot) || !Array.isArray(snapshot.materializations) ? snapshot : {
    ...snapshot,
    materializations: snapshot.materializations.map((entry: unknown) => {
      let row = entry;
      if (materializationTemplates !== undefined) {
        if (!Array.isArray(entry) || entry.length !== 3) return null;
        const [index, materializationId, observedAt]: readonly unknown[] = entry;
        const template = typeof index === 'number' && Number.isSafeInteger(index) ? materializationTemplates[index] : undefined;
        if (!template) return null;
        row = { ...template, materializationId, observedAt };
      }
      if (!isRecord(row)) return row;
      if ('uiArtifactSet' in row) {
        const { uiArtifactSet, ...materialization } = row;
        const set = typeof uiArtifactSet === 'number' ? sets[uiArtifactSet] : undefined;
        return set ? {
          serverIdentityId: snapshot.serverIdentityId,
          machineId: snapshot.machineId,
          ...materialization,
          ...(typeof set === 'string'
            ? { uiArtifacts: emptySlots, uiArtifactSetDigest: set }
            : { uiArtifacts: set }),
        } : row;
      }
      const inline = PluginMachineUiArtifactSetV1Schema.safeParse(row.uiArtifacts);
      return inline.success ? { ...row, uiArtifacts: admitUiArtifactSet(inline.data) } : row;
    }),
  }) };
}

/** Server transport encoding: Machine identity once per snapshot and shared facts once per response. */
export function encodePluginAccountAvailabilityMaterializationsReadV1<T extends Readonly<{
  snapshots: readonly Readonly<{ materializations: readonly Readonly<{
    serverIdentityId?: string;
    machineId?: string;
    sourceClass?: PluginMachineMaterializationV1['sourceClass'];
    portableRelease?: boolean;
    materializationId: string;
    observedAt: number;
    uiArtifacts: readonly PluginMachineUiArtifactV1[];
  }>[] }>[];
}>>(response: T, options?: Readonly<{
  compactCensus: boolean;
  shareSnapshotRows?: boolean;
  sha256Hex?: (identity: string) => string;
}>): Record<string, unknown> {
  const uiArtifactSets: (readonly PluginMachineUiArtifactV1[] | PluginUiArtifactDigestV1)[] = [];
  const indexByContent = new Map<string, number>();
  const recentCompactSetByFirstDigest = new Map<PluginUiArtifactDigestV1, Readonly<{
    slots: readonly PluginMachineUiArtifactV1[];
    index: number;
  }>>();
  const readArtifactSetIndex = (row: Readonly<{
    sourceClass?: PluginMachineMaterializationV1['sourceClass'];
    portableRelease?: boolean;
    uiArtifacts: readonly PluginMachineUiArtifactV1[];
  }>) => {
    const { uiArtifacts } = row;
    const defer = options?.compactCensus === true && row.sourceClass === 'bundledFirstParty'
      && row.portableRelease === false && uiArtifacts.length > 0;
    const firstDigest = defer ? uiArtifacts[0]!.artifactDigest : undefined;
    if (firstDigest !== undefined) {
      // A matching first digest locates one candidate. All slot identity fields
      // must agree before reusing the wire index across Machine reports.
      const recent = recentCompactSetByFirstDigest.get(firstDigest);
      if (recent && sameOrderedArtifactSlotIdentities(uiArtifacts, recent.slots)) {
        return recent.index;
      }
    }
    const identity = defer ? artifactSetIdentity(uiArtifacts) : uiArtifacts.length === 0 ? '[]' : JSON.stringify(uiArtifacts);
    const key = `${defer ? 'digest' : 'slots'}:${identity}`;
    let uiArtifactSet = indexByContent.get(key);
    if (uiArtifactSet === undefined) {
      uiArtifactSet = uiArtifactSets.length;
      uiArtifactSets.push(defer ? digestArtifactSetIdentity(identity, options?.sha256Hex) : uiArtifacts);
      indexByContent.set(key, uiArtifactSet);
    }
    if (firstDigest !== undefined) recentCompactSetByFirstDigest.set(firstDigest, { slots: uiArtifacts, index: uiArtifactSet });
    return uiArtifactSet;
  };
  if (options?.compactCensus && options.shareSnapshotRows) {
    const materializationTemplates: Record<string, unknown>[] = [];
    const templateIndexByContent = new Map<string, number>();
    const snapshots = response.snapshots.map(snapshot => ({ ...snapshot, materializations: snapshot.materializations.map(row => {
      const { serverIdentityId: _server, machineId: _machine, uiArtifacts: _slots, materializationId, observedAt, ...facts } = row;
      const template = Object.assign(facts, { uiArtifactSet: readArtifactSetIndex(row) });
      const key = JSON.stringify(template);
      let index = templateIndexByContent.get(key);
      if (index === undefined) {
        index = materializationTemplates.length;
        materializationTemplates.push(template);
        templateIndexByContent.set(key, index);
      }
      return [index, materializationId, observedAt];
    }) }));
    return { ...response, snapshots, uiArtifactSets, materializationTemplates };
  }
  const snapshots = response.snapshots.map(snapshot => ({ ...snapshot, materializations: snapshot.materializations.map(row => {
    const { serverIdentityId: _server, machineId: _machine, uiArtifacts: _slots, ...materialization } = row;
    return Object.assign(materialization, { uiArtifactSet: readArtifactSetIndex(row) });
  }) }));
  return { ...response, snapshots, uiArtifactSets };
}
