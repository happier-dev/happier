import { CODE_HIGHLIGHTING_LIMITS } from './evaluateCodeHighlightingBudget';
import * as React from 'react';
import { Platform } from 'react-native';

import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useSetting } from '@/sync/store/settingsReadHooks';
import { getFileLanguageFromPath } from '@/utils/code/fileLanguage';

import type { CodeLinesSyntaxHighlightingMode } from './resolveCodeLinesSyntaxHighlightingConfig';
import { resolveCodeLinesSyntaxHighlightingMode } from './resolveCodeLinesSyntaxHighlightingConfig';

export type CodeSyntaxHighlightingConfig = Readonly<{
    mode: CodeLinesSyntaxHighlightingMode;
    language: string | null;
    maxBytes: number;
    maxLines: number;
    maxLineLength: number;
}>;

export function useCodeSyntaxHighlighting(params: Readonly<{ filePath?: string | null; language?: string | null }>): CodeSyntaxHighlightingConfig {
    const featureEnabled = useFeatureEnabled('files.diffSyntaxHighlighting');
    const advancedFeatureEnabled = useFeatureEnabled('files.syntaxHighlighting.advanced');

    const requestedMode = useSetting('filesDiffSyntaxHighlightingMode') as CodeLinesSyntaxHighlightingMode;

    const explicitLanguage = typeof params.language === 'string' && params.language.trim() ? params.language.trim() : null;
    const fileLanguage = params.filePath ? getFileLanguageFromPath(params.filePath) : null;
    const language = explicitLanguage ?? fileLanguage;

    const mode = resolveCodeLinesSyntaxHighlightingMode({
        featureEnabled: featureEnabled === true,
        requestedMode,
        advancedFeatureEnabled: advancedFeatureEnabled === true,
        platformOS: Platform.OS,
    });

    return React.useMemo(
        () => ({
            mode,
            language,
            ...CODE_HIGHLIGHTING_LIMITS,
        }),
        [language, mode],
    );
}
