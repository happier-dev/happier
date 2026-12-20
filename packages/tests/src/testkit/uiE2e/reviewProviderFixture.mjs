import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fromRepo } from './retainedReviewBed.mjs';

export async function setupOpenCode({ testDir }) {
  const { writeOpenCodeResponsesBoundary } = await fromRepo('packages/tests/src/testkit/openCodeNativeBoundary.ts');
  const bin = join(testDir, 'opencode-bin');
  await mkdir(bin);
  await writeOpenCodeResponsesBoundary(bin, { auditNativeSessions: true });
  return { HAPPIER_OPENCODE_BACKEND_MODE: 'server',
    HAPPIER_OPENCODE_PATH: join(bin, process.platform === 'win32' ? 'opencode.cmd' : 'opencode') };
}

export function enrollOpenCode(fixture, respond) {
  return enrollReviewProvider(fixture, { engineId: 'opencode', modelId: 'deepseek-flash', respond });
}

export async function enrollReviewProvider(fixture, { engineId, modelId, respond }) {
  const { buildBackendTargetKeyV2 } = await fromRepo('packages/protocol/src/backends/targets/backendTargetRefV2.ts');
  const { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES_V1 } =
    await fromRepo('packages/protocol/src/generated/agents/bundledAgentIdentitiesV1.ts');
  const { normalizeCustomProviderTemplateV1 } =
    await fromRepo('packages/protocol/src/providers/connections/normalizeCustomTemplateV1.ts');
  const chat = engineId === 'opencode';
  const protocol = chat ? 'openai-chat' : 'openai-responses';
  const upstream = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== (chat ? '/v1/chat/completions' : '/v1/responses')) {
      response.writeHead(404).end();
      return;
    }
    try {
      let body = '';
      for await (const chunk of request) body += chunk;
      const { model, messages, input } = JSON.parse(body);
      const prompt = chat ? messages.map(message => message.content).join('\n') : JSON.stringify(input);
      const content = await respond({ model, prompt });
      const reply = chat ? { choices: [{ message: { content } }] }
        : { output: [{ type: 'message', content: [{ type: 'output_text', text: content }] }] };
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    } catch {
      response.writeHead(502).end();
    }
  });
  upstream.listen(0, '127.0.0.1');
  fixture.dispose(() => new Promise((resolve, reject) => upstream.close(error => error ? reject(error) : resolve())));
  await once(upstream, 'listening');
  const machine = { machineId: fixture.machineId };
  const action = (id, input) => fixture.action(id, input, { machine: true });
  const baseUrl = `http://127.0.0.1:${upstream.address().port}/v1`;
  const agentTargetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES_V1[engineId] });
  const connectionId = `pc_${randomUUID()}`;
  const created = await action('providers.connections.create_custom', {
    action: 'createCustom', connectionId, savedSecretId: null, enable: false, ...machine,
    template: normalizeCustomProviderTemplateV1({
      name: `Disposable ${engineId} Provider`, protocol, baseUrl, catalog: 'manual',
    }),
    manualModels: [{ id: modelId }],
  });
  assert.equal(created.status, 'success');
  assert.equal(created.connection.connectionId, connectionId);
  const enabled = await action('providers.connections.enabled.set', {
    action: 'setEnabled', connectionId, scope: 'machine', enabled: true, ...machine,
  });
  assert.equal(enabled.status, 'success', enabled.error?.code);
  const projection = await action('providers.models.projection', { agentTargetKey, sourceConnectionId: connectionId, ...machine });
  assert.equal(projection.status, 'success');
  const group = projection.groups.find(row => row.connectionId === connectionId);
  assert.ok(group, 'The daemon must publish the exact Provider source');
  assert.equal(group.authorization.authorized, true, group.authorization.error?.code);
  const match = group.rows.find(row => row.ref.modelId === modelId);
  assert.ok(match, 'The daemon must publish the disposable Provider model');
  const compatibility = match.compatibility;
  if (compatibility.result.status === 'experimental' && !compatibility.confirmed) {
    const confirmation = await action('providers.models.experimental.confirm', {
      action: 'confirmExperimental', connectionId, agentTargetKey, expectedConnectionRevision: group.connectionRevision,
      modelId: compatibility.result.confirmationScope.kind === 'connection' ? null : modelId,
      compatibilityFingerprint: compatibility.compatibilityFingerprint,
    });
    assert.equal(confirmation.status, 'success');
  }
  return { engineId, ref: match.ref, modelId, providerConnectionId: connectionId };
}

export async function reviewReply(findings) {
  const { ReviewModelFindingSchema } = await fromRepo('packages/protocol/src/reviews/ReviewFinding.ts');
  return JSON.stringify({ summary: 'Synthetic upstream review of the test repository.',
    reviewOutcome: 'complete', findings: findings.map((finding, i) => ReviewModelFindingSchema.parse({
      id: `review-finding-${i}`, severity: 'medium', category: 'correctness',
      endLine: finding.startLine, summary: finding.title, ...finding,
    })) });
}
