import { expect, it } from 'vitest';
import { readScmHostingBasicCredentials } from './hostingCredentials.js';

const basic = (value: string) => ({ Authorization: `Basic ${btoa(value)}` });

it('reads a token sent without a user name, as Azure DevOps requires', () => {
  expect(readScmHostingBasicCredentials(basic(':pat'))).toEqual({ username: '', password: 'pat' });
  expect(readScmHostingBasicCredentials(basic('member@example.test:to:ken'))).toEqual({ username: 'member@example.test', password: 'to:ken' });
});

it('reads nothing when there is no secret', () => {
  expect(readScmHostingBasicCredentials(basic('member:'))).toBeNull();
  expect(readScmHostingBasicCredentials(basic('member'))).toBeNull();
});
