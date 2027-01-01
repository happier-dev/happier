import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { t } from '@/text';
import type { TranslationKeyNoParams } from '@/text/i18n';

/** What a connected place answered, in the sentences Triage already says it with. */
const REFUSALS: Readonly<Record<string, TranslationKeyNoParams>> = {
    'sentry-token-invalid': 'plugins.triage.surface.failure.authentication',
    'sentry-account-materialization-failed': 'plugins.triage.surface.failure.authentication',
    'sentry-authorization-header-unavailable': 'plugins.triage.surface.failure.authentication',
    connected_service_credential_reconnect_required: 'plugins.triage.surface.failure.authentication',
    account_unavailable: 'plugins.triage.surface.failure.authentication',
    'sentry-insufficient-permission': 'plugins.triage.surface.failure.permission',
    plugin_host_access_resource_not_selected: 'plugins.triage.surface.failure.permission',
    'sentry-rate-limited': 'plugins.triage.surface.failure.rateLimit',
    'sentry-rate-limited-unhinted': 'plugins.triage.surface.failure.rateLimit',
    'sentry-upstream-unavailable': 'plugins.triage.surface.failure.transient',
    'sentry-deadline-elapsed': 'plugins.triage.surface.failure.transient',
};

/** Why one place wasn't read, or nothing where only its code is known and says nothing to a person. */
export function describeWaysReadReason(code: string | undefined): string | null {
    const known = code === undefined ? undefined : REFUSALS[code];
    return known ? t(known) : null;
}

/** Why the Home won't let a coming look read one place. */
export function describeWaysReviewRefusal(error: unknown): string {
    return (error instanceof WorkflowActionError ? describeWaysReadReason(error.rawCode ?? undefined) : null) ?? resolveWorkflowProblemPresentation(error).message;
}
