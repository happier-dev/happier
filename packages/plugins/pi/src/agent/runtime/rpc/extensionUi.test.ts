import { describe, expect, it } from 'vitest';

import {
  buildPiExtensionUiQuestionRequest,
  buildPiExtensionUiResponse,
  parsePiBlockingExtensionUiRequest,
} from './extensionUi.js';

describe('Pi extension questions', () => {
  it('returns the selected native value and keeps cancellation distinct', () => {
    const id = 'pi-scope';
    const nativeRequest = {
      type: 'extension_ui_request',
      id,
      method: 'select',
      title: 'Choose a release scope',
      options: ['Patch', 'Patch '],
    };
    expect(parsePiBlockingExtensionUiRequest({ ...nativeRequest, options: ['  '] })).toBeNull();
    const request = parsePiBlockingExtensionUiRequest(nativeRequest);
    if (!request) throw new Error('The native extension question was not recognized');

    expect(buildPiExtensionUiResponse(request, { status: 'cancelled' })).toEqual({
      type: 'extension_ui_response', id, cancelled: true,
    });
    expect(buildPiExtensionUiResponse(request, {
      status: 'answered',
      answers: { [id]: { kind: 'singleChoice', answer: { kind: 'choice', choiceId: 'choice-1' } } },
    })).toEqual({
      type: 'extension_ui_response', id, value: 'Patch ',
    });
  });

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
