import { lazyDefinition, lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { parseSavedSecretRefV1 } from '../account/settings/savedSecretReferenceV1.js';
import { isCanonicalProviderSavedSecretIdV1 } from '../providers/settings/v1.js';
import { EnvVarRequirementSchema } from './environmentVariables.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';

/**
 * One optional, value-free launch override for Saved Secret requirement
 * bindings. It carries the SAME reference vocabulary the persisted Profile
 * binding owner uses (`secretBindingsByProfileId`) plus the shared-resource
 * revision that decides currentness, and nothing else. It is not a secret
 * store, a Profile write, or a second custody model: the incumbent daemon
 * materializer remains the only thing that turns a reference into a value.
 */

/** The Profile requirement-name owner. Reused so there is one name vocabulary. */
const SecretRequirementNameSchema = EnvVarRequirementSchema.shape.name;
export const SavedSecretReferenceRevisionV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.positive()));

/**
 * Personal Saved Secrets have no revision — the materializer's record
 * fingerprint is their currentness. A shared resource reference must carry
 * its exact `SavedSecretCatalogResourceV1.revision`.
 */
export const SavedSecretReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  ref: z.string().check(z.refine(isCanonicalProviderSavedSecretIdV1, 'Saved-secret reference must be canonical')),
  revision: z.optional(SavedSecretReferenceRevisionV1Schema),
}).check(z.superRefine((value, ctx) => {
  let kind: 'personal' | 'shared_resource';
  try {
    kind = parseSavedSecretRefV1(value.ref).kind;
  } catch {
    ctx.addIssue({
      code: "custom",
      path: ['ref'],
      message: 'Saved-secret reference must be a parsable V1 reference',
    });
    return;
  }
  if (kind === 'personal' && value.revision !== undefined) {
    ctx.addIssue({
      code: "custom",
      path: ['revision'],
      message: 'Personal Saved Secret references have no revision',
    });
  }
  if (kind === 'shared_resource' && value.revision === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ['revision'],
      message: 'Shared Saved Secret references require their exact revision',
    });
  }
})));
export type SavedSecretReferenceV1 = Readonly<z.infer<typeof SavedSecretReferenceV1Schema>>;

export const SecretReferenceOverlayV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  bindings: z.record(SecretRequirementNameSchema, SavedSecretReferenceV1Schema),
}).check(z.superRefine((value, ctx) => {
  const names = Object.keys(value.bindings).filter(
    (name) => Object.prototype.hasOwnProperty.call(value.bindings, name),
  );
  if (names.length === 0) {
    ctx.addIssue({
      code: "custom",
      path: ['bindings'],
      message: 'Omit the overlay instead of sending an empty one',
    });
  }
})));
export type SecretReferenceOverlayV1 = Readonly<z.infer<typeof SecretReferenceOverlayV1Schema>>;
/** Retains the reference-only parser and exact shared-resource revision checks. */
export const SecretReferenceOverlayV1ProtocolSchema = lazyDefinition(() => projectZodProtocolSchema(SecretReferenceOverlayV1Schema));

/** Deterministic own-key projection; never reads an inherited prototype key. */
export function listSecretReferenceOverlayV1BindingNames(
  overlay: SecretReferenceOverlayV1,
): readonly string[] {
  return Object.freeze(Object.keys(overlay.bindings)
    .filter((name) => Object.prototype.hasOwnProperty.call(overlay.bindings, name))
    .sort());
}

export function readSecretReferenceOverlayV1Reference(
  overlay: SecretReferenceOverlayV1,
  requirementName: string,
): SavedSecretReferenceV1 | null {
  return Object.prototype.hasOwnProperty.call(overlay.bindings, requirementName)
    ? overlay.bindings[requirementName] ?? null
    : null;
}

// Preset bindings that are not explicit overrides retain their stable Saved Secret id.
// Only an exact shared override is revision-bound, as in SecretReferenceOverlayV1.
const AdmittedSavedSecretBindingV1Schema = lazyZodSchema(() => z.strictObject({
  ref: SavedSecretReferenceV1Schema.shape.ref,
  revision: z.optional(SavedSecretReferenceRevisionV1Schema),
}));

/** Saved Secrets a Run's Preset names, by variable. The launch opens each one's current version. */
export const PresetSecretReferencesV1Schema = lazyZodSchema(() =>
  z.record(SecretRequirementNameSchema, SavedSecretReferenceV1Schema.shape.ref));

/** What a started Run keeps to open its secrets again: picked ones at their revision, its Preset's at the current one. */
export const RunSecretReferenceOverlayV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), bindings: z.record(SecretRequirementNameSchema, AdmittedSavedSecretBindingV1Schema),
}));

export const AdmittedPresetSecretBindingsV1Schema = lazyZodSchema(() => z.strictObject({
  /** The Preset of the Crew row this start runs on. Absent, the launch values come from the Preset the start itself names. */
  presetId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  requirements: z.array(z.strictObject({ name: SecretRequirementNameSchema, required: z.boolean() })),
  bindings: z.record(SecretRequirementNameSchema, AdmittedSavedSecretBindingV1Schema),
  exactNames: z.optional(z.array(SecretRequirementNameSchema)),
  /** The Agents this Preset or Crew row saved Direct for. Only the starting computer knows whether it can follow that. */
  directTargets: z.optional(z.array(z.string())),
}));
export type AdmittedPresetSecretBindingsV1 = Readonly<z.infer<typeof AdmittedPresetSecretBindingsV1Schema>>;
type PresetSecretRequirementV1 = Readonly<{ name: string; kind?: 'secret' | 'config'; required?: boolean }>;

/** The Preset whose environment values a launch reads: its Crew row's, or the one the start names. */
export function readLaunchValuesPresetIdV1(start: Readonly<{
  admittedPreset?: AdmittedPresetSecretBindingsV1;
  profileId?: string | null;
}>): string | undefined {
  return start.admittedPreset?.presetId ?? (start.profileId || undefined);
}

/** Capture requirements and value-free reference intent before a launch can be replayed. */
export function capturePresetSecretBindingsV1(input: Readonly<{
  requirements?: readonly PresetSecretRequirementV1[];
  bindings?: Readonly<Record<string, string>>;
  overlay?: SecretReferenceOverlayV1;
  savedStorage?: Readonly<Record<string, 'persisted' | 'direct'>>;
}>): { ok: true; admitted: AdmittedPresetSecretBindingsV1 } | { ok: false; requirementName: string } {
  const requirements = (input.requirements ?? [])
    .filter(requirement => (requirement.kind ?? 'secret') === 'secret')
    .map(requirement => ({ name: requirement.name, required: requirement.required === true }));
  const declaredNames = new Set(requirements.map(requirement => requirement.name));
  const exactNames = input.overlay ? [...listSecretReferenceOverlayV1BindingNames(input.overlay)] : undefined;
  const bindings: AdmittedPresetSecretBindingsV1['bindings'] = Object.create(null);
  for (const { name } of requirements) {
    const ref = input.bindings?.[name];
    if (isCanonicalProviderSavedSecretIdV1(ref)) bindings[name] = { ref };
  }
  if (input.overlay && exactNames) {
    for (const name of exactNames) {
      if (!declaredNames.has(name)) return { ok: false, requirementName: name };
      bindings[name] = readSecretReferenceOverlayV1Reference(input.overlay, name)!;
    }
  }
  const directTargets = Object.entries(input.savedStorage ?? {}).flatMap(([target, storage]) => storage === 'direct' ? [target] : []);
  return { ok: true, admitted: { requirements, bindings, ...(exactNames ? { exactNames } : {}),
    ...(directTargets.length ? { directTargets } : {}) } };
}
