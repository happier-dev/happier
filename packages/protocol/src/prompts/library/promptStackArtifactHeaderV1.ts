import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { PromptBundleArtifactHeaderV1Schema } from './promptBundleHeaderV1.js';
import { PromptDocArtifactHeaderV1Schema } from './promptDocV2.js';
import { MemoryDocArtifactHeaderV1StoredSchema, type renderMemoryDocV1 } from './memoryDocV1.js';
import type { PromptArtifactRefV1 } from './promptArtifactRefsV1.js';
import type { PromptLibraryStoredArtifact } from './promptLibraryActionOperations.js';

export type PromptStackPreparationReason = 'not_found' | 'wrong_kind' | 'malformed' | 'locked' | 'unavailable';

/** The admitted preparation target, not authority to read a referenced document. */
export type PromptStackScopeV1 = Readonly<{
  serverId: string;
  accountId: string;
  sessionId?: string;
  projectKey?: string;
  profileId?: string;
}>;
export type PromptStackLayerV1 = 'account' | 'profile' | 'project' | 'session';
export type PromptStackMemoryPreparationV1 = Omit<ReturnType<typeof renderMemoryDocV1>, 'markdown'>;
type PromptStackAdmittedEntryIdentityV1 = Readonly<{
  entryId: string;
  layer: PromptStackLayerV1;
  scope: PromptStackScopeV1 | null;
  ref: PromptArtifactRefV1;
}>;
export type PromptStackAdmittedEntryV1 = PromptStackAdmittedEntryIdentityV1 & (
  | Readonly<{ outcome: 'ready' | 'valid-empty'; revision: PromptLibraryStoredArtifact['revision']; own?: true; memory?: PromptStackMemoryPreparationV1 }>
  | Readonly<{ outcome: 'unavailable'; reason: PromptStackPreparationReason; revision: PromptLibraryStoredArtifact['revision'] | null }>
);

/** This is a reader fact; the existing host owns accepted-input retention and retry. */
export class PromptStackPreparationError extends Error {
  readonly code: 'attachment_unavailable' | 'preparation_pending';
  readonly status: 'attachment_unavailable' | 'preparation_pending';
  constructor(readonly reason: PromptStackPreparationReason, readonly ref?: PromptArtifactRefV1,
    readonly admittedEntries: readonly PromptStackAdmittedEntryV1[] = []) {
    const status = reason === 'unavailable' ? 'preparation_pending' : 'attachment_unavailable';
    super(`${status}: ${reason}`);
    this.name = 'PromptStackPreparationError';
    this.status = status;
    this.code = status;
  }
}

/** Admission and preparation share the same document-kind authority. */
export function assertPromptStackArtifactHeaderV1(ref: PromptArtifactRefV1, header: Readonly<Record<string, unknown>> | null,
  entry?: Readonly<{ layer: PromptStackLayerV1; entryId: string; memoryEnabled?: boolean }>,
): void {
  const kind = header?.kind;
  if (entry?.layer === 'session' && entry.entryId === 'session.instructions' && kind !== 'prompt_doc.v2') {
    throw new PromptStackPreparationError('wrong_kind', ref);
  }
  // Memory-off preparation intentionally checks only the kind before skipping
  // ordinary memory bodies; reserved Instructions must never take that path.
  if (entry?.memoryEnabled === false && kind === 'memory_doc.v1') return;
  if (ref.kind === 'doc') {
    if (kind !== 'prompt_doc.v2' && kind !== 'memory_doc.v1') throw new PromptStackPreparationError('wrong_kind', ref);
    const schema = kind === 'memory_doc.v1' ? MemoryDocArtifactHeaderV1StoredSchema : createStoredReadSchema(PromptDocArtifactHeaderV1Schema);
    if (!schema.safeParse(header).success) throw new PromptStackPreparationError('malformed', ref);
  } else {
    if (kind !== 'prompt_bundle.v2') throw new PromptStackPreparationError('wrong_kind', ref);
    if (!createStoredReadSchema(PromptBundleArtifactHeaderV1Schema).safeParse(header).success) throw new PromptStackPreparationError('malformed', ref);
  }
}
