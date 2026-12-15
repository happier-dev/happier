const realFetch = globalThis.fetch;
const fixtureOrigin = process.env.HAPPIER_TEST_POLAR_FIXTURE_ORIGIN;

// Replace only the external Polar HTTP transport in each API process.
globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== 'sandbox-api.polar.sh') return realFetch(input, init);
    if (!fixtureOrigin) throw new Error('Missing local Polar test transport');
    return realFetch(new URL(url.pathname + url.search, fixtureOrigin), init);
};
