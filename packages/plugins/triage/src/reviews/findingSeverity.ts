import type { ReviewFindingSeverityProtocolSchema } from '@happier-dev/plugin-sdk/reviews';

type FindingSeverity = ReturnType<typeof ReviewFindingSeverityProtocolSchema.parse>;

/** English for each severity; its translations live under `findingSeverityKey`. */
export const FINDING_SEVERITY_LABEL = Object.freeze({
  blocker: 'Blocker', high: 'High', medium: 'Medium', low: 'Low', nit: 'Nit',
} as const satisfies Record<FindingSeverity, string>);

type FindingSeverityKey = keyof typeof FINDING_SEVERITY_LABEL;

export function findingSeverityKey<TSeverity extends FindingSeverityKey>(severity: TSeverity) {
  return `plugins.triage.surface.detail.finding.severity.${severity}` as const;
}

/** The severities as one choice, most severe first. */
export const FINDING_SEVERITY_OPTIONS = (Object.keys(FINDING_SEVERITY_LABEL) as FindingSeverityKey[]).map(value => ({
  value, label: { key: findingSeverityKey(value), fallback: FINDING_SEVERITY_LABEL[value] },
}));
