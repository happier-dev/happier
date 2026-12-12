import { describe, it, expect } from 'vitest';
import Fastify from 'fastify';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applyEnvValues, restoreEnv, snapshotEnv } from "../testkit/env";
import { enableServeUi } from './enableServeUi';

async function withTempDir(prefix: string, run: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function withApp(run: (app: ReturnType<typeof Fastify>) => Promise<void>) {
  const app = Fastify();
  try {
    await run(app);
  } finally {
    await app.close().catch(() => {});
  }
}

describe('enableServeUi (mountRoot)', () => {
  it('preserves escaped path characters when redirecting legacy UI links', async () => {
    await withTempDir('happier-ui-redirect-', async (dir) => {
      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });

        const response = await app.inject('/ui/docs/100%25%20complete');

        expect(response.statusCode).toBe(302);
        expect(response.headers.location).toBe('/docs/100%25%20complete');
      });
    });
  });

  it('serves an opaque no-store deployment identity and stays silent when it is absent', async () => {
    await withTempDir('happier-ui-deployment-', async (dir) => {
      await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf-8');
      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false, deploymentId: 'j6mhK5tE-2mV_8YwQ9fZaA' });
        await app.ready();
        const res = await app.inject({ method: 'GET', url: '/.well-known/happier-ui-deployment' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.json()).toEqual({ deploymentId: 'j6mhK5tE-2mV_8YwQ9fZaA' });
      });
      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();
        const res = await app.inject({ method: 'GET', url: '/.well-known/happier-ui-deployment' });
        expect(res.statusCode).toBe(204);
      });
    });
  });

  it('serves index.html for SPA routes when mounted at root', async () => {
    await withTempDir('happier-ui-root-', async (dir) => {
      await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf-8');

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        const res = await app.inject({ method: 'GET', url: '/terminal/connect' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toMatch(/text\/html/i);
        expect(res.body).toContain('ok');
        expect(res.body).toContain('Welcome to Happier Server!');
      });
    });
  });

  it('serves index.html for SPA routes that contain dots in the path', async () => {
    await withTempDir('happier-ui-root-dots-', async (dir) => {
      await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf-8');

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        const res = await app.inject({ method: 'GET', url: '/user.profile' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toMatch(/text\/html/i);
        expect(res.body).toContain('ok');
        expect(res.body).toContain('Welcome to Happier Server!');
      });
    });
  });

  it('shows helpful HTML when index.html is missing', async () => {
    await withTempDir('happier-ui-missing-', async (dir) => {
      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        const res = await app.inject({ method: 'GET', url: '/' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toMatch(/text\/html/i);
        expect(res.body).toContain('hstack build');
        expect(res.body).toContain('Welcome to Happier Server!');
      });
    });
  });

  it('does not leak absolute index.html path when NODE_ENV=production', async () => {
    const envSnapshot = snapshotEnv();
    await withTempDir('happier-ui-missing-prod-', async (dir) => {
      try {
        applyEnvValues({
          NODE_ENV: 'production',
        });
        await withApp(async (app) => {
          enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
          await app.ready();

          const res = await app.inject({ method: 'GET', url: '/' });
          expect(res.statusCode).toBe(200);
          expect(res.headers['content-type']).toMatch(/text\/html/i);
          expect(res.body).toContain('UI bundle is missing');
          expect(res.body).not.toContain(join(dir, 'index.html'));
        });
      } finally {
        restoreEnv(envSnapshot);
      }
    });
  });

  it('serves .map files with application/json content-type', async () => {
    await withTempDir('happier-ui-root-map-', async (dir) => {
      await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf-8');
      await writeFile(join(dir, 'main.js.map'), JSON.stringify({ version: 3 }) + '\n', 'utf-8');

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        const res = await app.inject({ method: 'GET', url: '/main.js.map' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toMatch(/application\/json/i);
        expect(res.body).toContain('"version":3');
      });
    });
  });

  it('serves a Brotli sidecar for static assets when accepted', async () => {
    await withTempDir('happier-ui-root-br-', async (dir) => {
      await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf-8');
      await writeFile(join(dir, 'main.js'), 'console.log("original");\n', 'utf-8');
      await writeFile(join(dir, 'main.js.br'), 'brotli-sidecar\n', 'utf-8');
      await writeFile(join(dir, 'main.js.gz'), 'gzip-sidecar\n', 'utf-8');

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        const res = await app.inject({
          method: 'GET',
          url: '/main.js',
          headers: { 'accept-encoding': 'gzip, br' },
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers['content-encoding']).toBe('br');
        expect(res.headers['vary']).toMatch(/accept-encoding/i);
        expect(res.headers['content-type']).toMatch(/text\/javascript/i);
        expect(res.body).toBe('brotli-sidecar\n');
      });
    });
  });

  it('falls back to a gzip sidecar when Brotli is not accepted', async () => {
    await withTempDir('happier-ui-root-gz-', async (dir) => {
      await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf-8');
      await writeFile(join(dir, 'main.js'), 'console.log("original");\n', 'utf-8');
      await writeFile(join(dir, 'main.js.gz'), 'gzip-sidecar\n', 'utf-8');

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        const res = await app.inject({
          method: 'GET',
          url: '/main.js',
          headers: { 'accept-encoding': 'gzip' },
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers['content-encoding']).toBe('gzip');
        expect(res.body).toBe('gzip-sidecar\n');
      });
    });
  });

  it('serves the original asset when no accepted sidecar exists', async () => {
    await withTempDir('happier-ui-root-identity-', async (dir) => {
      await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf-8');
      await writeFile(join(dir, 'main.js'), 'console.log("original");\n', 'utf-8');
      await writeFile(join(dir, 'main.js.gz'), 'gzip-sidecar\n', 'utf-8');

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        const res = await app.inject({
          method: 'GET',
          url: '/main.js',
          headers: { 'accept-encoding': 'deflate' },
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers['content-encoding']).toBeUndefined();
        expect(res.body).toBe('console.log("original");\n');
      });
    });
  });

  it('does not rewrite unknown API routes to index.html when mounted at root', async () => {
    await withTempDir('happier-ui-root-api-404-', async (dir) => {
      await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>\n', 'utf-8');

      await withApp(async (app) => {
        enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
        await app.ready();

        for (const url of [
          '/v1/unknown-route',
          '/v2/connect/openai-codex/profiles/work/refresh-lease',
          '/v3/connect/openai-codex/groups/happier',
        ]) {
          const res = await app.inject({ method: 'GET', url });
          expect(res.statusCode).toBe(404);
          expect(res.headers['content-type']).toMatch(/application\/json/i);
          expect(res.body).toContain('Not found');
        }
      });
    });
  });

  it('fails closed at startup when UI is required and index.html is missing', async () => {
    await withTempDir('happier-ui-missing-required-', async (dir) => {
      await withApp(async (app) => {
        expect(() => enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: true })).toThrow(/index\.html/i);
      });
    });
  });
});
