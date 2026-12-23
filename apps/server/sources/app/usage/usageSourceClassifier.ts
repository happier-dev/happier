export const PAID_AUTOMATIC_WORK_USAGE_SOURCE = "paid_automatic_work";
export const TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE = "team_credential_admission";
export const TEAM_CREDENTIAL_EXTERNAL_TERMINAL_USAGE_SOURCE = "team_credential_external_terminal";

export const TEAM_CREDENTIAL_ONLY_USAGE_SOURCES = Object.freeze([
    TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE,
    TEAM_CREDENTIAL_EXTERNAL_TERMINAL_USAGE_SOURCE,
] as const);

export function isTeamCredentialOnlyUsageSource(source: string | null): boolean {
    return source !== null && (TEAM_CREDENTIAL_ONLY_USAGE_SOURCES as readonly string[]).includes(source);
}

export type TeamCredentialUsageObservationClass =
    | "request_admission"
    | "agent_observed"
    | "external_terminal";

/**
 * Classifies one resource-attributed UsageEvent into the three disjoint
 * observation families exposed by the Team credential usage query.
 */
export function classifyTeamCredentialUsageObservationSource(
    source: string | null,
): TeamCredentialUsageObservationClass {
    if (source === TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE) return "request_admission";
    if (source === TEAM_CREDENTIAL_EXTERNAL_TERMINAL_USAGE_SOURCE) return "external_terminal";
    return "agent_observed";
}
