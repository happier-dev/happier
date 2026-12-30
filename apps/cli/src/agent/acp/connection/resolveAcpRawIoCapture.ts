import { dirname, resolve } from 'node:path';
import { parseBooleanEnv } from '@happier-dev/protocol/env/parseBooleanEnv';
import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';

export type AcpRawIoCapture = Readonly<{
  bytesDirectory?: string;
  droppedOutputDirectory?: string;
}>;

/** Snapshot the hosted Session's diagnostic capture policy once per connection. */
export function resolveAcpRawIoCapture(containsSecrets = false): AcpRawIoCapture {
  if (containsSecrets) return {};
  const environment = sessionProcessEnvironment();
  if (!parseBooleanEnv(environment.HAPPIER_ACP_CAPTURE_IO, false)) return {};

  const cwd = sessionWorkingDirectory();
  const traceFile = environment.HAPPIER_STACK_TOOL_TRACE_FILE?.trim();
  const traceDirectory = traceFile ? dirname(resolve(cwd, traceFile)) : undefined;
  return {
    bytesDirectory: traceDirectory ?? cwd,
    droppedOutputDirectory: traceDirectory,
  };
}
