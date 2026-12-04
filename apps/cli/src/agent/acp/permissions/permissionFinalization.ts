import type { AcpPermissionHandler } from './acpPermissionHandler';

export async function abortPendingAcpPermissionRequests(
  permissionHandler: Pick<AcpPermissionHandler, 'abortPendingRequestsAndFlush'> | null | undefined,
  reason: string,
  onError?: (error: unknown) => void,
  options?: Readonly<{ keepRetainedPastTurn?: boolean }>,
): Promise<void> {
  try {
    await permissionHandler?.abortPendingRequestsAndFlush?.(reason, { preserveQuestions: true, ...options });
  } catch (error) {
    onError?.(error);
  }
}
