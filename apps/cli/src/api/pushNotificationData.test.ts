import { describe, expect, it } from 'vitest';

import { withServerUrlInPushData } from './pushNotificationData';

describe('withServerUrlInPushData', () => {
  it('injects normalized serverUrl for Happier Cloud when missing', () => {
    expect(withServerUrlInPushData({ baseUrl: 'https://api.happier.dev/', data: undefined })).toEqual({
      serverUrl: 'https://api.happier.dev',
    });
  });

  it('overwrites mismatched serverUrl for Happier Cloud to avoid routing inconsistencies', () => {
    expect(withServerUrlInPushData({
      baseUrl: 'https://api.happier.dev/',
      data: { serverUrl: 'https://other.example.test', sessionId: 's1' },
    })).toEqual({
      serverUrl: 'https://api.happier.dev',
      sessionId: 's1',
    });
  });

  it('omits private self-hosted serverUrl from third-party Expo push payloads', () => {
    expect(withServerUrlInPushData({
      baseUrl: 'https://private-home.internal.example/',
      data: { serverUrl: 'https://private-home.internal.example', sessionId: 's1', foo: 1 },
    })).toEqual({
      sessionId: 's1',
      foo: 1,
    });
  });
});

