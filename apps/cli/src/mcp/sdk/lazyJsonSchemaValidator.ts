import type { McpServerOptions } from '@modelcontextprotocol/sdk/server/mcp.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';

export type SdkJsonSchemaValidator = NonNullable<McpServerOptions['jsonSchemaValidator']>;

/**
 * Per-instance lazy JSON Schema validator for MCP SDK `McpServer`/`Client` instances.
 * Defers `new AjvJsonSchemaValidator()` (`new Ajv()` + `addFormats(ajv)`) until
 * `getValidator` is actually invoked, with zero cross-instance or cross-request cache.
 */
export function createLazyMcpJsonSchemaValidator(): SdkJsonSchemaValidator {
    let instanceValidator: SdkJsonSchemaValidator | undefined;
    return {
        getValidator<T>(schema: Parameters<SdkJsonSchemaValidator['getValidator']>[0]) {
            instanceValidator ??= new AjvJsonSchemaValidator();
            return instanceValidator.getValidator<T>(schema);
        },
    };
}
