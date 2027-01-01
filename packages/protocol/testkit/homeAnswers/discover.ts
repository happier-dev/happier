import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import ts from 'typescript';

const consumerRoots = [
    'apps/ui/sources',
    'apps/cli/src',
    'packages/session-core/src',
    'packages/agent-session-host/src',
    'packages/cli-common/src',
    'packages/sync-client/src',
];
const schemaName = /Schema(?:V\d+)?$/;
const parseMethod = /^(?:safeParse|parse)(?:Async)?$/;
const readerFactory = /^(?:answerReader|createAnswerReadSchema)$/;
const responseFunction = /^(?:parse|read)(?:[A-Z]\w*)?Response(?:[A-Z]\w*)?$/;
const responseProperty = /^(?:responseSchema|outputSchema|resultSchema|ackSchema)$/;

type Reader = { module: string; name: string };
export type Transport = 'http' | 'push' | 'ack' | 'call to a computer' | 'Action result';
export type Use = { reader?: Reader; wrapped: boolean; file: string; member?: number; transport: Transport | 'definition' };
export type Answer = { name: string; module: string; uses: Use[] };

type Definition = { module: string; name: string; schema: string };

function* sourceFiles(root: string): Generator<string> {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
        const path = join(root, entry.name);
        if (entry.isDirectory()) {
            if (!/^(?:testkit|testSupport|__tests__|__fixtures__|fixtures|node_modules|dev)$/.test(entry.name)) {
                yield* sourceFiles(path);
            }
        } else if (/\.tsx?$/.test(entry.name) && !/\.(?:d|test|spec|testkit|testHarness|fixture|stories)\./.test(entry.name)
            && !/(?:Harness|Fixture|Integration)\.tsx?$/.test(entry.name)) {
            yield path;
        }
    }
}

async function* readSources(root: string): AsyncGenerator<readonly [string, string]> {
    const files = [...sourceFiles(root)];
    // Read the next batch while the current batch is being inspected.
    const batchSize = 256;
    const batch = (first: number) => Promise.all(files.slice(first, first + batchSize).map(async file =>
        [file, await readFile(file, 'utf8')] as const));
    let pending = batch(0);
    for (let first = 0; first < files.length; first += batchSize) {
        const ready = await pending;
        if (first + batchSize < files.length) pending = batch(first + batchSize);
        yield* ready;
    }
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
    visit(node);
    ts.forEachChild(node, child => walk(child, visit));
}

function parseFile(file: string, text: string): ts.SourceFile {
    return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
}

function unwrap(node: ts.Expression): ts.Expression {
    while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
        node = node.expression;
    }
    return node;
}

function terminalName(node: ts.Expression): string | undefined {
    if (ts.isIdentifier(node)) return node.text;
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    return undefined;
}

function sourceUses(root: string, file: string, source: ts.SourceFile, known: ReadonlyMap<string, Definition[]>): Map<string, Use[]> {
    const bindings = new Map<string, string>();
    const namespaces = new Set<string>();
    const coreParsers = new Set<string>();
    for (const stmt of source.statements) {
        if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier) || stmt.importClause?.isTypeOnly) continue;
        const from = stmt.moduleSpecifier.text;
        const protocol = /^@happier-dev\/protocol(?:\/|$)/.test(from);
        const zod = /^(?:zod(?:\/|$)|@happier-dev\/protocol\/zod)/.test(from);
        const named = stmt.importClause?.namedBindings;
        if (named && ts.isNamedImports(named)) {
            for (const entry of named.elements) {
                const exported = (entry.propertyName ?? entry.name).text;
                if (entry.isTypeOnly) continue;
                if (protocol && known.has(exported)) bindings.set(entry.name.text, exported);
                if (zod && (parseMethod.test(exported) || exported === 'core')) coreParsers.add(entry.name.text);
            }
        } else if (named && ts.isNamespaceImport(named)) {
            if (protocol) namespaces.add(named.name.text);
            if (zod) coreParsers.add(named.name.text);
        }
    }
    if (bindings.size === 0 && namespaces.size === 0) return new Map();
    const locals = new Map<string, ts.VariableDeclaration[]>();
    const functions = new Map<string, ts.FunctionDeclaration>();
    const possibleReads: (ts.CallExpression | ts.PropertyAssignment | ts.PropertyAccessExpression)[] = [];
    walk(source, node => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
            const entries = locals.get(node.name.text) ?? [];
            entries.push(node);
            locals.set(node.name.text, entries);
        }
        if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node);
        if (ts.isCallExpression(node) || ts.isPropertyAssignment(node) || ts.isPropertyAccessExpression(node)) possibleReads.push(node);
    });
    function initializer(name: string, at: ts.Node): ts.Expression | undefined {
        const entries = locals.get(name);
        if (!entries) return;
        for (let parent: ts.Node | undefined = at; parent; parent = parent.parent) {
            const match = entries.find(entry => {
                let scope: ts.Node = entry;
                while (!ts.isBlock(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
                return scope === parent;
            });
            if (match) return match.initializer;
        }
    }
    function transportOfCall(call: ts.CallExpression): Transport | undefined {
        const name = terminalName(call.expression) ?? '';
        if (/^(?:emitWithAck|emit.*(?:Ack|Acknowledgement)|emitSessionMetadataUpdateWithServerScope)$/.test(name)) return 'ack';
        if (/^(?:machineRpc|sessionRpc|callMachineRpc|requestMachineRpc|machineScopedRpc|sessionScopedRpc|machine(?:Rpc|Action)With[A-Z]\w*|call(?:Machine|Computer)[A-Z]\w*)$/.test(name)) return 'call to a computer';
        if (/^(?:dispatchAction|executeAction|runAction|invokeAction|pressAction|dispatch(?:Home|Account|Server|Session|Machine)Action|execute(?:Home|Account|Server|Session|Machine)Action|run(?:Home|Account|Server|Session|Machine)Action|.*Action(?:Executor|Dispatcher))$/.test(name)
            && !/^(?:adapter|handler|operation)\./.test(call.expression.getText(source))) return 'Action result';
        if (/^(?:fetch|fetchJson|serverFetch\w*|homeFetch\w*|accountServerFetch\w*|requestJson|.*HttpRequest|.*ServerFetch|.*ServerRequest|readHttp\w*|readResponseJson|parseResponseJson|fetchResponseJson)$/.test(name)) return 'http';
        if (ts.isPropertyAccessExpression(call.expression)) {
            const receiver = call.expression.expression.getText(source);
            if (/^(?:axios|(?:this\.)?http|(?:this\.)?axios)(?:\.|$)/.test(receiver)
                && /^(?:get|post|request|put|patch|delete)$/.test(name)) return 'http';
        }
    }
    function origin(node: ts.Expression | undefined, seen = new Set<ts.Node>()): Transport | undefined {
        if (!node || seen.has(node)) return;
        seen.add(node);
        if (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node) || ts.isAsExpression(node)
            || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) return origin(node.expression, seen);
        if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return origin(node.expression, seen);
        if (ts.isBinaryExpression(node)) return origin(node.left, seen) ?? origin(node.right, seen);
        if (ts.isConditionalExpression(node)) return origin(node.whenTrue, seen) ?? origin(node.whenFalse, seen);
        if (ts.isIdentifier(node)) {
            const value = initializer(node.text, node);
            if (value) return origin(value, seen);
            for (let parent: ts.Node | undefined = node.parent; parent; parent = parent.parent) {
                if (!ts.isArrowFunction(parent) && !ts.isFunctionExpression(parent)) continue;
                if (!parent.parameters.some(parameter => ts.isIdentifier(parameter.name) && parameter.name.text === node.text)) continue;
                if (!ts.isCallExpression(parent.parent)) return;
                const call = parent.parent;
                const name = terminalName(call.expression) ?? '';
                if (/^(?:on|once|addEventListener|onUpdate|subscribeToUpdates)$/.test(name)
                    && /(?:socket|realtime|transport|updates)/i.test(call.expression.getText(source))
                    && !/(?:CANCEL|REQUEST|INVOKE|REVOKE_REQUEST)\b/.test(call.arguments[0]?.getText(source) ?? '')) return 'push';
                if (/^(?:emit|emitWithAck|onAck|onAcknowledgement)$/.test(name)) return 'ack';
                if (name === 'then' && ts.isPropertyAccessExpression(call.expression)) return origin(call.expression.expression, seen);
                if (name === 'dispatchAction' && /\badapter\./.test(call.expression.getText(source))) return;
                return helperTransport(call);
            }
        }
        if (!ts.isCallExpression(node)) return;
        const transport = transportOfCall(node);
        if (transport) return transport;
        const name = terminalName(node.expression) ?? '';
        if (ts.isIdentifier(node.expression)) {
            const fn = functions.get(name);
            if (fn?.body) {
                for (const statement of fn.body.statements) {
                    if (ts.isReturnStatement(statement)) {
                        const result = origin(statement.expression, seen);
                        if (result) return result;
                    }
                }
            }
            const factory = initializer(name, node);
            if (factory && ts.isCallExpression(factory) && /^(?:create|resolve)\w*(?:ServerFetch|HomeFetch|HttpRequest)\w*$/.test(terminalName(factory.expression) ?? '')) return 'http';
        }
        if (ts.isPropertyAccessExpression(node.expression) && /^(?:json|text|arrayBuffer|catch|then|parse|safeParse)$/.test(name)) {
            return origin(node.expression.expression, seen) ?? (name === 'json' && /(?:response|res)(?:\b|\.)/i.test(node.expression.expression.getText(source)) ? 'http' : undefined);
        }
        if (/^(?:parse|safeParse|parseJson|readJson|isRecord|unwrapActionResult|readActionResult)$/.test(name)) {
            for (const argument of node.arguments) {
                const result = origin(argument, seen);
                if (result) return result;
            }
        }
    }
    // These shared entry points pass the reply into the caller's schema or callback.
    function helperTransport(call: ts.CallExpression): Transport | undefined {
        const direct = transportOfCall(call);
        if (direct) return direct;
        const name = terminalName(call.expression) ?? '';
        if (/^(?:readQualifiedSnapshot|mutateQualifiedSnapshot|structuredQuery|(?:fetch|read)\w*Http\w*)$/.test(name)) return 'http';
        if (/^(?:callExternalSession\w*|runExternalSession\w*|callMachine\w*|invokeMachine\w*)$/.test(name)) return 'call to a computer';
        if (name === 'result' && /\/machineRpc\.ts$/.test(file)) return 'call to a computer';
        for (const argument of call.arguments) {
            const transport = origin(argument);
            if (transport) return transport;
        }
    }
    const uses = new Map<string, Use[]>();
    function record(exported: string, site: ts.Node, findTransport: () => Transport | undefined, member?: number, wrapped = false): void {
        const definitions = known.get(exported);
        if (!definitions) return;
        const transport = findTransport();
        if (!transport) return;
        for (const definition of definitions) {
            const line = source.getLineAndCharacterOfPosition(site.getStart(source)).line + 1;
            const reader = exported !== definition.schema ? { module: definition.module, name: exported } : undefined;
            const schemas = known.get(definition.schema) ?? [];
            const canonical = schemas.find(item => item.module === definition.module) ?? (schemas.length === 1 ? schemas[0] : undefined);
            if (!canonical) continue;
            const key = `${canonical.module}\0${definition.schema}`;
            const entries = uses.get(key) ?? [];
            entries.push({ reader, wrapped, member, transport, file: `${relative(root, file)}:${line}` });
            uses.set(key, entries);
        }
    }
    function add(expression: ts.Expression | undefined, site: ts.Node, transport: () => Transport | undefined, seen = new Set<ts.Expression>(), member?: number, wrapped = false): void {
        if (!expression || seen.has(expression)) return;
        seen.add(expression);
        const next = (item: ts.Expression | undefined) => add(item, site, transport, seen, member, wrapped);
        if (ts.isIdentifier(expression)) {
            const name = bindings.get(expression.text);
            if (name) record(name, site, transport, member, wrapped);
            else next(initializer(expression.text, site));
        } else if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)
            && namespaces.has(expression.expression.text)) {
            record(expression.name.text, site, transport, member, wrapped);
        } else if (ts.isElementAccessExpression(expression) && ts.isNumericLiteral(expression.argumentExpression)
            && ts.isPropertyAccessExpression(expression.expression) && expression.expression.name.text === 'options') {
            const owner = expression.expression.expression;
            add(ts.isPropertyAccessExpression(owner) && owner.name.text === 'def' ? owner.expression : owner,
                site, transport, seen, Number(expression.argumentExpression.text), wrapped);
        } else if (ts.isCallExpression(expression) && readerFactory.test(terminalName(expression.expression) ?? '')) {
            add(expression.arguments[0], site, transport, seen, member, true);
        } else if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) {
            next(expression.expression);
        } else if (ts.isConditionalExpression(expression)) {
            next(expression.whenTrue);
            next(expression.whenFalse);
        }
    }

    for (const node of possibleReads) {
        if (ts.isCallExpression(node)) {
            const name = terminalName(node.expression) ?? '';
            if (parseMethod.test(name)) {
                const receiver = ts.isPropertyAccessExpression(node.expression) ? node.expression.expression : undefined;
                const coreParser = coreParsers.has(name) || (receiver && ts.isIdentifier(receiver) && coreParsers.has(receiver.text));
                add(coreParser ? node.arguments[0] : receiver, node, () => origin(node.arguments[coreParser ? 1 : 0]));
            } else if (responseFunction.test(name)) {
                for (const argument of node.arguments) add(argument, node, () => helperTransport(node));
            }
        } else if (ts.isPropertyAssignment(node) && responseProperty.test(node.name.getText(source))
            && ts.isObjectLiteralExpression(node.parent) && ts.isCallExpression(node.parent.parent)) {
            const call = node.parent.parent;
            add(node.initializer, node, () => helperTransport(call));
        } else if (ts.isPropertyAccessExpression(node) && parseMethod.test(node.name.text)
            && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
            const call = ts.isPropertyAssignment(node.parent) ? node.parent.parent.parent : node.parent;
            if (ts.isCallExpression(call)) {
                add(node.expression, node, () => helperTransport(call));
            }
        }
    }
    return uses;
}

export async function discoverHomeAnswers(
    root: string,
    exactAnswers: Readonly<Record<string, { file: string }>>,
): Promise<Answer[]> {
    const definitions = new Map<string, Definition[]>();
    const definitionUses = new Map<string, Use>();
    const readers: Definition[] = [];
    function define(definition: Definition) {
        const entries = definitions.get(definition.name) ?? [];
        entries.push(definition);
        definitions.set(definition.name, entries);
    }
    for await (const [module, text] of readSources(join(root, 'packages/protocol/src'))) {
        if (!text.includes('export const') || !/Schema|answerReader|storedReadSchema/.test(text)) continue;
        const source = parseFile(module, text);
        const file = relative(root, module);
        const factories = new Map<string, string>();
        const policyNamespaces = new Set<string>();
        const lazyFactories = new Set<string>();
        for (const statement of source.statements) {
            if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
                || statement.importClause?.isTypeOnly) continue;
            const bindings = statement.importClause?.namedBindings;
            const from = statement.moduleSpecifier.text;
            if (/\/storedReadSchema(?:\.js)?$/.test(from)) {
                if (bindings && ts.isNamespaceImport(bindings)) policyNamespaces.add(bindings.name.text);
                if (bindings && ts.isNamedImports(bindings)) {
                    for (const binding of bindings.elements) {
                        if (!binding.isTypeOnly) factories.set(binding.name.text, (binding.propertyName ?? binding.name).text);
                    }
                }
            }
            if (/\/lazyZodSchema(?:\.js)?$/.test(from) && bindings && ts.isNamedImports(bindings)) {
                for (const binding of bindings.elements) {
                    if ((binding.propertyName ?? binding.name).text === 'lazyZodSchema') lazyFactories.add(binding.name.text);
                }
            }
        }
        for (const statement of source.statements) {
            if (!ts.isVariableStatement(statement) || !statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
            for (const { name, initializer } of statement.declarationList.declarations) {
                if (!ts.isIdentifier(name) || !initializer) continue;
                let expression = unwrap(initializer);
                if (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression)
                    && lazyFactories.has(expression.expression.text)) {
                    const build = expression.arguments[0];
                    if (build && ts.isArrowFunction(build) && !ts.isBlock(build.body)) expression = unwrap(build.body);
                }
                const call = ts.isCallExpression(expression) ? expression : undefined;
                const callee = call?.expression;
                const factory = callee && (ts.isIdentifier(callee) ? factories.get(callee.text)
                    : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
                        && policyNamespaces.has(callee.expression.text) ? callee.name.text : undefined);
                if (factory === 'answerReader' && call) {
                    const schema = call.arguments[0];
                    if (schema && ts.isIdentifier(schema)) readers.push({ module, name: name.text, schema: schema.text });
                    continue;
                }
                const canonicalAnswer = factory === 'createAnswerReadSchema' || factory === 'exactAnswerPart';
                const exception = exactAnswers[name.text];
                const exact = exception?.file === file ? exception : undefined;
                if (!canonicalAnswer && !exact && !schemaName.test(name.text)) continue;
                define({ name: name.text, module, schema: name.text });
                if (canonicalAnswer || exact) {
                    const line = source.getLineAndCharacterOfPosition(name.getStart(source)).line + 1;
                    definitionUses.set(`${module}\0${name.text}`, {
                        wrapped: Boolean(exact?.parts && !canonicalAnswer), transport: 'definition', file: `${file}:${line}`,
                    });
                }
            }
        }
    }
    for (const reader of readers) define(reader);
    const uses = new Map<string, Use[]>();
    for (const directory of consumerRoots) {
        for await (const [file, text] of readSources(join(root, directory))) {
            if (!text.includes('@happier-dev/protocol') || !/\b(?:safeParse|parse|safeParseAsync|parseAsync|responseSchema|outputSchema|resultSchema|ackSchema|(?:parse|read)\w*Response\w*)\b/.test(text)) continue;
            let referencesSchema = false;
            for (const [name] of text.matchAll(/\b\w+(?:Schema|Reader|Answer)(?:V\d+)?\b/g)) {
                if (definitions.has(name)) {
                    referencesSchema = true;
                    break;
                }
            }
            if (!referencesSchema) continue;
            const source = parseFile(file, text);
            for (const [key, incoming] of sourceUses(root, file, source, definitions)) {
                const existing = uses.get(key) ?? [];
                for (const use of incoming) if (!existing.some(prior => prior.file === use.file && prior.reader?.name === use.reader?.name && prior.wrapped === use.wrapped && prior.member === use.member)) existing.push(use);
                uses.set(key, existing);
            }
        }
    }
    for (const [key, definition] of definitionUses) {
        const existing = uses.get(key) ?? [];
        // A real reader exercises a mixed answer, while a fully exact definition
        // also needs its strict path checked when its callers use a separate reader.
        if (definition.wrapped ? existing.length === 0
            : !existing.some(use => !use.reader && !use.wrapped && use.member === undefined)) {
            uses.set(key, [...existing, definition]);
        }
    }
    return [...uses].sort(([left], [right]) => left.localeCompare(right)).map(([key, uses]) => {
        const [module, name] = key.split('\0');
        return { name, module, uses };
    });
}
