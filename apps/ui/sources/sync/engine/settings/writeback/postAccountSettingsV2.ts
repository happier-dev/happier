import { AccountScopedWritePolicyChangedResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountSettingsV2UpdateResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { readRemoteAlertPolicyStatusHeader, type AccountSettingsBaselineRequest } from '../accountSettingsBaseline';

export async function postAccountSettingsV2(params: Readonly<{
    request: AccountSettingsBaselineRequest;
    credentials: AuthCredentials;
    update: Readonly<Record<string, unknown>>;
}>) {
    const response = await params.request('/v2/account/settings', {
        method: 'POST',
        body: JSON.stringify(params.update),
        headers: {
            'Authorization': `Bearer ${params.credentials.token}`,
            'Content-Type': 'application/json',
        },
    });

    const data: unknown = await response.json().catch(() => null);
    if (response.status === 409) {
        const policyChanged = AccountScopedWritePolicyChangedResponseSchema.safeParse(data);
        if (policyChanged.success) return policyChanged.data;
    }
    const parsed = AccountSettingsV2UpdateResponseSchema.safeParse(data);
    if (response.ok && parsed.success) return { ...parsed.data, remoteAlertPolicyStatus: readRemoteAlertPolicyStatusHeader(response.headers) };
    if (response.status === 404) {
        throw Object.assign(new Error('settings_v2_not_supported'), { code: 'settings_v2_not_supported' });
    }
    if (parsed.success) return parsed.data;
    throw new Error(`Failed to update settings (v2): ${response.status}`);
}
