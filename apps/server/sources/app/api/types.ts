import { FastifyBaseLogger, FastifyInstance } from "fastify";
import { ZodTypeProvider } from "fastify-type-provider-zod";
import type { SignIn } from "@/app/auth/signIn/signIn";
import { IncomingMessage, Server, ServerResponse } from "http";

export type Fastify = FastifyInstance<
    Server<typeof IncomingMessage, typeof ServerResponse>,
    IncomingMessage,
    ServerResponse<IncomingMessage>,
    FastifyBaseLogger,
    ZodTypeProvider
>;

declare module 'fastify' {
    interface FastifyRequest {
        userId: string;
        /** Set by `authenticate` together with `userId`. */
        signIn: SignIn;
        startTime?: number;
    }
    interface FastifyInstance {
        authenticate: any;
    }
}
