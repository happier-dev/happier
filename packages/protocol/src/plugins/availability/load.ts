import { createAnswerReadSchema, exactAnswerPart } from '../../json/storedReadSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { computeSha256HexDigest } from '../../crypto/canonicalDigest.js';

import { lazyZodSchema } from '../../lazyZodSchema.js';
import { PluginCollectionContractRefV1Schema } from '../data/collectionContractRefV1.js';
import { PluginManifestV2AnswerSchema, PluginManifestV2LoadSchema } from '../manifest/load.js';
import { PluginUiArtifactDigestV1Schema, type PluginUiArtifactDigestV1 } from '../ui/artifactIntegrity.js';
import {
  PluginMachineMaterializationSnapshotV1Schema,
  PluginMachineMaterializationV1Schema,
  PluginMachineUiArtifactV1Schema,
  PluginReleaseFactsV1Schema,
  PluginUiReleaseSlotV1Schema,
  type PluginMachineUiArtifactV1,
  type PluginReleaseFactsV1,
  type PluginMachineMaterializationV1,
  type PluginMachineMaterializationSnapshotV1,
} from './v1.js';
import { PluginReleaseRefV1Schema } from './releaseRefV1.js';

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

export const PluginReleaseFactsV1AnswerSchema: z.ZodMiniType<PluginReleaseFactsV1> = lazyZodSchema(() => (
  replaceReadFields(PluginReleaseFactsV1Schema, {
    // App publication and Collection resolution send these complete coordinates back to Home.
    ref: exactAnswerPart(PluginReleaseRefV1Schema),
    normalizedManifest: PluginManifestV2AnswerSchema,
    collectionContracts: z.readonly(z.array(exactAnswerPart(PluginCollectionContractRefV1Schema))),
    uiSlots: z.readonly(z.array(exactAnswerPart(PluginUiReleaseSlotV1Schema))),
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

const PluginMachineUiArtifactSetV1Schema = createAnswerReadSchema(lazyZodSchema(() => (
  z.readonly(z.array(PluginMachineUiArtifactV1Schema))
)));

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
    declaredManifest: z.optional(PluginManifestV2AnswerSchema),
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
export const PLUGIN_AVAILABILITY_GROUP_REPORT_TIME_QUERY = 'groupReportTime';
export const PLUGIN_AVAILABILITY_INCLUDE_INTENT_CENSUS_QUERY = 'includeIntentCensus';
export const PLUGIN_AVAILABILITY_OMIT_INTENT_DECLARATIONS_QUERY = 'omitIntentDeclarations';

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
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    const slot = left[index]!;
    const candidate = right[index]!;
    if (slot.artifactDigest !== candidate.artifactDigest
      || slot.contributionId !== candidate.contributionId
      || slot.artifactId !== candidate.artifactId
      || slot.tier !== candidate.tier
      || slot.platform !== candidate.platform
      || slot.hostUiApiRange !== candidate.hostUiApiRange) return false;
  }
  return true;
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

/** Expand the transport once. In-process Action results use the same row admission. */
export function expandPluginAccountAvailabilitySnapshotsV1(
  wire: z.infer<typeof PluginAccountAvailabilityMaterializationsReadWireEnvelopeV1Schema>,
): Record<string, unknown> {
  const { uiArtifactSets, materializationTemplates, ...fields } = wire;
  if ((uiArtifactSets === undefined) !== (materializationTemplates === undefined)) return { ...fields, snapshots: null };
  const sets = uiArtifactSets?.map(set => typeof set === 'string' ? set : admitUiArtifactSet(set));
  const emptySlots = admitUiArtifactSet([]);
  const templates = materializationTemplates?.map(({ uiArtifactSet, ...facts }) => {
    const set = typeof uiArtifactSet === 'number' && Number.isSafeInteger(uiArtifactSet) ? sets?.[uiArtifactSet] : undefined;
    return set ? { ...facts, ...(typeof set === 'string'
      ? { uiArtifacts: emptySlots, uiArtifactSetDigest: set }
      : { uiArtifacts: set }) } : undefined;
  });
  return { ...fields, snapshots: wire.snapshots.map(snapshot => {
    if (!isRecord(snapshot) || !Array.isArray(snapshot.materializations)) return snapshot;
    const { reportObservedAt, ...machine } = snapshot;
    return { ...(templates ? machine : snapshot), materializations: snapshot.materializations.map((entry: unknown) => {
      if (!templates) {
        if (!isRecord(entry)) return entry;
        const inline = PluginMachineUiArtifactSetV1Schema.safeParse(entry.uiArtifacts);
        return inline.success ? { ...entry, uiArtifacts: admitUiArtifactSet(inline.data) } : entry;
      }
      if (!Array.isArray(entry) || (entry.length !== 2 && entry.length !== 3)) return null;
      const [index, materializationId, rowObservedAt]: readonly unknown[] = entry;
      const observedAt = entry.length === 2 ? reportObservedAt : rowObservedAt;
      const template = typeof index === 'number' && Number.isSafeInteger(index) ? templates[index] : undefined;
      return template ? {
        ...template, serverIdentityId: snapshot.serverIdentityId, machineId: snapshot.machineId, materializationId, observedAt,
      } : null;
    }) };
  }) };
}

type MaterializationTemplate = Omit<PluginMachineMaterializationV1,
  typeof materializationReferenceFields[number] | 'uiArtifacts'> & { uiArtifactSet: number };

const materializationTemplateIdentityFields = [
  'pluginId', 'version', 'sourceClass', 'portableRelease', 'enabled', 'trustState',
  'archiveDigestSha256', 'declaredManifest', 'declaredUiEntries', 'uiArtifactSetDigest',
] as const satisfies readonly Exclude<keyof MaterializationTemplate, 'uiArtifactSet'>[];

function sameMaterializationTemplate(
  row: PluginMachineMaterializationV1,
  template: MaterializationTemplate,
): boolean {
  return row.pluginId === template.pluginId
    && row.version === template.version
    && row.sourceClass === template.sourceClass
    && row.portableRelease === template.portableRelease
    && row.enabled === template.enabled
    && row.trustState === template.trustState
    && row.archiveDigestSha256 === template.archiveDigestSha256
    && row.declaredManifest === template.declaredManifest
    && row.declaredUiEntries === template.declaredUiEntries
    && row.uiArtifactSetDigest === template.uiArtifactSetDigest;
}

/** Server transport encoding: Machine identity once per snapshot and shared facts once per response. */
export function encodePluginAccountAvailabilityMaterializationsReadV1<T extends Readonly<{
  snapshots: readonly Readonly<{ materializations: readonly PluginMachineMaterializationV1[] }>[];
}>>(response: T, options?: Readonly<{
  compactCensus: boolean;
  groupReportTime?: boolean;
  sha256Hex?: (identity: string) => string;
}>): Record<string, unknown> {
  const uiArtifactSets: (readonly PluginMachineUiArtifactV1[] | PluginUiArtifactDigestV1)[] = [];
  const indexByContent = new Map<string, number>();
  const recentCompactSetByFirstDigest = new Map<PluginUiArtifactDigestV1, Readonly<{
    slots: readonly PluginMachineUiArtifactV1[];
    index: number;
  }>>();
  let emptyArtifactSetIndex: number | undefined;
  const readArtifactSetIndex = (row: PluginMachineMaterializationV1): number => {
    const { uiArtifacts } = row;
    if (uiArtifacts.length === 0) {
      if (emptyArtifactSetIndex === undefined) {
        emptyArtifactSetIndex = uiArtifactSets.length;
        uiArtifactSets.push(uiArtifacts);
      }
      return emptyArtifactSetIndex;
    }
    const defer = options?.compactCensus === true && row.sourceClass === 'bundledFirstParty'
      && row.portableRelease === false;
    const firstDigest = defer ? uiArtifacts[0]!.artifactDigest : undefined;
    if (firstDigest !== undefined) {
      // A matching first digest locates one candidate. All slot identity fields
      // must agree before reusing the wire index across Machine reports.
      const recent = recentCompactSetByFirstDigest.get(firstDigest);
      if (recent && sameOrderedArtifactSlotIdentities(uiArtifacts, recent.slots)) {
        return recent.index;
      }
    }
    const identity = defer ? artifactSetIdentity(uiArtifacts) : JSON.stringify(uiArtifacts);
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
  const materializationTemplates: MaterializationTemplate[] = [];
  const templateIndexByContent = new Map<string, number>();
  const recentEmptyTemplates = new Map<string, number>();
  const recentTemplatesByArtifactSet: (number | undefined)[] = [];
  const readTemplateIndex = (row: PluginMachineMaterializationV1): number => {
    const uiArtifactSet = readArtifactSetIndex(row);
    const empty = row.uiArtifacts.length === 0;
    const recent = empty ? recentEmptyTemplates.get(row.pluginId) : recentTemplatesByArtifactSet[uiArtifactSet];
    if (recent !== undefined && sameMaterializationTemplate(row, materializationTemplates[recent]!)) {
      return recent;
    }
    // Slot indices identify the slot view. Every remaining fact must agree,
    // including structured declaration values reconstructed in another row.
    const key = JSON.stringify([uiArtifactSet, ...materializationTemplateIdentityFields.map(field => row[field])]);
    let index = templateIndexByContent.get(key);
    if (index === undefined) {
      const { serverIdentityId: _server, machineId: _machine, uiArtifacts: _slots, materializationId: _id, observedAt: _time, ...facts } = row;
      index = materializationTemplates.length;
      materializationTemplates.push(Object.assign(facts, { uiArtifactSet }));
      templateIndexByContent.set(key, index);
    }
    if (empty) recentEmptyTemplates.set(row.pluginId, index);
    else recentTemplatesByArtifactSet[uiArtifactSet] = index;
    return index;
  };
  const snapshots = response.snapshots.map(snapshot => {
    let reportObservedAt: number | undefined;
    const first = snapshot.materializations[0];
    if (options?.compactCensus && options.groupReportTime && first && snapshot.materializations.length >= 3) {
      // The Daemon normally reports all rows at one registry revision. Only
      // write the shared field when replacing those tuple entries saves bytes.
      const candidate = first.observedAt;
      const tupleBytesSaved = String(candidate).length + 1;
      const fieldBytes = '"reportObservedAt":'.length + tupleBytesSaved;
      let savedBytes = 0;
      for (const row of snapshot.materializations) {
        if (row.observedAt === candidate) savedBytes += tupleBytesSaved;
        if (savedBytes > fieldBytes) {
          reportObservedAt = candidate;
          break;
        }
      }
    }
    return {
      ...snapshot,
      ...(reportObservedAt === undefined ? {} : { reportObservedAt }),
      materializations: snapshot.materializations.map(row => {
        const index = readTemplateIndex(row);
        return row.observedAt === reportObservedAt ? [index, row.materializationId] : [index, row.materializationId, row.observedAt];
      }),
    };
  });
  return { ...response, snapshots, uiArtifactSets, materializationTemplates };
}
