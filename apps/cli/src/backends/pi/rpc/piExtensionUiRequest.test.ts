import { describe, expect, it } from 'vitest';

import { PI_BRIDGE_USER_INPUT_MARKER_TYPE } from '../bridgeExtension/piBridgeExtensionEnv';
import { parsePiExtensionUserInput } from './piExtensionUiRequest';

const marker = (payload: Record<string, unknown>) => ({
  type: 'extension_ui_request',
  id: 'happier-user-input-1',
  method: 'notify',
  message: JSON.stringify({ type: PI_BRIDGE_USER_INPUT_MARKER_TYPE, ...payload }),
});

describe('parsePiExtensionUserInput', () => {
  it('reads the handoff the bridge attributed the input to', () => {
    expect(parsePiExtensionUserInput(marker({ text: 'hi', handoffLocalId: 'local-1' }))).toEqual({ text: 'hi', handoffLocalId: 'local-1' });
  });

  it('keeps an explicit null attribution distinct from an absent one', () => {
    expect(parsePiExtensionUserInput(marker({ text: 'hi', handoffLocalId: null }))).toEqual({ text: 'hi', handoffLocalId: null });
    const legacy = parsePiExtensionUserInput(marker({ text: 'hi' }));
    expect(legacy).toEqual({ text: 'hi' });
    expect(legacy).not.toHaveProperty('handoffLocalId');
  });

  it('treats a malformed attribution as not attributed', () => {
    expect(parsePiExtensionUserInput(marker({ text: 'hi', handoffLocalId: 7 }))).toEqual({ text: 'hi', handoffLocalId: null });
    expect(parsePiExtensionUserInput(marker({ text: 'hi', handoffLocalId: '' }))).toEqual({ text: 'hi', handoffLocalId: null });
  });

  it('ignores records that are not a user-input marker', () => {
    expect(parsePiExtensionUserInput(marker({ text: '' }))).toBeNull();
    expect(parsePiExtensionUserInput({ type: 'extension_ui_request', method: 'notify', message: 'plain notice' })).toBeNull();
    expect(parsePiExtensionUserInput({ type: 'agent_start' })).toBeNull();
  });
});
