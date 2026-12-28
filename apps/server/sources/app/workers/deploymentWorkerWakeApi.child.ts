import { once } from 'node:events';
import { registerHooks } from 'node:module';

// Redis reports zero subscribers during the refusal. The API still runs its real
// after-commit publisher, and sends the observed transport call to the parent.
registerHooks({
    resolve(specifier, context, nextResolve) {
        if (specifier !== 'ioredis') return nextResolve(specifier, context);
        return {
            shortCircuit: true,
            url: 'data:text/javascript,' + encodeURIComponent(`
                import { EventEmitter } from 'node:events';
                export class Redis extends EventEmitter {
                    status = 'ready';
                    async publish(channel) {
                        process.send({ publishedChannel: channel });
                        return 0;
                    }
                }
                export default Redis;
            `),
        };
    },
});

// The parent test sends the fixture's single IPC request.
const [request] = await once(process, 'message') as [{ url: string; bearer: string; payload: Record<string, unknown> }];
const { initDbSqlite, shutdownDbClient } = await import('@/storage/db');
const { initEncrypt } = await import('@/modules/encrypt');
const { auth } = await import('@/app/auth/auth');
const { createAuthenticatedTestApp } = await import('@/app/api/testkit/sqliteFastify');
const { registerDeploymentRoutes } = await import('@/app/api/routes/deployments/deploymentRoutes');

await initDbSqlite();
const app = createAuthenticatedTestApp({ authentication: 'real' });
try {
    await auth.init();
    await initEncrypt();
    registerDeploymentRoutes(app);
    const response = await app.inject({
        method: 'POST',
        url: request.url,
        headers: { authorization: `Bearer ${request.bearer}` },
        payload: request.payload,
    });
    process.send?.({ statusCode: response.statusCode, body: response.body });
} finally {
    await app.close();
    await shutdownDbClient();
    process.disconnect?.();
}
