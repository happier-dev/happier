import { describe, expect, it } from 'vitest';

import { extractCodexGeneratedMediaCandidate } from './generatedMedia.js';

describe('extractCodexGeneratedMediaCandidate', () => {
  it('projects a completed app-server image-generation item carried by a file id', () => {
    expect(extractCodexGeneratedMediaCandidate('img_1', {
      type: 'imageGeneration',
      id: 'img_1',
      status: 'completed',
      fileId: 'image-file',
      savedPath: '/tmp/codex/generated.png',
      generationId: 'generation-1',
      transparentBackground: false,
      failure: null,
    })).toEqual({
      itemId: 'img_1',
      origin: {
        source: 'provider-generated',
        agentEventId: 'img_1',
        generationId: 'img_1',
      },
      source: {
        kind: 'local-file',
        path: '/tmp/codex/generated.png',
        fileNameHint: 'generated.png',
        restrictedRoot: '/tmp/codex',
      },
    });
  });

  it.each([
    ['prose', 'saved /tmp/codex/generated.png'],
    ['base64-only official item', {
      type: 'imageGeneration',
      id: 'img_2',
      status: 'completed',
      result: 'iVBORw0KGgo=',
      revisedPrompt: null,
    }],
    ['snake-case aliases', {
      type: 'image_generation_call',
      id: 'img_2',
      status: 'completed',
      result: 'iVBORw0KGgo=',
      revised_prompt: null,
      saved_path: '/tmp/codex/generated.png',
    }],
    ['relative saved path', {
      type: 'imageGeneration',
      id: 'img_2',
      status: 'completed',
      result: 'iVBORw0KGgo=',
      revisedPrompt: null,
      savedPath: 'relative/generated.png',
    }],
    ['unsupported SVG path', {
      type: 'imageGeneration',
      id: 'img_2',
      status: 'completed',
      result: 'PHN2Zz4=',
      revisedPrompt: null,
      savedPath: '/tmp/codex/generated.svg',
    }],
    ['nonterminal item', {
      type: 'imageGeneration',
      id: 'img_2',
      status: 'generating',
      result: 'iVBORw0KGgo=',
      revisedPrompt: null,
      savedPath: '/tmp/codex/generated.png',
    }],
    ['mismatched item id', {
      type: 'imageGeneration',
      id: 'another-item',
      status: 'completed',
      result: 'iVBORw0KGgo=',
      revisedPrompt: null,
      savedPath: '/tmp/codex/generated.png',
    }],
    ['untrusted path alias without a saved path', {
      type: 'imageGeneration',
      id: 'img_2',
      status: 'completed',
      result: 'iVBORw0KGgo=',
      revisedPrompt: null,
      savedPath: null,
      path: '/tmp/other/guessed.png',
    }],
  ])('rejects %s', (_name, item) => {
    expect(extractCodexGeneratedMediaCandidate('img_2', item as Record<string, unknown>))
      .toBeNull();
  });
});
