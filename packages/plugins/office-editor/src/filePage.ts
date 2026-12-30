import type { ConnectedAccountListedAccount, ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { readOfficeService, readServerBase, type OfficeEditorSelection, type OfficeEditorService } from './connection.js';

export type EditorChoice = Readonly<{
    service: OfficeEditorService;
    account: ConnectedAccountRef;
    selection: OfficeEditorSelection;
    displayName: string;
    server: string;
}>;

export function connectedEditorChoices(
    accounts: readonly (ConnectedAccountListedAccount & { selection?: OfficeEditorSelection })[],
): readonly EditorChoice[] {
    return accounts.flatMap(account => {
        const service = readOfficeService(account.account);
        if (!service || account.state !== 'connected') return [];
        return account.connectedAccountBases.flatMap(base => {
            const server = readServerBase(base);
            return server && account.connectedAccountOrigins.includes(server.origin)
                ? [{ service, account: account.account, selection: account.selection ?? account.account,
                    displayName: account.displayName, server: server.href }]
                : [];
        });
    });
}

export { OFFICE_EDITOR_FORMATS, OFFICE_EDITOR_WORKSPACE_SERVICE } from './connection.js';
export {
    OFFICE_EDITOR_OPEN, OFFICE_EDITOR_RECOVERY_ACTIONS, OFFICE_EDITOR_REVIEW_PHASE,
    OFFICE_EDITOR_AWAITING_READ_PHASE, OFFICE_EDITOR_HOLDER_READ_PHASE, OFFICE_EDITOR_HOLDER_UNREACHABLE,
    officeEditorLaunch, officeEditorOutcome, officeEditorReviewSchema,
} from './openContract.js';
export type { OfficeEditorOpenInput, OfficeEditorLaunch, OfficeEditorOutcome } from './openContract.js';
export {
    ConnectedOfficeRecoveryDiscardInputSchema, ConnectedOfficeRecoveryDiscardResultSchema,
    ConnectedOfficeRecoveryReadInputSchema, ConnectedOfficeRecoveryReadResultSchema,
} from './recoveryContract.js';
export type { ConnectedOfficeRecovery } from './recoveryContract.js';
