import { parseHappierLinuxScopeName, parseWindowsJobCustodyOwnerTag } from '@/processes/ownerTag';
import {
  isSensitiveProcessDiagnosticKey,
  redactProcessArgvWith,
  redactProcessTextWith,
} from './redactProcessArgvCore';

export { isSensitiveProcessDiagnosticKey };

function isPrivateContainer(value: string): boolean {
  return parseHappierLinuxScopeName(value) !== null || parseWindowsJobCustodyOwnerTag(value) !== null;
}

/** Preserve argv boundaries for both process presentation and structured diagnostics. */
export function redactProcessArgv(command: readonly string[]): string[] {
  return redactProcessArgvWith(command, isPrivateContainer);
}

/** Raw census argv retains argument boundaries; native command strings use the same redactor. */
export function redactProcessCommand(command: string | readonly string[]): string {
  if (typeof command === 'string') return redactProcessTextWith(command, isPrivateContainer);
  return redactProcessArgv(command).map(argument => /\s/u.test(argument) ? JSON.stringify(argument) : argument).join(' ');
}
