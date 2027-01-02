import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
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
const responseProperty = /^(?:schema|responseSchema|outputSchema|resultSchema|ackSchema)$/;

type Reader = { module: string; name: string };
export type SchemaPart = { field: string } | { option: number } | 'element' | 'innerType';
export type Transport = 'http' | 'push' | 'ack' | 'call to a computer' | 'Action result';
export type Use = { reader?: Reader; wrapped: boolean; file: string; member?: number; parts?: readonly SchemaPart[]; transport: Transport | 'definition' };
export type Answer = { name: string; module: string; uses: Use[]; actionOutput?: { specs: string; id: string; map?: true } };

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

function sourceUses(root: string, file: string, source: ts.SourceFile, known: ReadonlyMap<string, Definition[]>, schemaMaps: ReadonlyMap<string, readonly string[]>, rpcReadActionSchemas: ReadonlyMap<string, string>, homeReadPages: ReadonlySet<string>): Map<string, Use[]> {
    const bindings = new Map<string, string>();
    const protocolFiles = new Map<string, string>();
    const protocolMapImports = new Map<string, string>();
    const protocolFile = relative(root, file).startsWith('packages/protocol/src/');
    const relativeImport = (from: string) => resolve(dirname(file), from.replace(/\.js$/, '.ts'));
    const namespaces = new Set<string>();
    const coreParsers = new Set<string>();
    const actionSpecLookups = new Set<string>();
    const teamActionRunners = new Set<string>();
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
                if (protocol && exported === 'getActionSpec') actionSpecLookups.add(entry.name.text);
                if (exported === 'runTeamAction' && /(?:^|\/)teamActionClient(?:\.js)?$/.test(from)) teamActionRunners.add(entry.name.text);
                if (from.startsWith('.') && schemaMaps.has(`${relativeImport(from)}\0${exported}`)) {
                    protocolMapImports.set(entry.name.text, `${relativeImport(from)}\0${exported}`);
                }
                if (known.has(exported) && (protocol || (protocolFile && from.startsWith('.')))) {
                    bindings.set(entry.name.text, exported);
                    if (!protocol) protocolFiles.set(exported, relativeImport(from));
                }
                if (zod && (parseMethod.test(exported) || exported === 'core')) coreParsers.add(entry.name.text);
            }
        } else if (named && ts.isNamespaceImport(named)) {
            if (protocol) namespaces.add(named.name.text);
            if (zod) coreParsers.add(named.name.text);
        }
    }
    if (!protocolFile && bindings.size === 0 && namespaces.size === 0 && actionSpecLookups.size === 0) return new Map();
    const locals = new Map<string, (ts.VariableDeclaration | ts.BindingElement)[]>();
    const writes: ts.BinaryExpression[] = [];
    const assignments = new Map<ts.VariableDeclaration, ts.Expression[]>();
    type Function = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;
    const functions = new Map<string, Function>();
    const calls = new Map<string, ts.CallExpression[]>();
    const possibleReads: (ts.CallExpression | ts.PropertyAssignment | ts.PropertyAccessExpression)[] = [];
    walk(source, node => {
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) writes.push(node);
        if ((ts.isVariableDeclaration(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name)) {
            const entries = locals.get(node.name.text) ?? [];
            entries.push(node);
            locals.set(node.name.text, entries);
        }
        if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node);
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
            const value = node.initializer;
            if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) functions.set(node.name.text, value);
        }
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
            const entries = calls.get(node.expression.text) ?? [];
            entries.push(node);
            calls.set(node.expression.text, entries);
        }
        if (ts.isCallExpression(node) || ts.isPropertyAssignment(node) || ts.isPropertyAccessExpression(node)) possibleReads.push(node);
    });
    function declaration(name: string, at: ts.Node): ts.VariableDeclaration | ts.BindingElement | undefined {
        const entries = locals.get(name);
        if (!entries) return;
        for (let parent: ts.Node | undefined = at; parent; parent = parent.parent) {
            const match = entries.find(entry => {
                let scope: ts.Node = entry;
                while (!ts.isBlock(scope) && !ts.isSourceFile(scope) && !ts.isForOfStatement(scope)) scope = scope.parent;
                return scope === parent;
            });
            if (match) return match;
        }
    }
    function initializer(name: string, at: ts.Node): ts.Expression | undefined {
        return declaration(name, at)?.initializer;
    }
    for (const node of writes) {
        if (!ts.isIdentifier(node.left)) continue;
        const target = declaration(node.left.text, node);
        if (!target || !ts.isVariableDeclaration(target)) continue;
        const values = assignments.get(target) ?? [];
        values.push(node.right);
        assignments.set(target, values);
    }

    const returns = new Map<Function, ts.Expression[]>();
    function returned(fn: Function): ts.Expression[] {
        const cached = returns.get(fn);
        if (cached) return cached;
        const values: ts.Expression[] = [];
        function visit(node: ts.Node): void {
            if (ts.isReturnStatement(node) && node.expression) values.push(node.expression);
            else if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
        }
        if (fn.body && ts.isBlock(fn.body)) visit(fn.body);
        else if (fn.body) values.push(fn.body);
        returns.set(fn, values);
        return values;
    }

    function parameter(node: ts.Identifier): { fn: Function; index: number } | undefined {
        for (let parent: ts.Node | undefined = node.parent; parent; parent = parent.parent) {
            if (!ts.isFunctionDeclaration(parent) && !ts.isArrowFunction(parent) && !ts.isFunctionExpression(parent)) continue;
            const index = parent.parameters.findIndex(item => ts.isIdentifier(item.name) && item.name.text === node.text);
            if (index >= 0) return { fn: parent, index };
        }
    }

    function functionName(fn: Function): string | undefined {
        return fn.name?.text ?? (ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name) ? fn.parent.name.text : undefined);
    }

    function transportOfCall(call: ts.CallExpression): Transport | undefined {
        const name = terminalName(call.expression) ?? '';
        // Imported adapters whose result is the transport reply (or an outcome containing it).
        if (name === 'postJson' && /\/plugins\/availability\//.test(file)) return 'http';
        if (/^(?:requestHomeDomain(?:InContext)?|requestAccountDomain|readAutomationApiJson)$/.test(name)) return 'http';
        if (/^(?:callTargetedMachineDaemonRpc|invokeCapabilityWithClient|invokeMachineCapability)$/.test(name)) return 'call to a computer';
        if (/^(?:executeFrontDoorAction|actionExecute)$/.test(name)) return 'Action result';
        if (protocolFile && name === 'request' && /\/todos\/taskResourceClientV1\.ts$/.test(file)
            && call.expression.getText(source) === 'options.request') return 'http';
        if (protocolFile && name === 'rpc' && /\/providers\/executeProviderActionV1\.ts$/.test(file)
            && call.expression.getText(source) === 'host.rpc') return 'call to a computer';
        if (/^(?:emitWithAck|emit.*(?:Ack|Acknowledgement)|emitSessionMetadataUpdateWithServerScope)$/.test(name)) return 'ack';
        if (/^(?:machineRpc|sessionRpc|callMachineRpc|requestMachineRpc|machineScopedRpc|sessionScopedRpc|machine(?:Rpc|Action)With[A-Z]\w*|call(?:Machine|Computer)[A-Z]\w*)$/.test(name)) return 'call to a computer';
        if (/^(?:dispatchAction|executeAction|runAction|invokeAction|pressAction|dispatch(?:Home|Account|Server|Session|Machine)Action|execute(?:Home|Account|Server|Session|Machine)Action|run(?:Home|Account|Server|Session|Machine)Action|.*Action(?:Executor|Dispatcher))$/.test(name)
            && !/^(?:adapter|handler|operation)\./.test(call.expression.getText(source))) return 'Action result';
        if (/^(?:fetch|fetchJson|serverFetch\w*|homeFetch\w*|accountServerFetch\w*|requestJson|.*HttpRequest|.*ServerFetch|.*ServerRequest|readHttp\w*|readResponseJson|readBoundedJsonResponse|parseResponseJson|fetchResponseJson)$/.test(name)) return 'http';
        if (ts.isPropertyAccessExpression(call.expression)) {
            const receiver = call.expression.expression.getText(source);
            if (/^(?:axios|(?:this\.)?http|(?:this\.)?axios)(?:\.|$)/.test(receiver)
                && /^(?:get|post|request|put|patch|delete)$/.test(name)) return 'http';
        }
    }
    function origin(node: ts.Expression | undefined, seen = new Set<ts.Node>(), context?: ts.CallExpression): Transport | undefined {
        if (!node || seen.has(node)) return;
        seen.add(node);
        if (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node) || ts.isAsExpression(node)
            || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) return origin(node.expression, seen, context);
        if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return origin(node.expression, seen, context);
        if (ts.isBinaryExpression(node)) return origin(node.left, seen, context) ?? origin(node.right, seen, context);
        if (ts.isConditionalExpression(node)) return origin(node.whenTrue, seen, context) ?? origin(node.whenFalse, seen, context);
        if (ts.isIdentifier(node)) {
            const binding = declaration(node.text, node);
            if (binding) {
                const fromInitializer = origin(binding.initializer, seen, context);
                if (fromInitializer) return fromInitializer;
                if (ts.isBindingElement(binding) && ts.isVariableDeclaration(binding.parent.parent)) {
                    return origin(binding.parent.parent.initializer, seen, context);
                }
                if (ts.isVariableDeclaration(binding)) {
                    for (const value of assignments.get(binding) ?? []) {
                        const transport = origin(value, seen, context);
                        if (transport) return transport;
                    }
                    const loop = binding.parent.parent;
                    if (ts.isForOfStatement(loop)) return origin(loop.expression, seen, context);
                }
            }
            const entry = parameter(node);
            if (entry) {
                const { fn, index } = entry;
                const owner = fn.parent;
                const localName = functionName(fn);
                if (localName) {
                    const invocations = context && ts.isIdentifier(context.expression) && context.expression.text === localName
                        ? [context] : calls.get(localName) ?? [];
                    for (const call of invocations) {
                        if (functions.get(localName) !== fn) continue;
                        const transport = origin(call.arguments[index], seen, context);
                        if (transport) return transport;
                    }
                }
                // The socket registration forwards its event to this named method.
                if (localName === 'receive' && index === 0 && /\/peer\/mediation\/stream\/socketTransport\.ts$/.test(file)) return 'push';
                // The capability dispatch calls this exported reader with response.result.
                if (localName === 'openMachinePresetRead' && index === 1 && /\/actions\/executor\/machine\/managed\.ts$/.test(file)) return 'Action result';
                if (localName === 'parsePreflightModelListFromProbeModelsResult' && index === 0
                    && /\/models\/parsePreflightModelListFromProbeModelsResult\.ts$/.test(file)) return 'call to a computer';
                const callback = ts.isPropertyAssignment(owner) && ts.isObjectLiteralExpression(owner.parent) ? owner.parent : fn;
                const call = callback.parent;
                if (!ts.isCallExpression(call)) return;
                const name = terminalName(call.expression) ?? '';
                if (/^(?:on|once|addEventListener|onUpdate|subscribeToUpdates)$/.test(name)
                    && /(?:socket|realtime|transport|updates)/i.test(call.expression.getText(source))
                    && !/(?:CANCEL|REQUEST|INVOKE|REVOKE_REQUEST)\b/.test(call.arguments[0]?.getText(source) ?? '')) return 'push';
                if (/^(?:emit|emitWithAck|onAck|onAcknowledgement)$/.test(name)) return 'ack';
                if (ts.isPropertyAccessExpression(call.expression) && /^(?:then|map|flatMap|forEach|filter|find|some|every)$/.test(name)) {
                    return origin(call.expression.expression, seen, context);
                }
                // A direct paging loader can pass its response parser through an Action adapter.
                // Require a registered Home read before treating that callback as a wire reader.
                const paging = call.parent;
                if (teamActionRunners.has(name) && ts.isPropertyAssignment(owner)
                    && owner.name.getText(source) === 'parse' && ts.isObjectLiteralExpression(callback)
                    && ts.isArrowFunction(paging) && ts.isPropertyAssignment(paging.parent)
                    && paging.parent.name.getText(source) === 'loadPage') {
                    const id = callback.properties.find(property => ts.isPropertyAssignment(property)
                        && property.name.getText(source) === 'actionId');
                    if (id && ts.isPropertyAssignment(id) && ts.isStringLiteral(id.initializer)
                        && homeReadPages.has(id.initializer.text)) return 'Action result';
                }
                if (name === 'queryHomeGovernanceAction' && ts.isPropertyAssignment(owner) && owner.name.getText(source) === 'parse') return 'Action result';
                if (ts.isPropertyAssignment(owner) && !/^(?:parse|read|result|response)$/.test(owner.name.getText(source))) return;
                if (name === 'dispatchAction' && /\badapter\./.test(call.expression.getText(source))) return;
                return helperTransport(call, seen);
            }
        }
        if (!ts.isCallExpression(node)) return;
        const transport = transportOfCall(node);
        if (transport) return transport;
        const name = terminalName(node.expression) ?? '';
        if (ts.isIdentifier(node.expression)) {
            const fn = functions.get(name);
            if (fn) {
                for (const value of returned(fn)) {
                    const transport = origin(value, seen, context);
                    if (transport) return transport;
                }
            }
            const factory = initializer(name, node);
            if (factory && ts.isCallExpression(factory) && /^(?:create|resolve)\w*(?:ServerFetch|HomeFetch|HttpRequest)\w*$/.test(terminalName(factory.expression) ?? '')) return 'http';
        }
        if (ts.isPropertyAccessExpression(node.expression) && /^(?:json|text|arrayBuffer|catch|then|filter|find|parse|safeParse|at)$/.test(name)) {
            const receiver = node.expression.expression;
            if (name === 'json' && ts.isIdentifier(receiver)) {
                const entry = parameter(receiver);
                const type = entry?.fn.parameters[entry.index].type?.getText(source);
                if (type?.split('|').some(part => /^(?:Request|RequestInfo)$/.test(part.trim()))) return;
            }
            return origin(node.expression.expression, seen, context) ?? (name === 'json' && /(?:response|res)(?:\b|\.)/i.test(node.expression.expression.getText(source)) ? 'http' : undefined);
        }
        if (/^(?:parse|safeParse|parseJson|readJson|isRecord|unwrapActionResult|readActionResult)$/.test(name)
            || node.expression.getText(source) === 'Reflect.get') {
            for (const argument of node.arguments) {
                const result = origin(argument, seen, context);
                if (result) return result;
            }
        }
    }
    // A parser can be passed by reference to a local callback that owns a HTTP JSON read.
    function readsHttpJsonThroughCallback(call: ts.CallExpression, argument: ts.Expression): boolean {
        if (!ts.isIdentifier(call.expression)) return false;
        const fn = functions.get(call.expression.text);
        const binding = fn?.parameters[call.arguments.indexOf(argument)]?.name;
        if (!fn || !binding || !ts.isIdentifier(binding)) return false;
        return (calls.get(binding.text) ?? []).some(invoke => {
            if (!ts.isIdentifier(invoke.expression) || parameter(invoke.expression)?.fn !== fn) return false;
            const input = invoke.arguments[0];
            if (!input || !ts.isAwaitExpression(input) || !ts.isCallExpression(input.expression)) return false;
            const read = input.expression.expression;
            if (!ts.isPropertyAccessExpression(read) || read.name.text !== 'json' || !ts.isIdentifier(read.expression)) return false;
            const receiver = parameter(read.expression);
            return receiver?.fn.parameters[receiver.index].type?.getText(source) === 'Response';
        });
    }

    // These shared entry points pass the reply into the caller's schema or callback.
    function helperTransport(call: ts.CallExpression, seen = new Set<ts.Node>()): Transport | undefined {
        const direct = transportOfCall(call);
        if (direct) return direct;
        const name = terminalName(call.expression) ?? '';
        if (/^(?:readQualifiedSnapshot|mutateQualifiedSnapshot|structuredQuery|(?:fetch|read)\w*Http\w*)$/.test(name)) return 'http';
        if (/^(?:callExternalSession\w*|runExternalSession\w*|callMachine\w*|invokeMachine\w*)$/.test(name)) return 'call to a computer';
        if (name === 'result' && /\/machineRpc\.ts$/.test(file)) return 'call to a computer';
        for (const argument of call.arguments) {
            if (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument)) {
                for (const value of returned(argument)) {
                    const transport = origin(value, seen);
                    if (transport) return transport;
                }
            } else {
                const transport = origin(argument, seen);
                if (transport) return transport;
            }
        }
    }
    const uses = new Map<string, Use[]>();
    function record(exported: string, site: ts.Node, findTransport: () => Transport | undefined, member?: number, wrapped = false, parts?: readonly SchemaPart[]): void {
        const expectedModule = protocolFiles.get(exported);
        const definitions = known.get(exported)?.filter(item => !expectedModule || item.module === expectedModule);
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
            entries.push({ reader, wrapped, member, parts, transport, file: `${relative(root, file)}:${line}` });
            uses.set(key, entries);
        }
    }
    function add(expression: ts.Expression | undefined, site: ts.Node, transport: (context?: ts.CallExpression) => Transport | undefined, seen = new Set<ts.Expression>(), member?: number, wrapped = false, parts: readonly SchemaPart[] = [], context?: ts.CallExpression): void {
        if (!expression || seen.has(expression)) return;
        seen.add(expression);
        const received = () => transport(context);
        const next = (item: ts.Expression | undefined) => add(item, site, transport, seen, member, wrapped, parts, context);
        const part = (owner: ts.Expression, step: SchemaPart) => add(owner, site, transport, seen, member, wrapped, [step, ...parts], context);
        if (ts.isIdentifier(expression)) {
            const name = bindings.get(expression.text);
            if (name) record(name, context ?? site, received, member, wrapped, parts);
            else if (protocolFile && known.get(expression.text)?.some(item => item.module === file)) {
                record(expression.text, context ?? site, received, member, wrapped, parts);
            } else {
                const local = initializer(expression.text, expression);
                if (local) next(local);
                else {
                    const entry = parameter(expression);
                    const fnName = entry && functionName(entry.fn);
                    if (entry && fnName && functions.get(fnName) === entry.fn) {
                        for (const call of calls.get(fnName) ?? []) {
                            add(call.arguments[entry.index], site, transport, new Set(seen), member, wrapped, parts, call);
                        }
                    }
                }
            }
        } else if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)
            && namespaces.has(expression.expression.text)) {
            record(expression.name.text, context ?? site, received, member, wrapped, parts);
        } else if (ts.isPropertyAccessExpression(expression)) {
            const owner = expression.expression;
            if (expression.name.text === 'outputSchema' && ts.isIdentifier(owner) && received() === 'call to a computer') {
                const lookup = initializer(owner.text, owner);
                if (lookup && ts.isCallExpression(lookup) && ts.isIdentifier(lookup.expression)
                    && actionSpecLookups.has(lookup.expression.text)) {
                    const id = lookup.arguments[0];
                    const entry = id && ts.isIdentifier(id) ? parameter(id) : undefined;
                    const fnName = entry && functionName(entry.fn);
                    const ids = entry && fnName && functions.get(fnName) === entry.fn
                        ? (calls.get(fnName) ?? []).map(call => call.arguments[entry.index])
                        : [id];
                    for (const candidate of ids) {
                        if (!candidate || !ts.isStringLiteral(candidate)) continue;
                        const schema = rpcReadActionSchemas.get(candidate.text);
                        if (schema) record(schema, context ?? site, received, member, wrapped, parts);
                    }
                }
            }
            if (ts.isPropertyAccessExpression(owner) && owner.name.text === 'shape') {
                part(owner.expression, { field: expression.name.text });
            } else if (expression.name.text === 'element') {
                part(owner, 'element');
            } else if (expression.name.text === 'innerType' && ts.isPropertyAccessExpression(owner) && owner.name.text === 'def') {
                part(owner.expression, 'innerType');
            }
        } else if (ts.isElementAccessExpression(expression) && ts.isIdentifier(expression.expression)
            && protocolMapImports.has(expression.expression.text)) {
            const identity = protocolMapImports.get(expression.expression.text)!;
            for (const schema of schemaMaps.get(identity) ?? []) {
                record(schema, context ?? site, received, member, wrapped, parts);
            }
        } else if (ts.isElementAccessExpression(expression) && ts.isNumericLiteral(expression.argumentExpression)
            && ts.isPropertyAccessExpression(expression.expression) && expression.expression.name.text === 'options') {
            const owner = expression.expression.expression;
            const schema = ts.isPropertyAccessExpression(owner) && owner.name.text === 'def' ? owner.expression : owner;
            if (parts.length === 0) add(schema, site, transport, seen, Number(expression.argumentExpression.text), wrapped, parts, context);
            else part(schema, { option: Number(expression.argumentExpression.text) });
        } else if (ts.isCallExpression(expression) && readerFactory.test(terminalName(expression.expression) ?? '')) {
            add(expression.arguments[0], site, transport, seen, member, true, parts, context);
        } else if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) {
            next(expression.expression);
        } else if (ts.isConditionalExpression(expression)) {
            next(expression.whenTrue);
            const { condition, whenFalse } = expression;
            // RPC ActionSpec discovery only enumerates read actions. Its write branch
            // cannot be the reader for a reply in that enumeration.
            if (received() === 'call to a computer' && ts.isBinaryExpression(condition)
                && condition.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
                && ts.isPropertyAccessExpression(condition.left) && condition.left.name.text === 'sideEffectClass'
                && ts.isIdentifier(condition.left.expression) && ts.isStringLiteral(condition.right) && condition.right.text === 'read'
                && ts.isPropertyAccessExpression(whenFalse) && whenFalse.name.text === 'outputSchema'
                && ts.isIdentifier(whenFalse.expression) && whenFalse.expression.text === condition.left.expression.text) return;
            next(whenFalse);
        }
    }

    for (const node of possibleReads) {
        if (ts.isCallExpression(node)) {
            const name = terminalName(node.expression) ?? '';
            if (parseMethod.test(name)) {
                const receiver = ts.isPropertyAccessExpression(node.expression) ? node.expression.expression : undefined;
                const coreParser = coreParsers.has(name) || (receiver && ts.isIdentifier(receiver) && coreParsers.has(receiver.text));
                const value = node.arguments[coreParser ? 1 : 0];
                add(coreParser ? node.arguments[0] : receiver, node, context => origin(value, undefined, context));
            } else if (name === 'parseExternalActionResponseEnvelopeV1' && bindings.has(name)) {
                record(name, node, () => origin(node.arguments[0]) ?? (
                    /\/externalActionAccountTransport\.ts$/.test(file) ? 'Action result' : undefined));
            } else if (responseFunction.test(name)) {
                for (const argument of node.arguments) add(argument, node, () => helperTransport(node));
            }
        } else if (ts.isPropertyAssignment(node) && responseProperty.test(node.name.getText(source))
            && ts.isObjectLiteralExpression(node.parent) && ts.isCallExpression(node.parent.parent)) {
            const call = node.parent.parent;
            add(node.initializer, node, () => node.name.getText(source) === 'schema' ? transportOfCall(call) : helperTransport(call));
        } else if (ts.isPropertyAccessExpression(node) && parseMethod.test(node.name.text)
            && !(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
            const call = ts.isPropertyAssignment(node.parent) ? node.parent.parent.parent : node.parent;
            if (ts.isCallExpression(call)) {
                add(node.expression, node, () => readsHttpJsonThroughCallback(call, node) ? 'http' : helperTransport(call));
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
    const protocolConsumers: [string, string][] = [];
    const registeredOutputs: Answer[] = [];
    const schemaMaps = new Map<string, string[]>();
    const rpcReadActionSchemas = new Map<string, string>();
    const homeReadPages = new Set<string>();
    for await (const [module, text] of readSources(join(root, 'packages/protocol/src'))) {
        if (/\/(?:todos\/taskResourceClientV1|providers\/executeProviderActionV1|actions\/executor\/machine\/managed)\.ts$/.test(module)) {
            protocolConsumers.push([module, text]);
        }
        if (!text.includes('export const') || !/Schema|answerReader|storedReadSchema/.test(text)) continue;
        const source = parseFile(module, text);
        const file = relative(root, module);
        if (file.startsWith('packages/protocol/src/actions/specs/')) walk(source, node => {
            if (!ts.isObjectLiteralExpression(node)) return;
            const properties = new Map(node.properties.flatMap(property => ts.isPropertyAssignment(property)
                && ts.isIdentifier(property.name) ? [[property.name.text, property.initializer] as const] : []));
            const id = properties.get('id');
            const sideEffect = properties.get('sideEffectClass');
            const output = properties.get('outputSchema');
            const bindings = properties.get('bindings');
            const path = properties.get('path');
            if (id && ts.isStringLiteral(id) && sideEffect && ts.isStringLiteral(sideEffect) && sideEffect.text === 'read'
                && output && ts.isIdentifier(output) && /PageV\d+Schema$/.test(output.text)
                && path && ts.isStringLiteral(path) && ts.isCallExpression(node.parent)
                && terminalName(node.parent.expression) === 'homeDomainActionRow') {
                homeReadPages.add(id.text);
            }

            if (!id || !ts.isStringLiteral(id) || !sideEffect || !ts.isStringLiteral(sideEffect) || sideEffect.text !== 'read'
                || !output || !ts.isIdentifier(output) || !bindings || !ts.isObjectLiteralExpression(bindings)) return;
            if (bindings.properties.some(property => ts.isPropertyAssignment(property)
                && ts.isIdentifier(property.name) && property.name.text === 'rpcMethod')) {
                rpcReadActionSchemas.set(id.text, output.text);
            }
        });
        // These registries are selected by a transport reply's action id. Read
        // their declarations so new entries are picked up by the same reader.
        if (file === 'packages/protocol/src/providers/providerActionsV1.ts') {
            for (const statement of source.statements) {
                if (!ts.isVariableStatement(statement)) continue;
                for (const { name, initializer } of statement.declarationList.declarations) {
                    if (!ts.isIdentifier(name) || name.text !== 'PROVIDER_ACTION_OUTPUT_SCHEMAS_V1' || !initializer) continue;
                    const value = unwrap(initializer);
                    if (!ts.isObjectLiteralExpression(value)) continue;
                    schemaMaps.set(`${module}\0${name.text}`, value.properties.flatMap(property =>
                        ts.isPropertyAssignment(property) && ts.isIdentifier(property.initializer) ? [property.initializer.text] : []));
                }
            }
        }
        // A registry can compose named reply contracts in an anonymous union.
        // The individual definitions cannot test how these contracts compose.
        if (text.includes('_ACTION_OUTPUT_SCHEMAS')) walk(source, node => {
            if (!ts.isVariableDeclaration(node) || !node.initializer || !ts.isIdentifier(node.name)
                || !/_ACTION_OUTPUT_SCHEMAS(?:_V\d+)?$/.test(node.name.text)) return;
            let value = unwrap(node.initializer);
            if (ts.isCallExpression(value) && terminalName(value.expression) === 'lazyDefinition') {
                const factory = value.arguments[0];
                if (!factory || !ts.isArrowFunction(factory) || ts.isBlock(factory.body)) return;
                value = unwrap(factory.body);
            }
            if (ts.isCallExpression(value) && value.expression.getText(source) === 'Object.freeze' && value.arguments[0]) {
                value = unwrap(value.arguments[0]);
            }
            if (!ts.isObjectLiteralExpression(value)) return;
            for (const property of value.properties) {
                if (!ts.isPropertyAssignment(property) || !ts.isStringLiteral(property.name)) continue;
                const initializer = unwrap(property.initializer);
                const schema = ts.isCallExpression(initializer) && terminalName(initializer.expression) === 'createAnswerReadSchema'
                    && initializer.arguments[0] ? unwrap(initializer.arguments[0]) : initializer;
                if (!ts.isCallExpression(schema) || !/^(?:union|discriminatedUnion)$/.test(terminalName(schema.expression) ?? '')) continue;
                const members = schema.arguments[terminalName(schema.expression) === 'union' ? 0 : 1];
                if (!members || !ts.isArrayLiteralExpression(members) || !members.elements.every(ts.isIdentifier)) continue;
                const id = property.name.text;
                const line = source.getLineAndCharacterOfPosition(schema.getStart(source)).line + 1;
                registeredOutputs.push({ module, name: `${id}.outputSchema`,
                    actionOutput: { specs: node.name.text, id, map: true },
                    uses: [{ wrapped: false, transport: 'Action result', file: `${file}:${line}` }] });
            }
        });
        if (file === 'packages/protocol/src/actions/specs/session/control.ts') {
            walk(source, node => {
                if (!ts.isObjectLiteralExpression(node)) return;
                const properties = new Map(node.properties.flatMap(property =>
                    ts.isPropertyAssignment(property) ? [[property.name.getText(source), property.initializer] as const] : []));
                const id = properties.get('id');
                const output = properties.get('outputSchema');
                const bindings = properties.get('bindings');
                if (!id || !ts.isStringLiteral(id) || !output || !bindings || !ts.isObjectLiteralExpression(bindings)) return;
                if (!bindings.properties.some(item => ts.isPropertyAssignment(item) && item.name.getText(source) === 'rpcMethod'
                    && ts.isStringLiteral(item.initializer) && item.initializer.text === 'abort')) return;
                const line = source.getLineAndCharacterOfPosition(output.getStart(source)).line + 1;
                registeredOutputs.push({ module, name: `${id.text}.outputSchema`,
                    actionOutput: { specs: 'SESSION_LIFETIME_CONTROL_ACTION_SPECS', id: id.text },
                    uses: [{ wrapped: false, transport: 'Action result', file: `${file}:${line}` }] });
            });
        }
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
        const localReaders = new Map<string, string>();
        for (const statement of source.statements) {
            if (!ts.isVariableStatement(statement) || statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
            for (const { name, initializer } of statement.declarationList.declarations) {
                if (!ts.isIdentifier(name) || !initializer || !ts.isCallExpression(initializer)
                    || !ts.isIdentifier(initializer.expression) || factories.get(initializer.expression.text) !== 'answerReader') continue;
                const schema = initializer.arguments[0];
                if (schema && ts.isIdentifier(schema)) localReaders.set(name.text, schema.text);
            }
        }
        for (const statement of source.statements) {
            if (ts.isFunctionDeclaration(statement) && statement.name?.text === 'parseExternalActionResponseEnvelopeV1' && statement.body) {
                walk(statement.body, node => {
                    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)
                        || !parseMethod.test(node.expression.name.text) || !ts.isIdentifier(node.expression.expression)) return;
                    const schema = node.expression.expression.text;
                    if (schemaName.test(schema)) readers.push({ module, name: statement.name!.text, schema });
                });
            }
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
                if (ts.isObjectLiteralExpression(expression)) {
                    const schemas = new Set<string>();
                    for (const method of expression.properties) {
                        if (!ts.isMethodDeclaration(method) || !parseMethod.test(method.name.getText(source)) || !method.body) continue;
                        walk(method.body, node => {
                            if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)
                                || !parseMethod.test(node.expression.name.text) || !ts.isIdentifier(node.expression.expression)) return;
                            const receiver = node.expression.expression.text;
                            const schema = localReaders.get(receiver) ?? (schemaName.test(receiver) ? receiver : undefined);
                            if (schema) schemas.add(schema);
                        });
                    }
                    if (schemas.size === 1) {
                        readers.push({ module, name: name.text, schema: [...schemas][0] });
                        continue;
                    }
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
    function collect(file: string, text: string): void {
        const source = parseFile(file, text);
        for (const [key, incoming] of sourceUses(root, file, source, definitions, schemaMaps, rpcReadActionSchemas, homeReadPages)) {
            const existing = uses.get(key) ?? [];
            for (const use of incoming) if (!existing.some(prior => prior.file === use.file && prior.reader?.name === use.reader?.name
                && prior.wrapped === use.wrapped && prior.member === use.member
                && JSON.stringify(prior.parts) === JSON.stringify(use.parts))) existing.push(use);
            uses.set(key, existing);
        }
    }
    for (const [file, text] of protocolConsumers) collect(file, text);
    for (const directory of consumerRoots) {
        for await (const [file, text] of readSources(join(root, directory))) {
            if (!text.includes('@happier-dev/protocol') || !/\b(?:safeParse|parse|safeParseAsync|parseAsync|schema|responseSchema|outputSchema|resultSchema|ackSchema|(?:parse|read)\w*Response\w*)\b/.test(text)) continue;
            let referencesSchema = false;
            for (const [name] of text.matchAll(/\b\w+(?:Schema|Reader|Answer)(?:V\d+)?\b/g)) {
                if (definitions.has(name)) {
                    referencesSchema = true;
                    break;
                }
            }
            if (!referencesSchema && !text.includes('getActionSpec')) continue;
            collect(file, text);
        }
    }
    for (const [key, definition] of definitionUses) {
        const existing = uses.get(key) ?? [];
        // A real reader exercises a mixed answer, while a fully exact definition
        // also needs its strict path checked when its callers use a separate reader.
        if (definition.wrapped ? existing.length === 0
            : !existing.some(use => !use.reader && !use.wrapped && use.member === undefined && !use.parts?.length)) {
            uses.set(key, [...existing, definition]);
        }
    }
    return [...uses].sort(([left], [right]) => left.localeCompare(right)).map(([key, uses]) => {
        const [module, name] = key.split('\0');
        return { name, module, uses };
    }).concat(registeredOutputs);
}
