import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

async function createFixtureTeam() {
    const [home, authPath, outputPath] = process.argv.slice(2);
    const url = new URL(home);
    if (!/^happier-agent-qa-[a-z0-9-]+\.localhost$/.test(url.hostname) || url.origin !== home || !authPath || !outputPath) {
        throw new Error('isolated_qa_home_required');
    }
    const { token } = JSON.parse(await readFile(authPath, 'utf8'));
    if (typeof token !== 'string' || !token) throw new Error('fixture_credentials_missing');
    const post = async (path, body) => {
        const response = await fetch(new URL(path, home), {
            method: 'POST',
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            body: JSON.stringify(body),
        });
        return { http: response.status, body: await response.json() };
    };
    const { http, body } = await post('/v1/home/governance/get', {});
    const viewer = body.viewer;
    const canCreate = viewer?.status === 'active' && ['owner', 'admin'].includes(viewer.homeRole)
        && body.capabilities?.createTeam === true;
    const code = error => typeof error === 'string' && /^[a-z_]+$/.test(error) ? error : undefined;
    console.log(JSON.stringify({ checkpoint: 'team-preflight', http, canCreate,
        role: viewer?.homeRole, policy: body.policy?.teamCreationPolicy, code: code(body.error) }));
    if (!canCreate) return false;

    const created = await post('/v1/teams/create', {
        v: 1, name: 'DBW Journey Diagnostic', requestKey: randomUUID(), initialOwnerAccountId: viewer.accountId,
    });
    console.log(JSON.stringify({ checkpoint: 'team-create', http: created.http, role: created.body.viewerRole,
        code: code(created.body.error) }));
    if (created.http !== 200 || created.body.viewerRole !== 'owner' || !created.body.id) return false;
    await writeFile(outputPath, JSON.stringify({ teamId: created.body.id }), { flag: 'wx', mode: 0o600 });
    return true;
}

try {
    if (!await createFixtureTeam()) process.exitCode = 1;
} catch (error) {
    const fixtureErrors = ['isolated_qa_home_required', 'fixture_credentials_missing'];
    console.log(JSON.stringify({ created: false, code: fixtureErrors.includes(error.message) ? error.message : 'team_fixture_failed' }));
    process.exitCode = 1;
}
