import ts from 'typescript';

const NAMED = /\b(?:from|import)\s*\(?\s*(?:\/\*.*?\*\/\s*)?(['"`])([^'"`\s]+)\1/gu;

function importedModule(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportTypeNode(node)) return node.argument.literal;
  if (ts.isExternalModuleReference(node)) return node.expression;
  return ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
}

/** What a source file imports. The compiler's quick reader takes a backtick in a regular expression for the start of a text and
 * misses the imports after it, and it misses `export * as name from`. Where the text names one it didn't find, its parser reads. */
export function readImportSpecifiers(text, { file, require = false }) {
  const info = ts.preProcessFile(text, true, require);
  const specifiers = new Set(info.importedFiles.map(({ fileName }) => fileName));
  if ([...text.matchAll(NAMED)].some(([, , name]) => !specifiers.has(name))) {
    const visit = node => {
      const name = importedModule(node);
      if (name && ts.isStringLiteralLike(name)) specifiers.add(name.text);
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false));
  }
  return { specifiers: [...specifiers], referencedFiles: info.referencedFiles.map(({ fileName }) => fileName),
    typeReferences: info.typeReferenceDirectives.map(({ fileName }) => fileName) };
}
