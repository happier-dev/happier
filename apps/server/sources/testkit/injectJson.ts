import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from "fastify";

/** Exercise a real JSON request even when the fixture passes deliberately invalid input. */
export function injectJson(
    app: Pick<FastifyInstance, "inject">,
    { payload, ...options }: Omit<InjectOptions, "payload"> & { payload?: unknown },
): Promise<LightMyRequestResponse> {
    if (payload === undefined) return app.inject(options);
    return app.inject({
        ...options,
        headers: { "content-type": "application/json", ...options.headers },
        payload: JSON.stringify(payload),
    });
}
