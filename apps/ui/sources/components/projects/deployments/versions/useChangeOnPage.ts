import { useOpenPageEditor, type OpenPageEditorRequest } from '@/components/browser/pageEditor/openPageEditor';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { presentPageEditorOpening } from './presentPageEditorOpening';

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
        void openEditor({ projectSourceId, environmentId, address, key, ...(look ? { look } : {}) })
            .then((result) => presentPageEditorOpening(result, onOpenApproval));
    });
    return address ? change : undefined;
}
