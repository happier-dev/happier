import { MachineProvisionerNativeCauseV1Schema, type MachineProvisionerNativeCauseV1 } from '@happier-dev/plugin-sdk/machine-provisioners';

// modal js/v0.11.0 (8f5ea792ad7310e0f76ef96e0418b92529a18063),
// js/src/{app,sandbox,errors}.ts, inspected 2026-10-25. Native SDK messages,
// gRPC details and metadata can contain input; retain only the closed cause.
function nativeCause(error: unknown): MachineProvisionerNativeCauseV1 | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const parsed = MachineProvisionerNativeCauseV1Schema.safeParse(
    '@@nice-grpc:ClientError' in error && error['@@nice-grpc:ClientError'] === true && 'code' in error
      ? { grpcStatusCode: error.code } : 'name' in error ? { sdkError: error.name } : undefined);
  return parsed.success ? parsed.data : undefined;
}
export function readModalNativeFailure<Code extends string>(fallback: Code, error?: unknown) {
  const cause = nativeCause(error);
  const code = cause && 'grpcStatusCode' in cause && cause.grpcStatusCode === 16
    ? 'credential_unavailable' as const : fallback;
  return { code, ...(cause ? { nativeCause: cause } : {}) };
}

export function readModalWorkerFailureCode(value: unknown): string {
  return typeof value === 'object' && value !== null && 'code' in value && typeof value.code === 'string'
    && /^(?:modal_[a-z_]+|invalid_request|credential_unavailable)$/.test(value.code)
    ? value.code : 'modal_native_unavailable';
}
