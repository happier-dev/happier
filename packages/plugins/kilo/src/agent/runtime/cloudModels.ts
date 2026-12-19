import { isRecord, PluginError } from '@happier-dev/plugin-sdk';
import type { AgentPreflightSessionControlsContributionV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import { KILO_CLOUD_GATEWAY_BASE, KILO_CLOUD_GATEWAY_ORIGIN, KILO_CLOUD_QUALIFIED_PURPOSE } from '../../connectedAccounts/cloudIdentity.js';

export const KILO_CLOUD_MODELS = {
  purpose: KILO_CLOUD_QUALIFIED_PURPOSE,
  async read({ http, signal }) {
    const response = await http.request({
      url: `${KILO_CLOUD_GATEWAY_BASE}/models`, method: 'GET', redirect: 'error',
      headers: { accept: 'application/json', 'X-KILOCODE-FEATURE': 'kilo-cli' },
      credentialBinding: { kind: 'connectedAccountPurpose', purpose: KILO_CLOUD_QUALIFIED_PURPOSE.purpose,
        origin: KILO_CLOUD_GATEWAY_ORIGIN, method: 'GET', headerNames: ['authorization'] },
    }, { signal });
    signal.throwIfAborted();
    if (response.status === 401 || response.status === 403) {
      throw new PluginError({ code: 'provider_endpoint_auth_required', message: 'Kilo Cloud refused the selected key.', effectAttempted: false });
    }
    let body: unknown;
    if (response.status >= 200 && response.status < 300) {
      try { body = JSON.parse(new TextDecoder().decode(response.body)); } catch { /* Handled by the catalog shape below. */ }
    }
    if (!isRecord(body) || !Array.isArray(body.data)) {
      throw new PluginError({ code: 'cloud_model_catalog_unavailable', message: 'Kilo Cloud did not return a readable model catalog.', effectAttempted: false });
    }
    const models = new Map<string, { id: string; name: string }>();
    for (const model of body.data) {
      if (!isRecord(model) || typeof model.id !== 'string' || !model.id || models.has(`kilo/${model.id}`)) continue;
      // Match the eligibility check used by Kilo CLI Cloud Start, including legacy rows without tool metadata.
      const output = isRecord(model.architecture) ? model.architecture.output_modalities : undefined;
      if (Array.isArray(output) && output.includes('image')) continue;
      const parameters = model.supported_parameters;
      if (Array.isArray(parameters) && parameters.length > 0 && !parameters.includes('tools')) continue;
      const id = `kilo/${model.id}`;
      const name = typeof model.name === 'string' ? model.name.trim() : '';
      models.set(id, { id, name: name || model.id });
    }
    return [...models.values()];
  },
} satisfies NonNullable<AgentPreflightSessionControlsContributionV1['cloudModels']>;
