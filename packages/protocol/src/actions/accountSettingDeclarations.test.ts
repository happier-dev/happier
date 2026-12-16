import { describe, expect, it } from 'vitest';

import { ACCOUNT_SETTING_DECLARATIONS_V1, readAccountSettingDeclarationV1 } from './accountSettingDeclarations.js';
import { getActionSpec } from './actionSpecs.js';
import { resolveCredentialActionAdmissionV1 } from './decisionAuthority.js';

describe('Account Settings mutation admission', () => {
  it('admits former person-only Settings writes through the ordinary grant and approval policy', () => {
    for (const actionId of [
      'settings.set',
      'settings.reset',
      'settings.invoke',
    ] as const) {
      for (const anchor of [
        'transcript.showToolCalls',
        'delegation.approvalReviewerEnabled',
        'delegation.workDepthLimit',
        'transcript.askBeforeLoadingExternalGifs',
        'transcript.expressionSkinTone',
      ]) {
        expect(
          resolveCredentialActionAdmissionV1({
            spec: getActionSpec(actionId),
            grant: null,
            surface: 'api',
            hasExternalCredential: true,
            authority: 'account_automation',
            actionInput: { anchor },
          }),
          `${actionId}:${anchor}`,
        ).toEqual({ ok: true });
      }
    }
  });

  it('declares the picker\'s skin tone beside GIF consent, bound to the one Account key the picker writes', () => {
    expect(readAccountSettingDeclarationV1('transcript.expressionSkinTone')).toBe(ACCOUNT_SETTING_DECLARATIONS_V1.expressionSkinTone);
    expect(ACCOUNT_SETTING_DECLARATIONS_V1.expressionSkinTone.storage).toMatchObject({ scope: 'account', key: 'expressionSkinTone', access: 'read_write' });
    expect(ACCOUNT_SETTING_DECLARATIONS_V1.askBeforeLoadingExternalGifs.storage).toMatchObject({ scope: 'account', key: 'askBeforeLoadingExternalGifs' });
  });
});
