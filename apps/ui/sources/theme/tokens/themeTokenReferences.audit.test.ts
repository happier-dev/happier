import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const sourceRoot = path.resolve(process.cwd(), 'sources');

function collectProductionSourceFiles(directory: string): string[] {
    return readdirSync(directory).flatMap((entry) => {
        const absolutePath = path.join(directory, entry);
        const stat = statSync(absolutePath);
        if (stat.isDirectory()) {
            if (entry === '__tests__' || entry === 'dev' || entry === 'trash') return [];
            return collectProductionSourceFiles(absolutePath);
        }

        if (!/\.(ts|tsx)$/.test(entry)) return [];
        if (/\.(test|spec)\.(ts|tsx)$/.test(entry)) return [];
        return [absolutePath];
    });
}

function usesProjectedWorkPalette(contents: string): boolean {
    return contents.includes("import { useWorkTheme } from '@/components/work/workTheme';")
        && contents.includes('const { colors, base } = useWorkTheme();');
}

describe('theme token reference audit', () => {
    it('does not leave direct production references to removed grouped or surface tokens', () => {
        const offenders = collectProductionSourceFiles(sourceRoot).flatMap((filePath) => {
            const contents = readFileSync(filePath, 'utf8');
            const legacyTokenRegex = /\b(?:theme\.colors|props\.theme\.colors|colors)\.(groupped|surfaceHigh|surfaceHighest)\b/g;
            const legacyTokenMatches = Array.from(contents.matchAll(legacyTokenRegex));
            const hasDirectLegacyTokenReference = legacyTokenMatches.some((match) => {
                const matchIndex = match.index ?? -1;
                if (matchIndex < 0) return false;
                const leadingContext = contents.slice(Math.max(0, matchIndex - 24), matchIndex);
                return !/\?\?\s*$/.test(leadingContext);
            });
            return hasDirectLegacyTokenReference ? [path.relative(process.cwd(), filePath)] : [];
        });

        expect(offenders).toEqual([]);
    });

    it('does not leave production references to phantom Happier theme color paths', () => {
        // `colors.danger` is a real path on plugin-ui's `HappierUiTheme` (the projected plugin theme a host
        // surface holds as `presentationTheme`); only the Happier theme lacks it.
        const offenders = collectProductionSourceFiles(sourceRoot).flatMap((filePath) => {
            const contents = readFileSync(filePath, 'utf8');
            const matches = contents.matchAll(/\b(?:theme\.colors|props\.theme\.colors|colors)\.danger\b/g);
            const projectedWorkPalette = usesProjectedWorkPalette(contents);
            const hasHappierThemeReference = Array.from(matches).some((match) => {
                const leadingContext = contents.slice(Math.max(0, match.index - 24), match.index);
                if (/presentationTheme\.$/.test(leadingContext)) return false;
                // Work's projected state tone comes from App state.danger.
                return !(projectedWorkPalette && match[0] === 'colors.danger' && !leadingContext.endsWith('.'));
            });
            return hasHappierThemeReference ? [path.relative(process.cwd(), filePath)] : [];
        });

        expect(offenders).toEqual([]);
    });

    it('does not leave production references to legacy semantic action color paths', () => {
        const allowlistedOffenders = new Set<string>([
            'sources/components/sessions/files/content/RepositoryTreeList.tsx',
        ]);
        const offenders = collectProductionSourceFiles(sourceRoot).flatMap((filePath) => {
            const contents = readFileSync(filePath, 'utf8');
            const matches = Array.from(contents.matchAll(/\b(?:theme\.colors|props\.theme\.colors|colors)\.(?:warningCritical|deleteAction|textDestructive|success|warning)\b/g));
            const projectedWorkPalette = usesProjectedWorkPalette(contents);
            const hasLegacyActionColor = matches.some((match) => {
                const leadingContext = contents.slice(Math.max(0, match.index - 24), match.index);
                // The projected plugin palette reads success from App state.success.foreground.
                return !(projectedWorkPalette && match[0] === 'colors.success' && /(?:^|[^\w.])base\.$/.test(leadingContext));
            });
            return hasLegacyActionColor ? [path.relative(process.cwd(), filePath)] : [];
        }).filter((filePath) => !allowlistedOffenders.has(filePath));

        expect(offenders).toEqual([]);
    });

    it('does not leave production references to legacy message, syntax, version-control, diff, or terminal color paths', () => {
        const offenders = collectProductionSourceFiles(sourceRoot).flatMap((filePath) => {
            const contents = readFileSync(filePath, 'utf8');
            return contents.match(/\b(?:theme\.colors|props\.theme\.colors|colors)\.(?:userMessageBackground|userMessageText|agentMessageText|agentEventText|syntax[A-Z]\w*|git[A-Z]\w*|terminal\b)|\b(?:theme\.colors|props\.theme\.colors|colors)\.diff\.(?:addedBg|addedText|removedBg|removedText|hunkHeaderBg|hunkHeaderText|inlineAddedBg|inlineAddedText|inlineRemovedBg|inlineRemovedText)\b/g)
                ? [path.relative(process.cwd(), filePath)]
                : [];
        });

        expect(offenders).toEqual([]);
    });

    it('does not leave stale generated CSS variable references for renamed theme tokens', () => {
        const cssPath = path.resolve(process.cwd(), 'sources/theme.css');
        const contents = readFileSync(cssPath, 'utf8');

        expect(contents).not.toMatch(/--colors-(?:groupped|surface-high|surface-highest|divider)/);
    });
});
