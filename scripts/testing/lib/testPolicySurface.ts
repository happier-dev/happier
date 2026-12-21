import ts from 'typescript';

const TEST_POLICY_FILE_PATTERN = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const TEST_POLICY_DIR_PATTERN = /(?:^|\/)(?:testkit|__tests__)\//;
const CANONICAL_TEST_SPAWN_HELPER_PATH_PATTERN = /(?:^|\/)(?:packages\/tests\/src\/testkit\/process\/testSpawn\.ts|apps\/stack\/scripts\/testkit\/core\/spawn_test_process\.mjs)$/;
const CHILD_PROCESS_MODULES = new Set(['node:child_process', 'child_process']);

export function isTestPolicyFile(filePath: string): boolean {
  return TEST_POLICY_FILE_PATTERN.test(filePath) || TEST_POLICY_DIR_PATTERN.test(filePath);
}

/**
 * A raw NUL byte in source makes Git classify the file as binary. Recursive `rg`/`grep` then
 * skip it in silence -- reporting no match rather than any warning -- so negative-requirement
 * audits ("this symbol no longer exists anywhere") return false negatives over it. Separators
 * must therefore be written as the `\u0000` escape, never as the byte.
 *
 * Reads raw content on purpose: every instance so far has been a separator inside a template
 * literal, which `stripStringsAndComments` erases.
 */
export function countRawNulBytes(content: string): number {
  return content.match(/\0/g)?.length ?? 0;
}

export function isCanonicalTestSpawnHelperPath(filePath: string): boolean {
  return CANONICAL_TEST_SPAWN_HELPER_PATH_PATTERN.test(filePath);
}

export function stripStringsAndComments(content: string): string {
  return content
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ')
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/`(?:\\.|[^`\\])*`/g, '``');
}

function resolveScriptKind(filePath: string): ts.ScriptKind {
  if (filePath.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (filePath.endsWith('.ts') || filePath.endsWith('.mts') || filePath.endsWith('.cts')) return ts.ScriptKind.TS;
  if (filePath.endsWith('.jsx')) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

function isChildProcessModuleName(text: string): boolean {
  return CHILD_PROCESS_MODULES.has(text);
}

function isChildProcessRequireCall(node: ts.Node | undefined): node is ts.CallExpression {
  return Boolean(
    node
    && ts.isCallExpression(node)
    && ts.isIdentifier(node.expression)
    && node.expression.text === 'require'
    && node.arguments.length === 1
    && ts.isStringLiteral(node.arguments[0])
    && isChildProcessModuleName(node.arguments[0].text),
  );
}

function collectSpawnBindings(sourceFile: ts.SourceFile): { identifiers: Set<string>; namespaces: Set<string> } {
  const identifiers = new Set<string>();
  const namespaces = new Set<string>();

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && isChildProcessModuleName(statement.moduleSpecifier.text)) {
      const clause = statement.importClause;
      const namedBindings = clause?.namedBindings;
      if (namedBindings && ts.isNamedImports(namedBindings)) {
        for (const element of namedBindings.elements) {
          const importedName = element.propertyName?.text ?? element.name.text;
          if (importedName === 'spawn') {
            identifiers.add(element.name.text);
          }
        }
      }
      if (namedBindings && ts.isNamespaceImport(namedBindings)) {
        namespaces.add(namedBindings.name.text);
      }
      continue;
    }

    if (!ts.isVariableStatement(statement)) {
      continue;
    }

    for (const declaration of statement.declarationList.declarations) {
      if (!isChildProcessRequireCall(declaration.initializer)) {
        continue;
      }

      if (ts.isObjectBindingPattern(declaration.name)) {
        for (const element of declaration.name.elements) {
          if (!ts.isIdentifier(element.name)) continue;
          const importedName = element.propertyName && ts.isIdentifier(element.propertyName) ? element.propertyName.text : element.name.text;
          if (importedName === 'spawn') {
            identifiers.add(element.name.text);
          }
        }
        continue;
      }

      if (ts.isIdentifier(declaration.name)) {
        namespaces.add(declaration.name.text);
      }
    }
  }

  return { identifiers, namespaces };
}

function hasDetachedTrueOption(node: ts.CallExpression): boolean {
  const optionsArg = node.arguments[node.arguments.length - 1];
  if (!optionsArg || !ts.isObjectLiteralExpression(optionsArg)) {
    return false;
  }

  return optionsArg.properties.some((property) =>
    ts.isPropertyAssignment(property)
    && ts.isIdentifier(property.name)
    && property.name.text === 'detached'
    && property.initializer.kind === ts.SyntaxKind.TrueKeyword);
}

function isSpawnCallExpression(
  expression: ts.LeftHandSideExpression,
  bindings: { identifiers: Set<string>; namespaces: Set<string> },
): boolean {
  if (ts.isIdentifier(expression)) {
    return bindings.identifiers.has(expression.text);
  }

  return ts.isPropertyAccessExpression(expression)
    && expression.name.text === 'spawn'
    && ts.isIdentifier(expression.expression)
    && bindings.namespaces.has(expression.expression.text);
}

export function countDisabledE2eTimeouts(filePath: string, content: string): number {
  if (!filePath.startsWith('packages/tests/') || !/\b0\b/.test(content)) return 0;
  const source = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, false, resolveScriptKind(filePath));
  const zero = (value: ts.Node | undefined) => value && ts.isNumericLiteral(value) && Number(value.text) === 0;
  let count = 0;
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const { expression, arguments: args } = node;
      // Follow it.each(...)(...) and test.skipIf(...)(...) to their root.
      let root = expression;
      while (ts.isCallExpression(root) || ts.isPropertyAccessExpression(root)) root = root.expression;
      if (ts.isIdentifier(root)) {
        if (ts.isPropertyAccessExpression(expression) && expression.name.text === 'setTimeout') {
          if (['test', 'testInfo'].includes(root.text) && zero(args[0])) count++;
        } else if (['it', 'test', 'describe'].includes(root.text) && (
          zero(args[2]) || args.some(arg => ts.isObjectLiteralExpression(arg) && arg.properties.some(property =>
            ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
            && property.name.text === 'timeout' && zero(property.initializer)))
        )) count++;
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return count;
}

export function countDirectDetachedSpawnCalls(filePath: string, content: string): number {
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    resolveScriptKind(filePath),
  );
  const bindings = collectSpawnBindings(sourceFile);
  if (bindings.identifiers.size === 0 && bindings.namespaces.size === 0) {
    return 0;
  }

  let count = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isSpawnCallExpression(node.expression, bindings) && hasDetachedTrueOption(node)) {
      count += 1;
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return count;
}

function isReactHookExpression(expression: ts.LeftHandSideExpression, hookName: string): boolean {
  if (ts.isIdentifier(expression)) {
    return expression.text === hookName;
  }

  return ts.isPropertyAccessExpression(expression)
    && expression.name.text === hookName
    && ts.isIdentifier(expression.expression)
    && expression.expression.text === 'React';
}

function isEmptyArrayLiteral(node: ts.Node | undefined): node is ts.ArrayLiteralExpression {
  return Boolean(node && ts.isArrayLiteralExpression(node) && node.elements.length === 0);
}

function containsActiveServerSnapshotRead(node: ts.Node): boolean {
  let found = false;
  const visit = (child: ts.Node): void => {
    if (found) return;
    if (
      ts.isCallExpression(child)
      && ts.isIdentifier(child.expression)
      && child.expression.text === 'getActiveServerSnapshot'
    ) {
      found = true;
      return;
    }
    ts.forEachChild(child, visit);
  };

  visit(node);
  return found;
}

export function countActiveServerSnapshotEmptyMemoReads(filePath: string, content: string): number {
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    resolveScriptKind(filePath),
  );

  let count = 0;
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node)
      && isReactHookExpression(node.expression, 'useMemo')
      && isEmptyArrayLiteral(node.arguments[1])
      && node.arguments[0]
      && containsActiveServerSnapshotRead(node.arguments[0])
    ) {
      count += 1;
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return count;
}

export function countActiveServerSnapshotStateInitializerReads(filePath: string, content: string): number {
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    resolveScriptKind(filePath),
  );

  let count = 0;
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node)
      && isReactHookExpression(node.expression, 'useState')
      && node.arguments[0]
      && containsActiveServerSnapshotRead(node.arguments[0])
    ) {
      count += 1;
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return count;
}

export function countActiveServerSnapshotRefInitializerReads(filePath: string, content: string): number {
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    resolveScriptKind(filePath),
  );

  let count = 0;
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node)
      && isReactHookExpression(node.expression, 'useRef')
      && node.arguments[0]
      && containsActiveServerSnapshotRead(node.arguments[0])
    ) {
      count += 1;
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return count;
}
