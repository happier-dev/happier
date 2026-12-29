import { createPluginWebhookIdentityFingerprintV1 } from '@happier-dev/protocol/plugins/webhooks/installationIdentityV1';

export { createPluginWebhookIdentityFingerprintV1 };

/** Index identity only; retain the exact checkId for correspondence and receipt hints. */
export function createPluginWebhookCheckIdDigestV1(checkId: string): string {
    return checkId === '' ? '' : createPluginWebhookIdentityFingerprintV1(checkId);
}
