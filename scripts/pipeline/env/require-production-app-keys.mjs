// @ts-check

const POSTHOG_PROJECT_KEY = /^phc_[A-Za-z0-9]+$/;
const SENTRY_DSN = /^https:\/\/[0-9a-f]{32}@[a-z0-9.-]+\/\d+$/;

/**
 * Refuse a production app build from the release workflows that would ship without analytics or
 * crash reports. Both values are public and compiled into every build. A PostHog project key starts
 * with `phc_`; a personal API key (`phx_`) is private and must never reach an app. Standalone
 * builds outside GitHub Actions may ship without either.
 *
 * @param {{ environment: string; env: Record<string, string | undefined>; release?: boolean; source?: string }} input
 *   `env` is the pipeline env, after normalizePipelineEnvAliases has filled the EXPO_PUBLIC_* names.
 */
export function requireProductionAppKeys({ environment, env, release = false, source }) {
  if (environment !== 'production' || (!release && env.GITHUB_ACTIONS !== 'true')) return;
  const problems = [];
  if (!POSTHOG_PROJECT_KEY.test(String(env.EXPO_PUBLIC_POSTHOG_KEY ?? '').trim())) {
    problems.push('POSTHOG_API_KEY is missing or is not a public phc_ project key, so the app would send no analytics');
  }
  if (!SENTRY_DSN.test(String(env.EXPO_PUBLIC_SENTRY_DSN ?? '').trim())) {
    problems.push('SENTRY_DSN is missing or is not a Sentry DSN, so the app would send no crash reports');
  }
  if (problems.length > 0) {
    const attempted = source ? ` Tried ${source}.` : '';
    throw new Error(`This production app build would ship incomplete: ${problems.join('; ')}. Set the repository variables.${attempted}`);
  }
}
