import { createHash, randomUUID } from 'node:crypto';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';
import {
  AutomationDefinitionCreateRequestSchema,
  AutomationDefinitionDetailAnswerSchema,
  AutomationV3WorkerClaimResponseSchema,
  type AutomationAssignmentInput,
} from '@happier-dev/protocol/automations/automationApiV3';
import { signMachineInstallationMessage } from '@happier-dev/protocol/machines/identity/installationSignature';
import {
  createPluginInstallationManifestPublisherSigningInputV1,
  PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1,
  stringifyPluginInstallationManifestCanonicalJsonV1,
} from '@happier-dev/protocol/plugins/installations/manifests';

import { fetchJson } from './http';
import { buildPlainMachineContentFixture, createMachineInstallationIdentityFixture, registerMachineIdentity } from './machineIdentity';

type AutomationHome = Readonly<{ baseUrl: string; token: string }>;
const compatibilityHeaders = buildAccountStoredContentCompatibilityHttpHeadersV1(
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
);

export async function requestAutomationV3(home: AutomationHome, path: string, options: {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
} = {}): Promise<unknown> {
  const hasBody = options.body !== undefined;
  const response = await fetchJson<unknown>(`${home.baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${home.token}`,
      ...compatibilityHeaders,
      ...options.headers,
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(hasBody ? { body: JSON.stringify(options.body) } : {}),
    timeoutMs: 15_000,
  });
  if (response.status < 200 || response.status >= 300) {
    const data = response.data;
    const error = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
      ? data.error
      : 'unknown';
    throw new Error(`Automation request failed (${response.status}) ${path}: ${error}`);
  }
  return response.data;
}

export function automationInterval(everyMs: number) {
  return { kind: 'interval' as const, everyMs, scheduleExpr: null, timezone: null };
}

export async function createScheduledAutomationV3(
  home: AutomationHome, name: string, assignments: AutomationAssignmentInput[],
) {
  const body = AutomationDefinitionCreateRequestSchema.parse({
    automationId: randomUUID(),
    name,
    enabled: true,
    triggers: [{
      triggerId: randomUUID(),
      trigger: { kind: 'schedule', enabled: true, schedule: automationInterval(60_000) },
    }],
    // This worker boundary can settle an Action without producing a Session.
    executionRecipe: {
      v: 1,
      templateVersion: 1,
      target: { kind: 'contributedAction', action: { pluginId: 'happier.test.automation', localId: 'check' } },
      template: { t: 'plain', v: { v: 1, prompt: '', actionInput: { kind: 'literal', value: {} } } },
      triggerEvidence: null,
    },
    assignments,
  });
  return AutomationDefinitionDetailAnswerSchema.parse(await requestAutomationV3(home, '/v3/automations', {
    method: 'POST', body,
  }));
}

export async function registerAutomationWorkerV3(home: AutomationHome, machineId: string) {
  const installation = createMachineInstallationIdentityFixture();
  const machine = await registerMachineIdentity({
    ...home, machineId, installation, ...buildPlainMachineContentFixture(machineId),
  });
  if (machine.status !== 200 || machine.machine?.installationId !== installation.installationId) {
    throw new Error(`Failed to register Automation worker ${machineId} (status=${machine.status})`);
  }

  async function post(path: string, body: unknown) {
    const unsignedProof = {
      v: 1 as const,
      alg: 'ml-dsa-65-machine-installation-v1' as const,
      method: 'POST' as const,
      machineId,
      installationId: installation.installationId,
      issuedAt: Date.now(),
      nonce: randomUUID(),
      path,
      bodySha256Base64Url: createHash('sha256')
        .update(stringifyPluginInstallationManifestCanonicalJsonV1(body))
        .digest('base64url'),
    };
    const signatureBase64Url = Buffer.from(signMachineInstallationMessage(
      createPluginInstallationManifestPublisherSigningInputV1({ proof: unsignedProof }),
      Buffer.from(installation.privateKeyBase64, 'base64url'),
    )).toString('base64url');
    const publisher = Buffer.from(JSON.stringify({ proof: { ...unsignedProof, signatureBase64Url } })).toString('base64url');
    return requestAutomationV3(home, path, {
      method: 'POST', body, headers: { [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisher },
    });
  }

  return {
    post,
    async claim() {
      return AutomationV3WorkerClaimResponseSchema.parse(await post('/v3/automations/runs/claim', {
        machineId, leaseDurationMs: 30_000, scope: 'execution',
      }));
    },
  };
}
