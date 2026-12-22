import ts from 'typescript';
import type { InventoryFile } from '../migrations/lib/migrationTypes.ts';

export type RawUiStyleBaseline = Readonly<Record<string, Readonly<Record<string, number>>>>;

function isStyleProperty(name: string): boolean {
  return /^(?:padding|margin)(?:Top|Bottom|Left|Right|Horizontal|Vertical|Start|End|Block|Inline|BlockStart|BlockEnd|InlineStart|InlineEnd)?$/.test(name)
    || /^(?:gap|rowGap|columnGap|fontSize|lineHeight|letterSpacing|borderRadius)$/.test(name);
}

export function collectRawUiStyleLiterals(files: readonly InventoryFile[]): RawUiStyleBaseline {
  const counts: Record<string, Record<string, number>> = {};
  for (const file of files) {
    const path = file.filePath.replaceAll('\\', '/');
    if (!/^(?:apps\/ui\/sources\/|packages\/plugin-ui\/src\/)/.test(path)
      || !/\.[cm]?[jt]sx?$/.test(path)
      || /\.(?:test|spec)\./.test(path)
      || /(?:^|\/)theme(?:\/|[^/]*\.[cm]?[jt]sx?$)/.test(path)
      || /^packages\/plugin-ui\/src\/(?:environment\/(?:spacing|radius)|presentation\/text\/typeScale|presentation\/layout\/pageMetrics)\.ts$/.test(path)) continue;
    const source = ts.createSourceFile(path, file.content, ts.ScriptTarget.Latest, true);
    const properties: Record<string, number> = {};
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAssignment(node)) {
        const key = ts.isComputedPropertyName(node.name) ? node.name.expression : node.name;
        const name = ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? key.text : '';
        if (isStyleProperty(name)) {
          // Conditional/platform branches are still authored style values. A token lookup's
          // property/index and a conditional's predicate are not style values.
          const value = (expression: ts.Node): void => {
            if (ts.isNumericLiteral(expression)) {
              if (Number(expression.text) !== 0 && Number(expression.text) !== 1) properties[name] = (properties[name] ?? 0) + 1;
            } else if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression)
              || ts.isSatisfiesExpression(expression)) value(expression.expression);
            else if (ts.isPrefixUnaryExpression(expression)) {
              if (expression.operator !== ts.SyntaxKind.MinusToken) value(expression.operand);
            } else if (ts.isConditionalExpression(expression)) {
              value(expression.whenTrue); value(expression.whenFalse);
            } else if (ts.isBinaryExpression(expression)) {
              value(expression.left); value(expression.right);
            } else if (ts.isCallExpression(expression)) {
              expression.arguments.forEach(value);
            } else if (ts.isArrayLiteralExpression(expression)) {
              expression.elements.forEach(value);
            } else if (ts.isObjectLiteralExpression(expression)) {
              for (const property of expression.properties) {
                if (ts.isPropertyAssignment(property)) value(property.initializer);
              }
            }
          };
          value(node.initializer);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (Object.keys(properties).length) counts[path] = Object.fromEntries(Object.entries(properties).sort());
  }
  return Object.fromEntries(Object.entries(counts).sort());
}

export function rawUiStyleFindings(files: readonly InventoryFile[], baseline: RawUiStyleBaseline) {
  const current = collectRawUiStyleLiterals(files);
  const findings: { ruleId: string; mode: 'enforce' | 'report-only'; filePath: string; message: string }[] = [];
  // Only inventoried files participate, allowing focused callers of the shared policy collector.
  for (const file of files) {
    const filePath = file.filePath.replaceAll('\\', '/');
    const actual = current[filePath] ?? {};
    const allowed = baseline[filePath] ?? {};
    for (const property of new Set([...Object.keys(actual), ...Object.keys(allowed)])) {
      const count = actual[property] ?? 0;
      const limit = allowed[property] ?? 0;
      if (count === limit) continue;
      findings.push({ ruleId: 'no-new-raw-ui-style-literals', mode: count > limit ? 'enforce' : 'report-only', filePath,
        message: count > limit
          ? `${property}: ${count} raw style literals, baseline ${limit}; use the shared spacing/type/radius tokens.`
          : `${property}: ${count} raw style literals, baseline ${limit}; shrink rawUiStyleBaseline.json to ${count}.`,
      });
    }
  }
  return findings;
}
