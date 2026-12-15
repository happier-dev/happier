import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { AccountEncryptionModeSchema } from '../features/payload/capabilities/encryptionCapabilities.js';
import {
  AccountEncryptionCurrentnessResponseSchema,
  type AccountEncryptionCurrentnessResponse,
} from '../account/encryptionMode.js';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  isRotatedAccountContentRootV1 } from '../account/encryptionKeyFingerprintV1.js';
import { admitAccountWritePolicy, type AccountScopedCryptoMaterialSnapshotV1,
  type AdmittedAccountWritePolicy, type ReadAccountScopedPredecessorHistory } from '../crypto/accountScopedCipher.js';

import { AutomationNonnegativeSafeIntegerV1Schema } from './automationResultDeliveryV1.js';

/**
 * A non-secret witness from the canonical Account currentness endpoint. The
 * host binds it to private Automation content; plugin Action input never
 * supplies it.
 */
export const AutomationAccountCurrentnessWitnessV1Schema = lazyZodSchema(() => z.strictObject({
  mode: AccountEncryptionModeSchema,
  version: AutomationNonnegativeSafeIntegerV1Schema,
  contentKeyFingerprint: z.nullable(z.string().check(z.minLength(1), z.maxLength(256))),
}).check(z.superRefine((value, context) => {
  if (
    (value.mode === 'plain' && value.contentKeyFingerprint !== null)
    || (value.mode === 'e2ee' && value.contentKeyFingerprint === null)
  ) {
    context.addIssue({
      code: "custom",
      path: ['contentKeyFingerprint'],
      message: 'Account currentness mode and content-key fingerprint must agree',
    });
  }
})));
export type AutomationAccountCurrentnessWitnessV1 = z.infer<
  typeof AutomationAccountCurrentnessWitnessV1Schema
>;

type PlainAutomationAccountCurrentnessWitnessV1 =
  AutomationAccountCurrentnessWitnessV1 & Readonly<{
    mode: 'plain';
    contentKeyFingerprint: null;
  }>;

type E2eeAutomationAccountCurrentnessWitnessV1 =
  AutomationAccountCurrentnessWitnessV1 & Readonly<{
    mode: 'e2ee';
    contentKeyFingerprint: string;
  }>;

type AvailablePlainAutomationAccountEncryptionV1 = Readonly<{
  kind: 'available';
  witness: PlainAutomationAccountCurrentnessWitnessV1;
  material?: never;
  readPredecessorHistory?: never;
  rotatedContentKeyFingerprint?: never;
}>;

export type AvailableE2eeAutomationAccountEncryptionV1 = Readonly<{
  kind: 'available';
  witness: E2eeAutomationAccountCurrentnessWitnessV1;
  material: AccountScopedCryptoMaterialSnapshotV1;
  readPredecessorHistory?: ReadAccountScopedPredecessorHistory;
  rotatedContentKeyFingerprint?: string;
}>;

/** The resolver's form: a writer seals under this Home-admitted rule; under 'current' the material holds the current root. */
export type AdmittedE2eeAutomationAccountEncryptionV1 = AvailableE2eeAutomationAccountEncryptionV1 & Readonly<{
  writePolicy: AdmittedAccountWritePolicy;
}>;

export type AvailableAutomationAccountEncryptionV1 =
  | AvailablePlainAutomationAccountEncryptionV1
  | AvailableE2eeAutomationAccountEncryptionV1;

export type AdmittedAutomationAccountEncryptionV1 =
  | AvailablePlainAutomationAccountEncryptionV1
  | AdmittedE2eeAutomationAccountEncryptionV1;

export type ValidatedAutomationAccountEncryptionV1 =
  | AdmittedAutomationAccountEncryptionV1
  | Readonly<{
    /** Currentness/material may recover after credential refresh or rekey. */
    kind: 'retry';
    witness: AutomationAccountCurrentnessWitnessV1;
  }>
  | Readonly<{
    kind: 'unavailable';
    /** Host-local read failure; never persisted or sent as content. */
    cause?: unknown;
  }>;

export function isAvailableE2eeAutomationAccountEncryptionV1<T extends AvailableAutomationAccountEncryptionV1>(
  value: T,
): value is T & AvailableE2eeAutomationAccountEncryptionV1 {
  return value.witness.mode === 'e2ee';
}

/**
 * Reads the canonical server currentness endpoint and admits local E2EE
 * material only when its Account key fingerprint is current. Plain mode is
 * intentionally keyless and never consults local encryption credentials.
 */
export async function resolveValidatedAutomationAccountEncryptionV1(params: Readonly<{
  signal: AbortSignal;
  resolveAccountEncryptionCurrentness: (
    signal?: AbortSignal,
  ) => Promise<AccountEncryptionCurrentnessResponse>;
  resolveAccountEncryptionMaterial: (
    signal?: AbortSignal,
  ) => Promise<AccountScopedCryptoMaterialSnapshotV1 | null>;
}>): Promise<ValidatedAutomationAccountEncryptionV1> {
  let rawCurrentness: AccountEncryptionCurrentnessResponse;
  try {
    rawCurrentness = await params.resolveAccountEncryptionCurrentness(params.signal);
  } catch (cause) {
    return { kind: 'unavailable', cause };
  }
  if (params.signal.aborted) return { kind: 'unavailable' };
  const parsedCurrentness = AccountEncryptionCurrentnessResponseSchema.safeParse(rawCurrentness);
  if (!parsedCurrentness.success) return { kind: 'unavailable' };
  const currentness = parsedCurrentness.data;
  // A plain Account may still retain the content key of the E2EE state it
  // was migrated away from. The canonical projection owner normalizes that
  // retained fingerprint away before the witness is validated.
  const witness = projectAutomationAccountCurrentnessWitnessV1(currentness);
  if (witness === null) return { kind: 'unavailable' };

  if (witness.mode === 'plain') {
    return {
      kind: 'available',
      witness: {
        mode: 'plain',
        version: witness.version,
        contentKeyFingerprint: null,
      },
    };
  }

  let snapshot: AccountScopedCryptoMaterialSnapshotV1 | null;
  try {
    snapshot = await params.resolveAccountEncryptionMaterial(params.signal);
  } catch {
    return { kind: 'retry', witness };
  }
  if (params.signal.aborted) return { kind: 'unavailable' };
  if (snapshot === null || currentness.contentKeyFingerprint === null) {
    return { kind: 'retry', witness };
  }

  const e2eeWitness: E2eeAutomationAccountCurrentnessWitnessV1 = {
    mode: 'e2ee',
    version: witness.version,
    contentKeyFingerprint: currentness.contentKeyFingerprint,
  };
  const writePolicy = admitAccountWritePolicy({
    mode: currentness.mode,
    accountScopedWriteV2At: currentness.accountScopedWriteV2At ?? null,
  });
  const localFingerprint = snapshot.contentPublicKeyFingerprint;
  if (localFingerprint === null) {
    // Root-only custody has no classical identity to compare. Require the Home's
    // rotated binding and current write policy before accepting its root.
    if (writePolicy.writeRule !== 'current' || currentness.rotatedContentKeyFingerprint === undefined) {
      return { kind: 'retry', witness: e2eeWitness };
    }
  } else {
    try {
      if (convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(localFingerprint)
        !== currentness.contentKeyFingerprint) return { kind: 'retry', witness: e2eeWitness };
    } catch {
      return { kind: 'retry', witness: e2eeWitness };
    }
  }
  if (writePolicy.writeRule === 'current') {
    const holdsRoot = await holdsCurrentContentRoot(snapshot, currentness.rotatedContentKeyFingerprint);
    if (params.signal.aborted) return { kind: 'unavailable' };
    if (!holdsRoot) return { kind: 'retry', witness: e2eeWitness };
  }
  return { kind: 'available', witness: e2eeWitness, material: snapshot, writePolicy,
    ...(currentness.rotatedContentKeyFingerprint ? { rotatedContentKeyFingerprint: currentness.rotatedContentKeyFingerprint } : {}) };
}

/**
 * Current-rule frames derive from the content root. After a rotation the Home witnesses the current root by
 * its hybrid recipient fingerprint, so a retained predecessor root does not qualify.
 */
async function holdsCurrentContentRoot(snapshot: AccountScopedCryptoMaterialSnapshotV1, rotatedContentKeyFingerprint: string | undefined) {
  const root = snapshot.material.contentRoot;
  if (!root) return false;
  return rotatedContentKeyFingerprint === undefined || await isRotatedAccountContentRootV1(root, rotatedContentKeyFingerprint);
}

/**
 * The one projection from a raw Account currentness reading to the Automation
 * witness. A supported plain Account may still retain the content public key of
 * the E2EE state it was migrated away from, so its canonical currentness
 * reading keeps reporting that fingerprint. Plain Automation content is
 * keyless, so the plain witness is normalized here — once, for every reader —
 * instead of letting each caller validate the raw retained fingerprint and
 * conclude that a current plain Account has no currentness.
 */
export function projectAutomationAccountCurrentnessWitnessV1(reading: Readonly<{
  mode: unknown;
  version: unknown;
  contentKeyFingerprint: unknown;
}>): AutomationAccountCurrentnessWitnessV1 | null {
  const parsed = AutomationAccountCurrentnessWitnessV1Schema.safeParse({
    mode: reading.mode,
    version: reading.version,
    contentKeyFingerprint: reading.mode === 'plain' ? null : reading.contentKeyFingerprint,
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Account *content* identity: the mode and key under which Account-scoped
 * Automation content can be opened or sealed. The witness version is the
 * Account-wide change cursor and advances for unrelated Account writes, so a
 * content reader/writer compares identity at admission, start, dispatch and
 * settlement. Domain permission and Run claim authority are separate facts;
 * the transported change version does not revoke admitted work.
 */
export function sameAutomationAccountContentIdentityV1(
  left: Pick<AutomationAccountCurrentnessWitnessV1, 'mode' | 'contentKeyFingerprint'>,
  right: Pick<AutomationAccountCurrentnessWitnessV1, 'mode' | 'contentKeyFingerprint'>,
): boolean {
  return left.mode === right.mode
    && left.contentKeyFingerprint === right.contentKeyFingerprint;
}

/** Recovery rotation changes the validated root while retaining the classical content-key fingerprint. */
export function sameAvailableAutomationAccountContentIdentityV1(
  left: AvailableAutomationAccountEncryptionV1,
  right: AvailableAutomationAccountEncryptionV1,
): boolean {
  return sameAutomationAccountContentIdentityV1(left.witness, right.witness)
    && left.rotatedContentKeyFingerprint === right.rotatedContentKeyFingerprint;
}
