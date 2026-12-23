import { createServer } from "node:http";
import { expect, it } from "vitest";

import { createPolarClient } from "./polarClient";

it("creates a Polar refund without following the provider's bare-path redirect", async () => {
    const refund = {
        id: "refund-1", order_id: "order-1", status: "pending", amount: 900, currency: "usd",
        created_at: "2026-12-22T00:00:00Z",
    };
    const posted: string[] = [];
    let redirected = false;
    const server = createServer((request, response) => {
        const path = request.url?.split("?")[0];
        if (request.method === "POST" && path === "/v1/refunds") {
            redirected = true;
            response.writeHead(307, { location: "/v1/refunds/" }).end();
            return;
        }
        if (request.method === "GET" && path === "/v1/refunds/") {
            response.writeHead(200, { "content-type": "application/json" })
                .end(JSON.stringify({ items: [], pagination: { max_page: 1, total_count: 0 } }));
            return;
        }
        if (request.method === "POST" && path === "/v1/refunds/") {
            let body = "";
            request.setEncoding("utf8").on("data", chunk => { body += chunk; });
            request.on("end", () => {
                posted.push(body);
                response.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify(refund));
            });
            return;
        }
        response.writeHead(404).end();
    });
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    try {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Expected a loopback TCP address");
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: `http://127.0.0.1:${address.port}` });

        await expect(polar.listRefundsForOrder("order-1")).resolves.toEqual([]);
        await expect(polar.createRefund({ orderId: "order-1", amountCents: 900 })).resolves.toEqual(refund);
        expect(redirected).toBe(false);
        expect(posted.map(body => JSON.parse(body))).toEqual([{ order_id: "order-1", reason: "customer_request", amount: 900 }]);
    } finally {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
});
