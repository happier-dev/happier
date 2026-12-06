

export type Copy = typeof en;



export const en = {
    encryptionConversionLinksRetained: "Encryption was not changed. Revoke the links in each Artifact’s sharing controls, then try again. Your content is unchanged. Create new links after conversion.",
    recoverAutomationTemplates: 'Recover older triggers',
    recoverAutomationTemplatesDescription: 'Use the keys on this device to recover older triggers. Keys stay here while encrypted sessions or locked triggers still need them.',
    recoverAutomationTemplatesAction: 'Recover',
    recoverAutomationTemplatesComplete: 'Older triggers recovered. The old encryption key stays on this device until you choose to forget it.',
    recoverAutomationTemplatesRetained: 'Recovery checked. Some triggers remain encrypted, locked, or changed. The old encryption key stays on this device.',
    forgetEncryptionKey: 'Forget the old encryption key',
    forgetEncryptionKeyDescription: 'Older encrypted sessions on this device become locked.',
    forgetEncryptionKeyAction: 'Forget',
    forgetEncryptionKeyConfirm: 'Forget the old encryption key?',
    forgetEncryptionKeyWarning: ({ items }: { items: string }) => `Older encrypted sessions on this device become locked. The following encrypted history may become inaccessible:\n\n${items}\n\nThis list reflects the current history. Encrypted sessions created on another device after this check also become locked. Restore the old key to unlock them. Nothing is deleted from your account.`,
    forgetEncryptionKeySession: ({ name, id }: { name: string; id: string }) => `Session: ${name} (${id})`,
    forgetEncryptionKeyTrigger: ({ id }: { id: string }) => `Trigger: ${id}`,
    forgetEncryptionKeyRun: ({ id }: { id: string }) => `Run history: ${id}`,
    forgetEncryptionKeyEmpty: 'No encrypted history was found.',
    forgetEncryptionKeyComplete: 'The old encryption key was forgotten on this device.',
    forgetEncryptionKeyFailed: 'Could not forget the key. Reconnect and try again; encrypted history must be listed before the key can be forgotten.',
    keepEncryptionKeyTitle: 'Switched to unencrypted on another device',
    keepEncryptionKeyDescription: 'Keep this device\'s keys for your older encrypted history and continue unencrypted. If no one on your account made this change, don\'t continue.',
    keepEncryptionKeyAction: 'Keep keys and continue',
    keepEncryptionKeyFailed: 'Could not update this device. Try again.',
    rotateRecoveryKey: "Rotate my recovery key",
    rotateRecoveryKeyDescription: "Save the new recovery key before you finish. Every device will need to sign in again. Anyone who already has copies of your data can still access them.",
    rotateRecoveryKeyFailed: "Could not rotate your recovery key.",
};


export const accountEncryptionRecoveryTranslationsEnglish = { en } as const;
