import { beforeEach, describe, expect, it } from 'vitest';
import { storage } from '@/sync/domains/state/storage';

import { resolveSessionHandoffUiAvailability } from './resolveSessionHandoffUiAvailability';

beforeEach(() => storage.setState(storage.getInitialState(), true));

const HANDOFF_ELIGIBLE_SESSION = {
    metadata: {
        flavor: 'claude',
        machineId: 'machine_source',
        claudeSessionId: 'claude_session_1',
    },
} as const;

/**
 * A layout-v1 session whose owner metadata projection has not landed on this device yet. The
 * plaintext `metadata` bag is deliberately populated: a layout-v1 reader must not fall back to it,
 * so the only admissible source of a machine here is the canonical reachable/control target.
 */
const COLD_OWNER_VIEW_LAYOUT_V1_SESSION = {
    metadataLayoutVersion: 1,
    metadata: {
        flavor: 'claude',
        machineId: 'machine_stale_layout0',
    },
    ownerMetadataView: null,
} as const;

const EXTERNAL_AGENT_HANDOFF_SESSION = {
    metadata: {
        machineId: 'machine_source',
        runtimeDescriptorV1: {
            v: 1,
            agentId: 'acme.agent',
            agent: {
                providerSessionId: 'external_vendor_session',
            },
        },
    },
} as const;

describe('resolveSessionHandoffUiAvailability', () => {
    it('withholds handoff when the Home handoff feature is disabled', () => {
        expect(resolveSessionHandoffUiAvailability({
            session: HANDOFF_ELIGIBLE_SESSION,
            sessionHandoffFeatureEnabled: false,
        })).toEqual({ available: false, reason: 'handoff_feature_disabled' });
    });

    it('withholds handoff when the Agent declares it unsupported', () => {
        expect(resolveSessionHandoffUiAvailability({
            session: { metadata: { flavor: 'muse', machineId: 'machine_source' } },
            sessionHandoffFeatureEnabled: true,
        })).toEqual({ available: false, reason: 'handoff_unsupported' });
    });

    it('keeps handoff available before the receiving daemon can select a route, even with no source listener state', () => {
        expect(resolveSessionHandoffUiAvailability({
            sessionId: 'session-1',
            session: HANDOFF_ELIGIBLE_SESSION,
            sessionHandoffFeatureEnabled: true,
        })).toEqual({ available: true, reason: 'available' });
    });

    it('leaves installed Agent qualification to the daemon action', () => {
        expect(resolveSessionHandoffUiAvailability({
            session: EXTERNAL_AGENT_HANDOFF_SESSION,
            sessionHandoffFeatureEnabled: true,
        })).toEqual({ available: true, reason: 'available' });
    });

    it('uses the canonical reachable source while layout-v1 owner metadata loads', () => {
        expect(resolveSessionHandoffUiAvailability({
            session: COLD_OWNER_VIEW_LAYOUT_V1_SESSION,
            reachableMachineId: 'machine_source',
            sessionHandoffFeatureEnabled: true,
        })).toEqual({ available: true, reason: 'available' });
    });

    it('requires a reachable source or readable owner metadata for layout-v1', () => {
        expect(resolveSessionHandoffUiAvailability({
            session: COLD_OWNER_VIEW_LAYOUT_V1_SESSION,
            sessionHandoffFeatureEnabled: true,
        })).toEqual({ available: false, reason: 'session_ineligible' });
    });
});
