import { z } from "zod/mini";

type ServerProtocolSchema<TValue> = Readonly<{
    safeParse(value: unknown):
        | Readonly<{ success: true; data: TValue }>
        | Readonly<{ success: false }>;
}>;

/**
 * Server-private bridge for Fastify grammars that still compose with Zod.
 * Parsing and normalization remain owned by the validator-neutral Protocol
 * value. HTTP request and response values both use its wire shape, so even
 * when Fastify encodes a response, the Protocol parser runs forward.
 */
export function asServerProtocolZod<TValue>(schema: ServerProtocolSchema<TValue>): z.ZodMiniType<TValue> {
    function parse(value: unknown, context: z.core.ParsePayload): TValue {
        const parsed = schema.safeParse(value);
        if (parsed.success) return parsed.data;
        context.issues.push({
            code: "custom",
            message: "Value does not match the canonical Protocol schema.",
            input: value,
        });
        return z.NEVER;
    }

    return z.codec(z.unknown(), z.custom<TValue, unknown>(), { decode: parse, encode: parse });
}
