const OPEN_ISSUES_FACT_ID = 'open-issues';

export const TELEMETRY_OPEN_ISSUES_FIELD = {
    id: OPEN_ISSUES_FACT_ID, title: { key: 'plugins.telemetry.text.openIssues', fallback: 'Open issues' }, source: { resource: 'environment-open-issues', fact: OPEN_ISSUES_FACT_ID },
    value: { kind: 'number', unit: '{issue}' }, byline: true,
    column: { width: 112, align: 'end', priority: 17, defaultHidden: true },
} as const;

export const TELEMETRY_ENVIRONMENT_ISSUE_FACTS_READ = { pluginId: 'happier.telemetry', localId: 'exceptions/environment-facts-v1' } as const;

export const TELEMETRY_LAST_ISSUE_SEEN_FACT_ID = 'last-issue-seen';
export const TELEMETRY_LATEST_ISSUE_ENTRY_FACT_ID = 'latest-issue-entry';
