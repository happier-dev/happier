import * as React from 'react';
import { THEME_ACTION_IDS } from '@happier-dev/protocol/actions/themeActionIdsV1';
import { useSetting } from '@/sync/store/settingsReadHooks';
import { usePreparedThemeCss } from '@/theme/css/usePreparedThemeCss';
import { themeCssLaunch } from '@/theme/css/themeCssLaunch';
import { useThemeActionExecution } from './useThemeActionExecution';

/** Mount with the visible personal editor. Its host owns the draft and the editor ref. */
export function useCustomThemeCss(draft: string | undefined, presented: boolean) {
    const { enabled, css } = useSetting('customThemeCss');
    const value = draft ?? css;
    const { prepared, error, retry } = usePreparedThemeCss(value, presented, 'personal');
    const execute = useThemeActionExecution();
    const save = React.useCallback((css: string) => execute(THEME_ACTION_IDS.setCustomCss, { css }), [execute]);
    const toggle = React.useCallback((enabled: boolean) => execute(THEME_ACTION_IDS.setCustomCss, { enabled }), [execute]);
    return {
        enabled, css, recovering: themeCssLaunch.recovering, reloadWithCss: themeCssLaunch.reloadWithCss,
        editorProps: { value, language: 'css' as const, showLineNumbers: true },
        coverage: presented ? prepared?.detailedCoverage ?? null : null,
        error, retry, save, toggle,
    };
}
