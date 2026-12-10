import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { readWebBootFiles } from './regression.mjs';

const webPath = '_expo/static/js/web';

for (const format of ['arrow getter with JSON', 'method getter with JSON', 'method getter with interned URLs']) {
  test(`reads Home routes from a Metro ${format}`, async t => {
    const root = await createTempFixture(t);
    await mkdir(root.path(webPath), { recursive: true });
    await writeFile(root.path('index.html'), `<script src="/${webPath}/index.js"></script>`);

    const getter = expression => format.startsWith('arrow')
      ? `get:()=>${expression}`
      : `get(){return ${expression}}`;
    const shared = `/${webPath}/__shared-test.js`;
    const home = `/${webPath}/home.js`;
    const layout = `/${webPath}/layout.js`;
    const map = format.endsWith('interned URLs')
      ? `(function(u){return {"0":1,"1":2,"2":3,"paths":{"2":[u[0],"${home}"],"3":[u[0],"${layout}"]}};})(["${shared}"])`
      : JSON.stringify({ 0: 1, 1: 2, 2: 3, paths: { 2: [shared, home], 3: [shared, layout] } });

    await writeFile(root.path(webPath, 'index.js'), [
      '__d(function(g,r,i,a,m,e,d){m.exports={',
      `"./(app)/_layout.tsx":{${getter('r(d[0])')}},`,
      `"./(app)/index.tsx":{${getter('r(d[0])(d[1],d.paths)')}},`,
      `"./_layout.tsx":{${getter('r(d[0])(d[2],d.paths)')}}`,
      `}},10,${map});`,
    ].join(''));

    const { files, routeChunks } = await readWebBootFiles(root.root);
    assert.deepEqual(files, [
      { file: `${webPath}/index.js`, kind: 'script' },
      { file: shared.slice(1), kind: 'shared' },
      { file: layout.slice(1), kind: 'route' },
      { file: home.slice(1), kind: 'route' },
    ]);
    assert.deepEqual(routeChunks.get('./(app)/_layout.tsx'), { files: [], shared: [] });
  });
}
