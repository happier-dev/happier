import type { PrivateLabelReadV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { TeamCredentialResourceCatalogEntryV1Schema, type TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams';
import { describe, expect, it, vi } from 'vitest';
import { buildNewSessionConnectedServicesSelectionListModel } from './buildNewSessionConnectedServicesSelectionListModel';

describe('W87 UI new-session connected services picker linear-scaling cost contract', () => {
  it('scans teamCredentialResources O(R) once instead of O(S * R) across S supported services', () => {
    const serviceCount = 12;
    const resourcesPerService = 4;
    const supportedServiceIds = Array.from({ length: serviceCount }, (_, i) => `happier.agent.svc${i}/svc${i}`);
    let sourcePresentationReads = 0;

    const teamCredentialResources: TeamCredentialResourceCatalogEntryV1[] = [];
    const teamCredentialDisplayNames: Record<string, string> = {};
    for (let s = 0; s < serviceCount; s += 1) {
      for (let r = 0; r < resourcesPerService; r += 1) {
        const id = `res-${s}-${r}`;
        const parsed = TeamCredentialResourceCatalogEntryV1Schema.parse({
          id,
          teamId: 'team-1',
          displayName: {
            content: { t: 'plain' as const, v: `Shared ${s}-${r}` },
            recipientEnvelope: null,
            legacyPlaintext: true,
          } satisfies PrivateLabelReadV1,
          resourceRevision: 1,
          readiness: { kind: 'available' },
          recoveryAction: null,
          mayBroker: true,
          mayReceiveDirect: false,
          directMaterialState: 'never_delivered',
          sessionUsePolicy: 'personal_allowed',
          providerModels: [],
          sourcePresentation: { kind: 'connected_service', service: { pluginId: `happier.agent.svc${s}`, localId: `svc${s}` } },
          connectedServiceSelections: [{ source: 'team_resource', resourceId: id, deliveryMode: 'brokered' }],
        });
        teamCredentialDisplayNames[id] = `Shared ${s}-${r}`;
        const tracked = new Proxy(parsed, {
          get(target, prop, receiver) {
            if (prop === 'sourcePresentation') sourcePresentationReads += 1;
            return Reflect.get(target, prop, receiver);
          },
        });
        teamCredentialResources.push(tracked);
      }
    }

    const totalResources = teamCredentialResources.length;
    const model = buildNewSessionConnectedServicesSelectionListModel({
      supportedServiceIds,
      profileOptionsByServiceId: Object.fromEntries(supportedServiceIds.map((id) => [id, [{ profileId: 'p0', status: 'connected' as const }]])),
      groupOptionsByServiceId: {},
      bindingsByServiceId: {},
      teamCredentialResources,
      teamCredentialDisplayNames,
      setBindingForService: vi.fn(),
      onOpenSettings: vi.fn(),
      translate: ((key: string) => key) as Parameters<typeof buildNewSessionConnectedServicesSelectionListModel>[0]['translate'],
      resolveServiceTitle: (id) => id,
      renderRowIcon: ({ kind }) => `icon:${kind}`,
      renderBrowseMark: () => 'browse',
      renderSettingsIcon: () => 'settings',
    });

    expect(model.rootStep.sections).toHaveLength(serviceCount);
    expect(sourcePresentationReads).toBeLessThanOrEqual(totalResources * 2);
  });

  it('eliminates 2 * G * P redundant active-profile scans inside the group loop via O(1) map lookup', () => {
    const profileCount = 30;
    const groupCount = 20;
    const serviceId = 'happier.agent.claude/claude';
    let profileIdReads = 0;

    const profiles = Array.from({ length: profileCount }, (_, i) => {
      const raw = { profileId: `prof-${i}`, status: 'connected' as const, providerEmail: `u${i}@example.com` };
      return new Proxy(raw, {
        get(target, prop, receiver) {
          if (prop === 'profileId') profileIdReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
    });

    const groups = Array.from({ length: groupCount }, (_, g) => ({
      groupId: `grp-${g}`,
      label: `Group ${g}`,
      status: 'ready' as const,
      activeProfileId: `prof-${profileCount - 1}`,
      memberProfileIds: [`prof-${profileCount - 1}`],
      enabledMemberCount: 1,
      autoSwitch: true,
    }));

    const model = buildNewSessionConnectedServicesSelectionListModel({
      supportedServiceIds: [serviceId],
      profileOptionsByServiceId: { [serviceId]: profiles },
      groupOptionsByServiceId: { [serviceId]: groups },
      bindingsByServiceId: {},
      setBindingForService: vi.fn(),
      onOpenSettings: vi.fn(),
      translate: ((key: string, p?: { profileId?: string }) => p?.profileId ? `${key}:${p.profileId}` : key) as Parameters<typeof buildNewSessionConnectedServicesSelectionListModel>[0]['translate'],
      resolveServiceTitle: () => 'Claude',
      renderRowIcon: ({ kind }) => `icon:${kind}`,
      renderBrowseMark: () => 'browse',
      renderSettingsIcon: () => 'settings',
    });

    const staticSection = model.rootStep.sections[0];
    expect(staticSection?.kind).toBe('static');
    if (staticSection?.kind === 'static') {
      expect(staticSection.options.filter((o) => o.id.includes(':group:'))).toHaveLength(groupCount);
    }
    // Baseline before fix: 1890 reads (2 * G * P = 1200 redundant linear scans).
    // After O(1) connectedProfileById lookup: ~720 reads (strictly < 900).
    expect(profileIdReads).toBeLessThan(900);
  });
});
