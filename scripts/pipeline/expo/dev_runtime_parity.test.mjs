import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
for (const environment of ['publicdev', 'internaldev']) {
test(`native ${environment} and prepared OTA consume the same runtime for the same source and profile`, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-runtime-parity-'));
  try {
    const bin = path.join(tmp, 'bin'); fs.mkdirSync(bin);
    // Only the external command boundary is replaced; both real pipeline entries run.
    const script = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('fingerprint:generate')) {
 const isEas = args.some(a => a.startsWith('eas-cli@'));
 console.log(JSON.stringify({ hash: 'raw', sources: [{type:'contents',id:'expoConfig',hash:isEas?'eas-inputs':'local-inputs'}] }));
} else if (args.includes('build:list')) {
 if (process.env.PARITY_BUILD) { console.log('[]'); process.exit(0); }
 const hash = args[args.indexOf('--fingerprint-hash')+1];
 fs.writeFileSync(process.env.PARITY_HASH_FILE, hash);
 console.log(JSON.stringify([{id:'existing',status:'IN_QUEUE',platform:'ios',fingerprint:{hash}}]));
} else if (args.includes('build')) {
 fs.writeFileSync(process.env.PARITY_HASH_FILE,process.env.HAPPIER_EXPO_RUNTIME_VERSION || 'missing-runtime');
 console.log(JSON.stringify([{id:'scheduled',platform:'ios',status:'IN_QUEUE'}]));
} else if (args.includes('export')) {
 const out = args[args.indexOf('--output-dir')+1]; fs.mkdirSync(out,{recursive:true});fs.writeFileSync(out+'/bundle.js','bundle');
}
`;
    for (const name of ['yarn', 'npx']) fs.writeFileSync(path.join(bin, name), script, { mode: 0o700 });
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, CI: 'true', EXPO_TOKEN: 'boundary-fixture', SENTRY_AUTH_TOKEN: '', PARITY_HASH_FILE: path.join(tmp,'hash') };
    const run = (file,args) => execFileSync(process.execPath,[path.join(root,'scripts/pipeline/expo',file),...args],{cwd:root,env,encoding:'utf8',stdio:'pipe'});
    run('native-build.mjs',['--platform','ios','--profile',environment,'--out',path.join(tmp,'native.json'),'--build-mode','cloud','--fingerprint-mode','if-changed','--wait','false','--dump-view','false']);
    env.EXPO_TOKEN = '';
    run('ota-update.mjs',['--phase','prepare','--environment',environment,'--platform','ios','--source-sha',execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),'--input-dir',path.join(tmp,'ota')]);
    const metadata = JSON.parse(fs.readFileSync(path.join(tmp,'ota/happier-ota-prepared.json'),'utf8'));
    assert.equal(metadata.runtimeVersion,fs.readFileSync(env.PARITY_HASH_FILE,'utf8'));
    env.EXPO_TOKEN = 'boundary-fixture';
    env.PARITY_BUILD = '1';
    run('native-build.mjs',['--platform','ios','--profile',environment,'--out',path.join(tmp,'scheduled.json'),'--build-mode','cloud','--fingerprint-mode','if-changed','--wait','false','--dump-view','false']);
    assert.equal(metadata.runtimeVersion,fs.readFileSync(env.PARITY_HASH_FILE,'utf8'));
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
});

}
