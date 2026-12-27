import { z } from "zod/mini";

export const NOT_FOUND_HTTP_BODY = { error: "not_found" } as const;
export const NotFoundSchema = z.object({ error: z.literal(NOT_FOUND_HTTP_BODY.error) });

