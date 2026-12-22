import assert from 'node:assert/strict';
import {
    ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema, AcpCatalogRowMutationResponseV1Schema,
    AcpCatalogRowReadResponseV1Schema, sealAcpCatalogContentV1,
} from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';

import { readEncryptedAccountWritePolicy } from '../accountSettings.ts';

export async function configureDatabaseWorkbenchReceiptAgent({ auth, home }, { id, title, args }) {
    const request = async (path, body) => {
        const response = await fetch(new URL(path, home), {
            headers: { authorization: 'Bearer ' + auth.token, 'content-type': 'application/json' },
            ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        });
        assert.equal(response.status, 200);
        return response.json();
    };
    const version = (await request('/v2/account/settings')).version;
    assert(Number.isInteger(version));
    const current = AcpCatalogRowReadResponseV1Schema.parse(await request(ACP_CATALOG_ROWS_ROUTE_V1));
    assert.equal(current.status, 'absent', 'A fresh Account must have no configured ACP fixture');
    const record = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
        id, name: id, title, createdAt: 1, updatedAt: 1,
        launch: { kind: 'command', command: process.execPath, args },
        capabilities: { supportsLoadSession: false, supportsModes: 'unknown', supportsModels: 'unknown',
            supportsConfigOptions: 'unknown', promptImageSupport: 'unknown' },
    }] });
    const contentRoot = deriveAccountContentRootV2(auth.accountSigningSeed);
    try {
        const writePolicy = await readEncryptedAccountWritePolicy({ baseUrl: home, token: auth.token });
        const content = sealAcpCatalogContentV1({ record, writePolicy, mode: 'e2ee',
            material: { type: 'dataKey', machineKey: auth.accountMachineKey, contentRoot } });
        const mutation = { expectedRevision: 'absent', source: 'fresh', sourceSettingsVersion: version, content };
        assert.equal(AcpCatalogRowMutationResponseV1Schema.parse(await request(ACP_CATALOG_ROWS_ROUTE_V1, mutation)).status, 'updated');
    } finally {
        contentRoot.fill(0);
    }
}
