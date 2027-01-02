import { useEnvironmentRecord } from '@/components/projects/deployments/useEnvironmentName';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

type EnvironmentRecord = ReturnType<typeof useEnvironmentRecord>;

export type WorkflowAppReading = Readonly<{
    record: EnvironmentRecord['value'];
    binding: ReturnType<typeof useServerCredentialAccountScopeBinding>['binding'];
    /** The app's name, or the word for why it has none to show. */
    title: string;
    loading: boolean;
    /** Removed, or no longer shown to this person. */
    gone: boolean;
    /** The read failed, which says nothing about the app; `refresh` repeats it. */
    unreadable: boolean;
    refresh: EnvironmentRecord['refresh'];
}>;

/** The app a Workflow step works on, in the same words in its editor and on a Run's page; null while it names none. */
export function useWorkflowAppReading(serverId: string | null, environmentId: string | null): WorkflowAppReading | null {
    const { value, settled, missing, refresh } = useEnvironmentRecord(serverId, environmentId);
    const { binding, resolution } = useServerCredentialAccountScopeBinding(environmentId === null ? null : serverId);
    if (environmentId === null) return null;
    const gone = missing || value?.environment.deletedAtMs !== undefined;
    const loading = !gone && value === null && !settled && (resolution.kind === 'bound' || resolution.kind === 'resolving');
    const unreadable = !gone && !loading && value === null;
    const title = gone || unreadable ? t('common.unavailable') : loading ? t('common.loading')
        : value?.content?.name ?? t('workflows.triggers.card.subjectKinds.app.this');
    return { record: value, binding, title, loading, gone, unreadable, refresh };
}
