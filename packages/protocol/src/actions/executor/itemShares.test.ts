import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createAccountPqCurrentBindingSigningInput } from '../../crypto/accountPqCurrentBinding.js';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '../../crypto/accountPqEnrollment.js';
import { computeContentPublicKeyFingerprint } from '../../machines/identity/contentPublicKeyFingerprint.js';
import type { InternalTaskActionOutput } from '../internalTaskActions.js';
import { createActionExecuteFailureError } from '../actionExecutionResult.js';
import { ENCRYPTED_DATA_KEY_ENVELOPE_SUITES, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { admitFolderPressRecipientsV1, splitFolderAudienceV1 } from './artifactShares.js';
import { executeDeploymentAction } from './deploymentAction.js';
import { executeItemShareActionV1, type ItemShareRecordHost } from './itemShares.js';
import { dispatchMachineManaged } from './machine/managed.js';
import { admitArtifactRecipientsV1 } from '../../artifacts/artifactRecipientKeyPreparationV1.js';
import { openArtifactSealedHeaderV1 } from '../../artifacts/artifactSealedForV1.js';
import { projectSourceOwnerShareIdV1, projectSourceShareIdV1 } from '../../artifacts/artifactProjectSourceV1.js';
import { environmentDeployersShareIdV1, PROJECT_MEMBERS_DEPLOY_V1 } from '../../deployments/deploymentEnvironmentDeployerV1.js';
import { admitItemRecipientsV1, admitSharedFolderRecipientsV1, createItemShareStoreV1, type ItemShareAudienceV1, type ItemSharesV1 } from '../../teams/itemShareRecordV1.js';

const audience = (accountIds: string[] = [], teamIds: string[] = []): ItemShareAudienceV1 => ({ accountIds, teamIds, groupIds: [] });
const refusal = (errorCode: string) => ({ ok: false, errorCode, error: errorCode });

/** A Home and the sharer's record, with one shared list of what happened in which order. */
function world(options: Readonly<{ recorded?: ItemShareAudienceV1; mode?: 'plain' | 'needs_key'; home?: () => unknown; failRead?: true; damaged?: true; failWrite?: number }> = {}) {
  let value: unknown = options.recorded ? { v: 1, kind: 'item_shares', itemKind: 'saved_secret', items: [{ id: 'secret', audience: options.recorded }] } : options.damaged ? { damaged: true } : null;
  let version = 0; let writes = 0;
  const events: string[] = [];
  const store = createItemShareStoreV1('saved_secret', {
    read: async () => { if (options.failRead) throw new Error('offline'); return { value: structuredClone(value), version }; },
    compareAndSet: async next => {
      if (++writes === options.failWrite) throw new Error('offline');
      events.push('record'); value = structuredClone(next); return { success: true, version: ++version };
    },
  });
  const host: ItemShareRecordHost = options.mode ? { mode: options.mode } : { mode: 'e2ee', accountId: 'me', store };
  const callHome = async () => { events.push('home'); return await options.home?.() ?? { resourceId: 'secret', revision: 2 }; };
  return { events, create: (next: ItemShareAudienceV1) => executeItemShareActionV1({ actionId: 'secrets.shared.create', openRecord: async () => host, callHome,
      input: { resourceId: 'secret', displayName: 'Key', kind: 'token', encryptionMode: 'plain', storedContent: { t: 'plain', v: { v: 1, name: 'Key', kind: 'token', value: 'value' } },
        accountGrants: next.accountIds, teamGrants: next.teamIds, groupGrants: next.groupIds } }),
    recorded: async () => (await store.read()).items.find(item => item.id === 'secret')?.audience ?? null,
    grant: (next: ItemShareAudienceV1, more: object = {}) => executeItemShareActionV1({ actionId: 'secrets.shared.grants.set', openRecord: async () => host,
      input: { resourceId: 'secret', expectedRevision: 1, accountGrants: next.accountIds, teamGrants: next.teamIds, groupGrants: next.groupIds, ...more }, callHome }) };
}

describe('recording whom an item is shared with', () => {
  it('removes a person before and adds one after the Home answered', async () => {
    const added = world();
    await added.grant(audience(['ada']));
    expect(added.events).toEqual(['home', 'record']);
    expect(await added.recorded()).toEqual(audience(['ada']));

    const removed = world({ recorded: audience(['ada', 'bob']) });
    await removed.grant(audience(['ada']));
    expect(removed.events).toEqual(['record', 'home']);
    expect(await removed.recorded()).toEqual(audience(['ada']));
  });

  it('restores the record after a refusal and keeps the narrower one while the outcome is unknown', async () => {
    const refused = world({ recorded: audience(['ada', 'bob']), home: () => refusal('forbidden') });
    await expect(refused.grant(audience(['ada', 'zoe']))).resolves.toMatchObject({ errorCode: 'forbidden' });
    expect(await refused.recorded()).toEqual(audience(['ada', 'bob']));

    const unknown = world({ recorded: audience(['ada', 'bob']), home: () => refusal('outcome_unknown') });
    await expect(unknown.grant(audience(['ada', 'zoe']))).resolves.toMatchObject({ errorCode: 'outcome_unknown' });
    expect(await unknown.recorded()).toEqual(audience(['ada']));
  });

  it('changes nothing when the record can\'t be read, and keeps the share when only its record fails', async () => {
    const unread = world({ failRead: true });
    await expect(unread.grant(audience(['ada']))).resolves.toMatchObject({ ok: false, errorCode: 'share_record_unavailable' });
    expect(unread.events).toEqual([]);

    const unwritten = world({ failWrite: 1 });
    await expect(unwritten.grant(audience(['ada']))).resolves.toEqual({ resourceId: 'secret', revision: 2 });
    expect(await unwritten.recorded()).toBeNull();
  });

  it('records a Home-managed secret an encrypted Account shares', async () => {
    const w = world();
    await w.create(audience(['ada']));
    expect(await w.recorded()).toEqual(audience(['ada']));
  });

  it('ends a share, but adds nobody, while the record is damaged', async () => {
    const w = world({ damaged: true });
    await expect(w.grant(audience(['ada']))).resolves.toMatchObject({ errorCode: 'share_record_unavailable' });
    expect(w.events).toEqual([]);
    await expect(w.grant(audience())).resolves.toEqual({ resourceId: 'secret', revision: 2 });
    expect(w.events).toEqual(['home']);
  });

  it('shares without a record for a Plain Account and on a device without the key', async () => {
    for (const mode of ['plain', 'needs_key'] as const) {
      const w = world({ mode });
      await expect(w.grant(audience(['ada']))).resolves.toEqual({ resourceId: 'secret', revision: 2 });
      expect(w.events).toEqual(['home']);
    }
  });

  it('leaves the audience alone when only automation use changes', async () => {
    const w = world({ recorded: audience(['ada']) });
    await w.grant(audience(), { automationScope: { grant: { kind: 'account', accountId: 'ada' }, allowed: true } });
    expect(w.events).toEqual(['home']);
    expect(await w.recorded()).toEqual(audience(['ada']));
  });
});

describe('recording the owner’s choice to let a Team create computers', () => {
  it('archives an Account preset when the share record service cannot be opened', async () => {
    const preset = {
      id: 'my-preset', homeId: 'home', revision: 1,
      owner: { kind: 'account', accountId: 'owner' },
      contentEncryptionMode: 'e2ee', content: { t: 'encrypted', c: Buffer.alloc(64, 1).toString('base64') },
      recipients: [], controller: { machineId: 'controller', installationId: 'install' },
    };
    const saved = { kind: 'saved', preset: { ...preset, revision: 2, archivedAt: 2 } };
    const result = await dispatchMachineManaged({
      actionId: 'machines.presets.archive',
      admittedInput: { id: preset.id, homeId: preset.homeId, expectedRevision: preset.revision },
      ctx: { surface: 'cli', authority: 'present_user' },
      openRecord: async () => { throw new Error('Account KV unavailable'); },
      deps: {
        machinePresetAction: async request => request.actionId === 'machines.presets.get'
          ? { kind: 'found', preset } : saved,
      },
      isDeferredApprovalResult: () => false,
      retireOpenManagedDeleteApprovals: async () => {},
    });
    expect(result).toEqual({ ok: true, result: saved });
  });

  it.each(['e2ee', 'plain'] as const)('uses the preset Action press for %s update and archive', async mode => {
    const events: string[] = [];
    let value: unknown = null;
    let failWrite = false;
    let failRead = false;
    let unreadable = false;
    const store = createItemShareStoreV1('machine_preset', {
      read: async () => {
        if (failRead) throw new Error('KV read unavailable');
        return { value: unreadable ? { damaged: true } : value, version: 1 };
      },
      compareAndSet: async next => {
        events.push('record');
        if (failWrite) throw new Error('KV write unavailable');
        value = next;
        return { success: true, version: 2 };
      },
    });
    let enabled = false;
    let opening: 'success' | 'unavailable' | 'wrong-team' = 'success';
    const preset = { id: 'my-preset', homeId: 'home',
      owner: { kind: 'team' as const, teamId: 'this-team' },
      contentEncryptionMode: 'e2ee' as const, content: { t: 'encrypted' as const, c: Buffer.alloc(64, 1).toString('base64') },
      recipients: [], controller: { machineId: 'controller', installationId: 'install' } };
    const call = (actionId: 'machines.presets.create' | 'machines.presets.update' | 'machines.presets.archive',
      patch?: { teamAcquireDelegated: boolean }) =>
      dispatchMachineManaged({
        actionId,
        admittedInput: actionId === 'machines.presets.create'
          ? { ...preset, teamAcquireDelegated: true, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false }
          : { id: preset.id, homeId: preset.homeId, expectedRevision: 1, ...(patch ? { patch } : {}) },
        ctx: { surface: 'cli', authority: 'present_user' },
        openRecord: async () => mode === 'plain' ? { mode } : { mode, store, accountId: 'owner' },
        deps: {
          machinePresetAction: async request => {
            if (request.actionId === 'machines.presets.get') return { kind: 'found', preset: { ...preset, revision: 1 } };
            events.push('home');
            enabled = actionId === 'machines.presets.create' || patch?.teamAcquireDelegated === true;
            return { kind: 'saved', preset: { ...preset, revision: 1, teamAcquireDelegated: enabled } };
          },
          machinePresetOpen: async () => {
            if (opening === 'unavailable') throw new Error('Preset unavailable');
            return opening === 'wrong-team' ? [] : [{ kind: 'opened', presetId: preset.id, content: { v: 1, name: 'Preset' } }];
          },
        },
        isDeferredApprovalResult: () => false,
        retireOpenManagedDeleteApprovals: async () => {},
      });
    const recorded = async () => (await store.read()).items;
    await expect(call('machines.presets.update', { teamAcquireDelegated: true })).resolves.toMatchObject({ ok: true });
    expect(enabled).toBe(true);
    expect(events.splice(0)).toEqual(mode === 'plain' ? ['home'] : ['home', 'record']);
    expect(await recorded()).toEqual(mode === 'plain' ? [] : [{ id: preset.id, audience: audience([], ['this-team']) }]);

    await call('machines.presets.update', { teamAcquireDelegated: false });
    expect(events.splice(0)).toEqual(mode === 'plain' ? ['home'] : ['record', 'home']);
    expect(await recorded()).toEqual([]);
    await call('machines.presets.update', { teamAcquireDelegated: true });
    events.splice(0);
    if (mode === 'e2ee') {
      failRead = true;
      await expect(call('machines.presets.archive')).resolves.toMatchObject({
        ok: false, errorCode: 'share_record_unavailable',
        details: { actionId: 'machines.presets.archive', resourceId: preset.id },
      });
      expect(events).toEqual([]);
      failRead = false;
      expect(await recorded()).toEqual([{ id: preset.id, audience: audience([], ['this-team']) }]);
    }
    await expect(call('machines.presets.archive')).resolves.toMatchObject({ ok: true });
    expect(events).toEqual(mode === 'plain' ? ['home'] : ['record', 'home']);
    expect(await recorded()).toEqual([]);
    if (mode === 'e2ee') {
      for (const reason of ['unavailable', 'wrong-team'] as const) {
        opening = reason;
        await expect(call('machines.presets.update', { teamAcquireDelegated: true })).resolves.toMatchObject({
          ok: false, errorCode: 'share_again_required', effectAttempted: true,
        });
        expect(enabled).toBe(true);
        expect(await recorded()).toEqual([]);
      }
      await expect(call('machines.presets.create')).resolves.toMatchObject({
        ok: false, errorCode: 'share_again_required', effectAttempted: true,
      });
      expect(await recorded()).toEqual([]);

      opening = 'success';
      failWrite = true;
      const unfinished = { ok: false, errorCode: 'share_again_required', effectAttempted: true };
      await expect.soft(call('machines.presets.update', { teamAcquireDelegated: true })).resolves.toMatchObject(unfinished);
      expect(enabled).toBe(true);
      expect(await recorded()).toEqual([]);

      failWrite = false;
      await expect(call('machines.presets.update', { teamAcquireDelegated: true })).resolves.toMatchObject({ ok: true });
      unreadable = true;
      failWrite = true;
      await expect.soft(call('machines.presets.update', { teamAcquireDelegated: false })).resolves.toMatchObject(unfinished);
      expect(enabled).toBe(false);
      unreadable = false;
      expect(await recorded()).toEqual([{ id: preset.id, audience: audience([], ['this-team']) }]);
      failWrite = false;
      await expect(call('machines.presets.update', { teamAcquireDelegated: false })).resolves.toMatchObject({ ok: true });
      expect(await recorded()).toEqual([]);
    }
  });
});

const empty = { v: 1 as const, kind: 'item_shares' as const, itemKind: 'artifact' as const, items: [] };

/** The people a placement or move names as new, in the result that also names them to whoever pressed. */
const gains = (...people: readonly string[]) => () => ({ accessGained: people.map(accountId => ({ accountId, displayName: accountId })) });

/** The owner's record of shared documents. */
function documents(options: Readonly<{ recorded?: Partial<ItemSharesV1>; mode?: 'plain' | 'needs_key'; home?: () => unknown; damaged?: true }> = {}) {
  let value: unknown = options.damaged ? { damaged: true } : { ...empty, ...options.recorded };
  let version = 0;
  const events: string[] = [];
  const store = createItemShareStoreV1('artifact', {
    read: async () => ({ value: structuredClone(value), version }),
    compareAndSet: async next => { events.push('record'); value = structuredClone(next); return { success: true, version: ++version }; },
  });
  let delivered: ItemSharesV1 | undefined;
  return { events, delivered: () => delivered!, recorded: () => value as ItemSharesV1,
    press: (actionId: Parameters<typeof executeItemShareActionV1>[0]['actionId'], input: unknown) => executeItemShareActionV1({ actionId, input,
      openRecord: async () => options.mode ? { mode: options.mode } : { mode: 'e2ee', accountId: 'me', store },
      callHome: async shares => { events.push('home'); delivered = shares; return await options.home?.() ?? { ok: 'saved' }; } }) };
}
const account = (accountId: string) => ({ kind: 'account' as const, accountId });

describe('recording whom a Task is shared with', () => {
  const scope = { serverId: 'home', accountId: 'me' };
  const id = JSON.stringify(['me', 'task']);
  function tasks(recorded: readonly string[] = [], home: () => InternalTaskActionOutput = () => ({ status: 'access', ownerAccountId: 'me', taskId: 'task', access: 'owner', grants: [] })) {
    let value: unknown = { ...empty, itemKind: 'task', items: recorded.length ? [{ id, audience: audience(recorded) }] : [] };
    const events: string[] = [];
    let delivered: ItemSharesV1 | undefined;
    const store = createItemShareStoreV1('task', { read: async () => ({ value: structuredClone(value), version: 0 }),
      compareAndSet: async next => { events.push('record'); value = structuredClone(next); return { success: true, version: 1 }; } });
    return { events, delivered: () => delivered!, recorded: () => (value as ItemSharesV1).items, damage: () => { value = { damaged: true }; },
      press: (actionId: Parameters<typeof executeItemShareActionV1>[0]['actionId'], input: object) => executeItemShareActionV1({ actionId, input: { scope, taskId: 'task', ...input },
        openRecord: async itemKind => { expect(itemKind).toBe('task'); return { mode: 'e2ee', accountId: 'me', store }; },
        callHome: async shares => { events.push('home'); delivered = shares; return home(); } }) };
  }
  const allows = (shares: ItemSharesV1, recordId = id) => ['ada', 'bob'].filter(admitItemRecipientsV1(shares, recordId));

  it('adds a person after the Home accepted, and takes one out before the Home is asked', async () => {
    const w = tasks(['ada']);
    await w.press('tasks.internal.share', { principal: account('bob'), accessLevel: 'view' });
    expect(w.events).toEqual(['home', 'record']);
    expect(allows(w.delivered())).toEqual(['ada', 'bob']);
    await w.press('tasks.internal.unshare', { ownerAccountId: 'me', principal: account('ada') });
    expect(w.events).toEqual(['home', 'record', 'record', 'home']);
    expect(w.recorded()).toEqual([{ id, audience: audience(['bob']) }]);
    // Somebody else's Task with the same id has an entry of its own.
    await w.press('tasks.internal.share', { ownerAccountId: 'eve', principal: account('ada'), accessLevel: 'view' });
    expect(w.recorded()).toEqual([{ id, audience: audience(['bob']) }, { id: JSON.stringify(['eve', 'task']), audience: audience(['ada']) }]);
  });

  it.each(['refused', 'failed', 'uncertain'] as const)('keeps the record truthful after a %s answer', async status => {
    const add = tasks(['ada'], () => ({ status, reason: 'task_access_forbidden' }));
    await add.press('tasks.internal.share', { principal: account('bob'), accessLevel: 'view' });
    expect(add.recorded()).toEqual([{ id, audience: audience(['ada']) }]);
    const remove = tasks(['ada'], () => ({ status, reason: 'task_access_forbidden' }));
    await remove.press('tasks.internal.unshare', { principal: account('ada') });
    // Nobody knows whether an uncertain removal happened, so the narrower record stays.
    expect(remove.recorded()).toEqual(status === 'uncertain' ? [] : [{ id, audience: audience(['ada']) }]);
  });

  it('sends keys again to the recorded people only, writes nothing and refuses while the record is damaged', async () => {
    const w = tasks(['ada'], () => ({ status: 'prepared', appliedRecipientAccountIds: [], skippedRecipientAccountIds: [] }));
    await w.press('tasks.internal.prepare', {});
    expect(w.events).toEqual(['home']);
    expect(allows(w.delivered())).toEqual(['ada']);
    w.damage();
    await expect(w.press('tasks.internal.prepare', {})).resolves.toMatchObject({ ok: false, errorCode: 'share_record_unavailable' });
    expect(w.events).toEqual(['home']);
  });
});
describe('recording whom a Discussion is shared with', () => {
  function discussions(recorded: readonly string[] = [], home: () => unknown = () => ({ ok: 'saved' })) {
    let value: unknown = { ...empty, itemKind: 'discussion', items: recorded.length ? [{ id: 'talk', audience: audience(recorded) }] : [] };
    const events: string[] = [];
    let delivered: ItemSharesV1 | undefined;
    const store = createItemShareStoreV1('discussion', { read: async () => ({ value: structuredClone(value), version: 0 }),
      compareAndSet: async next => { events.push('record'); value = structuredClone(next); return { success: true, version: 1 }; } });
    return { events, delivered: () => delivered, recorded: () => (value as ItemSharesV1).items,
      press: (actionId: Parameters<typeof executeItemShareActionV1>[0]['actionId'], input: object) => executeItemShareActionV1({ actionId, input,
        openRecord: async itemKind => { expect(itemKind).toBe('discussion'); return { mode: 'e2ee', accountId: 'me', store }; },
        callHome: async shares => { events.push('home'); delivered = shares; return home(); } }) };
  }
  const message = { localId: 'first', content: { v: 1, parts: [{ t: 'text', text: 'Ready?' }] } };
  const participants = [account('bob'), { kind: 'session', sessionId: 'run' }, account('ada')];

  it('records the people a new Discussion starts with under the id it got, and nobody after a refusal', async () => {
    const w = discussions([], () => ({ v: 1, serverId: 'home', discussion: { id: 'new-talk', title: 'Release' } }));
    await w.press('discussion.create', { creationLocalId: 'local', title: 'Release', firstMessage: message, participants });
    expect(w.events).toEqual(['home', 'record']);
    expect(w.recorded()).toEqual([{ id: 'new-talk', audience: audience(['ada', 'bob']) }]);
    const refused = discussions([], () => refusal('forbidden'));
    await refused.press('discussion.create', { creationLocalId: 'local', title: 'Release', firstMessage: message, participants });
    expect(refused.events).toEqual(['home']);
  });

  it('adds an invited person or Team after the Home accepted, and takes one out before it is asked', async () => {
    const w = discussions(['ada']);
    await w.press('discussion.invite', { discussionId: 'talk', participant: account('bob') });
    expect(w.events).toEqual(['home', 'record']);
    expect(['ada', 'bob', 'zoe'].filter(admitItemRecipientsV1(w.delivered()!, 'talk'))).toEqual(['ada', 'bob']);
    await w.press('discussion.access.grants.set', { discussionId: 'talk', principal: { kind: 'team', teamId: 'crew' }, accessLevel: 'view' });
    await w.press('discussion.participant.remove', { discussionId: 'talk', participant: account('ada') });
    await w.press('discussion.access.grants.remove', { discussionId: 'talk', principal: account('bob') });
    expect(w.events.slice(4)).toEqual(['record', 'home', 'record', 'home']);
    expect(w.recorded()).toEqual([{ id: 'talk', audience: audience([], ['crew']) }]);
  });

  it('records nothing for a Session or for a Discussion without named people', async () => {
    const w = discussions();
    await w.press('discussion.invite', { discussionId: 'talk', participant: { kind: 'session', sessionId: 'run' } });
    await w.press('discussion.create', { creationLocalId: 'local', title: 'Release', firstMessage: message });
    expect(w.events).toEqual(['home', 'home']);
    expect(w.delivered()).toBeUndefined();
  });
});

const allowed = (shares: ItemSharesV1, id: string, people: readonly string[]) => people.filter(admitItemRecipientsV1(shares, id));

describe('recording whom a document is shared with', () => {
  it('adds the chosen person to the ones already recorded, and hands the delivery both', async () => {
    const w = documents({ recorded: { items: [{ id: 'doc', audience: audience(['ada']) }] } });
    await w.press('artifact.access.grants.set', { artifactId: 'doc', principal: account('bob'), accessLevel: 'view' });
    expect(w.events).toEqual(['home', 'record']);
    expect(allowed(w.delivered(), 'doc', ['ada', 'bob', 'zoe'])).toEqual(['ada', 'bob']);
    expect(w.recorded().items).toEqual([{ id: 'doc', audience: audience(['ada', 'bob']) }]);

    await w.press('artifact.access.grants.remove', { artifactId: 'doc', principal: account('ada') });
    expect(w.events).toEqual(['home', 'record', 'record', 'home']);
    expect(allowed(w.delivered(), 'doc', ['ada', 'bob'])).toEqual(['bob']);
  });

  it('puts a removed person back after a thrown refusal, and records a share whose key was refused', async () => {
    const fail = (errorCode: string, effectAttempted?: true) => () => { throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode, ...(effectAttempted ? { effectAttempted } : {}) }); };
    const refused = documents({ recorded: { items: [{ id: 'doc', audience: audience(['ada']) }] }, home: fail('artifact_access_forbidden') });
    await expect(refused.press('artifact.access.grants.remove', { artifactId: 'doc', principal: account('ada') })).rejects.toMatchObject({ code: 'artifact_access_forbidden' });
    expect(refused.recorded().items).toEqual([{ id: 'doc', audience: audience(['ada']) }]);

    const saved = documents({ home: fail('recipient_key_unavailable', true) });
    await expect(saved.press('artifact.access.grants.set', { artifactId: 'doc', principal: account('ada'), accessLevel: 'view' })).rejects.toThrow();
    expect(saved.recorded().items).toEqual([{ id: 'doc', audience: audience(['ada']) }]);

    const interrupted = documents({ recorded: { items: [{ id: 'doc', audience: audience(['ada']) }] }, home: () => { throw new Error('socket closed'); } });
    await expect(interrupted.press('artifact.access.grants.remove', { artifactId: 'doc', principal: account('ada') })).rejects.toThrow('socket closed');
    expect(interrupted.recorded().items).toEqual([]);
  });

  it('records a placement with exactly the people it named, and forgets them before the item leaves', async () => {
    const w = documents({ home: gains('ada', 'boss'), recorded: { items: [{ id: 'doc', folderId: 'old', shown: ['carl'], audience: audience(['zoe']) }] } });
    await w.press('artifact.folders.shared.placement.set', { artifactId: 'doc', folderId: 'sub' });
    expect(w.events).toEqual(['record', 'home', 'record']);
    expect(w.recorded()).toEqual({ ...empty, items: [{ id: 'doc', folderId: 'sub', shown: ['ada', 'boss'], audience: audience(['zoe']) }] });
    expect(allowed(w.recorded(), 'doc', ['ada', 'boss', 'carl', 'member', 'zoe'])).toEqual(['ada', 'boss', 'zoe']);

    await w.press('artifact.folders.shared.placement.set', { artifactId: 'doc', folderId: null });
    expect(w.events.slice(3)).toEqual(['record', 'home']);
    expect(allowed(w.recorded(), 'doc', ['ada', 'zoe'])).toEqual(['zoe']);
  });

  it('reads the record for a preview, with the item already in its new folder, and saves nothing', async () => {
    const w = documents({ recorded: { items: [{ id: 'doc', folderId: 'old', shown: ['carl'], audience: audience() }], folders: [{ id: 'sub', audience: audience(['bob']) }] } });
    await w.press('artifact.folders.shared.placement.preview', { artifactId: 'doc', folderId: 'sub' });
    expect(w.events).toEqual(['home']);
    expect(allowed(w.delivered(), 'doc', ['bob', 'carl', 'eve'])).toEqual(['bob']);
    await w.press('artifact.folders.shared.placement.preview', { artifactId: 'doc', folderId: null });
    expect(w.events).toEqual(['home', 'home']);

    await expect(documents({ damaged: true }).press('artifact.folders.shared.placement.preview', { artifactId: 'doc', folderId: 'sub' }))
      .resolves.toMatchObject({ errorCode: 'share_record_unavailable' });
  });

  it('never changes what the owner recorded for a folder when something is placed or moved there', async () => {
    const folders = [{ id: 'own', audience: audience(['bob']) }, { id: 'sub', audience: audience(['cleo']) }];
    const w = documents({ home: gains('bob', 'eve'), recorded: { folders, items: [{ id: 'earlier', folderId: 'own', audience: audience() }] } });
    await w.press('artifact.folders.shared.placement.set', { artifactId: 'doc', folderId: 'own' });
    expect(w.recorded().folders).toEqual(folders);
    expect(w.recorded().items).toContainEqual({ id: 'doc', folderId: 'own', shown: ['eve'], audience: audience() });
    // The new person came with this one placement, so an item placed there earlier stays closed to them.
    expect(allowed(w.recorded(), 'earlier', ['bob', 'eve'])).toEqual(['bob']);

    await w.press('artifact.folders.shared.reparent', { folderId: 'sub', parentId: 'own' });
    expect(w.recorded().folders).toEqual([folders[0], { id: 'sub', parentId: 'own', shown: ['eve'], audience: audience(['cleo']) }]);
  });

  it('records the parent of a folder created inside another one, so a later share of the parent reaches its items', async () => {
    let id = 'new';
    const recorded = { items: [{ id: 'diary', folderId: 'private', audience: audience() }], folders: [{ id: 'top', audience: audience(['ada']) }] };
    const w = documents({ recorded, home: () => ({ id, name: 'New', parentId: 'top', projectKey: null, ownerAccountId: 'me', access: 'owner' }) });
    await w.press('artifact.folders.shared.create', { name: 'New', parentId: 'top' });
    expect(w.recorded().folders).toEqual([recorded.folders[0], { id: 'new', parentId: 'top', audience: audience() }]);

    // A new folder can't be one the record already knows, so nothing recorded moves below the parent.
    for (id of ['private', 'top', 'diary']) await w.press('artifact.folders.shared.create', { name: 'New', parentId: 'top' });
    expect(allowed(w.recorded(), 'diary', ['ada'])).toEqual([]);
    expect(w.recorded().folders).toHaveLength(2);
    await w.press('artifact.folders.shared.create', { name: 'Alone' });
    expect(w.recorded().folders).toHaveLength(2);
  });

  it('shares a folder with the items placed in it, and not with an item nobody placed there', async () => {
    const w = documents({ recorded: { items: [{ id: 'placed', folderId: 'sub', audience: audience() }, { id: 'private', audience: audience(['ada']) }],
      folders: [{ id: 'sub', parentId: 'top', audience: audience() }] } });
    await w.press('artifact.folders.shared.grants.set', { folderId: 'top', principal: account('bob'), accessLevel: 'view' });
    expect(allowed(w.delivered(), 'placed', ['bob', 'zoe'])).toEqual(['bob']);
    expect(allowed(w.delivered(), 'private', ['ada', 'bob'])).toEqual(['ada']);
    expect(admitSharedFolderRecipientsV1(w.delivered(), 'top')('bob')).toBe(true);
    await w.press('artifact.folders.shared.grants.remove', { folderId: 'top', principal: account('bob') });
    expect(w.events).toEqual(['home', 'record', 'record', 'home']);
    expect(allowed(w.recorded(), 'placed', ['bob'])).toEqual([]);
  });

  it('moves a folder with the people the move named, and takes one of them out again with the parent', async () => {
    const w = documents({ home: gains('ada', 'boss'),
      recorded: { items: [{ id: 'doc', folderId: 'sub', audience: audience() }], folders: [{ id: 'sub', parentId: 'old', audience: audience() }, { id: 'old', audience: audience(['zoe']) }] } });
    await w.press('artifact.folders.shared.reparent', { folderId: 'sub', parentId: 'new' });
    expect(w.events).toEqual(['record', 'home', 'record']);
    expect(allowed(w.recorded(), 'doc', ['ada', 'boss', 'zoe'])).toEqual(['ada', 'boss']);
    await w.press('artifact.folders.shared.grants.remove', { folderId: 'new', principal: account('ada') });
    expect(allowed(w.recorded(), 'doc', ['ada', 'boss'])).toEqual(['boss']);
  });

  it('still delivers to the chosen person where the record can\'t be held, and only ends shares while it is damaged', async () => {
    const keyless = documents({ mode: 'needs_key' });
    await keyless.press('artifact.access.grants.set', { artifactId: 'doc', principal: account('ada'), accessLevel: 'view' });
    expect(keyless.events).toEqual(['home']);
    expect(allowed(keyless.delivered(), 'doc', ['ada', 'bob'])).toEqual(['ada']);
    expect(keyless.delivered()).toMatchObject({ unread: true });

    const damaged = documents({ damaged: true });
    await expect(damaged.press('artifact.access.grants.set', { artifactId: 'doc', principal: account('ada'), accessLevel: 'view' }))
      .resolves.toMatchObject({ errorCode: 'share_record_unavailable' });
    await damaged.press('artifact.access.grants.remove', { artifactId: 'doc', principal: account('ada') });
    expect(damaged.events).toEqual(['home']);
    expect(damaged.delivered()).toMatchObject({ unread: true });
    const kept = documents();
    await kept.press('artifact.access.grants.set', { artifactId: 'doc', principal: account('ada'), accessLevel: 'view' });
    expect(kept.delivered()).not.toHaveProperty('unread');
  });
});

describe('whom a folder brings along', () => {
  const [bob, eve] = ['bob', 'eve'].map(accountId => ({ accountId, displayName: accountId }));
  const prepare = [{ artifactId: 'doc', recipientAccountIds: ['bob', 'eve'] }];
  const answer = { prepare, accessGained: [bob!, eve!] };
  const recorded = { ...empty, items: [{ id: 'doc', folderId: 'sub', audience: audience() }] };
  const byPerson: ItemSharesV1 = { ...recorded, folders: [{ id: 'sub', parentId: 'top', audience: audience() }, { id: 'top', audience: audience(['bob']) }] };
  const place = { artifactId: 'doc', folderId: 'sub' };

  it('is only who the record names in the owner\'s own folder; the others wait', () => {
    const split = { prepare, accessGained: [bob], accessWaiting: [eve] };
    expect(splitFolderAudienceV1(answer, place, byPerson)).toEqual(split);
    expect(splitFolderAudienceV1(answer, { folderId: 'sub', parentId: 'top' }, byPerson)).toEqual(split);
    // A Team in the record stands for everybody the Home names for it.
    expect(splitFolderAudienceV1(answer, place, { ...recorded, folders: [{ id: 'sub', audience: audience([], ['team']) }] })).toEqual(answer);
  });

  it('names nobody as waiting who already has access to every item of the moved folder', () => {
    const opensAll = [{ artifactId: 'doc', recipientAccountIds: ['bob'] }];
    expect(splitFolderAudienceV1({ ...answer, prepare: opensAll }, { folderId: 'sub', parentId: 'top' }, byPerson)).toEqual({ prepare: opensAll, accessGained: [bob] });
    // A preview comes before the Home prepares anything.
    expect(splitFolderAudienceV1({ accessGained: [bob!, eve!] }, place, byPerson)).toEqual({ accessGained: [bob], accessWaiting: [eve] });
  });

  it('is the Home\'s answer below somebody else\'s folder and where no record is kept', () => {
    expect(splitFolderAudienceV1({ ...answer, insideOthersFolder: true }, place, byPerson)).toEqual(answer);
    expect(splitFolderAudienceV1(answer, place, undefined)).toEqual(answer);
  });
});

describe('for whom a folder press delivers keys', () => {
  const shares: ItemSharesV1 = { ...empty, items: [{ id: 'own', audience: audience(['zoe']) }], folders: [{ id: 'folder', audience: audience() }] };
  const press = { actionId: 'artifact.folders.shared.grants.set' as const, gained: [], input: { folderId: 'folder', principal: account('bob'), accessLevel: 'view' } };
  const people = (census: { artifactId: string; callerDataEncryptionKey: string }, ownerAccountId?: string) =>
    ['bob', 'zoe'].filter(admitFolderPressRecipientsV1(shares, press, 'me')(census, { artifactId: census.artifactId, ...(ownerAccountId ? { ownerAccountId } : {}) }));
  const envelope = (tag: typeof ENCRYPTED_DATA_KEY_SELF_TAG | typeof ENCRYPTED_DATA_KEY_OTHER_TAG) =>
    Buffer.alloc(ENCRYPTED_DATA_KEY_ENVELOPE_SUITES[tag].bytes).fill(tag, 0, 1).toString('base64');

  it('lets the folder decide only for an item whose own header names another owner', () => {
    expect(people({ artifactId: 'theirs', callerDataEncryptionKey: envelope(ENCRYPTED_DATA_KEY_OTHER_TAG) }, 'them')).toEqual(['bob']);
    // Whatever owner the Home names, these follow the owner's entry for the item, and it names nobody from the folder.
    expect(people({ artifactId: 'own', callerDataEncryptionKey: envelope(ENCRYPTED_DATA_KEY_OTHER_TAG) }, 'me')).toEqual(['zoe']);
    expect(people({ artifactId: 'own', callerDataEncryptionKey: envelope(ENCRYPTED_DATA_KEY_OTHER_TAG) })).toEqual(['zoe']);
    expect(people({ artifactId: 'own', callerDataEncryptionKey: envelope(ENCRYPTED_DATA_KEY_SELF_TAG) }, 'them')).toEqual(['zoe']);
  });

  it('asks the person\'s own record whose Project somebody else\'s item in the folder belongs to', async () => {
    const listed = ['ada', 'stranger'];
    const opened = openArtifactSealedHeaderV1({ projectSource: { id: 'project', owner: { kind: 'team', teamId: 'studio' } },
      sealedFor: { artifactId: 'theirs', ownerAccountId: 'manager' } }, 'theirs')!;
    const recipients = await Promise.all(listed.map(async recipientAccountId => {
      const proof = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
        homeId: 'srv_folder-press', accountId: recipientAccountId, recoverySecret: randomBytes(32), randomBytes,
      });
      return { recipientAccountId, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null,
        signedXWingRecipient: proof, recipientEd25519Pk: proof.binding.ed25519Pk,
        contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(createAccountPqCurrentBindingSigningInput(proof.binding)),
        contentKey: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const },
      };
    }));
    const reached = async (record: object) => {
      const { admits } = await admitArtifactRecipientsV1({
        artifactId: 'theirs', ownerAccountId: 'manager', access: 'admin', encryptionMode: 'e2ee', dataEncryptionKey: 'key',
        callerDataEncryptionKey: envelope(ENCRYPTED_DATA_KEY_OTHER_TAG), recipients,
      }, {
        accountId: 'me', readOpenedItem: async () => ({ ...opened, privateDetails: null }),
        readRecorded: async () => admitFolderPressRecipientsV1({ ...empty, folders: [{ id: 'folder', audience: audience() }], ...record },
          { ...press, input: { ...press.input, principal: account('ada') } }, 'me') });
      return listed.filter(admits);
    };
    expect(await reached({ items: [{ id: projectSourceOwnerShareIdV1('project'), audience: audience(['me']) }] })).toEqual(['ada']);
    expect(await reached({ unread: true })).toEqual(['ada']);
    expect(await reached({})).toEqual(listed);
  });
});

describe('recording whom a Project is shared with', () => {
  const people = (accountIds: string[], teamIds: string[] = []) => [...accountIds.map(accountId => ({ kind: 'account' as const, accountId })),
    ...teamIds.map(teamId => ({ kind: 'team' as const, teamId }))].map(principal => ({ principal, level: 'view' as const }));
  const entry = (...accountIds: string[]) => ({ id: projectSourceShareIdV1('project'), audience: audience(accountIds) });
  const ownedBy = (accountIds: string[], teamIds: string[] = [], id = 'project') => ({ id: projectSourceOwnerShareIdV1(id), audience: audience(accountIds, teamIds) });
  const saved = (owner: object, id = 'project') => () => ({ ok: true, source: { id, owner }, canManage: true });
  const me = { kind: 'account', accountId: 'me' }, studio = { kind: 'team', teamId: 'studio' };
  function projects(items: ItemSharesV1['items'] = [], home: () => unknown = () => ({ ok: true, source: { id: 'project' }, canManage: true }), broken?: 'open' | 'save') {
    let value: unknown = { v: 1, kind: 'item_shares', itemKind: 'artifact', items };
    const events: string[] = [];
    const store = createItemShareStoreV1('artifact', { read: async () => ({ value: structuredClone(value), version: 0 }),
      compareAndSet: async next => { if (broken) throw new Error('offline'); events.push('record'); value = structuredClone(next); return { success: true, version: 1 }; } });
    let delivered: ItemSharesV1 | undefined;
    const press = (actionId: 'projects.sources.create' | 'projects.sources.update' | 'artifact.access.grants.set', input: object) => executeItemShareActionV1({ actionId, input,
      openRecord: async itemKind => { expect(itemKind).toBe('artifact'); if (broken === 'open') throw new Error('offline'); return { mode: 'e2ee', accountId: 'me', store }; },
      callHome: async shares => { events.push('home'); delivered = shares; return home(); } });
    return { events, delivered: () => delivered, items: () => (value as ItemSharesV1).items,
      create: (input: object) => press('projects.sources.create', { serverId: 'home', name: 'Shop', requestKey: 'key', ...input }),
      update: (patch: object) => press('projects.sources.update', { serverId: 'home', sourceId: 'project', expectedRevision: 1, patch }),
      grant: (input: object) => press('artifact.access.grants.set', input) };
  }

  it('replaces the audience, takes a person out before the Home is asked, and hands the delivery the new one', async () => {
    const w = projects([entry('ada', 'bob')]);
    await w.update({ audience: people(['ada', 'zoe']) });
    expect(w.events).toEqual(['record', 'home', 'record']);
    expect(w.items()).toEqual([entry('ada', 'zoe')]);
    expect(admitItemRecipientsV1(w.delivered()!, projectSourceShareIdV1('project'))('zoe')).toBe(true);
  });

  it('puts the audience back when the Home refuses the change', async () => {
    const w = projects([entry('ada', 'bob')], () => ({ ok: false, error: 'source_access_denied' }));
    await w.update({ audience: people(['zoe']) });
    expect(w.items()).toEqual([entry('ada', 'bob')]);
  });

  it('keeps the Team a Project was given to while its audience changes later', async () => {
    const w = projects([entry('ada')]);
    await w.update({ owner: { kind: 'team', teamId: 'studio' } });
    await w.update({ audience: people(['zoe']) });
    expect(w.items()).toHaveLength(2);
    expect(w.items()).toEqual(expect.arrayContaining([entry('zoe'), { id: projectSourceOwnerShareIdV1('project'), audience: audience([], ['studio']) }]));
  });

  it('records a new Project under the id it got, and nothing for a change that shares nothing', async () => {
    const w = projects();
    await w.create({ audience: people(['ada']) });
    expect(w.items()).toEqual([entry('ada'), ownedBy(['me'])]);
    const quiet = projects([entry('ada')]);
    await quiet.update({ name: 'Store' });
    expect(quiet.events).toEqual(['home']);
    expect(quiet.items()).toEqual([entry('ada')]);
  });

  it('records a personal Project as the person\'s own in the press that creates it, whatever owner the Home answers with', async () => {
    for (const owner of [undefined, me]) {
      const w = projects([], saved(studio));
      await w.create({ ...(owner ? { owner } : {}) });
      expect(w.items()).toEqual([ownedBy(['me'])]);
    }
    const refused = projects([], () => ({ ok: false, error: 'source_access_denied' }));
    await refused.create({});
    expect(refused.items()).toEqual([]);
  });

  it('replaces the person by the Team when they give the Project to it, and puts the person back when the Home refuses', async () => {
    const w = projects([ownedBy(['me'])], saved(studio));
    await w.update({ owner: studio });
    expect(w.items()).toEqual([ownedBy([], ['studio'])]);
    expect(admitItemRecipientsV1(w.delivered()!, projectSourceOwnerShareIdV1('project'))('zoe')).toBe(true);
    const refused = projects([ownedBy(['me'])], () => ({ ok: false, error: 'source_access_denied' }));
    await refused.update({ owner: studio });
    expect(refused.items()).toEqual([ownedBy(['me'])]);
  });

  it('adds an earlier Project of the person with its next save, and none that belongs to somebody else', async () => {
    const w = projects([], saved(me));
    await w.update({ name: 'Store' });
    expect(w.items()).toEqual([ownedBy(['me'])]);
    w.events.length = 0;
    await w.update({ name: 'Shop', owner: me });
    expect(w.events).toEqual(['home']);
    for (const home of [saved(studio), saved({ kind: 'account', accountId: 'zoe' }), saved(me, 'other')]) {
      const other = projects([], home);
      await other.update({ name: 'Store' });
      expect(other.items()).toEqual([]);
    }
  });

  it('creates and saves a Project of the person also when the record can\'t be opened or saved', async () => {
    for (const broken of ['open', 'save'] as const) {
      const w = projects([], saved(me), broken);
      await expect(w.create({})).resolves.toMatchObject({ ok: true });
      await expect(w.update({ name: 'Store' })).resolves.toMatchObject({ ok: true });
    }
  });

  it('writes no owner for a new Team Project, because the Home picks its id', async () => {
    const w = projects([], saved(studio));
    await w.create({ owner: studio });
    expect(w.items()).toEqual([]);
    await w.create({ owner: studio, audience: people(['ada']) });
    expect(w.items()).toEqual([entry('ada')]);
  });

  it('shares a document with the Team of its Project unless the person\'s own record says otherwise', async () => {
    const grant = async (items: ItemSharesV1['items'], broken?: 'open') => {
      const w = projects(items, () => ({ artifactId: 'design', changed: true }), broken);
      const result = await w.grant({ artifactId: 'design', principal: studio, accessLevel: 'view', projectSourceId: 'project' });
      return { result, asked: w.events.includes('home'), shared: w.items().some(({ id }) => id === 'design') };
    };
    for (const items of [[], [ownedBy([], ['studio'])]]) expect(await grant(items)).toMatchObject({ asked: true, shared: true });
    const refused = { result: { ok: false, errorCode: 'share_record_unavailable' }, asked: false, shared: false };
    for (const items of [[ownedBy(['me'])], [ownedBy([], ['other'])]]) expect(await grant(items)).toMatchObject(refused);
    expect(await grant([], 'open')).toMatchObject(refused);
  });

  it('keeps what is recorded for a Project when the Home answers a new one with its id', async () => {
    const before = [ownedBy(['me']), entry('ada')];
    const w = projects(before, saved(studio));
    await w.create({ owner: studio, audience: people(['zoe']) });
    expect(w.items()).toEqual(before);
  });
});

describe('recording who may deploy an Environment', () => {
  const account = (accountId: string) => ({ kind: 'account' as const, accountId });
  const id = environmentDeployersShareIdV1('environment');
  const entry = (accountIds: string[], teamIds: string[] = []) => ({ id, audience: audience(accountIds, teamIds) });
  const project = { id: projectSourceShareIdV1('project'), audience: audience(['reader']) };
  /** Runs through the deployment Actions' own executor step, so what the Home answers is what decides. */
  function environments(items: ItemSharesV1['items'] = [], home: () => unknown = () => ({ ok: true, environmentId: 'environment', revision: 2 })) {
    let value: unknown = { v: 1, kind: 'item_shares', itemKind: 'artifact', items };
    const events: string[] = [];
    const store = createItemShareStoreV1('artifact', { read: async () => ({ value: structuredClone(value), version: 0 }),
      compareAndSet: async next => { events.push('record'); value = structuredClone(next); return { success: true, version: 1 }; } });
    const run = (actionId: 'deployments.environments.create' | 'deployments.environments.update', input: object) =>
      executeDeploymentAction(actionId, { serverId: 'home', ...input } as never, {}, {
        deploymentAction: async () => { events.push('home'); return home() as never; },
        itemShareRecord: async ({ itemKind }) => { expect(itemKind).toBe('artifact'); return { mode: 'e2ee', accountId: 'me', store }; } });
    return { events, items: () => (value as ItemSharesV1).items,
      create: (input: object) => run('deployments.environments.create', input),
      update: (patch: object, more: object = {}) => run('deployments.environments.update', { environmentId: 'environment', expectedRevision: 1, patch, ...more }) };
  }

  it('records the chosen people and Teams beside every other entry, and takes one out before the Home is asked', async () => {
    const w = environments([project]);
    await w.update({ deployerMode: 'chosen', deployerPrincipals: [account('ada'), { kind: 'team', teamId: 'studio' }] });
    expect(w.events).toEqual(['home', 'record']);
    expect(w.items()).toEqual([project, entry(['ada'], ['studio'])]);
    w.events.length = 0;
    // Somebody the Home gave the name that stands for all Project members is no choice of all of them.
    await w.update({ deployerMode: 'chosen', deployerPrincipals: [account('zoe'), account(PROJECT_MEMBERS_DEPLOY_V1)] });
    expect(w.events).toEqual(['record', 'home', 'record']);
    expect(w.items()).toEqual([project, entry(['zoe'])]);
  });

  it('follows the Project for its members, names nobody for managers, and keeps the people for a mode without a list', async () => {
    const w = environments([entry(['ada'])]);
    await w.update({ deployerMode: 'chosen' });
    expect(w.items()).toEqual([entry(['ada'])]);
    await w.update({ deployerMode: 'members' });
    expect(w.items()).toEqual([entry([PROJECT_MEMBERS_DEPLOY_V1])]);
    await w.update({ deployerMode: 'chosen' });
    expect(w.items()).toEqual([]);
    await w.update({ deployerMode: 'members' });
    await w.update({ deployerMode: 'managers' });
    expect(w.items()).toEqual([]);
  });

  it('records a new Environment only under the id this device prepared for it', async () => {
    const people = { deployerMode: 'chosen', deployerPrincipals: [account('ada')] };
    const w = environments();
    await w.create({ ...people, preparedEnvironmentId: 'environment' });
    expect(w.items()).toEqual([entry(['ada'])]);
    // The Home answers with an Environment that exists: its own entry stays.
    const other = environments([entry(['zoe'])]);
    await other.create({ ...people, preparedEnvironmentId: 'prepared' });
    await other.create(people);
    expect(other.items()).toEqual([entry(['zoe'])]);
  });

  it('records whose Project it is when an Environment creates one', async () => {
    const newProject = (owner: object) => ({ preparedEnvironmentId: 'environment', newProject: { name: 'Shop', requestKey: 'key', owner } });
    const owned = (accountIds: string[], teamIds: string[] = []) => ({ id: projectSourceOwnerShareIdV1('project-environment'), audience: audience(accountIds, teamIds) });
    const own = environments();
    await own.create(newProject(account('me')));
    expect(own.items()).toEqual([owned(['me'])]);
    const team = environments();
    await team.create(newProject({ kind: 'team', teamId: 'studio' }));
    expect(team.items()).toEqual([owned([], ['studio'])]);
    // The Home answers with another Environment, or the person only looked at what would happen.
    const other = environments();
    await other.create({ ...newProject(account('me')), preparedEnvironmentId: 'prepared' });
    await other.create({ ...newProject(account('me')), mode: 'preview' });
    expect(other.items()).toEqual([]);
  });

  it('keeps the record as it was for a refusal, a request that waits for approval, a preview and any other change', async () => {
    const people = { deployerMode: 'chosen', deployerPrincipals: [account('zoe')] };
    for (const home of [() => ({ ok: false, error: 'deployment_access_denied' }),
      () => ({ kind: 'approval_request_created', artifactId: 'ask', actionId: 'deployments.environments.update' })]) {
      const w = environments([entry(['ada'])], home);
      await w.update(people);
      expect(w.items()).toEqual([entry(['ada'])]);
    }
    const w = environments([entry(['ada'])]);
    await w.update(people, { mode: 'preview' });
    await w.update({ protection: 'production' });
    expect(w.events).toEqual(['home', 'home']);
  });
});
