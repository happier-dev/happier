import { resolveRequestedSessionDirectoryIntent } from '@/agent/runtime/resolveRequestedSessionDirectory';
import { readFlagValue, readRawFlagValue } from '@/cli/commands/shared/argvFlags';
import { normalizeBackendTargetKeysFromCsv } from './normalizeBackendTargetKeys';

export function readSessionTargetFlags(argv: readonly string[]) {
  const backendRaw = readFlagValue(argv, '--backend') ?? readFlagValue(argv, '--agent') ?? '';
  const targets = normalizeBackendTargetKeysFromCsv(backendRaw);
  const requestedDirectory = readRawFlagValue(argv, '--path');
  return {
    backendRaw,
    backendTargetKey: targets.length === 1 ? targets[0]! : null,
    machineId: readFlagValue(argv, '--machine-id'),
    requestedDirectory: requestedDirectory === '.' ? resolveRequestedSessionDirectoryIntent() : requestedDirectory,
  };
}
