import { presentConnectSheet } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import type { ValueRefV1 } from '@happier-dev/protocol/valueRefs/valueRefV1';

export async function selectBotTemplateMcpSecretInput(params: Readonly<{
    scope: AccountSettingsScope | null;
    label: string;
    current?: ValueRefV1;
}>): Promise<Extract<ValueRefV1, { t: 'savedSecret' }> | null> {
    const result = await presentConnectSheet({
        scope: params.scope,
        intent: 'link',
        service: { kind: 'key', suggestedName: params.label },
        ...(params.current?.t === 'savedSecret' ? { current: params.current.secretId } : {}),
    });
    return result.kind === 'dismissed' ? null : { t: 'savedSecret', secretId: result.secretRef };
}
