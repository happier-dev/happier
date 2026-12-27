import { THEME_ACTION_IDS } from '@happier-dev/protocol/actions/themeActionIdsV1';
import type { ThemeProfileDocument, ThemeProfileMode, ThemeReference } from '@happier-dev/protocol/account/settings/themeProfiles';
import type { ThemeUiActionExecute } from './useThemeActionExecution';

export type ThemeEditorExecute = ThemeUiActionExecute;
export type ThemeEditorDraft = Readonly<{ document: ThemeProfileDocument; mode: ThemeProfileMode }>;

export function createThemeProfileEditorActions(execute: ThemeEditorExecute) {
    return {
        preview({ document, mode }: ThemeEditorDraft) {
            return execute(THEME_ACTION_IDS.tryOn, { document, mode, origin: { kind: 'editor' }, transition: 'none' });
        },
        async saveAndUse({ document, mode, reference }: ThemeEditorDraft & Readonly<{ reference?: ThemeReference }>) {
            const { entry } = await execute(THEME_ACTION_IDS.save, {
                document, useInMode: mode, ...(reference ? { ref: reference } : {}),
            });
            return entry;
        },
    };
}
