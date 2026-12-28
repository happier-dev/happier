import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { request as forward } from 'node:http';
import { createServer } from 'node:https';
import { join } from 'node:path';

import { expect, it, onTestFinished } from 'vitest';

import { runScmCommand as runHostScmCommand } from '../../../../../apps/cli/src/scm/runtime';
import { startGitSmartHttpFixture } from '../../../../../apps/cli/src/testkit/scm/gitSmartHttpFixture';
import { createEphemeralTlsServerFixture } from '../../../../tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { getGitSnapshot } from '../repository.js';
import { runWithGitScmCommandRunner, runWithRealGitScmRuntime } from '../testkit/scmRuntime.test-support.js';
import { fetchGitRemoteCheckoutRef } from './fetchRemoteCheckoutRef.js';

function git(cwd: string, ...args: string[]) {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
}

it('uses a Git credential helper for PR Fetch without launching the configured askpass', async () => {
    const authorization = `Basic ${Buffer.from('fixture:token').toString('base64')}`;
    const forge = await startGitSmartHttpFixture({ authorization });
    onTestFinished(() => forge.close());
    const tls = await createEphemeralTlsServerFixture();
    onTestFinished(() => tls.cleanup());
    const server = createServer({ key: await readFile(tls.privateKeyPath), cert: await readFile(tls.leafCertificatePath) }, (request, response) => {
        const upstream = forward(new URL(request.url ?? '/', forge.url), { method: request.method, headers: request.headers }, incoming => {
            response.writeHead(incoming.statusCode ?? 502, incoming.headers);
            incoming.pipe(response);
        });
        upstream.once('error', () => response.destroy());
        request.pipe(upstream);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    onTestFinished(async () => {
        const closed = once(server, 'close');
        server.close();
        server.closeAllConnections();
        await closed;
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP port');

    const cwd = join(forge.rootDirectory, 'clone');
    git(forge.rootDirectory, 'clone', '--single-branch', '--branch', 'main', '--no-local', forge.bareRepositoryPath, cwd);
    const head = git(forge.bareRepositoryPath, 'rev-parse', `refs/heads/${forge.branch}`);
    const remoteRef = 'refs/pull/7/head';
    git(forge.bareRepositoryPath, 'update-ref', remoteRef, head);
    const remote = `https://127.0.0.1:${address.port}/repository.git`;
    git(cwd, 'remote', 'set-url', 'origin', remote);
    git(cwd, 'config', `http.${remote}.sslCAInfo`, tls.caCertificatePath);
    git(cwd, 'config', 'credential.helper', '');
    await writeFile(join(cwd, 'askpass.sh'), '#!/bin/sh\nprintf called > askpass-called\nexit 1\n', { mode: 0o755 });
    git(cwd, 'config', 'core.askPass', './askpass.sh');
    const marker = join(cwd, 'askpass-called');
    const context = { cwd, projectKey: cwd, detection: { isRepo: true, rootPath: cwd, mode: '.git' as const } };
    const fetch = () => runWithRealGitScmRuntime(() => runWithGitScmCommandRunner(
        input => runHostScmCommand({ ...input, bin: input.command, args: [...input.args] }),
        async () => {
            const { snapshot } = await getGitSnapshot({ context, request: {} });
            if (!snapshot) throw new Error('Expected a repository snapshot');
            return fetchGitRemoteCheckoutRef({ context, snapshot, remoteName: 'origin', remoteRef });
        },
    ));

    const unauthenticated = await fetch();
    expect(existsSync(marker)).toBe(false);
    expect(unauthenticated).toMatchObject({ success: false, errorCode: 'REMOTE_AUTH_REQUIRED' });

    git(cwd, 'config', '--add', 'credential.helper', '!f() { if test "$1" = get; then printf "username=fixture\\npassword=token\\n"; fi; }; f');
    const authenticated = await fetch();
    expect(authenticated.success, authenticated.error).toBe(true);
    expect(git(cwd, 'rev-parse', 'FETCH_HEAD')).toBe(head);
    expect(existsSync(marker)).toBe(false);
});
