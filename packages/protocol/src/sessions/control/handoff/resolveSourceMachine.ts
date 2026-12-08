import { resolveLinkedExternalSessionAuthorityV1 } from '../../external/linkedSessionMetadata.js';

/**
 * Choose the Machine that holds the source transcript. A direct link owns that
 * identity even if the Session was previously attributed to a different Machine.
 */
export function resolveSessionHandoffSourceMachine(
  ownerMetadata: unknown,
  readPersistedMachineId: () => string | null,
) {
  const authority = resolveLinkedExternalSessionAuthorityV1(ownerMetadata);
  if (!authority.ok) return authority;
  const sourceMachineId = authority.transcriptStorage === 'direct'
    ? authority.linkedSession.machineId.trim() || null
    : readPersistedMachineId();
  return { ...authority, sourceMachineId };
}
