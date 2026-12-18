import { isRecord } from '@happier-dev/plugin-sdk';
import { createManualTokenConnectedAccount } from '@happier-dev/plugin-sdk/connected-accounts';

import { OPENROUTER_KEY_USAGE_PATH, OPENROUTER_ORIGIN } from '../provider/contribution.js';

export const OPENROUTER_CONNECTED_ACCOUNT_ID = 'openrouter-api-key';

export const connectedApiKey = createManualTokenConnectedAccount({
  name: 'OpenRouter',
  keyDescription: 'an OpenRouter inference API key',
  codePrefix: 'openrouter',
  headers: [{ origin: OPENROUTER_ORIGIN, headerName: 'authorization', scheme: 'bearer' }],
  probe: {
    request: { url: `${OPENROUTER_ORIGIN}${OPENROUTER_KEY_USAGE_PATH}`, method: 'GET' },
    read(value) {
      if (!isRecord(value) || !isRecord(value.data) || typeof value.data.usage !== 'number') return undefined;
      if (value.data.is_management_key === true || value.data.is_provisioning_key === true) {
        return { status: 'rejected', diagnostic: { code: 'openrouter_inference_key_required', severity: 'error',
          message: 'Use an OpenRouter inference API key for model access.' } };
      }
      return { status: 'connected', credentialKind: 'token', displayName: 'OpenRouter API key', scopes: [] };
    },
  },
});
