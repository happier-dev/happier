import assert from 'node:assert/strict';
import { appendFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Signed CLI controls inherit the same fixture environment. Only the daemon owns the fault.
if (process.argv[2] === 'daemon' && process.argv[3] === 'start-sync') {
    const directory = process.env.HAPPIER_DBW_CAPTURE_FAULT_DIR;
    assert(directory && isAbsolute(directory) && existsSync(join(directory, 'owned')));
    const home = new URL(process.env.HAPPIER_SERVER_URL);
    const receipt = join(directory, 'receipt');
    const unavailable = join(directory, 'unavailable');
    const record = value => appendFileSync(receipt, value + '\n', { mode: 0o600 });
    const requireFromDaemon = createRequire(process.argv[1]);
    const axiosDir = dirname(requireFromDaemon.resolve('axios/package.json'));
    const { default: axios } = await import(pathToFileURL(join(axiosDir, 'index.js')).href);

    // The daemon's credentialed client delegates to this Axios instance. Observe the logical request
    // before transforms, then replace only that request's HTTP adapter while the fixture is armed.
    axios.interceptors.request.use(config => {
        const target = new URL(config.url, config.baseURL ?? home);
        if (target.origin !== home.origin || target.pathname !== '/v1/account/plugin-storage/happier.telemetry'
            || config.method?.toLowerCase() !== 'get') return config;
        if (!existsSync(unavailable)) {
            record('forwarded');
            return config;
        }
        config.adapter = async outgoing => {
            record('503');
            return { data: {}, status: 503, statusText: 'Service Unavailable', headers: {}, config: outgoing };
        };
        return config;
    });
    record('installed');
}
