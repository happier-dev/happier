import { isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import type {
  TeamLabelEnvelopeBindingV1,
  TeamLabelEnvelopeRepairsV1,
  TeamLabelEnvelopeWorkV1,
} from '@happier-dev/protocol/teams';
import {
  parsePrivateLabelStoredV1,
  PrivateLabelReadV1Schema,
  type PrivateLabelStoredV1,
  serializePrivateLabelStoredV1,
} from '@happier-dev/protocol/crypto/privateLabelV1';
import { markAccountsChanged } from '@/app/changes/markAccountChanged';
import {
  projectStoredResourceRecipientEnvelopeCensusV1,
  readRequiredResourceRecipientEnvelopeRejectionV1,
  readResourceRecipientEnvelopeBinding,
  readTeamResourceRecipientAccountsInTx,
  type ResourceRecipientAccountRow,
} from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { readTeamResourcePublicationAudienceInTx } from './resourcePublicationAudience';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { acquireTeamMutationAccountAdmissionInTx } from './memberships/sessionAccessEffects';
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE } from './memberships/effectiveMembership';
import {
  acquireTeamMutationLockInTx,
  qualifyTeamOperationAuthenticationsInTx,
  resolveTeamActorContextsInTx,
  type TeamOperationAuthenticationContext,
} from './actorContext';
import { publishTeamChangedInTx } from './teamChanges';
import { toEnvelopeRows } from './groups/privateLabels';
import { SHARES_USAGE_NAMES_WHERE } from './usageSharing';

type Census =
  TeamLabelEnvelopeWorkV1['teams'][number]['labels'][number]['recipients'];

/**
 * One stored Team-audience label. Every kind is sealed to the current Team principals; a Team Pool
 * also keeps its owning Account, exactly as its writer (`prepareMachinePoolPrivateLabelsForWriteInTx`) does.
 */
type StoredTeamLabel = Readonly<{
  binding: TeamLabelEnvelopeBindingV1;
  teamId: string;
  serialized: string | null;
  extraAudienceAccountId?: string;
}>;

/** The given (or all) Teams this member may read under each Team's sign-in rule. */
export async function eligibleTeams(
  tx: Tx,
  actorAccountId: string,
  authentication: TeamOperationAuthenticationContext | undefined,
  teamIds?: readonly string[],
) {
  const memberships: Array<{ teamId: string }> = [];
  if (teamIds) {
    const uniqueTeamIds = [...new Set(teamIds)];
    for (const chunk of portableQueryChunks({ values: uniqueTeamIds, bindingsPerValue: 1, fixedBindings: 10 })) {
      memberships.push(...await tx.teamMembership.findMany({
        where: {
          accountId: actorAccountId,
          ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE,
          teamId: { in: [...chunk] },
        },
        select: { teamId: true },
      }));
    }
  } else {
    memberships.push(...await tx.teamMembership.findMany({
      where: {
        accountId: actorAccountId,
        ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE,
      },
      select: { teamId: true },
    }));
  }
  const contexts = await resolveTeamActorContextsInTx(tx, {
    actorAccountId,
    teamIds: memberships.map((row) => row.teamId),
  });
  const qualifications = await qualifyTeamOperationAuthenticationsInTx(tx, {
    contexts: [...contexts.values()],
    ...authentication,
  });
  return [...contexts.values()]
    .filter(
      (context) =>
        context.teamCapabilities.viewTeam &&
        qualifications.get(context.team.id)?.ok,
    )
    .map((context) => context.team.id);
}

/** Reads every Team-audience label in the given Teams, optionally only the bindings named by a repair. */
async function readStoredTeamLabelsInTx(
  tx: Tx,
  teamIds: readonly string[],
  only?: readonly TeamLabelEnvelopeBindingV1[],
): Promise<StoredTeamLabel[]> {
  const uniqueTeamIds = [...new Set(teamIds)];
  if (uniqueTeamIds.length === 0) return [];
  const onlyIdsByEntity = only
    ? new Map<TeamLabelEnvelopeBindingV1['entity'], string[]>()
    : undefined;
  if (only && onlyIdsByEntity) {
    const seenByEntity = new Map<TeamLabelEnvelopeBindingV1['entity'], Set<string>>();
    for (const binding of only) {
      let seen = seenByEntity.get(binding.entity);
      if (!seen) {
        seen = new Set();
        seenByEntity.set(binding.entity, seen);
      }
      if (seen.has(binding.id)) continue;
      seen.add(binding.id);
      let list = onlyIdsByEntity.get(binding.entity);
      if (!list) {
        list = [];
        onlyIdsByEntity.set(binding.entity, list);
      }
      list.push(binding.id);
    }
  }
  async function readChunkedByTeamAndOptionalIds<Row>(
    entity: TeamLabelEnvelopeBindingV1['entity'],
    query: (teamChunk: readonly string[], idChunk?: readonly string[]) => Promise<Row[]>,
  ): Promise<Row[]> {
    if (onlyIdsByEntity) {
      const entityIds = onlyIdsByEntity.get(entity);
      if (!entityIds || entityIds.length === 0) return [];
      const rows: Row[] = [];
      const idReserve = Math.min(entityIds.length, 450);
      for (const teamChunk of portableQueryChunks({ values: uniqueTeamIds, bindingsPerValue: 1, fixedBindings: 4 + idReserve })) {
        for (const idChunk of portableQueryChunks({ values: entityIds, bindingsPerValue: 1, fixedBindings: 4 + teamChunk.length })) {
          rows.push(...await query(teamChunk, idChunk));
        }
      }
      return rows;
    }
    const rows: Row[] = [];
    for (const teamChunk of portableQueryChunks({ values: uniqueTeamIds, bindingsPerValue: 1, fixedBindings: 4 })) {
      rows.push(...await query(teamChunk));
    }
    return rows;
  }
  const groups = await readChunkedByTeamAndOptionalIds('team_group', (teamChunk, idChunk) =>
    tx.teamGroup.findMany({
      where: { teamId: { in: [...teamChunk] }, ...(idChunk ? { id: { in: [...idChunk] } } : {}) },
      select: { id: true, teamId: true, name: true, description: true },
    }),
  );
  const resources = await readChunkedByTeamAndOptionalIds('team_credential_resource', (teamChunk, idChunk) =>
    tx.teamCredentialResource.findMany({
      where: {
        teamId: { in: [...teamChunk] },
        ...(idChunk ? { id: { in: [...idChunk] } } : {}),
      },
      select: { id: true, teamId: true, displayName: true },
    }),
  );
  const keys = await readChunkedByTeamAndOptionalIds('team_credential_external_api_key', (teamChunk, idChunk) =>
    tx.teamCredentialExternalApiKey.findMany({
      where: {
        resource: { teamId: { in: [...teamChunk] } },
        ...(idChunk ? { id: { in: [...idChunk] } } : {}),
      },
      select: {
        id: true,
        label: true,
        resource: { select: { teamId: true } },
      },
    }),
  );
  const pools = await readChunkedByTeamAndOptionalIds('machine_pool', (teamChunk, idChunk) =>
    tx.machinePool.findMany({
      where: { teamId: { in: [...teamChunk] }, ...(idChunk ? { id: { in: [...idChunk] } } : {}) },
      select: {
        id: true,
        teamId: true,
        accountId: true,
        name: true,
        description: true,
      },
    }),
  );
  return [
    ...groups.flatMap((row) =>
      (['name', 'description'] as const).map((field) => ({
        binding: { entity: 'team_group' as const, field, id: row.id },
        teamId: row.teamId,
        serialized: row[field],
      })),
    ),
    ...resources.map((row) => ({
      binding: {
        entity: 'team_credential_resource' as const,
        field: 'displayName' as const,
        id: row.id,
      },
      teamId: row.teamId!,
      serialized: row.displayName,
    })),
    ...keys.map((row) => ({
      binding: {
        entity: 'team_credential_external_api_key' as const,
        field: 'label' as const,
        id: row.id,
      },
      teamId: row.resource.teamId!,
      serialized: row.label,
    })),
    ...pools.flatMap((row) =>
      (['name', 'description'] as const).map((field) => ({
        binding: { entity: 'machine_pool' as const, field, id: row.id },
        teamId: row.teamId!,
        serialized: row[field],
        extraAudienceAccountId: row.accountId,
      })),
    ),
  ];
}

const POSSIBLE_LABEL_ENVELOPE = { startsWith: '{' } as const;

/** A membership can only owe a repair if one of its label sources holds an envelope, or if it shares names of its usage. */
export async function hasTeamLabelEnvelopeRepairCandidatesInTx(tx: Tx, accountId: string): Promise<boolean> {
  const namedLabel = { OR: [{ name: POSSIBLE_LABEL_ENVELOPE }, { description: POSSIBLE_LABEL_ENVELOPE }] };
  return (await tx.teamMembership.findFirst({
    where: {
      accountId,
      ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE,
      OR: [
        SHARES_USAGE_NAMES_WHERE,
        { team: { OR: [
          { groups: { some: namedLabel } },
          { machinePools: { some: namedLabel } },
          { credentialResources: { some: { OR: [
            { displayName: POSSIBLE_LABEL_ENVELOPE },
            { externalApiKeys: { some: { label: POSSIBLE_LABEL_ENVELOPE } } },
          ] } } },
        ] } },
      ],
    },
    select: { id: true },
  })) !== null;
}

/** Writers admit and serialize the full roster. Read only the member's envelope and current fingerprints. */
function projectOwedTeamLabel(
  serialized: string | null,
  actorAccountId: string,
  ready: ReadonlyMap<string, string>,
  extraAccountId: string | undefined,
  extraFingerprint: string | undefined,
) {
  const expected = ready.size + Number(extraFingerprint !== undefined);
  if (!expected || !serialized?.startsWith(POSSIBLE_LABEL_ENVELOPE.startsWith)) return null;
  let stored: PrivateLabelStoredV1 | null;
  try {
    stored = JSON.parse(serialized) as PrivateLabelStoredV1 | null;
  } catch {
    return null;
  }
  if (stored?.content?.t !== 'encrypted' || !Array.isArray(stored.recipients)) return null;
  let actorEnvelope: PrivateLabelStoredV1['recipients'][number]['envelope'] | undefined;
  let prepared = 0;
  for (const recipient of stored.recipients) {
    if (!recipient?.envelope) continue;
    const { accountId, envelope } = recipient;
    if (accountId === actorAccountId) actorEnvelope = envelope;
    const fingerprint = accountId === extraAccountId ? extraFingerprint : ready.get(accountId);
    if (fingerprint !== undefined && envelope.recipientContentPublicKeyFingerprint === fingerprint) prepared++;
  }
  if (!actorEnvelope || prepared >= expected) return null;
  const projected = PrivateLabelReadV1Schema.safeParse({
    content: { t: 'encrypted', c: stored.content.c },
    recipientEnvelope: {
      encryptedDataKey: actorEnvelope.encryptedDataKey,
      recipientContentPublicKeyFingerprint: actorEnvelope.recipientContentPublicKeyFingerprint,
    },
  });
  return projected.success ? projected.data : null;
}

function readTeamLabelRepairFingerprints(accountsById: ReadonlyMap<string, ResourceRecipientAccountRow>) {
  return new Map([...accountsById].flatMap(([id, account]) => {
    const binding = readResourceRecipientEnvelopeBinding(account);
    return binding ? [[id, binding.fingerprint] as const] : [];
  }));
}

/** Discover only encrypted labels this current member can open and whose current audience needs envelopes. */
export async function readTeamLabelEnvelopeWorkInTx(
  tx: Tx,
  actorAccountId: string,
  authentication?: TeamOperationAuthenticationContext,
): Promise<TeamLabelEnvelopeWorkV1> {
  const teamIds = await eligibleTeams(tx, actorAccountId, authentication);
  if (!teamIds.length) return { teams: [] };
  const rows = await readStoredTeamLabelsInTx(tx, teamIds);
  if (rows.every(row => row.serialized === null)) return { teams: [] };
  const { memberIdsByTeam, accountsById } = await readTeamResourceRecipientAccountsInTx(
    tx, teamIds, rows.flatMap(row => row.extraAudienceAccountId ?? []),
  );
  const candidates = readTeamLabelRepairFingerprints(accountsById);
  const readyByTeam = new Map([...memberIdsByTeam].map(([teamId, ids]) => [
    teamId, new Map(ids.flatMap(id => {
      const fingerprint = candidates.get(id);
      return fingerprint === undefined ? [] : [[id, fingerprint] as const];
    })),
  ]));
  const memberSetsByTeam = new Map([...memberIdsByTeam].map(([teamId, ids]) => [teamId, new Set(ids)]));
  const supporterEnabled = [...accountsById.values()].some((account) => account.supporterRing === true)
    && await isServerFeatureEnabledForHome("supporter", { tx });
  const projected = new Map<string, Census[number]>();
  const projectRecipient = (id: string) => {
    const existing = projected.get(id);
    if (existing) return existing;
    const account = accountsById.get(id);
    if (!account) return undefined;
    const recipient = projectStoredResourceRecipientEnvelopeCensusV1(account, null, supporterEnabled);
    projected.set(id, recipient);
    return recipient;
  };

  const byTeam = new Map<string, TeamLabelEnvelopeWorkV1['teams'][number]['labels']>();
  for (const row of rows) {
    const ready = readyByTeam.get(row.teamId);
    if (!ready) continue;
    const extraId = row.extraAudienceAccountId && !memberSetsByTeam.get(row.teamId)?.has(row.extraAudienceAccountId)
      ? row.extraAudienceAccountId : undefined;
    const extraFingerprint = extraId === undefined ? undefined : candidates.get(extraId);
    const label = projectOwedTeamLabel(row.serialized, actorAccountId, ready, extraId, extraFingerprint);
    if (!label) continue;
    const ids = extraId !== undefined && extraFingerprint !== undefined ? [extraId, ...ready.keys()] : [...ready.keys()];
    const recipients: Census = ids.flatMap(id => projectRecipient(id) ?? []);
    const labels = byTeam.get(row.teamId) ?? [];
    labels.push({ binding: row.binding, label, recipients });
    byTeam.set(row.teamId, labels);
  }
  return { teams: [...byTeam].map(([teamId, labels]) => ({ teamId, labels })) };
}

function labelBindingKey(binding: TeamLabelEnvelopeBindingV1): string {
  return `${binding.entity}\u0000${binding.field}\u0000${binding.id}`;
}

/** Compare-and-swap so a concurrent ordinary save (already validated against the full audience) always wins. */
async function writeRepairedLabelInTx(
  tx: Tx,
  binding: TeamLabelEnvelopeBindingV1,
  prior: string,
  next: string,
) {
  switch (binding.entity) {
    case 'team_group':
      return (
        await tx.teamGroup.updateMany({
          where: { id: binding.id, [binding.field]: prior },
          data: { [binding.field]: next },
        })
      ).count;
    case 'team_credential_resource':
      return (
        await tx.teamCredentialResource.updateMany({
          where: { id: binding.id, displayName: prior },
          data: { displayName: next },
        })
      ).count;
    case 'team_credential_external_api_key':
      return (
        await tx.teamCredentialExternalApiKey.updateMany({
          where: { id: binding.id, label: prior },
          data: { label: next },
        })
      ).count;
    case 'machine_pool':
      return (
        await tx.machinePool.updateMany({
          where: { id: binding.id, [binding.field]: prior },
          data: { [binding.field]: next },
        })
      ).count;
  }
}

/**
 * A current member who already holds a label's key may distribute it to the current audience; it can
 * never change ciphertext, replace a working wrap, or seal to a departed or non-member Account.
 */
export async function repairTeamLabelEnvelopesInTx(
  tx: Tx,
  actorAccountId: string,
  input: TeamLabelEnvelopeRepairsV1,
  authentication?: TeamOperationAuthenticationContext,
): Promise<
  'ready' | 'team_forbidden' | 'invalid_team_input' | 'team_conflict'
> {
  await acquireTeamMutationAccountAdmissionInTx(tx, {
    teamId: input.teamId,
    accountIds: [actorAccountId],
    discussions: 'unchanged',
  });
  await acquireTeamMutationLockInTx(tx, input.teamId);
  if (
    !(await eligibleTeams(tx, actorAccountId, authentication, [input.teamId]))
      .length
  )
    return 'team_forbidden';
  const rows = await readStoredTeamLabelsInTx(
    tx,
    [input.teamId],
    input.labels.map((item) => item.binding),
  );
  const { memberIdsByTeam, accountsById: recipientsById } =
    await readTeamResourceRecipientAccountsInTx(
      tx,
      [input.teamId],
      rows.flatMap(row => row.extraAudienceAccountId ?? []),
    );
  const candidates = readTeamLabelRepairFingerprints(recipientsById);
  const teamAudience = memberIdsByTeam.get(input.teamId) ?? [];
  const teamAudienceSet = new Set(teamAudience);
  const rowsByBinding = new Map(rows.map((row) => [labelBindingKey(row.binding), row]));
  const writes: { row: StoredTeamLabel; prior: string; next: string }[] = [];
  for (const item of input.labels) {
    const row = rowsByBinding.get(labelBindingKey(item.binding));
    if (!row?.serialized) return 'team_conflict';
    const parsed = parsePrivateLabelStoredV1(row.serialized);
    if (
      parsed.kind !== 'current' ||
      parsed.stored.content.t !== 'encrypted' ||
      item.label.content.t !== 'encrypted' ||
      parsed.stored.content.c !== item.label.content.c
    )
      return 'team_conflict';
    if (
      !parsed.stored.recipients.some(
        (recipient) => recipient.accountId === actorAccountId,
      )
    )
      return 'team_forbidden';
    const expectedRecipientAccountIds =
      row.extraAudienceAccountId &&
      !teamAudienceSet.has(row.extraAudienceAccountId)
        ? [row.extraAudienceAccountId, ...teamAudience]
        : teamAudience;
    const envelopes = toEnvelopeRows(item.label);
    if (
      !envelopes ||
      readRequiredResourceRecipientEnvelopeRejectionV1({
        expectedRecipientAccountIds: expectedRecipientAccountIds.filter(id => candidates.has(id)),
        envelopes,
        recipientsById,
      })
    ) {
      return 'invalid_team_input';
    }
    // Admission established the submitted fingerprints are current; members cannot replace existing current wraps.
    const priorRecipientsById = new Map(
      parsed.stored.recipients.map((recipient) => [
        recipient.accountId,
        recipient,
      ]),
    );
    const recipients = item.label.recipients.map((recipient) => {
      const priorRecipient = priorRecipientsById.get(recipient.accountId);
      return priorRecipient?.envelope.recipientContentPublicKeyFingerprint ===
        recipient.envelope.recipientContentPublicKeyFingerprint
        ? priorRecipient
        : recipient;
    });
    // Keep an admitted E2EE member's existing wrap while their binding is unavailable.
    for (const id of expectedRecipientAccountIds) {
      const prior = priorRecipientsById.get(id);
      if (prior && !candidates.has(id) && recipientsById.get(id)?.encryptionMode === 'e2ee') recipients.push(prior);
    }
    // Another client may already have finished this repair. Identical wraps
    // are unchanged even if the submitted audience is in a different order.
    if (
      recipients.length === parsed.stored.recipients.length &&
      recipients.every(
        (recipient) => priorRecipientsById.get(recipient.accountId) === recipient,
      )
    ) {
      continue;
    }
    writes.push({
      row,
      prior: row.serialized,
      next: serializePrivateLabelStoredV1({ ...item.label, recipients }),
    });
  }
  // No content or revision is minted by repair; a lost compare-and-swap leaves the newer save in place.
  let teamChanged = false;
  const changedPools = new Map<string, string>();
  for (const write of writes) {
    if (
      !(await writeRepairedLabelInTx(
        tx,
        write.row.binding,
        write.prior,
        write.next,
      ))
    )
      continue;
    if (write.row.binding.entity === 'machine_pool')
      changedPools.set(write.row.binding.id, write.row.extraAudienceAccountId!);
    else teamChanged = true;
  }
  if (teamChanged) await publishTeamChangedInTx(tx, { teamId: input.teamId, discussions: 'unchanged' });
  if (changedPools.size > 0) {
    const teamPoolAudience = await readTeamResourcePublicationAudienceInTx(tx, input.teamId);
    const teamPoolAudienceSet = new Set(teamPoolAudience);
    for (const [poolId, accountId] of changedPools) {
      await markAccountsChanged(tx, {
        accountIds: teamPoolAudienceSet.has(accountId)
          ? teamPoolAudience
          : [accountId, ...teamPoolAudience],
        kind: 'machinePool',
        entityId: poolId,
      });
    }
  }
  return 'ready';
}
