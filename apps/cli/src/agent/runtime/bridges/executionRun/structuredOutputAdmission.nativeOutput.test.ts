import { describe, expect, it } from 'vitest';
import { ProviderModelDescriptorV1Schema } from '@happier-dev/protocol/models/descriptor';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { assertExecutionRunStructuredAnalysisModelAllowed, readExecutionRunSelectedModelStructuredOutputSupport } from './structuredOutputAdmission';

describe('Review native output selection', () => {
  it.each(['supported', 'unsupported', 'unknown'] as const)('uses the selected native model fact: %s', async structuredOutput => {
    expect(await readExecutionRunSelectedModelStructuredOutputSupport({
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, modelId: 'selected',
      readNativeOfferedModel: async () => ({ id: 'selected', name: 'Selected', capabilities: { structuredOutput } }),
    })).toBe(structuredOutput === 'supported');
  });

  it.each([undefined, 'selected'])('uses the prepared Provider fact without reading the native catalog (%s)', async modelId => {
    let catalogReads = 0;
    expect(await readExecutionRunSelectedModelStructuredOutputSupport({
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, modelId,
      prepared: { providerBinding: { model: { id: 'selected', name: 'Selected', capabilities: { structuredOutput: 'supported' } } } },
      readNativeOfferedModel: async () => { catalogReads += 1; return undefined; },
    })).toBe(true);
    expect(catalogReads).toBe(0);
  });

  it('reuses the native model already read for review preparation', async () => {
    let catalogReads = 0;
    expect(await readExecutionRunSelectedModelStructuredOutputSupport({
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, modelId: 'selected',
      nativeOfferedModel: { id: 'selected', name: 'Selected', capabilities: { structuredOutput: 'supported' } },
      readNativeOfferedModel: async () => { catalogReads += 1; return undefined; },
    })).toBe(true);
    expect(catalogReads).toBe(0);
  });

  it('preserves a failed catalog read instead of treating it as unsupported discovery', async () => {
    await expect(readExecutionRunSelectedModelStructuredOutputSupport({
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, modelId: 'selected',
      readNativeOfferedModel: async () => { throw Object.assign(new Error('Catalog unavailable'), { code: 'model_catalog_unavailable' }); },
    })).rejects.toMatchObject({ code: 'model_catalog_unavailable' });
  });

  it('preserves cancellation instead of starting prompt fallback', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('Stopped', 'AbortError'));
    await expect(readExecutionRunSelectedModelStructuredOutputSupport({
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, signal: controller.signal,
    })).rejects.toMatchObject({ name: 'AbortError' });
  });
});


it.each([undefined, 'default'])('does not probe the unspecified native model (%s)', async modelId => {
  let catalogReads = 0;
  expect(await readExecutionRunSelectedModelStructuredOutputSupport({
    backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, modelId,
    readNativeOfferedModel: async () => { catalogReads += 1; return undefined; },
  })).toBe(false);
  expect(catalogReads).toBe(0);
  // A declared default is real model evidence and keeps its schema support.
  expect(await readExecutionRunSelectedModelStructuredOutputSupport({
    backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, modelId,
    nativeOfferedModel: { id: 'default', name: 'Declared default', capabilities: { structuredOutput: 'supported' } },
    readNativeOfferedModel: async () => { catalogReads += 1; return undefined; },
  })).toBe(true);
  expect(catalogReads).toBe(0);
});


it('does not read a native model catalog for a profile without a native output schema', async () => {
  let reads = 0;
  expect(await readExecutionRunSelectedModelStructuredOutputSupport({
    backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, modelId: 'selected', profile: {},
    readNativeOfferedModel: async () => { reads += 1; return { id: 'selected', name: 'Selected', capabilities: { structuredOutput: 'supported' } }; },
  })).toBe(false);
  expect(reads).toBe(0);
});

it('admits strict Walkthrough output only on the prepared Responses endpoint', async () => {
  const parsed = ProviderModelDescriptorV1Schema.safeParse({
    id: 'openai/gpt-oss-20b', name: 'GPT OSS 20B',
    apiCapabilities: { openaiResponses: { structuredOutput: 'supported' } },
  });
  expect(parsed.success).toBe(true);
  if (!parsed.success) return;
  const model = parsed.data;
  const input = {
    backendTarget: { kind: 'builtInAgent' as const, agentId: 'codex' },
    intent: 'scm_diff_summary',
    modelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: ProviderConnectionIdSchema.parse('pc_test'), modelId: model.id },
  };
  const using = (protocol: 'openai-responses' | 'openai-chat' | 'anthropic') => ({
    ...input, prepared: { providerBinding: { model, upstream: { protocol } } },
  });
  await expect(assertExecutionRunStructuredAnalysisModelAllowed(using('openai-responses'))).resolves.toBeUndefined();
  for (const protocol of ['openai-chat', 'anthropic'] as const) {
    await expect(assertExecutionRunStructuredAnalysisModelAllowed(using(protocol)))
      .rejects.toMatchObject({ code: 'model_structured_output_unsupported' });
  }
});


it('admits strict Claude Walkthrough output only on the prepared Messages endpoint', async () => {
  const parsed = ProviderModelDescriptorV1Schema.safeParse({
    id: 'anthropic/claude-haiku-5.5', name: 'Claude Haiku 5.5',
    apiCapabilities: { anthropic: { structuredOutput: 'supported' } },
  });
  expect(parsed.success).toBe(true);
  if (!parsed.success) return;
  const model = parsed.data;
  const using = (protocol: 'anthropic' | 'openai-chat' | 'openai-responses') => ({
    backendTarget: { kind: 'builtInAgent' as const, agentId: 'claude' },
    intent: 'scm_diff_summary',
    modelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: ProviderConnectionIdSchema.parse('pc_test'), modelId: model.id },
    prepared: { providerBinding: { model, upstream: { protocol } } },
  });
  await expect(assertExecutionRunStructuredAnalysisModelAllowed(using('anthropic'))).resolves.toBeUndefined();
  for (const protocol of ['openai-chat', 'openai-responses'] as const) {
    await expect(assertExecutionRunStructuredAnalysisModelAllowed(using(protocol)))
      .rejects.toMatchObject({ code: 'model_structured_output_unsupported' });
  }
});
