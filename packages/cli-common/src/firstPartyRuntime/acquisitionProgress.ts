import type { CliAcquisitionPhase, CliAcquisitionProgress } from '@happier-dev/protocol';

export type FirstPartyAcquisitionOptions = Readonly<{
  signal?: AbortSignal;
  onProgress?: (progress: CliAcquisitionProgress) => void;
  /** Optional cleanup could not complete; defaults to a visible warning on stderr. */
  onWarning?: (message: string) => void;
  /** An installed version stays in use when this acquisition is refused. Only then does a refusal say so. */
  keepsInstalledVersion?: boolean;
}>;

/** The checks a release must pass before anything of it is installed, by the code of the failed one. */
const RELEASE_CHECK_PROBLEMS: ReadonlyMap<string, string> = new Map([
  ['release_signature_missing', 'signature is missing'],
  ['release_signature_invalid', "signature doesn't match"],
  ['release_checksum_missing', 'checksum is missing'],
  ['release_checksum_mismatch', "download doesn't match its checksum"],
]);

export function isReleaseCheckFailure(cause: string): boolean {
  return RELEASE_CHECK_PROBLEMS.has(cause);
}

/** What a person reads when a release fails its checks, with the technical cause on its own line; null for any other cause. */
export function describeReleaseCheckFailure(params: Readonly<{
  cause: string;
  details: string;
  keepsInstalledVersion?: boolean;
}>): string | null {
  const problem = RELEASE_CHECK_PROBLEMS.get(params.cause);
  if (!problem) return null;
  return (params.keepsInstalledVersion
    ? `This update's ${problem}, so nothing was installed and the version you have keeps running.`
    : `This release's ${problem}, so nothing was installed.`)
    + ` Try again later. If it stays like this, tell us: https://github.com/happier-dev/happier/issues\nDetails: ${params.details}`;
}

/** Keep diagnostic context without exposing signed download URLs or URL credentials. */
export function redactAcquisitionDiagnostic(message: string): string {
  return message.replace(/https?:\/\/[^\s]+/gu, (raw) => {
    try {
      const url = new URL(raw);
      return `${url.origin}${url.pathname}`;
    } catch {
      return '[release URL]';
    }
  });
}

export class FirstPartyAcquisitionError extends Error {
  constructor(
    readonly phase: CliAcquisitionPhase,
    readonly failureCause: string,
    error: unknown,
  ) {
    super(redactAcquisitionDiagnostic(error instanceof Error ? error.message : String(error)));
    this.name = 'FirstPartyAcquisitionError';
  }
}

export function readAcquisitionFailureCause(error: unknown): string {
  if (error instanceof FirstPartyAcquisitionError) return error.failureCause;
  if (error instanceof Error && error.cause) return readAcquisitionFailureCause(error.cause);
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    return /^[a-z0-9_-]+$/iu.test(error.code) ? error.code : 'unknown';
  }
  if (error && typeof error === 'object' && 'status' in error && typeof error.status === 'number') {
    return `HTTP_${error.status}`;
  }
  return error instanceof Error ? error.name : 'unknown';
}
