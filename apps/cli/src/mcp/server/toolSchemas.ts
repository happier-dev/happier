import { z } from 'zod';
import { createPluginJsonSchemaZodObjectAdapter } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { zodSchemaToJsonSchemaObject, type JsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { projectActionOutputJsonSchema } from '@happier-dev/protocol/actions/actionCatalog';
import { projectActionSchemaForToolAdvertisement } from '@happier-dev/protocol/actions/actionSpecSections';
import { ActionApprovalRequestCreatedResultSchema, ActionOperationAcceptedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { HappierBuiltInToolDefinition } from '@/agent/tools/happierTools/types';
import { bindContextualActionToolInput, projectSessionBoundActionToolInputSchema } from '@/agent/tools/happierTools/actionToolContext';
import { projectMcpToolInputJsonSchema, rewriteMcpJsonSchemaReferences } from './projectMcpToolInputJsonSchema';
import { compactToolJsonSchema } from './compactToolJsonSchema';

// The SDK boundary preserves object-shaped structured results.
export const HappierMcpStructuredContentSchema = z.record(z.string(), z.unknown());

let cachedApprovalRequestCreatedResultJsonSchema: JsonSchemaObject | undefined;
function getApprovalRequestCreatedResultJsonSchema(): JsonSchemaObject {
    return cachedApprovalRequestCreatedResultJsonSchema ??= zodSchemaToJsonSchemaObject(
        ActionApprovalRequestCreatedResultSchema,
        { target: 'draft-7' },
    );
}

let cachedOperationAcceptedResultJsonSchema: JsonSchemaObject | undefined;
function getOperationAcceptedResultJsonSchema(): JsonSchemaObject {
    return cachedOperationAcceptedResultJsonSchema ??= zodSchemaToJsonSchemaObject(
        ActionOperationAcceptedResultSchema,
        { target: 'draft-7' },
    );
}

// Input presentation depends on the schema and supplied field names, never
// Session values. Keep static schema conversion out of subsequent Session starts.
const inputSchemas = new WeakMap<object, Map<string, z.ZodType>>();
const outputSchemas = new WeakMap<object, z.ZodType | null>();

export function toMcpToolInputSchema(params: Readonly<{
    actionId: string | null | undefined;
    inputSchema: unknown;
    sessionId?: string;
    sessionServerId?: string | null;
    sessionMachineId?: string | null;
    sessionRootPath?: string | null;
    sessionWorkspace?: WorkspaceAddressV1 | null;
    contextualDefaults: HappierBuiltInToolDefinition['contextualDefaults'];
}>): z.ZodType {
    const context = {
        defaultSessionId: params.sessionId,
        defaultSessionServerId: params.sessionServerId,
        defaultSessionMachineId: params.sessionMachineId,
        defaultSessionRootPath: params.sessionRootPath,
        defaultSessionWorkspace: params.sessionWorkspace,
    };
    const fields = params.actionId ? Object.keys(bindContextualActionToolInput({
        actionId: params.actionId, input: {}, context, contextualDefaults: params.contextualDefaults,
    }) as Record<string, unknown>) : [];
    const key = fields.length === 0 ? '' : fields.length === 1 ? fields[0]! : fields.sort().join('\0');
    const cache = params.inputSchema && typeof params.inputSchema === 'object'
        ? inputSchemas.get(params.inputSchema) : undefined;
    const cached = cache?.get(key);
    if (cached) return cached;
    const contextualInputSchema = params.actionId
        ? projectSessionBoundActionToolInputSchema({
            actionId: params.actionId,
            inputSchema: params.inputSchema,
            context,
            // Plugin defaults travel with the admitted tool; first-party
            // defaults still resolve through the canonical Action owner.
            contextualDefaults: params.contextualDefaults,
        })
        : params.inputSchema;
    const result = toMcpToolObjectSchema(contextualInputSchema, 'inputSchema');
    if (params.inputSchema && typeof params.inputSchema === 'object') {
        const entries = cache ?? new Map<string, z.ZodType>();
        entries.set(key, result);
        inputSchemas.set(params.inputSchema, entries);
    }
    return result;
}

export function toMcpToolObjectSchema(schema: unknown, field: 'inputSchema'): z.ZodType;
export function toMcpToolObjectSchema(schema: unknown, field: 'outputSchema'): z.ZodType | undefined;
export function toMcpToolObjectSchema(schema: unknown, field: 'inputSchema' | 'outputSchema'): z.ZodType | undefined {
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
        throw new Error(`Plugin tool ${field} must be a JSON Schema object`);
    }
    if (field === 'outputSchema') {
        const cached = outputSchemas.get(schema);
        if (cached !== undefined) return cached ?? undefined;
        const completed = schema instanceof z.core.$ZodType
            ? schema
            : createPluginJsonSchemaZodObjectAdapter(schema);
        const completedJsonSchema = projectActionOutputJsonSchema(completed, { target: 'draft-7', reused: 'ref' });
        if (completedJsonSchema === undefined) {
            outputSchemas.set(schema, null);
            return undefined;
        }
        const completedMcpJsonSchema = nestMcpOutputJsonSchema(projectActionSchemaForToolAdvertisement(completedJsonSchema));
        // Admission and approval creation are execution outcomes, separate from
        // completed output. Canonical dispatch decides which receipt is valid.
        const output = z.union([completed, ActionApprovalRequestCreatedResultSchema, ActionOperationAcceptedResultSchema]);
        const adapter = z.looseObject({}).check(z.superRefine((value, ctx) => {
            if (!output.safeParse(value).success) {
                ctx.addIssue({ code: 'custom', message: 'Value does not match the Action outputSchema' });
            }
        }));
        let compactedJsonSchema: JsonSchemaObject | undefined;
        adapter._zod.processJSONSchema = (_ctx, json) => {
            compactedJsonSchema ??= compactToolJsonSchema({
                type: 'object',
                anyOf: [
                    completedMcpJsonSchema,
                    getApprovalRequestCreatedResultJsonSchema(),
                    getOperationAcceptedResultJsonSchema(),
                ],
            });
            Object.assign(json, compactedJsonSchema);
        };
        outputSchemas.set(schema, adapter);
        return adapter;
    }
    const declaredZodSchema = schema instanceof z.core.$ZodType;
    const parser = declaredZodSchema ? schema : createPluginJsonSchemaZodObjectAdapter(schema);
    const projectInput = () => projectMcpToolInputJsonSchema(zodSchemaToJsonSchemaObject(parser, { target: 'draft-7', reused: 'ref' }));
    // Validate externally declared plugin schemas at admission. For host-owned
    // parsers, names and direct calls do not consume the discovery document.
    let jsonSchema = declaredZodSchema ? undefined : projectInput();
    // The SDK projects the same object-shaped discovery schema through Standard Schema.
    // Parsing remains pass-through, including omitted/non-object arguments:
    // canonical Action dispatch owns validation and typed field repair.
    const adapter: z.ZodType = z.looseObject({});
    adapter._zod.run = z.unknown()._zod.run;
    adapter._zod.processJSONSchema = (_ctx, json) => {
        jsonSchema ??= projectInput();
        Object.assign(json, jsonSchema);
        json.type = 'object';
    };
    return adapter;
}

/** Document-local references still belong to the completed output after nesting it in anyOf. */
function nestMcpOutputJsonSchema(schema: JsonSchemaObject): JsonSchemaObject {
    return rewriteMcpJsonSchemaReferences(schema, ref => ref.startsWith('#') ? `#/anyOf/0${ref.slice(1)}` : ref);
}
