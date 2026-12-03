import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { promisify } from 'node:util';

const execute = promisify(execFile);

test('the public database entry admits Telemetry pages without loading the complete Protocol', async () => {
    const { stdout } = await execute(process.execPath, [
        '--conditions=happier-source',
        '--import', '../cli-common/registerSourceRuntime.mjs',
        '--input-type=module', '--eval', `
        import { registerHooks } from 'node:module';
        let protocolRootLoads = 0;
        registerHooks({
            load(url, context, next) {
                if (/\\/protocol\\/src\\/index\\.ts$/u.test(url)) protocolRootLoads++;
                return next(url, context);
            },
        });
        const { TELEMETRY_ANALYTICS_SCHEMAS_V1 } = await import('@happier-dev/plugin-sdk/database');
        const { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } = await import('@happier-dev/protocol/plugins/data/daemonDatabaseLimitsV1');
        const ceiling = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows;
        const scope = { serverId: 'home', environmentId: 'environment', since: 0, until: 1 };
        const input = TELEMETRY_ANALYTICS_SCHEMAS_V1.names.input;
        console.log(JSON.stringify({ protocolRootLoads,
            acceptsLastPageSize: input.safeParse({ ...scope, limit: ceiling - 1 }).success,
            rejectsMissingLookahead: !input.safeParse({ ...scope, limit: ceiling }).success,
        }));
        `,
    ]);
    const result = JSON.parse(stdout);
    assert.equal(result.acceptsLastPageSize, true);
    assert.equal(result.rejectsMissingLookahead, true);
    assert.equal(result.protocolRootLoads, 0, 'database-only callers must not load the complete Protocol');
});
