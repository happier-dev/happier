import { describe, expect, it } from 'vitest';
import { readSecretDocumentSummary } from './readSecretDocumentSummary';
describe('secret document summary', () => {
    it('reads only identity fields from a service-account document', () => {
        expect(readSecretDocumentSummary(JSON.stringify({ type: 'service_account', project_id: 'studio', client_email: 'agent@studio.test', private_key: 'secret' })))
            .toEqual({ kind: 'serviceAccount', identity: 'studio · agent@studio.test' });
    });
    it('never treats an arbitrary document’s project_id as display metadata', () => {
        expect(readSecretDocumentSummary('{"project_id":"secret","token":"secret"}')).toEqual({ kind: 'json', keys: 2 });
        expect(readSecretDocumentSummary('unfinished')).toBeNull();
    });
});
