import * as React from 'react';
import type {
  CodeEditorHandle,
  EditorDecoration,
} from '@/components/ui/code/editor/codeEditorTypes';
import type { ThemeCssDetailedCoverage } from '@/theme/css/types';

/**
 * The CSS owner's coverage as the shared CSS editor shows it (theme editor and personal Custom CSS):
 * the counts line, the "Which N?" rules phones skip, and each reason as a diagnostic in the code field.
 */
export function useThemeCssCoverageFacts(
  input: Readonly<{
    coverage: ThemeCssDetailedCoverage | null;
    source: string;
    editorRef: React.RefObject<CodeEditorHandle | null>;
  }>,
) {
  const { coverage, source, editorRef } = input;
  const facts = React.useMemo(() => {
    if (!coverage) return null;
    const reasons = coverage.rules.flatMap((rule) =>
      rule.reasons.map((reason, index) => ({
        id: `${rule.ruleIndex}:${index}`,
        range: reason.range,
        message: `${reason.kind}: ${reason.property ?? rule.selector}`,
        stripped: reason.kind === 'stripped',
      })),
    );
    const represented = new Set(
      reasons
        .filter((reason) => reason.stripped)
        .map((reason) => `${reason.range.start}:${reason.range.end}`),
    );
    reasons.push(
      ...coverage.stripped
        .filter(
          (item) => !represented.has(`${item.range.start}:${item.range.end}`),
        )
        .map((item, index) => ({
          id: `stripped:${index}`,
          range: item.range,
          message: item.reason,
          stripped: true,
        })),
    );
    const decorations: EditorDecoration[] = reasons.map((reason) => {
      const lines = source
        .slice(reason.range.start, reason.range.end)
        .split('\n');
      return {
        layer: 'diagnostic',
        id: reason.id,
        severity: reason.stripped ? 'warning' : 'information',
        startLine: reason.range.line,
        startCharacter: reason.range.column - 1,
        endLine: reason.range.line + lines.length - 1,
        endCharacter:
          lines.length === 1
            ? reason.range.column - 1 + lines[0]!.length
            : lines[lines.length - 1]!.length,
        message: reason.message,
        source: 'CSS',
      };
    });
    return {
      counts: {
        total: coverage.total,
        native: coverage.native,
        webOnly: coverage.webOnly,
      },
      webOnlyRules: coverage.rules
        .filter((rule) => !rule.native)
        .map((rule) => ({ line: rule.range.line, selector: rule.selector })),
      decorations,
    };
  }, [coverage, source]);
  const decorate = React.useCallback(() => {
    editorRef.current?.setDecorations('diagnostic', facts?.decorations ?? []);
  }, [editorRef, facts]);
  React.useEffect(decorate, [decorate]);
  const reveal = React.useCallback(
    (line: number) => {
      editorRef.current?.revealLine(line, { focus: true, select: true });
    },
    [editorRef],
  );
  return {
    onReady: decorate,
    reveal,
    facts: facts
      ? {
          coverage: facts.counts,
          webOnlyRules: facts.webOnlyRules,
          onRevealLine: reveal,
        }
      : null,
  };
}
