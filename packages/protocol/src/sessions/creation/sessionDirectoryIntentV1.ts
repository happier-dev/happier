import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { WorkspacePathSpellingV1Schema } from '../../workspaces/workspacePathSpellingV1.js';

export const SessionDirectoryPathIntentV1Schema = WorkspacePathSpellingV1Schema;

const directoryIntentKinds = {
  path: 'path',
  managed: 'managed',
  devcontainerWorkspace: 'devcontainerWorkspace',
} as const;

export const SessionDirectoryIntentKindV1Schema = lazyZodSchema(() => z.enum(directoryIntentKinds));

export const ManagedSessionDirectoryIntentV1Schema = lazyZodSchema(() => z.strictObject({ kind: z.literal(directoryIntentKinds.managed) }));
export type ManagedSessionDirectoryIntentV1 = z.infer<typeof ManagedSessionDirectoryIntentV1Schema>;

export const SessionNonPathDirectoryIntentV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  ManagedSessionDirectoryIntentV1Schema,
  z.strictObject({ kind: z.literal(directoryIntentKinds.devcontainerWorkspace) }),
]));
export type SessionNonPathDirectoryIntentV1 = z.infer<typeof SessionNonPathDirectoryIntentV1Schema>;

/** Execution placement intent; the receiving machine resolves non-path choices. */
export const SessionDirectoryIntentV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal(directoryIntentKinds.path), path: SessionDirectoryPathIntentV1Schema }),
  SessionNonPathDirectoryIntentV1Schema,
]));
export type SessionDirectoryIntentV1 = z.infer<typeof SessionDirectoryIntentV1Schema>;

/** A checkout requires a concrete source folder. */
export function refineSessionDirectoryIntentCheckoutV1(
  value: Readonly<{ directory?: SessionDirectoryIntentV1; checkoutCreationDraft?: unknown }>,
  context: z.core.$RefinementCtx,
  checkoutPath: PropertyKey[] = ['checkoutCreationDraft'],
): void {
  if (value.directory && value.directory.kind !== 'path' && value.checkoutCreationDraft != null) {
    context.addIssue({ code: 'custom', path: checkoutPath, message: 'Managed sessions cannot create a checkout.' });
  }
}
