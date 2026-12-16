import { describe, expect, it } from 'vitest';

import { API_TOKENS_CONNECT_PATH, apiTokenDetailPath, resolveSelectedApiTokenId } from './apiTokensCollection';

describe('resolveSelectedApiTokenId', () => {
    it('reads a token route, and never takes Connect an assistant for a token', () => {
        expect(resolveSelectedApiTokenId(apiTokenDetailPath('token a'))).toBe('token a');
        expect(resolveSelectedApiTokenId(API_TOKENS_CONNECT_PATH)).toBeNull();
    });
});
