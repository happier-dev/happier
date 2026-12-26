import { describe, expect, it } from 'vitest';

import { parseConnectArgs } from './parseConnectArgs';

describe('parseConnectArgs', () => {
  it('parses native import and its provider-declared source', () => {
    expect(parseConnectArgs(['agy', '--import', '--source', 'acp', '--profile', 'personal']).options).toMatchObject({ import: true, source: 'acp', profileId: 'personal' });
  });
  it('parses --device and --profile and a subcommand', () => {
    const res = parseConnectArgs(['codex', '--device', '--profile', 'work']);
    expect(res.subcommand).toBe('codex');
    expect(res.options.profileId).toBe('work');
    expect(res.options.device).toBe(true);
  });

  it('defaults profile to default', () => {
    const res = parseConnectArgs(['codex']);
    expect(res.options.profileId).toBe('default');
  });

  it('parses --oauth', () => {
    const res = parseConnectArgs(['claude', '--oauth']);
    expect(res.options.oauth).toBe(true);
  });

  it('parses --api-key', () => {
    const res = parseConnectArgs(['claude', '--api-key']);
    expect(res.options.apiKey).toBe(true);
  });

  it('parses --token', () => {
    const res = parseConnectArgs(['github', '--token']);
    expect(res.options.token).toBe(true);
  });

  it('parses the disconnect subcommand with its target, an explicit profile and optional pool cleanup', () => {
    const res = parseConnectArgs(['disconnect', 'claude', '--profile', 'Claude2']);
    expect(res).toMatchObject({ subcommand: 'disconnect', target: 'claude' });
    expect(res.options).toMatchObject({ disconnect: true, removeFromPools: false, profileId: 'Claude2' });
    expect(parseConnectArgs(['disconnect', 'claude', '--remove-from-pools', '--profile', 'Claude2']).options).toMatchObject({ disconnect: true, removeFromPools: true });
  });

  it('keeps ordinary connect parsing unchanged and never treats --disconnect as a command', () => {
    expect(parseConnectArgs(['claude', '--profile', 'work'])).toMatchObject({ subcommand: 'claude', target: 'claude' });
    expect(parseConnectArgs(['claude', '--disconnect', '--profile', 'work']).options.disconnect).toBe(false);
  });

  it('requires a profile for disconnect and rejects incompatible flags', () => {
    expect(() => parseConnectArgs(['disconnect', 'claude'])).toThrow('disconnect requires --profile');
    expect(() => parseConnectArgs(['disconnect', 'claude', '--profile', 'x', '--paste'])).toThrow('cannot be combined');
    expect(() => parseConnectArgs(['disconnect', 'claude', '--profile', 'x', '--import'])).toThrow('cannot be combined');
    expect(() => parseConnectArgs(['claude', '--remove-from-pools', '--profile', 'x'])).toThrow('requires the disconnect subcommand');
  });

  it('reports help requests, including short and long forms after other arguments', () => {
    expect(parseConnectArgs(['disconnect', 'claude', '--profile', 'work', '--help']).help).toBe(true);
    expect(parseConnectArgs(['disconnect', 'claude', '--profile', 'work', '-h']).help).toBe(true);
    expect(parseConnectArgs(['claude']).help).toBe(false);
  });
});
