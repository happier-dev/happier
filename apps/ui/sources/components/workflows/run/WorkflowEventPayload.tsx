import * as React from 'react';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { Item } from '@/components/ui/lists/Item';
import type { AutomationRunDetailPrivateContentInspection } from '@/sync/domains/automations/automationRunDetailInspection';
import { t } from '@/text';

export function formatStructuredPrivateDetail(value: unknown): string {
    try {
        return createCanonicalJsonSigningInput(value);
    } catch {
        return t('common.unavailable');
    }
}

export function formatPrivateDetailFailure(
    reason: 'materialUnavailable' | 'currentnessUnavailable' | 'modeMismatch' | 'contentInvalid',
): string {
    switch (reason) {
        case 'currentnessUnavailable':
            return t('automations.detail.runDetail.currentnessUnavailable');
        case 'materialUnavailable':
            return t('automations.detail.runDetail.materialUnavailable');
        case 'modeMismatch':
            return t('automations.detail.runDetail.modeMismatch');
        case 'contentInvalid':
            return t('automations.detail.runDetail.contentInvalid');
    }
}

export function WorkflowEventPayload({ event }: Readonly<{
    event: NonNullable<AutomationRunDetailPrivateContentInspection['event']>;
}>): React.ReactElement {
    if (event.kind !== 'available') {
        return <Item title={formatPrivateDetailFailure(event.reason)} mode="info" showChevron={false} />;
    }
    const payload = formatStructuredPrivateDetail(event.evidence.payload);
    return <Item title={payload} titleLines={0} copy={payload} showChevron={false} />;
}
