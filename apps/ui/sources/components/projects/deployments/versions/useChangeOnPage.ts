import { useOpenPageEditor, type OpenPageEditorRequest } from '@/components/browser/pageEditor/openPageEditor';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { t } from '@/text';

/** Opens the live page with this change in Happier's Browser: to change it, or with `look` only to see who gets what. Undefined while the change has no page. */
export function useChangeOnPage(lifetime: ServerAccountScopeLifetime, { projectSourceId, environmentId, key, address, look, onOpenApproval }: Readonly<{
    projectSourceId: string;
    environmentId: string;
    key: string;
    address: string | null;
    look?: OpenPageEditorRequest['look'];
    onOpenApproval: (approvalId: string) => void;
}>): (() => void) | undefined {
    const openEditor = useOpenPageEditor(lifetime);
    const change = useEventCallback(() => {
        if (!address) return;
        void openEditor({ projectSourceId, environmentId, address, key, ...(look ? { look } : {}) }).then((result) => {
            if (result.kind === 'approvalNeeded') onOpenApproval(result.approvalId);
            else if (result.kind === 'refused' && result.failure) alertActionExecutionFailure(result.failure, { title: t('pageEditor.notOpened') });
            else if (result.kind !== 'ok') void Modal.alert(t('pageEditor.notOpened'), t('pageEditor.notOpenedBody'));
        });
    });
    return address ? change : undefined;
}
