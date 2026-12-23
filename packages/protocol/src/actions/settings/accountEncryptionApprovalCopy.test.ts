import { describe, expect, it } from 'vitest';
import {
  describeSettingsDeclarationApprovalSummaryV1,
  readAccountEncryptionConversionApprovalCopyV1,
} from './settingsDeclarations.js';

const convert = (toMode: 'e2ee' | 'plain') => ({
  anchor: 'account.encryptionMode',
  input: { kind: 'account_encryption_mode_convert', toMode },
});

describe('Account encryption conversion approval copy', () => {
  it('names turning encryption on and off from one reader, and the agent summary is that copy', () => {
    const on = readAccountEncryptionConversionApprovalCopyV1(convert('e2ee'));
    const off = readAccountEncryptionConversionApprovalCopyV1(convert('plain'));
    expect(on?.titleKey).toBe('settingsAccount.enableEncryptionConfirmTitle');
    expect(off?.titleKey).toBe('settingsAccount.turnOffEncryption');
    expect(off?.summary).toContain('Turn off end-to-end encryption');
    expect(describeSettingsDeclarationApprovalSummaryV1('settings.invoke', convert('plain'))).toBe(off?.summary);
    expect(describeSettingsDeclarationApprovalSummaryV1('settings.invoke', convert('e2ee'))).toBe(on?.summary);
  });

  it('carries no copy for another invocation', () => {
    expect(readAccountEncryptionConversionApprovalCopyV1({ anchor: 'account.settingsHistory',
      input: { kind: 'account_settings_history_purge', versions: [3] } })).toBeNull();
  });
});
