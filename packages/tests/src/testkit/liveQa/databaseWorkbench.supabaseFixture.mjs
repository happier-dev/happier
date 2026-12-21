import assert from 'node:assert/strict';

export async function openSupabaseFixtureProject({ projectRef, projectName, token }) {
    assert.match(projectRef, /^[a-z0-9]{20}$/u);
    assert.ok(typeof projectName === 'string' && projectName.startsWith('dbw-'));
    const base = 'https://api.supabase.com/v1/projects/' + projectRef;
    async function request(path, query) {
        const response = await fetch(base + path, { redirect: 'error',
            headers: { authorization: 'Bearer ' + token, ...(query ? { 'content-type': 'application/json' } : {}) },
            ...(query ? { method: 'POST', body: JSON.stringify({ query }) } : {}),
        });
        assert.equal(response.status, query ? 201 : 200);
        return response.json();
    }
    const project = await request('');
    assert.equal(project.ref ?? project.id, projectRef);
    assert.equal(project.name, projectName);
    assert.equal(project.status, 'ACTIVE_HEALTHY');
    return {
        read: query => request('/database/query/read-only', query),
        change: query => request('/database/query', query),
    };
}
