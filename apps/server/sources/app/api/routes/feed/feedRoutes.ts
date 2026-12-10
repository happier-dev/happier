import { createHash } from "node:crypto";
import { z } from "zod/mini";
import { Fastify } from "../../types";
import { FeedBodySchema } from "@/app/feed/types";
import { feedGet } from "@/app/feed/feedGet";
import { Context } from "@/context";
import { db } from "@/storage/db";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { matchesHttpIfNoneMatch } from "@/app/api/utils/httpEntityTag";

function buildFeedPageEtag(params: Readonly<{
    before?: string;
    after?: string;
    limit?: number;
    hasMore: boolean;
    items: ReadonlyArray<Readonly<{ id: string; cursor: string; createdAt: number }>>;
}>): string {
    const hash = createHash("sha256");
    hash.update(JSON.stringify([params.before ?? "", params.after ?? "", params.limit ?? 50, params.hasMore]));
    for (const item of params.items) {
        hash.update("|");
        hash.update(item.id);
        hash.update(":");
        hash.update(item.cursor);
        hash.update(":");
        hash.update(String(item.createdAt));
    }
    return `W/"feed:${hash.digest("base64url").slice(0, 24)}"`;
}

export function feedRoutes(app: Fastify) {
    app.get('/v1/feed', {
        preHandler: app.authenticate,
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, "feed"),
        },
        schema: {
            querystring: z.optional(z.object({
                before: z.optional(z.string()),
                after: z.optional(z.string()),
                limit: z._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(200)), 50)
            })),
            response: {
                200: z.object({
                    items: z.array(z.object({
                        id: z.string(),
                        body: FeedBodySchema,
                        repeatKey: z.nullable(z.string()),
                        cursor: z.string(),
                        createdAt: z.number()
                    })),
                    hasMore: z.boolean()
                }),
                304: z.undefined()
            }
        }
    }, async (request, reply) => {
        const items = await feedGet(db, Context.create(request.userId), {
            cursor: {
                before: request.query?.before,
                after: request.query?.after
            },
            limit: request.query?.limit
        });
        const etag = buildFeedPageEtag({
            before: request.query?.before,
            after: request.query?.after,
            limit: request.query?.limit,
            hasMore: items.hasMore,
            items: items.items,
        });
        reply.header("ETag", etag);
        reply.header("Cache-Control", "private, no-cache");
        if (matchesHttpIfNoneMatch(request.headers["if-none-match"], etag)) {
            return reply.code(304).send(undefined);
        }
        return reply.send({ items: items.items, hasMore: items.hasMore });
    });
}
