import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const missing = Symbol('fixture is not a literal');

/** Read values from the schema's neighboring test without executing its test code. */
async function readFixtures(module: string): Promise<unknown[]> {
    const path = module.replace(/\.tsx?$/, '.test.ts');
    const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return '';
    });
    if (!text) return [];
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const values: unknown[] = [];
    const constants = new Map<string, ts.Expression>();
    function literal(node: ts.Expression, seen = new Set<ts.Node>()): unknown {
        if (seen.has(node)) return missing;
        const next = new Set([...seen, node]);
        if (ts.isStringLiteralLike(node)) return node.text;
        if (ts.isNumericLiteral(node)) return Number(node.text);
        if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
        if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
        if (node.kind === ts.SyntaxKind.NullKeyword) return null;
        if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
            return literal(node.expression, next);
        }
        if (ts.isIdentifier(node)) {
            const initializer = constants.get(node.text);
            return initializer ? literal(initializer, next) : missing;
        }
        if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
            const object = literal(node.expression, next);
            const key = ts.isPropertyAccessExpression(node) ? node.name.text : literal(node.argumentExpression, next);
            return object && typeof object === 'object' && (typeof key === 'number' || typeof key === 'string')
                && Object.hasOwn(object, key) ? (object as Record<PropertyKey, unknown>)[key] : missing;
        }
        if (ts.isTemplateExpression(node)) {
            let text = node.head.text;
            for (const span of node.templateSpans) {
                const value = literal(span.expression, next);
                if (typeof value !== 'string' && typeof value !== 'number') return missing;
                text += String(value) + span.literal.text;
            }
            return text;
        }
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
            && node.expression.name.text === 'repeat' && node.arguments.length === 1) {
            const text = literal(node.expression.expression, next);
            const count = literal(node.arguments[0], next);
            if (typeof text === 'string' && typeof count === 'number' && Number.isInteger(count)
                && count >= 0 && text.length * count <= 8192) return text.repeat(count);
        }
        if (ts.isArrayLiteralExpression(node)) {
            const items = node.elements.map(item => literal(item, next));
            return items.includes(missing) ? missing : items;
        }
        if (ts.isObjectLiteralExpression(node)) {
            const entries: [string, unknown][] = [];
            for (const property of node.properties) {
                if (ts.isSpreadAssignment(property)) {
                    const value = literal(property.expression, next);
                    if (!value || typeof value !== 'object' || Array.isArray(value)) return missing;
                    entries.push(...Object.entries(value));
                } else if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) {
                    const value = literal(property.initializer, next);
                    if (value === missing) return missing;
                    entries.push([property.name.text, value]);
                } else if (ts.isShorthandPropertyAssignment(property)) {
                    const value = literal(property.name, next);
                    if (value === missing) return missing;
                    entries.push([property.name.text, value]);
                } else {
                    return missing;
                }
            }
            return Object.fromEntries(entries);
        }
        return missing;
    }
    function collect(node: ts.Node) {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
            constants.set(node.name.text, node.initializer);
        }
        ts.forEachChild(node, collect);
    }
    function collectValues(node: ts.Node) {
        if (ts.isObjectLiteralExpression(node)) {
            const value = literal(node);
            if (value !== missing) values.push(value);
        }
        ts.forEachChild(node, collectValues);
    }
    collect(source);
    collectValues(source);
    return values;
}

export function sourceFixtureReader() {
    const fixtures = new Map<string, Promise<unknown[]>>();
    return (module: string): Promise<unknown[]> => {
        const existing = fixtures.get(module);
        if (existing) return existing;
        const loaded = readFixtures(module);
        fixtures.set(module, loaded);
        return loaded;
    };
}
