import { describe, expect, it } from 'vitest';

import { resolveSpeechEndpointPatch } from './endpointConsent';

describe('speech endpoint', () => {
  it('saves plain HTTP for its exact address and the computer that sends the key', () => {
    expect(resolveSpeechEndpointPatch({ value: ' http://localhost:11434/v1 ', machineId: 'machine-a' })).toEqual({
      baseUrl: 'http://localhost:11434/v1',
      insecureLocalOriginConsent: 'http://localhost:11434',
      insecureLocalConsentMachineId: 'machine-a',
    });
    expect(resolveSpeechEndpointPatch({ value: 'http://localhost:11434/v1', machineId: null })).toBe('machine_unavailable');
  });

  it('ties HTTPS to no computer', () => {
    expect(resolveSpeechEndpointPatch({ value: 'https://speech.example/v1', machineId: null })).toEqual({
      baseUrl: 'https://speech.example/v1', insecureLocalOriginConsent: '', insecureLocalConsentMachineId: '',
    });
  });
});
