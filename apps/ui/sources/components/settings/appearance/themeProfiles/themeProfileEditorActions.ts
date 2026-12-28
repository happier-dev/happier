import { THEME_ACTION_IDS } from '@happier-dev/protocol/actions/themeActionIdsV1';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import type { ThemeProfileDocument, ThemeProfileMode, ThemeReference } from '@happier-dev/protocol/account/settings/themeProfiles';
import type { ThemeUiActionExecute } from './useThemeActionExecution';

export type ThemeEditorExecute = ThemeUiActionExecute;
export type ThemeEditorDraft = Readonly<{ document: ThemeProfileDocument; mode: ThemeProfileMode }>;

export function createThemeProfileEditorActions(execute: ThemeEditorExecute) {
    return {
        preview({ document, mode }: ThemeEditorDraft) {
            return execute(THEME_ACTION_IDS.tryOn, { document, mode, origin: { kind: 'editor' }, transition: 'none' });
        },
        saveAndUse({ document, mode, reference, expectedRevision }: ThemeEditorDraft & Readonly<{
            reference?: ThemeReference; expectedRevision?: ArtifactRevisionV1;
        }>) {
            return execute(THEME_ACTION_IDS.save, {
                document, useInMode: mode, ...(reference ? { ref: reference } : {}),
                ...(expectedRevision ? { expectedRevision } : {}),
            });
        },
    };
}
