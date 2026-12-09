import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readKiroNativeCredential } from './nativeCredentials.js';

const now = Date.parse('2026-12-09T12:00:00Z');
const expiresAt = '2026-12-09T12:10:00.000Z';
const profileArn = 'arn:aws:codewhisperer:us-east-1:123455432100:profile/TestProfile';
const token = { access_token: 'fixture-access', expires_at: expiresAt, refresh_token: 'fixture-private-refresh' };

describe('Kiro native credential import', () => {
  let directory: string;
  let path: string;
  let database: ReturnType<typeof openSqliteDatabaseSync>;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'happier-kiro-import-'));
    path = join(directory, 'data.sqlite3');
    database = openSqliteDatabaseSync(path);
    database.exec('CREATE TABLE auth_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  });

  afterEach(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true });
  });

  it.each([
    ['kirocli:odic:token', { start_url: 'https://view.awsapps.com/start' }, 'BuilderId', 'arn:aws:codewhisperer:us-east-1:638616132270:profile/AAAACCCCXXXX'],
    ['kirocli:social:token', { provider: 'google' }, 'Google', profileArn],
    ['kirocli:social:token', { provider: 'github' }, 'Github', profileArn],
    ['kirocli:odic:token', { start_url: 'https://example.awsapps.com/start' }, 'Enterprise', profileArn],
    ['kirocli:odic:token', { start_url: 'https://amzn.awsapps.com/start' }, 'Internal', profileArn],
    ['kirocli:external-idp:token', {}, 'ExternalIdp', profileArn],
  ] as const)('projects %s %j as the attested %s login', (key, fields, provider, expectedProfile) => {
    database.prepare('INSERT INTO auth_kv VALUES (?, ?)').run(key, JSON.stringify({ ...token, ...fields }));
    database.prepare('INSERT INTO state VALUES (?, ?)').run('api.codewhisperer.profile', JSON.stringify({ arn: profileArn }));

    expect(readKiroNativeCredential(path, now)).toEqual({ accessToken: token.access_token, expiresAt,
      profileArn: expectedProfile, provider, ...(provider === 'ExternalIdp' ? { authMethod: 'external_idp' } : {}) });
  });

  it('refuses expiry at the vendor margin and ambiguous native entries', () => {
    const insert = database.prepare('INSERT INTO auth_kv VALUES (?, ?)');
    insert.run('kirocli:social:token', JSON.stringify({ ...token, provider: 'github', profile_arn: profileArn }));
    expect(readKiroNativeCredential(path, Date.parse(expiresAt) - 180_000)).toBeNull();
    expect(readKiroNativeCredential(path, Date.parse(expiresAt) - 180_001)).toMatchObject({ provider: 'Github' });
    insert.run('kirocli:odic:token', JSON.stringify({ ...token, start_url: 'https://view.awsapps.com/start' }));
    expect(readKiroNativeCredential(path, now)).toBeNull();
  });
});
