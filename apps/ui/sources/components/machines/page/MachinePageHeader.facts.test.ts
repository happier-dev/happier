import { describe, expect, it, vi } from 'vitest';

import type { AccessibleMachineAccessV1 } from '@happier-dev/protocol/machines/machineAccessV1';

import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';

import { t } from '@/text';
import { english } from '@/text/translations/machineDetailPageTranslations.shared';
import { MACHINE_DEPLOYMENT_ROLES } from '@/components/machines/services/machineServicesPresentation';

import { composeMachinePageHeaderFacts, composeMachineShareSubtitle } from './MachinePageHeader';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);

const access = (displayName: string): AccessibleMachineAccessV1 => ({
  custodian: { accountId: 'ben', displayName },
  role: 'use',
  resourceMode: 'e2ee',
  accessState: 'ready',
});

describe('machine page header facts', () => {
  // A Machine's published daemon state opens after its name (its crypto waits behind every Machine's name). Until then
  // the facts it brings hold their places as pending facts, so the line does not wrap later; once it has opened, a
  // daemon state without them leaves no place behind.
  it('holds the places of the daemon-published facts while that state is still opening', () => {
    const machine = { ...createMachineFixture(), daemonState: null };
    const opening = composeMachinePageHeaderFacts({ machine, online: true, managedMeta: undefined, replacedByMachineLabel: null,
      daemonStateOpening: true });
    expect(opening.filter(fact => fact.pending).map(fact => fact.key)).toEqual(['host-size', 'memory', 'uptime', 'cli']);
    const offline = composeMachinePageHeaderFacts({ machine, online: false, managedMeta: undefined, replacedByMachineLabel: null,
      daemonStateOpening: true });
    expect(offline.filter(fact => fact.pending).map(fact => fact.key)).toEqual(['host-size', 'memory', 'cli']);
    // Every fact carries its glyph, pending ones included, so the row's look never changes when they arrive.
    expect(opening.every(fact => fact.icon !== undefined || fact.mark !== undefined)).toBe(true);
    const opened = composeMachinePageHeaderFacts({ machine, online: true, managedMeta: undefined, replacedByMachineLabel: null,
      daemonStateOpening: false });
    expect(opened.some(fact => fact.pending)).toBe(false);
  });

  it('keeps its presence first while offline, with when it was last seen (lab b6 "Offline · last seen 3 h ago")', () => {
    const machine = createMachineFixture();
    const facts = composeMachinePageHeaderFacts({ machine, online: false, managedMeta: undefined, replacedByMachineLabel: null,
      offlineLastSeenAt: Date.now() - 3 * 3_600_000 });
    expect(facts[0]).toMatchObject({ key: 'presence', testID: 'machine-detail-presence' });
    expect(facts[0]!.text).toMatch(/^machineDetailPage\.offlineFact\(lastSeen=/);
    // Unreachable from this Home (never seen offline) is not "Offline": no presence fact is invented.
    const unknown = composeMachinePageHeaderFacts({ machine, online: false, managedMeta: undefined, replacedByMachineLabel: null });
    expect(unknown.map(fact => fact.key)).not.toContain('presence');
  });

  it('keeps generated hosts out of managed identity facts while retaining ordinary machine host facts', () => {
    const machine = createMachineFixture();
    machine.metadata = { ...machine.metadata!, displayName: 'Build box', host: 'lima-generated-host' };
    const input = { machine, online: true, replacedByMachineLabel: null } as const;
    expect(composeMachinePageHeaderFacts({ ...input, managedMeta: [] }).map(fact => fact.key)).not.toContain('host');
    expect(composeMachinePageHeaderFacts({ ...input, managedMeta: undefined })).toContainEqual({ key: 'host', icon: 'globe', text: 'lima-generated-host' });
    // A guest Happier created whose managed record this Account cannot read still has a generated host, never a name.
    const created = { ...machine, managedMachineRef: { homeId: 'home', managedId: 'managed' } };
    expect(composeMachinePageHeaderFacts({ ...input, machine: created, managedMeta: undefined }).map(fact => fact.key)).not.toContain('host');
  });
  it('leads a created machine\'s facts with its power word, once, before its kind (lab m-detail)', () => {
    const facts = composeMachinePageHeaderFacts({ machine: createMachineFixture(), online: false, managedPowerWord: 'Asleep',
      managedMeta: [{ key: 'managed-kind', text: 'Lima machine' }], replacedByMachineLabel: null });
    expect(facts.slice(0, 2)).toEqual([
      { key: 'presence', text: 'Asleep', testID: 'machine-detail-presence', icon: 'pulse' },
      { key: 'managed-kind', text: 'Lima machine', icon: 'cloud' },
    ]);
    expect(facts.filter(fact => fact.text === 'Asleep')).toHaveLength(1);
  });
  it('says whose machine it is right after presence when it is shared with you, and never for your own', () => {
    const facts = (isShared: boolean, owner: string) =>
      composeMachinePageHeaderFacts({
        machine: createMachineFixture({ isShared, access: access(owner) }),
        online: true,
        managedMeta: undefined,
        replacedByMachineLabel: null,
      }).map((fact) => fact.key);
    // Identity first (lab m-share T "Online · Ben's · End-to-end encrypted"): the owner leads the facts after presence.
    expect(facts(true, 'Ben').slice(0, 2)).toEqual(['presence', 'owner']);
    expect(facts(false, 'Ben')).not.toContain('owner');
    // An owner without a public name is left out, never drawn as a bare "'s".
    expect(facts(true, ' ')).not.toContain('owner');
  });
  it('names what the Machine does for Environments right after presence, once per role, and nothing without a role', () => {
    const machine = createMachineFixture();
    const env = (environmentId: string, title: string, roles: readonly ('runtime' | 'controller' | 'build' | 'edge' | 'data')[]) =>
      ({ environmentId, title, projectSourceId: 'src', roles });
    const facts = composeMachinePageHeaderFacts({ machine, online: true, managedMeta: undefined,
      replacedByMachineLabel: null, roleEnvironments: [env('e1', 'Production', ['build', 'controller']),
        env('e2', 'Staging', ['controller', 'runtime']), env('e3', 'Docs', ['edge'])] });
    // The Services tab's reading order; runtime and data are services, not roles the header names.
    expect(facts.slice(0, 4).map(fact => fact.key)).toEqual(['presence', 'role-controller', 'role-build', 'role-edge']);
    // The chip says what the role means and for which Environments.
    expect(facts.find(fact => fact.key === 'role-controller')?.accessibilityLabel).toContain('Production');
    expect(facts.find(fact => fact.key === 'role-controller')?.accessibilityLabel).toContain('Staging');
    // A role serving one Environment links to it; one serving several can't say which, so it is plain text.
    const opened: string[] = [];
    const linked = composeMachinePageHeaderFacts({ machine, online: true, managedMeta: undefined,
      replacedByMachineLabel: null, roleEnvironments: [env('e1', 'Production', ['controller']), env('e3', 'Docs', ['edge', 'controller'])],
      onOpenEnvironment: (environment) => opened.push(environment.environmentId) });
    linked.find(fact => fact.key === 'role-edge')?.onPress?.();
    // Every role word is a real translation in the English catalog the locales mirror, never a raw key.
    for (const role of MACHINE_DEPLOYMENT_ROLES) expect(typeof english.machineServices.roles.role[role]).toBe('string');
    expect(linked.find(fact => fact.key === 'role-edge')?.text).toBe(t('machineServices.roles.role.edge'));
    expect(opened).toEqual(['e3']);
    expect(linked.find(fact => fact.key === 'role-controller')?.onPress).toBeUndefined();
    const none = composeMachinePageHeaderFacts({ machine, online: true, managedMeta: undefined,
      replacedByMachineLabel: null, roleEnvironments: [env('e4', 'Shop', ['runtime', 'data'])] });
    expect(none.some(fact => fact.key.startsWith('role-'))).toBe(false);
  });
  it('gives the share sheet the short identity line: kind, OS and encryption, without presence, size or CLI (lab m-share S)', () => {
    const base = createMachineFixture();
    const machine = createMachineFixture({ storageMode: 'e2ee', metadata: { ...base.metadata!, platform: 'linux', arch: 'x64' },
      daemonState: { ...(base.daemonState as object), cliVersion: '0.3.0' } });
    const subtitle = (managedMeta: readonly { key: string; text: string }[] | undefined) => composeMachineShareSubtitle({ machine, managedMeta });
    expect(subtitle([{ key: 'managed-kind', text: 'Lima machine' }])).toBe(['Lima machine', 'Linux', t('settingsAccount.endToEndEncrypted')].join(' · '));
    expect(subtitle(undefined)).toBe([t('machines.sharing.kind'), 'Linux', t('settingsAccount.endToEndEncrypted')].join(' · '));
  });
  it('labels a permission-only shared Machine with its published Plain mode in the header and share sheet', () => {
    const machine = createMachineFixture({ isShared: true, storageMode: 'e2ee', access: { ...access('Ben'), resourceMode: 'plain' } });
    const input = { machine, online: true, managedMeta: undefined, replacedByMachineLabel: null } as const;
    expect(composeMachinePageHeaderFacts(input).find(fact => fact.key === 'encryption')?.text)
      .toBe(t('settingsAccount.notEndToEndEncrypted'));
    expect(composeMachineShareSubtitle(input)).toContain(t('settingsAccount.notEndToEndEncrypted'));
  });
});
