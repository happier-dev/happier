import { describe, expect, it } from 'vitest';

import { getActionSpec, resolveActionExecutionPlacementForInput } from '../actionSpecs.js';
import { getActionDefinitionForCatalogSurface } from '../actionCatalog.js';
import { compileActionInputJsonSchema } from '../actionInputJsonSchemaValidation.js';
import { zodSchemaToJsonSchemaObject } from '../actionInputJsonSchema.js';
import { parseLocalServiceDomainActionRpcRequest } from './localServices.js';
import { DaemonLocalServicePreviewOpenOrCreateRequestV1Schema } from '../../local/services/preview/v1.js';
import {
  DaemonLocalServicePublicPreviewCopyUrlRequestV1Schema,
  DaemonLocalServicePublicPreviewCreateRequestV1Schema,
  DaemonLocalServicePublicPreviewRevokeRequestV1Schema,
  DaemonLocalServicePublicPreviewStatusRequestV1Schema,
} from '../../local/services/public/v1.js';

const LOCAL_SERVICE_ACTION_BINDINGS = [
  ['localServices.actions.copyUrl', 'copy_url'],
  ['localServices.actions.openPreview', 'open_preview'],
  ['localServices.actions.forget', 'forget'],
  ['localServices.actions.stopManaged', 'stop_managed'],
  ['localServices.actions.restartManaged', 'restart_managed'],
  ['localServices.actions.terminateDetected', 'terminate_detected'],
] as const;

describe('local-services runtime Action specs', () => {
  it('advertises the explicit Session programs projection to Agent and MCP callers', () => {
    const selection = { machineId: 'machine_1', sessionId: 'session_1', projection: 'session_programs' };
    for (const surface of ['agent', 'mcp'] as const) {
      const definition = getActionDefinitionForCatalogSurface({ id: 'localServices.inventory.list', surface });
      expect(definition).not.toBeNull();
      const validate = compileActionInputJsonSchema(definition!.inputSchema);
      expect(validate(selection)).toBe(true);
      expect(validate({ ...selection, sessionId: undefined })).toBe(false);
      expect(validate({ machineId: selection.machineId, projection: 'count' })).toBe(true);
    }
  });

  it('exposes finite Restart to agents and MCP with its dangerous default approval', () => {
    for (const surface of ['agent', 'mcp'] as const) {
      expect(getActionDefinitionForCatalogSurface({ id: 'localServices.actions.restartManaged', surface })).not.toBeNull();
    }
    const restart = getActionSpec('localServices.actions.restartManaged');
    expect(restart.safety).toBe('danger');
    expect(restart.approval?.result).toBe('required');
  });
  it('resolves the Copy destination on the Machine for both CLI and UI callers', () => {
    const copy = getActionSpec('localServices.actions.copyUrl');
    const input = copy.inputSchema.parse({
      requestId: 'copy_1',
      action: 'copy_url',
      target: { kind: 'inventory_entry', inventoryEntryId: 'inventory_1', machineId: 'machine_1' },
    });
    expect(resolveActionExecutionPlacementForInput(copy, input, undefined, 'cli')).toBe('machine');
    expect(resolveActionExecutionPlacementForInput(copy, input, { kind: 'host' }, 'ui')).toBe('machine');
  });

  it('advertises managed-service private preview operands while preserving the inventory target alias', () => {
    const request = DaemonLocalServicePreviewOpenOrCreateRequestV1Schema.parse({
      machineId: 'machine_1', serviceTarget: {
        kind: 'managed_service', managedServiceId: 'managed_1', machineId: 'machine_1', cwd: '/workspace/app',
        declaration: { workspaceRefId: 'workspace_1', selection: { kind: 'manifest', name: 'web' } },
      },
    });
    for (const id of ['localServices.preview.openOrCreate', 'localServices.preview.revoke'] as const) {
      const input = id === 'localServices.preview.revoke' ? { ...request, previewId: 'preview_1' } : request;
      for (const surface of ['agent', 'mcp'] as const) {
        const definition = getActionDefinitionForCatalogSurface({ id, surface });
        expect(definition, `${id} on ${surface}`).not.toBeNull();
        const published = definition!.inputSchema;
        expect(published.properties, `${id} on ${surface}`).toHaveProperty('serviceTarget');
        const validate = compileActionInputJsonSchema(published);
        expect(validate(input)).toBe(true);
        expect(validate({ ...input, serviceTarget: { kind: 'managed_service' } })).toBe(false);
        expect(parseLocalServiceDomainActionRpcRequest(id, getActionSpec(id).inputSchema.parse(input)))
          .toMatchObject({ success: true, data: input });
      }
    }
    const alias = getActionSpec('localServices.preview.openOrCreate').inputSchema.parse({
      machineId: 'machine_1', sessionId: 'session_1', targetId: 'inventory_1',
    });
    expect(parseLocalServiceDomainActionRpcRequest('localServices.preview.openOrCreate', alias))
      .toMatchObject({ success: true, data: { machineId: 'machine_1', sessionId: 'session_1', inventoryEntryId: 'inventory_1' } });
  });

  it('keeps the private Start review out of the launcher snapshot operand', () => {
    const id = 'localServices.launcher.snapshot';
    const start = { machineId: 'machine_1', targetId: 'target_1' };
    expect(parseLocalServiceDomainActionRpcRequest(id, { machineId: 'machine_1', scope: 'machine' }))
      .toMatchObject({ success: true, data: { machineId: 'machine_1', scope: 'machine' } });
    expect(parseLocalServiceDomainActionRpcRequest(id, { machineId: 'machine_1', startReview: { request: start, surface: 'cli' } }))
      .toMatchObject({ success: false });
  });

  it('advertises canonical public-preview operands to agents and MCP without losing service bindings or consent', () => {
    const serviceTarget = {
      kind: 'managed_service', managedServiceId: 'managed_1', machineId: 'machine_1', cwd: '/workspace/app',
      declaration: { workspaceRefId: 'workspace_1', selection: { kind: 'manifest', name: 'web' } },
    };
    const binding = { machineId: 'machine_1', serviceTarget, previewId: 'preview_1' };
    const cases = [
      ['localServices.publicPreview.create', DaemonLocalServicePublicPreviewCreateRequestV1Schema,
        { ...binding, mode: 'secret_link', ttlMs: 60_000, rateLimitProfileId: 'default', confirmation: { acknowledged: true } }],
      ['localServices.publicPreview.revoke', DaemonLocalServicePublicPreviewRevokeRequestV1Schema,
        { ...binding, exposureId: 'exposure_1' }],
      ['localServices.publicPreview.status', DaemonLocalServicePublicPreviewStatusRequestV1Schema, binding],
      ['localServices.publicPreview.copyUrl', DaemonLocalServicePublicPreviewCopyUrlRequestV1Schema,
        { ...binding, exposureId: 'exposure_1' }],
    ] as const;

    for (const [id, wireSchema, input] of cases) {
      const request = wireSchema.parse(input);
      for (const surface of ['agent', 'mcp'] as const) {
        const definition = getActionDefinitionForCatalogSurface({ id, surface });
        expect(definition, `${id} on ${surface}`).not.toBeNull();
        const published = definition!.inputSchema;
        const wire = zodSchemaToJsonSchemaObject(wireSchema, { target: 'draft-7' });
        expect(Object.keys(published.properties ?? {}), `${id} on ${surface}`)
          .toEqual(expect.arrayContaining(Object.keys(wire.properties ?? {})));
        expect(published.required).toEqual(wire.required);
        const validate = compileActionInputJsonSchema(published);
        expect(validate(request), `${id} on ${surface}`).toBe(true);
        expect(validate({ ...request, serviceTarget: { kind: 'managed_service' } })).toBe(false);
        expect(getActionSpec(id).inputSchema.parse(request)).toEqual(request);
        if (id === 'localServices.publicPreview.create') {
          expect(validate({ ...request, confirmation: { acknowledged: false } })).toBe(false);
        }
      }
    }
  });

  it('records preview results without their address or expiry', () => {
    const row = {
      previewId: 'preview_1',
      resource: {
        previewId: 'preview_1', machineId: 'machine_1', owner: { kind: 'user', id: 'account_1' },
        target: { scheme: 'http', host: '127.0.0.1', port: 5173 }, initialPath: { pathname: '/', search: '' },
        display: { title: 'Web', addressLabel: 'localhost:5173' }, originMode: 'host',
      },
      accessUrl: 'https://preview.example.test/?previewToken=current', expiresAt: 61_000, diagnostics: [],
    };
    const snapshot = { v: 1, machineId: 'machine_1', generatedAt: 1, refreshState: 'idle', resources: [row.resource], previews: [row], diagnostics: [] };
    const { accessUrl: _accessUrl, expiresAt: _expiresAt, ...recordedRow } = row;
    const recordedSnapshot = { ...snapshot, previews: [recordedRow] };
    const opened = { protocolVersion: 1, status: 'created', preview: row, snapshot };
    const recordedOpened = { ...opened, preview: recordedRow, snapshot: recordedSnapshot };
    const revoked = { protocolVersion: 1, previewId: 'preview_1', revoked: true, snapshot };
    for (const [actionId, live, recorded] of [
      ['localServices.preview.openOrCreate', opened, recordedOpened],
      ['localServices.actions.openPreview', opened, recordedOpened],
      ['localServices.preview.status', snapshot, recordedSnapshot],
      ['localServices.preview.revoke', revoked, { ...revoked, snapshot: recordedSnapshot }],
    ] as const) {
      expect(getActionSpec(actionId).projectObservationOutput?.(live), actionId).toEqual(recorded);
    }
  });

  it('binds every local-service Action id to exactly one request action', () => {
    const baseRequest = {
      requestId: 'request_1',
      target: {
        kind: 'managed_service' as const,
        managedServiceId: 'managed_1',
        machineId: 'machine_1',
      },
      confirmationNonce: 'confirmation_1',
      force: false,
    };

    for (const [index, [actionId, action]] of LOCAL_SERVICE_ACTION_BINDINGS.entries()) {
      const inputSchema = getActionSpec(actionId).inputSchema;
      const mismatchedAction = LOCAL_SERVICE_ACTION_BINDINGS[
        (index + 1) % LOCAL_SERVICE_ACTION_BINDINGS.length
      ][1];

      expect(inputSchema.safeParse({ ...baseRequest, action }).success, actionId).toBe(true);
      expect(
        inputSchema.safeParse({ ...baseRequest, action: mismatchedAction }).success,
        `${actionId} must reject ${mismatchedAction}`,
      ).toBe(false);
    }
  });
});
