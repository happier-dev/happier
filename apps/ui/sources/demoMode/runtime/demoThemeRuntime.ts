import { createThemeActionExecute } from '@/sync/ops/actions/themeActionDeps';
import { storage } from '@/sync/domains/state/storage';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { demoUnavailableError } from '@/sync/runtime/demoUnavailable';
import type { SyncPublic } from '@/sync/sync';
import { prepareThemeProfileCss } from '@/theme/css/prepareThemeCss';
import { projectThemeSurfacePaintMap } from '@/theme/css/themeSurfacePaintMap';
import { readThemeProfileReferenceSelection } from '@/theme/profiles/themeProfilePersistence';
import {
    createThemeProfileLibrary, readThemeProfileCardOperation, retainThemeProfileCardOperation,
    type ThemeProfileArtifactAdapter, type ThemeProfileUndoState,
} from '@/theme/profiles/themeProfileLibrary';
import { getThemeTryOnOwner } from '@/theme/profiles/themeTryOnRuntime';
import { randomUUID } from '@/platform/randomUUID';

export function createDemoThemeRuntime(scope: ServerAccountScope) {
    const undoState: ThemeProfileUndoState = { current: null };
    const refuseWrite = async () => { throw demoUnavailableError('Theme Artifact write'); };
    const artifacts: ThemeProfileArtifactAdapter = {
        load: async () => {}, list: () => [], get: async () => null, getSummary: async () => null,
        save: refuseWrite, delete: refuseWrite,
    };
    const readSelection = () => readThemeProfileReferenceSelection(storage.getState().localSettings.themeProfileSelection);
    const withThemeProfileContext: SyncPublic['withThemeProfileContext'] = async (operation, options) => {
        const lifetime = captureActiveServerAccountScopeLifetime();
        const assertCurrent = () => {
            options?.signal?.throwIfAborted();
            if (!lifetime?.isCurrent() || !areServerAccountScopesEqual(lifetime.scope, scope)
                || (options?.expectedScope && !areServerAccountScopesEqual(options.expectedScope, scope))) {
                throw demoUnavailableError('Theme scope');
            }
        };
        assertCurrent();
        return operation({
            artifacts, undoState, readSelection, now: Date.now, createId: randomUUID,
            readThemePreference: () => storage.getState().localSettings.themePreference,
            writeSelection: (mode, reference, preference) => {
                assertCurrent();
                const state = storage.getState();
                const current = state.localSettings.themeProfileSelection ?? { light: null, dark: null };
                state.applyLocalSettings({ themeProfileSelection: { ...current, [mode]: reference },
                    ...(preference !== undefined ? { themePreference: preference } : {}) });
            },
        });
    };
    const withThemeProfileLibrary: SyncPublic['withThemeProfileLibrary'] = (operation, options) =>
        withThemeProfileContext(context => operation(createThemeProfileLibrary(context)), options);
    const themeProfileCardOperation: SyncPublic['themeProfileCardOperation'] = {
        read: cardId => readThemeProfileCardOperation(undoState, cardId),
        retain: (handle, card) => retainThemeProfileCardOperation(undoState, handle, card),
    };
    const executeTheme = createThemeActionExecute({
        withLibrary: (operation, signal) => withThemeProfileLibrary(operation, { expectedScope: scope, signal }),
        runtime: {
            preview: getThemeTryOnOwner(),
            coverage: document => prepareThemeProfileCss(document.profile).coverage,
            detailedCoverage: document => prepareThemeProfileCss(document.profile).detailedCoverage,
            surfaceMap: (document, mode) => projectThemeSurfacePaintMap(document, mode, {
                composerSurfaceStyle: storage.getState().settings.composerSurfaceStyle,
            }),
        },
        clientId: () => '',
        readSelection,
    });
    return { executeTheme, sync: { withThemeProfileContext, withThemeProfileLibrary, themeProfileCardOperation } };
}
