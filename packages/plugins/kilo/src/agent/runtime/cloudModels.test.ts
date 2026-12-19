import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { expect, it } from 'vitest';

import { activate } from '../../activate.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';

it('lists selectable Kilo Cloud models with the selected Cloud Account purpose', async () => {
  const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
  try {
    const catalog = kit.registration('agents', 'kilo')?.preflightSessionControls?.cloudModels;
    if (!catalog) throw new Error('The active Kilo contribution has no Cloud model catalog');
    const requests: HttpRequest[] = [];
    let status = 200;
    const http = createPluginHttpFixture({ async request(request) {
      requests.push(request);
      return { status, headers: {}, body: new TextEncoder().encode(JSON.stringify(status === 200 ? { data: [
        { id: 'kilo-auto/free', name: 'Kilo Auto Free', supported_parameters: ['tools'] },
        { id: 'fixture-image', architecture: { output_modalities: ['text', 'image'] }, supported_parameters: ['tools'] },
        { id: 'fixture-text-only', supported_parameters: ['temperature'] },
      ] } : { detail: 'private vendor diagnostic' })) };
    } });
    const signal = new AbortController().signal;
    await expect(catalog.read({ http, signal })).resolves.toEqual([{ id: 'kilo/kilo-auto/free', name: 'Kilo Auto Free' }]);
    expect(requests).toEqual([expect.objectContaining({
      url: 'https://ai-gateway.kilo.ai/api/v1/models', method: 'GET', redirect: 'error',
      credentialBinding: { kind: 'connectedAccountPurpose', purpose: catalog.purpose.purpose,
        origin: 'https://ai-gateway.kilo.ai', method: 'GET', headerNames: ['authorization'] },
    })]);

    status = 401;
    await expect(catalog.read({ http, signal })).rejects.toMatchObject({
      code: 'provider_endpoint_auth_required', data: { effectAttempted: false },
    });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
  } finally {
    await kit.dispose();
  }
});
