import { describe, expect, it } from 'vitest';

import { buildPiExtensionUiQuestionRequest, parsePiBlockingExtensionUiRequest } from './extensionUi.js';

describe('Pi extension questions', () => {
  it.each(['select', 'confirm', 'input', 'editor'] as const)('leaves the %s tray title to the App', (method) => {
    const request = parsePiBlockingExtensionUiRequest({
      type: 'extension_ui_request',
      id: 'pi-scope',
      method,
      title: 'Choose a release scope',
      options: ['Patch', 'Minor'],
    });
    if (!request) throw new Error('The native extension question was not recognized');

    const question = buildPiExtensionUiQuestionRequest(request);

    expect(question).not.toHaveProperty('title');
    expect(question.questions[0]?.prompt).toBe('Choose a release scope');
  });
});
