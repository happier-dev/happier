const LOCAL_PLAYWRIGHT_WRAPPER_TIMEOUT_MS = 90 * 60 * 1000;

export function resolveExplicitPlaywrightWrapperTimeoutMs(env = process.env) {
  const parsed = Number.parseInt(String(env.HAPPIER_PLAYWRIGHT_WRAPPER_TIMEOUT_MS ?? '').trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function isTruthyCi(rawValue) {
  const normalized = String(rawValue ?? '').trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

export function resolvePlaywrightWrapperTimeoutFallbackMs(env = process.env) {
  return resolveExplicitPlaywrightWrapperTimeoutMs(env)
    ?? (isTruthyCi(env.CI) ? null : LOCAL_PLAYWRIGHT_WRAPPER_TIMEOUT_MS);
}
