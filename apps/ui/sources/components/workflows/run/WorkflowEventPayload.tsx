import * as React from 'react';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useAccountContentRelink } from '@/components/settings/account/useAccountContentRelink';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import type { AutomationRunDetailPrivateContentInspection } from '@/sync/domains/automations/automationRunDetailInspection';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

export function formatStructuredPrivateDetail(value: unknown): string {
    try {
        return createCanonicalJsonSigningInput(value);
    } catch {
        return t('common.unavailable');
    }
}

export function formatPrivateDetailFailure(
    reason: 'materialUnavailable' | 'currentnessUnavailable' | 'modeMismatch' | 'contentInvalid' | 'heldByPrivateService',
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
        case 'heldByPrivateService':
            return t('automations.detail.runDetail.heldByPrivateService');
    }
}

function EventPayloadRelink({ scope }: Readonly<{ scope: ServerAccountScope }>): React.ReactElement | null {
    const onRelink = useAccountContentRelink(useRouter(), scope);
    return onRelink ? <Item testID="workflow-event-payload-relink" title={t('status.encryptedRepairNeeded')}
        subtitle={t('connect.signInShowQr')} icon={<Icon name="qr-code" />} onPress={onRelink} /> : null;
}

export function WorkflowEventPayload({ event, scope }: Readonly<{
    event: NonNullable<AutomationRunDetailPrivateContentInspection['event']>;
    scope?: ServerAccountScope;
}>): React.ReactElement {
    if (event.kind !== 'available') {
        return <>
            <Item title={formatPrivateDetailFailure(event.reason)} mode="info" showChevron={false} />
            {event.reason === 'materialUnavailable' && scope ? <EventPayloadRelink scope={scope} /> : null}
        </>;
    }
    const payload = formatStructuredPrivateDetail(event.evidence.payload);
    return <Item title={payload} titleLines={0} copy={payload} showChevron={false} />;
}
