import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function readNeonFixtureToken() {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const token = Buffer.concat(chunks).toString('utf8').trim();
    assert(token, 'Provide the disposable Neon fixture token on stdin');
    return token;
}

export async function withDisposableNeonProject(providerAccountId, token, run) {
    const name = 'dbw-p1p2-neon-' + randomUUID().slice(0, 8);
    async function request(path, method = 'GET', body) {
        const response = await fetch(new URL(path, 'https://console.neon.tech/api/v2/'), { method, redirect: 'error',
            headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}),
        });
        return { status: response.status, data: await response.json().catch(() => undefined) };
    }
    function owned(project) {
        return project?.name === name && project.org_id === providerAccountId && /^[a-z0-9-]+$/u.test(project.id);
    }
    const org = await request('organizations/' + providerAccountId);
    const organization = org.data?.organization ?? org.data;
    assert(org.status === 200 && organization?.id === providerAccountId && organization.plan === 'free');
    const list = () => request('projects?' + new URLSearchParams({ org_id: providerAccountId, search: name }));
    async function assertAbsent() {
        const { status, data } = await list();
        assert(status === 200 && Array.isArray(data?.projects) && !data?.pagination?.cursor);
        assert(!data.projects.some(project => project.name === name));
    }
    await assertAbsent();
    let projectId;
    let failed = false;
    try {
        console.log('Neon fixture name', name);
        const created = await request('projects', 'POST', { project: { name, org_id: providerAccountId, region_id: 'aws-us-east-2',
            branch: { database_name: 'neondb', role_name: 'dbwqa' } } });
        assert([200, 201].includes(created.status) && owned(created.data?.project), 'Neon create ' + created.status);
        projectId = created.data.project.id;
        const branchId = created.data.branch?.id;
        assert.match(branchId, /^br-[a-z0-9-]+$/u);
        const path = 'projects/' + projectId;
        const { status, data } = await request(path + '/connection_uri?' + new URLSearchParams({ branch_id: branchId,
            database_name: 'neondb', role_name: 'dbwqa', pooled: 'false' }));
        assert.equal(status, 200);
        let admin;
        try {
            admin = new URL(data.uri);
        } catch {
            throw new Error('Neon returned an invalid disposable PostgreSQL URI');
        }
        assert(admin.hostname.endsWith('.neon.tech') && admin.username === 'dbwqa' && admin.pathname === '/neondb');
        await run({ name, projectId, branchId, providerAccountId, admin });
    } catch (error) {
        failed = true;
        throw error;
    } finally {
        if (projectId) {
            try {
                const path = 'projects/' + projectId;
                const initial = await request(path);
                assert(initial.status === 200 && owned(initial.data?.project) && initial.data.project.id === projectId);
                assert([200, 202, 204].includes((await request(path, 'DELETE')).status));
                assert.equal((await request(path)).status, 404);
                await assertAbsent();
                console.log('Owned Neon project retired, provider GET 404 and search empty');
            } catch (error) {
                console.error('Owned Neon project retirement failed', name);
                if (!failed) throw error;
            }
        }
    }
}
