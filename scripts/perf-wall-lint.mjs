import { readFileSync } from 'node:fs';
import { posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const rootPath = fileURLToPath(root);
const baseline = JSON.parse(readFileSync(new URL('./perf-wall-baseline.json', import.meta.url), 'utf8'));

// Inspect the declaration sources without importing the application or its dependencies.
const declarationSources = [
  'apps/cli/src/api/api.ts',
  'apps/cli/src/api/client/accountEncryptionCurrentness.ts',
  'apps/cli/src/features/serverFeaturesClient.ts',
  'apps/cli/src/persistence.ts',
  'apps/cli/src/settings/accountSettings/bootstrapAccountSettingsContext.ts',
  'apps/ui/sources/sync/api/account/apiAccountEncryptionMode.ts',
];
const guardedFunctions = new Set([
  'bootstrapAccountSettingsContext', 'fetchAccountEncryptionCurrentness',
  'fetchAccountEncryptionCurrentnessFromServer', 'fetchServerFeaturesSnapshot',
  'observeServerFeaturesSnapshot', 'readStoredCredentials',
]);
const owners = new Map();
for (const file of declarationSources) {
  let source;
  try {
    source = readFileSync(new URL(file, root), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') continue;
    throw error;
  }
  const declarations = [...source.matchAll(/^export (?:(?:async )?function|class) (\w+)\b/gmu)];
  owners.set(file, new Set(declarations.map(match => match[1])));
}

const testOrGenerated = /(?:^|\/)(?:__tests__|__fixtures__|__testdata__|tests?|specs?|fixtures?|testkit|generated[^/]*)(?:\/|$)|(?:^|\.)[^.\/]*\b(?:test|spec|fixture|testkit|testSupport|test-support|testHost|generated)\.[^/]+$/iu;

function wallRule(name, message, visitors, inScope = () => true) {
  return {
    meta: { type: 'problem', schema: [], messages: { violation: message } },
    create(context) {
      const file = relative(rootPath, context.filename).replaceAll('\\', '/');
      if (testOrGenerated.test(file) || !inScope(file)) return {};
      let remaining = baseline[file]?.[name] ?? 0;
      return visitors(context.sourceCode, file, node => {
        if (remaining > 0) {
          remaining--;
        } else {
          context.report({ node, messageId: 'violation' });
        }
      });
    },
  };
}

function propertyName(node) {
  if (node?.type !== 'MemberExpression') return undefined;
  return node.computed ? node.property.value : node.property.name;
}

function binding(source, node) {
  for (let scope = source.getScope(node); scope; scope = scope.upper) {
    const definition = scope.set.get(node.name)?.defs[0];
    if (definition) return definition.node;
  }
  return undefined;
}

const storageOwner = 'apps/ui/sources/sync/domains/state/';
function storageBindings(source, file, modules) {
  function isStorageImport(node) {
    if (node?.type !== 'ImportDeclaration' || node.importKind === 'type') return false;
    const path = node.source.value;
    const resolved = path.startsWith('@/')
      ? 'apps/ui/sources/' + path.slice(2)
      : path.startsWith('.') ? posix.join(posix.dirname(file), path) : '';
    return modules.some(module => resolved === storageOwner + module);
  }
  if (!source.ast.body.some(isStorageImport)) return undefined;
  function imports(node, name) {
    if (node?.type !== 'Identifier') return false;
    const specifier = binding(source, node);
    return specifier?.type === 'ImportSpecifier' && specifier.importKind !== 'type'
      && (specifier.imported.name ?? specifier.imported.value) === name && isStorageImport(specifier.parent);
  }
  function readsStore(node) {
    return node?.type === 'CallExpression' && imports(node.callee, 'getStorage');
  }
  function isStore(node) {
    if (readsStore(node) || imports(node, 'storage')) return true;
    if (node?.type !== 'Identifier') return false;
    const definition = binding(source, node);
    return definition?.type === 'VariableDeclarator' && definition.parent.kind === 'const'
      && definition.id.type === 'Identifier' && readsStore(definition.init);
  }
  return { imports, isStore };
}

function storageHookVisitors(source, file, report) {
  const store = storageBindings(source, file, ['storage', 'storageStore']);
  if (!store) return {};
  return {
    CallExpression(node) {
      if (store.isStore(node.callee)) report(node);
    },
  };
}

// An unscoped subscription wakes on every store write; a by-reference handoff loses its scope.
function storageSubscriptionVisitors(source, file, report) {
  const store = storageBindings(source, file, ['storage', 'storageStore', 'storageStateReaderBridge']);
  if (!store) return {};
  return {
    CallExpression(node) {
      const { callee } = node;
      const subscribes = (propertyName(callee) === 'subscribe' && store.isStore(callee.object))
        || store.imports(callee, 'subscribeRegisteredStorageState');
      if (subscribes && node.arguments.length < 2) report(node);
    },
    MemberExpression(node) {
      const { parent } = node;
      if (propertyName(node) !== 'subscribe' || !store.isStore(node.object)) return;
      if (parent?.type === 'CallExpression' && parent.callee === node) return;
      if (parent?.type === 'UnaryExpression' && parent.operator === 'typeof') return;
      report(node);
    },
  };
}

function isAwaitedImport(node) {
  return node?.type === 'AwaitExpression' && node.argument.type === 'ImportExpression';
}

function awaitedImportBindings(node) {
  if (node?.type !== 'VariableDeclarator' || node.id.type !== 'ObjectPattern' || !isAwaitedImport(node.init)) return [];
  return node.id.properties.filter(property => property.type === 'Property' && property.value.type === 'Identifier');
}

function isDynamicNamespace(node, name) {
  if (node?.type !== 'VariableDeclarator' || node.init?.type !== 'AwaitExpression') return false;
  const value = node.init.argument;
  if (node.id.type === 'Identifier') return value.type === 'ImportExpression';
  if (node.id.type !== 'ArrayPattern' || value.type !== 'CallExpression'
    || value.callee.object?.name !== 'Promise' || propertyName(value.callee) !== 'all') return false;
  const index = node.id.elements.findIndex(element => element?.name === name);
  const [inputs] = value.arguments;
  return inputs?.type === 'ArrayExpression' && inputs.elements[index]?.type === 'ImportExpression';
}

function importedName(source, node, guarded, aliases) {
  if (node?.type === 'MemberExpression') {
    const name = propertyName(node);
    if (!guarded.has(name)) return undefined;
    if (isAwaitedImport(node.object)) return name;
    if (node.object.type !== 'Identifier') return undefined;
    const definition = binding(source, node.object);
    if (definition?.type === 'ImportNamespaceSpecifier' || isDynamicNamespace(definition, node.object.name)) return name;
  }
  if (node?.type !== 'Identifier' || (!guarded.has(node.name) && !aliases.has(node.name))) return undefined;
  const definition = binding(source, node);
  if (definition?.type === 'ImportSpecifier') return definition.imported.name ?? definition.imported.value;
  const imported = awaitedImportBindings(definition).find(property => property.value.name === node.name);
  if (imported) return imported.key.name ?? imported.key.value;
  if (!definition || guarded.has(node.name) && ['FunctionDeclaration', 'ClassDeclaration'].includes(definition.type)
    && definition.parent?.type === 'ExportNamedDeclaration') return node.name;
  return undefined;
}

const clientNames = new Set(['ApiClient']);
const ownedNames = new Set([...guardedFunctions, ...clientNames]);
function ownedStateVisitors(source, file, report) {
  const aliases = new Set();
  return {
    Program(node) {
      for (const statement of node.body) {
        if (statement.type !== 'ImportDeclaration') continue;
        for (const specifier of statement.specifiers) {
          if (specifier.type === 'ImportSpecifier' && ownedNames.has(specifier.imported.name ?? specifier.imported.value)) {
            aliases.add(specifier.local.name);
          }
        }
      }
    },
    VariableDeclarator(node) {
      for (const property of awaitedImportBindings(node)) {
        if (ownedNames.has(property.key.name ?? property.key.value)) aliases.add(property.value.name);
      }
    },
    CallExpression(node) {
      const { callee } = node;
      const createsClient = propertyName(callee) === 'create';
      const names = createsClient ? clientNames : guardedFunctions;
      const name = importedName(source, createsClient ? callee.object : callee, names, aliases);
      if (names.has(name) && !owners.get(file)?.has(name)) report(node);
    },
  };
}

// Example: // Owner: connection supervisor; Stop: on disconnect.
function hasIntervalAnnotation(source, call) {
  let statement = call;
  while (statement.parent && /^(?:AwaitExpression|ChainExpression|ExpressionStatement|VariableDeclarator|VariableDeclaration|ReturnStatement)$/u.test(statement.parent.type)) {
    statement = statement.parent;
  }
  const leading = [call, statement].flatMap(node => source.getCommentsBefore(node).filter(comment => {
    if (comment.loc.end.line < node.loc.start.line - 1) return false;
    const previous = source.getTokenBefore(comment);
    return comment.loc.end.line === node.loc.start.line || previous?.loc.end.line !== comment.loc.start.line;
  }));
  const trailing = source.getCommentsAfter(statement).filter(comment => comment.loc.start.line === statement.loc.end.line);
  const annotation = [...leading, ...trailing].map(comment => comment.value).join('\n');
  return /\b(?:owner|reason)\s*:\s*[^\s;]+/iu.test(annotation)
    && /\b(?:stop(?:s| condition)?|clear(?:ed|s)?)\s*:\s*[^\s;]+/iu.test(annotation);
}

function intervalVisitors(source, _file, report) {
  return {
    CallExpression(node) {
      const { callee } = node;
      const interval = callee.type === 'Identifier' && callee.name === 'setInterval'
        || propertyName(callee) === 'setInterval' && ['global', 'globalThis', 'window', 'self'].includes(callee.object.name);
      if (interval && !hasIntervalAnnotation(source, node)) report(node);
    },
  };
}

const prismaClients = new Set(['db', 'tx', 'prisma', 'reader']);
const rawQueries = new Set(['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']);
const modelQueries = new Set([
  'findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany',
  'create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'updateManyAndReturn',
  'upsert', 'delete', 'deleteMany', 'count', 'aggregate', 'groupBy', 'findRaw', 'aggregateRaw',
]);

function isPrismaQuery(expression) {
  if (expression.type === 'ChainExpression') return isPrismaQuery(expression.expression);
  const callee = expression.type === 'TaggedTemplateExpression' ? expression.tag : expression.callee;
  const method = propertyName(callee);
  if (method === undefined) return false;
  const receiver = callee.object;
  if (rawQueries.has(method)) return receiver.type === 'Identifier' && receiver.name !== 'reader' && prismaClients.has(receiver.name);
  if (['catch', 'then', 'finally'].includes(method)) return isPrismaQuery(receiver);
  return modelQueries.has(method) && receiver.type === 'MemberExpression'
    && receiver.object.type === 'Identifier' && prismaClients.has(receiver.object.name);
}

function isRepeatedByLoop(node) {
  for (let child = node; child.parent; child = child.parent) {
    const parent = child.parent;
    if (parent.type === 'ForStatement' && child !== parent.init) return true;
    if ((parent.type === 'ForOfStatement' || parent.type === 'ForInStatement') && child !== parent.right) return true;
    if (parent.type === 'WhileStatement' || parent.type === 'DoWhileStatement') return true;
    if (/^(?:ArrowFunctionExpression|FunctionDeclaration|FunctionExpression)$/u.test(parent.type)) return false;
  }
  return false;
}

export default {
  meta: { name: 'perf-wall' },
  rules: {
    'require-use-storage-hook': wallRule('require-use-storage-hook',
      'Call useStorage for React subscriptions to application storage.', storageHookVisitors,
      file => file.startsWith('apps/ui/sources/')),
    'require-scoped-storage-subscription': wallRule('require-scoped-storage-subscription',
      'Pass a subscription scope so this listener wakes only for the state it reads.', storageSubscriptionVisitors,
      file => file.startsWith('apps/ui/sources/')),
    'no-direct-owned-state-bypass': wallRule('no-direct-owned-state-bypass',
      'Use the canonical owned-state or client lifecycle entry point instead of calling this primitive directly.', ownedStateVisitors),
    'require-setinterval-owner-comment': wallRule('require-setinterval-owner-comment',
      'Document this interval with an adjacent Owner: or Reason: and a Stop: condition.', intervalVisitors),
    'no-prisma-await-in-loop': wallRule('no-prisma-await-in-loop',
      'Batch this Prisma query outside the loop.', (_source, _file, report) => ({
        AwaitExpression(node) {
          if (isPrismaQuery(node.argument) && isRepeatedByLoop(node)) report(node);
        },
      }), file => file.startsWith('apps/server/sources/')),
  },
};
