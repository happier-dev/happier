const SAFE_DIAGNOSTIC_CODE_PATTERN = /^[a-z][a-z0-9_]{0,127}$/;

/** A bounded code is safe to log, publish or show; any other value becomes the fallback. */
export function stableDiagnosticCode(value: unknown, fallback: string): string {
  return typeof value === 'string' && SAFE_DIAGNOSTIC_CODE_PATTERN.test(value)
    ? value
    : fallback;
}
