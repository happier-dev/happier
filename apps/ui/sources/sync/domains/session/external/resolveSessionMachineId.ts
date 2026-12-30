import { readExternalSessionLink } from './readExternalSessionLink';
import { readSessionFilesMachineId } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';

export function resolveSessionMachineId(metadata: unknown): string | null {
  return readSessionFilesMachineId(metadata, value => readExternalSessionLink(value)?.machineId);
}
