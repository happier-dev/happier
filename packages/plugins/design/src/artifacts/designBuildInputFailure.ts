import { z } from 'zod';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';

export const DESIGN_BUILD_SAVE_REQUIRES_PERSON = 'artifact_design_build_save_requires_person';

export function invalidDesignBuildInput(path: string, reason: string): never {
    throw new PluginError({
        code: 'artifact_design_build_input_invalid', message: `${path}: ${reason}`, effectAttempted: false,
    });
}

const { localeError } = z.locales.en();

function fieldsAt(schema: PluginJsonSchema, part: PropertyKey): PluginJsonSchema[] {
    const field = typeof part === 'string' && schema.properties && Object.hasOwn(schema.properties, part)
        ? schema.properties[part]
        : typeof part === 'number' && schema.items && !Array.isArray(schema.items) ? schema.items : undefined;
    const variants = [...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])];
    return [...(typeof field === 'object' && field !== null ? [field] : []),
        ...variants.flatMap(variant => fieldsAt(variant, part))];
}

function knownFieldPath(schema: PluginJsonSchema, path: readonly PropertyKey[]): string {
    let nodes = [schema];
    let field = '';
    for (const part of path) {
        nodes = nodes.flatMap(node => fieldsAt(node, part));
        // Record keys and unrecognized fields can contain submitted content.
        if (!nodes.length) break;
        field += typeof part === 'number' ? `[${part}]` : field ? `.${String(part)}` : String(part);
    }
    return field || 'input';
}

export function invalidDesignBuildSchema(error: z.core.$ZodError, schema: PluginJsonSchema): never {
    const issue = error.issues[0];
    if (!issue) return invalidDesignBuildInput('input', 'Invalid input');
    const invalidBranch = issue.code === 'invalid_union' ? issue.errors.find(branch =>
        branch.every(child => child.code !== 'unrecognized_keys' && child.code !== 'invalid_value'))?.[0] : undefined;
    const failure = invalidBranch ?? issue;
    const path = invalidBranch ? [...issue.path, ...invalidBranch.path] : issue.path;
    const reason = (() => {
        switch (failure.code) {
            case 'invalid_type': return `Expected ${failure.expected}`;
            case 'unrecognized_keys': return 'Unrecognized input fields';
            // Custom Build rules use schema-authored messages. Keep the known
            // field path, never a record key or the input from an issue.
            case 'invalid_key': {
                const child = failure.issues[0];
                return child?.code === 'custom' ? child.message : 'Invalid record key';
            }
            case 'invalid_element': return 'Invalid element';
            case 'custom': return failure.message;
            default: {
                const formatted = localeError({ ...failure, input: undefined });
                return typeof formatted === 'string' ? formatted : formatted?.message ?? 'Invalid input';
            }
        }
    })();
    return invalidDesignBuildInput(knownFieldPath(schema, path), reason);
}
