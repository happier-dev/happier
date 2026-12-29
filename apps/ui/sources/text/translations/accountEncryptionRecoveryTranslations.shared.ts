

export type Copy = typeof en;



export const en = {
    encryptionModeDescription: "Encrypt your Account content before it’s sent to your Home.",
    enableEncryptionConfirmTitle: "Turn on end-to-end encryption",
    enableEncryptionConfirmSummary: "Your Account content will be encrypted. Your unencrypted Sessions stay readable to this Home and to the people you shared them with, including anything you add to them. Start a new Session to use end-to-end encryption. Keep your recovery key to open encrypted content on another device. If you paired any computers while encryption was off, you’ll need to pair them again. Connected-service usage history is deleted.",
    encryptionKeepAccess: ({ names, plural }: { names: string; plural: boolean }) => `${names} ${plural ? 'keep' : 'keeps'} access to what you shared with them.`,
    encryptionKeepAccessTeamName: ({ name }: { name: string }) => `the Team ${name}`,
    encryptionKeepAccessPeople: ({ count }: { count: number }) => `${count} ${count === 1 ? 'person' : 'people'}`,
    encryptionKeepAccessTeams: ({ count }: { count: number }) => `${count} ${count === 1 ? 'Team' : 'Teams'}`,
    encryptionKeepAccessGroups: ({ count }: { count: number }) => `${count} ${count === 1 ? 'Group' : 'Groups'}`,
    encryptionKeepAccessShowNames: 'Show names',
    encryptionRecoveryKeyRequired: "Enter your recovery key to continue. The key stays on this device.",
    encryptionStaysOnHere: "This Home doesn’t let you turn encryption off again.",
    encryptionUpdateRequired: "Update Happier on this device, then turn on end-to-end encryption again.",
    encryptionSetupRequiredForSharedReaders: "End-to-end encryption is on. Some people need to finish encryption setup before they can open shared content.",
    encryptionConversionLinksRetained: "Encryption was not changed. Revoke the links in each Artifact’s sharing controls, then try again. Your content is unchanged. Create new links after conversion.",
    recoverAutomationTemplates: 'Recover older triggers',
    recoverAutomationTemplatesDescription: 'Use the keys on this device to recover older triggers. Keys stay here while encrypted sessions or locked triggers still need them.',
    recoverAutomationTemplatesAction: 'Recover',
    recoverAutomationTemplatesComplete: 'Older triggers recovered. The old encryption key stays on this device until you choose to forget it.',
    recoverAutomationTemplatesRetained: 'Recovery checked. Some triggers remain encrypted, locked, or changed. The old encryption key stays on this device.',
    turnOffEncryption: 'Turn off encryption',
    turnOffEncryptionSummary: "Without end-to-end encryption, this Home can read your Account content and the items you own. That includes comments and reviews by other people that are stored as part of your items, even if those people no longer have access. People who could read older comments by others on your Documents or Designs only because they had access to the item will lose access to those comments. Your encrypted sessions stay encrypted and become read-only. Work already running in those sessions can’t continue in the App, and requests waiting there can’t be answered. You can still stop it. You can continue them in a new session. Workflow triggers for these sessions stop until you save them again. Connected-service usage history is deleted.",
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
    keepEncryptionKeyAction: 'Keep keys and continue',
    keepEncryptionKeyFailed: 'Could not update this device. Try again.',
    rotateRecoveryKey: "Replace key",
    rotateRecoveryKeyConsequence: "You’ll be signed out on every device, including this one. Your Machines need to be paired again, and your API tokens and embeds stop working.",
    rotateRecoveryKeyBackupDescription: "Your new recovery key takes effect when you choose “I saved it”. Until then, your current key still works.",
    rotateRecoveryKeyFailed: "Could not replace your recovery key.",
    rotateRecoveryKeyBackupInvalid: "Check the format of your current recovery key and try again.",
    rotateRecoveryKeyBackupStale: "Start again with the recovery key that currently signs you in.",
    rotateRecoveryKeyCredentialsChanged: "Your sign-in details changed while your key was being replaced. Sign in again and start over.",
    rotateRecoveryKeyProofRejected: "Home could not verify the request. Start again with your current recovery key.",
    rotateRecoveryKeyTryAgain: "Home could not start replacing your key. Try again in a moment.",
    rotateRecoveryKeyHistoryUnavailable: "Your encrypted recovery history could not be opened. Keep your current backup and try again.",
    rotateRecoveryKeyUnavailable: "This account’s recovery key can’t be replaced right now.",
    accountEncryptionSetupModuleLoadFailed: "Account encryption setup didn’t finish. Happier will try again next time you open it.",
    keyAddedInAnotherTab: "Encryption was turned on in another tab, and this tab is still on the old sign-in. Copy your text, then reload this tab to save it.",
};


export const accountEncryptionRecoveryTranslationsEnglish = { en } as const;
