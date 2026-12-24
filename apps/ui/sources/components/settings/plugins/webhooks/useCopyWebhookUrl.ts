import * as React from 'react';
import { useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PluginWebhookEndpointReadResultV1Schema } from '@happier-dev/protocol/plugins/webhooks/endpointV1';

import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { Modal } from '@/modal';
import type { PluginWebhookAdministrationHttpClient } from '@/sync/api/plugins/webhooks/endpointActions';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { writeResolvedClipboardTextFromUi } from '@/utils/ui/clipboard';

export function alertWebhookOperationFailure(error: unknown): Promise<void> {
    const message = resolveActionExecutionErrorMessage(error, t('settingsPlugins.webhookAdministration.operationFailed'), { closedCodesOnly: true });
    return Modal.alertAsync(t('common.error'), message);
}

/** The address leaves the Home only for this copy: it is read when the person asks and never kept on the page. */
export function useCopyWebhookUrl(scope: ServerAccountScope | null, executeAction: PluginWebhookAdministrationHttpClient['executeAction']): Readonly<{
    copied: boolean; copy: (webhookEndpointId: string) => Promise<void>;
}> {
    const writeClipboard = useClipboardWrite(scope);
    const feedback = useHappierCopyFeedback();
    const { markCopied } = feedback;
    const copy = React.useCallback(async (webhookEndpointId: string) => {
        try {
            const copied = await writeResolvedClipboardTextFromUi(async () => PluginWebhookEndpointReadResultV1Schema.parse(
                await executeAction('plugin.webhook.endpoint.read', { webhookEndpointId })).publicUrl, writeClipboard);
            if (copied) markCopied();
            else await Modal.alertAsync(t('common.error'), t('items.failedToCopyToClipboard'));
        } catch (error) {
            if (error instanceof HappyError && isActionApprovalDeclinedErrorCode(error.code)) return;
            await alertWebhookOperationFailure(error);
        }
    }, [executeAction, markCopied, writeClipboard]);
    return { copied: feedback.isCopied(), copy };
}
