import { definePlugin } from '@happier-dev/plugin-sdk';
import {
    ConnectedOfficeRecoveryReadInputSchema, ConnectedOfficeRecoveryReadResultSchema,
    ConnectedOfficeRecoveryDiscardInputSchema, ConnectedOfficeRecoveryDiscardResultSchema,
} from './recoveryContract.js';
import { officeConnectedAccounts } from './account.js';
import { OFFICE_EDITOR_PURPOSE } from './connection.js';
import { openOfficeDocument } from './openAction.js';
import { OFFICE_EDITOR_OPEN, OFFICE_EDITOR_RECOVERY_ACTIONS, officeEditorOpenInput, officeEditorOpenResult } from './openContract.js';
import { readConnectedRecovery, discardConnectedRecovery } from './workspaceDocument.js';

export const { manifest: PLUGIN_MANIFEST, activate } = definePlugin({
    ...officeConnectedAccounts,
    brand: { iconResourceId: 'brand-icon', monochrome: true },
    resources: { 'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' } },
    hostAccess: { required: [...officeConnectedAccounts.hostAccess.required, {
        id: 'office-open-workspace', capability: 'filesystem', reason: 'Edit the admitted Office document.',
        scope: { locations: [{ root: 'workspace' }], access: ['read', 'write'] },
    }, {
        id: 'office-open-stage', capability: 'filesystem', reason: 'Retain the requester’s refused Office draft.',
        scope: { locations: [{ root: 'pluginData', pathPrefix: 'office' }], access: ['read', 'write'] },
    }], optional: [] },
    actions: {
        [OFFICE_EDITOR_OPEN.localId]: {
            title: 'Open connected Office editor',
            scopes: ['global', 'session', 'workspace', 'machine'], surfaces: ['ui', 'plugin'], personOnly: true, placementBindings: [],
            dangerLevel: 'writesLocal', readOnly: false, returnsContent: 'none',
            confirmation: { title: { key: 'plugins.officeEditor.open', fallback: 'Open this file in the connected editor?' }, mountedReview: 'exact_input' },
            execution: { target: 'daemon' },
            operation: { version: 1, visibility: 'activity', progress: 'reported', cancellation: 'supported', presentation: { onStart: 'current' } },
            hostAccess: [OFFICE_EDITOR_PURPOSE, 'office-open-workspace', 'office-open-stage'],
            connectedAccountPurposeBindings: [{ path: 'selection', purpose: OFFICE_EDITOR_PURPOSE, referenceAndStateOnly: true }],
            inputSchema: officeEditorOpenInput,
            resultSchema: officeEditorOpenResult,
            run: openOfficeDocument,
        },
        [OFFICE_EDITOR_RECOVERY_ACTIONS.inspect.localId]: {
            title: 'Read refused Office draft',
            scopes: ['global', 'session', 'workspace', 'machine'], surfaces: ['ui', 'plugin'], personOnly: true, placementBindings: [],
            dangerLevel: 'safe', readOnly: true, returnsContent: 'files',
            execution: { target: 'daemon' },
            hostAccess: ['office-open-workspace', 'office-open-stage'],
            inputSchema: ConnectedOfficeRecoveryReadInputSchema,
            resultSchema: ConnectedOfficeRecoveryReadResultSchema,
            run: readConnectedRecovery,
        },
        [OFFICE_EDITOR_RECOVERY_ACTIONS.discard.localId]: {
            title: 'Discard refused Office draft',
            scopes: ['global', 'session', 'workspace', 'machine'], surfaces: ['ui', 'plugin'], personOnly: true, placementBindings: [],
            dangerLevel: 'writesLocal', readOnly: false, returnsContent: 'none',
            confirmation: { title: { key: 'plugins.officeEditor.discardDraft', fallback: 'Discard this refused Office draft?' }, mountedReview: 'exact_input' },
            execution: { target: 'daemon' },
            hostAccess: ['office-open-workspace', 'office-open-stage'],
            inputSchema: ConnectedOfficeRecoveryDiscardInputSchema,
            resultSchema: ConnectedOfficeRecoveryDiscardResultSchema,
            run: discardConnectedRecovery,
        },
    },
});

export { PLUGIN_MANIFEST as manifest };
export { activateAccount } from './account.js';
