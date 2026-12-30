import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type {
    ConnectedAccountPurposeDeclarationV1,
    ConnectedServiceBindingsV2,
    PluginContributionIdentityV1,
    QualifiedConnectedAccountPurposeBindingV1,
    QualifiedConnectedAccountPurposeV1,
    QualifiedConnectedAccountRef,
    TeamResourceConnectedServiceSelectionV2,
} from '@happier-dev/protocol';

/** Admission pointer to one exact recipient-scoped Team material row. */
export type SessionTeamDirectMaterialOrigin = Readonly<{
    teamId?: string | null;
    purpose: QualifiedConnectedAccountPurposeV1;
    resourceId: string;
    disclosedMember: QualifiedConnectedAccountRef;
}>;

/** Direct Team selections retain their disclosed member and resource origin. */
export function projectTeamResourceSelectionToSessionPurposeBinding(input: Readonly<{
  teamId?: string | null;
  purpose: QualifiedConnectedAccountPurposeV1;
  service: PluginContributionIdentityV1;
  selection: TeamResourceConnectedServiceSelectionV2;
}>): Readonly<{
  binding: QualifiedConnectedAccountPurposeBindingV1;
  origin: SessionTeamDirectMaterialOrigin;
}> | null {
  const selection = input.selection;
  if (
    selection.deliveryMode !== 'direct'
    || selection.disclosedMember.service.pluginId !== input.service.pluginId
    || selection.disclosedMember.service.localId !== input.service.localId
  ) return null;
  const purpose = Object.freeze({
    consumer: Object.freeze({ ...input.purpose.consumer }),
    purpose: input.purpose.purpose,
  });
  const disclosedMember = Object.freeze({
    service: Object.freeze({ ...selection.disclosedMember.service }),
    accountId: selection.disclosedMember.accountId,
  });
  return Object.freeze({
    binding: Object.freeze({
      purpose,
      target: Object.freeze({ kind: 'account' as const, account: disclosedMember }),
    }),
    origin: Object.freeze({ ...(input.teamId === undefined ? {} : { teamId: input.teamId }), purpose, resourceId: selection.resourceId, disclosedMember }),
  });
}

/** Project existing Session selections to the Agent's declared credential purposes. */
export function projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot(input: Readonly<{
    consumer: PluginContributionIdentityV1;
    declarations: readonly ConnectedAccountPurposeDeclarationV1[];
    bindings: ConnectedServiceBindingsV2;
    resolveLegacyServiceId?: (service: PluginContributionIdentityV1) => string | null;
}>): Readonly<{
    purposes: readonly QualifiedConnectedAccountPurposeV1[];
    bindings: readonly QualifiedConnectedAccountPurposeBindingV1[];
    /** Present only when a direct Team selection is bound (lane 10 child 06 :506-508). */
    directMaterialOrigins?: readonly SessionTeamDirectMaterialOrigin[];
}> {
    const purposes: QualifiedConnectedAccountPurposeV1[] = [];
    const projected: QualifiedConnectedAccountPurposeBindingV1[] = [];
    const directMaterialOrigins: SessionTeamDirectMaterialOrigin[] = [];
    for (const declaration of input.declarations) {
        const qualifiedService = typeof declaration.service === 'string'
            ? Object.freeze({
                pluginId: input.consumer.pluginId,
                localId: declaration.service,
            })
            : declaration.service;
        const qualifiedServiceKey = buildQualifiedPluginContributionKey(qualifiedService);
        const legacyServiceId = input.resolveLegacyServiceId?.(qualifiedService);
        const purpose = Object.freeze({
            consumer: Object.freeze({ ...input.consumer }),
            purpose: declaration.purpose,
        });
        purposes.push(purpose);
        const binding = input.bindings.bindingsByServiceId[qualifiedServiceKey]
            ?? (legacyServiceId
                ? input.bindings.bindingsByServiceId[legacyServiceId]
                : undefined);
        if (!binding) continue;
        if (binding.source === 'team_resource') {
            // The Session's own Team selection: a direct one binds its
            // disclosed member and carries the materialization origin (lane 10
            // child 06 :506-508); a brokered one is served by its broker.
            const teamBinding = projectTeamResourceSelectionToSessionPurposeBinding({
                purpose,
                service: qualifiedService,
                selection: binding,
            });
            if (!teamBinding) continue;
            projected.push(teamBinding.binding);
            directMaterialOrigins.push(teamBinding.origin);
            continue;
        }
        if (binding.source !== 'connected') continue;

        projected.push(Object.freeze({
            purpose,
            target: binding.selection === 'group'
                ? Object.freeze({
                    kind: 'group' as const,
                    service: Object.freeze({ ...qualifiedService }),
                    groupId: binding.groupId,
                })
                : Object.freeze({
                    kind: 'account' as const,
                    account: Object.freeze({
                        service: Object.freeze({ ...qualifiedService }),
                        accountId: binding.profileId,
                    }),
                }),
        }));
    }
    return Object.freeze({
        purposes: Object.freeze(purposes),
        bindings: Object.freeze(projected),
        ...(directMaterialOrigins.length > 0
            ? { directMaterialOrigins: Object.freeze(directMaterialOrigins) }
            : {}),
    });
}
