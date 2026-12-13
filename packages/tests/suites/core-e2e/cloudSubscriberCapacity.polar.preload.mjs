const realFetch = globalThis.fetch;

// Replace only the external Polar HTTP transport in each API process.
globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== 'sandbox-api.polar.sh') return realFetch(input, init);

    const method = init?.method ?? 'GET';
    if (method === 'GET' && url.pathname === '/v1/subscriptions/') {
        return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
    }
    if (method === 'POST' && url.pathname === '/v1/customer-sessions/') {
        return Response.json({ customer_portal_url: 'https://billing.example.test/portal' });
    }
    return Response.json({ error: 'unexpected_provider_request' }, { status: 501 });
};
