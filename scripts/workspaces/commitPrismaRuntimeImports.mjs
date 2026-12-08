import { COMMIT_SOURCE_PATH } from './commitProducerClosure.mjs';

const OWNER = 'apps/server/sources/storage/prisma.ts';
const OWNER_BARREL = 'apps/server/sources/storage/db.ts';
const RUNTIME_NAMES = new Set(['Prisma', 'prismaRuntime', 'getActivePrismaRuntime']);

function isCanonicalRuntimeImport({ path, view, statement, name }) {
  if (name === 'Prisma') return false;
  const target = view.resolveImport(path, statement.moduleSpecifier.text).path;
  return target === OWNER || (target === OWNER_BARREL
    && /^\s*export\s+\*\s+from\s+['"]\.\/prisma['"];?\s*$/u.test(view.read(OWNER_BARREL)));
}

/** Bind one changed server module at a time, without resolving or compiling dependencies. */
export async function commitPrismaRuntimeImports({ tree, paths, readView }) {
  const files = paths.filter(({ path, status }) => status !== 'D' && path.startsWith('apps/server/sources/')
    && path !== OWNER && COMMIT_SOURCE_PATH.test(path) && !/\.(?:test|spec|testkit)\.[cm]?[jt]sx?$/u.test(path));
  if (!files.length) return { findings: [] };
  const { default: ts } = await import('typescript');
  const view = readView(tree);
  view.prefetch(files.map(({ path }) => path));
  const findings = [];
  for (const { path } of files) {
    const text = view.read(path);
    if (!/\b(?:Prisma|prismaRuntime|getActivePrismaRuntime)\b/u.test(text)) continue;
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const options = { allowJs: true, noResolve: true, noLib: true, types: [] };
    const host = ts.createCompilerHost(options);
    host.getSourceFile = name => name === source.fileName ? source : undefined;
    const checker = ts.createProgram([source.fileName], options, host).getTypeChecker();
    const rejected = new Set();
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly
        || !ts.isNamedImports(statement.importClause?.namedBindings ?? source)) continue;
      for (const binding of statement.importClause.namedBindings.elements) {
        const name = (binding.propertyName ?? binding.name).text;
        if (!binding.isTypeOnly && RUNTIME_NAMES.has(name) && !isCanonicalRuntimeImport({ path, view, statement, name })) {
          rejected.add(binding.name.text);
        }
      }
    }
    const visit = node => {
      if (ts.isIdentifier(node) && RUNTIME_NAMES.has(node.text)) {
        const parent = node.parent;
        if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
          const binding = checker.getSymbolAtLocation(parent.expression)?.declarations?.find(ts.isNamespaceImport);
          if (binding && (binding.parent.isTypeOnly
            || !isCanonicalRuntimeImport({ path, view, statement: binding.parent.parent, name: node.text }))) {
            rejected.add(node.text);
          }
        } else if (ts.isInExpressionContext(node)) {
          const declarations = checker.getSymbolAtLocation(node)?.declarations;
          if (!declarations?.length || declarations.every(declaration =>
            ts.isImportSpecifier(declaration) && (declaration.isTypeOnly || declaration.parent.parent.isTypeOnly))) {
            rejected.add(node.text);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    for (const name of rejected) findings.push(`${path}: ${name} must import the Prisma runtime value from @/storage/prisma`);
  }
  return { findings };
}
