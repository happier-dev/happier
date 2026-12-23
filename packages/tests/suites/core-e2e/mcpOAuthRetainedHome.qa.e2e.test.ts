import { createHash, randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { createPqEnrolledTestAccount } from '../../src/testkit/auth';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'core' });

it('keeps the issuer, Dynamic Client Registration and original bearer across a retained PostgreSQL Home restart', async () => {
    const port = await reserveAvailablePort();
    const issuer = `http://127.0.0.1:${port}`;
    const resource = `${issuer}/mcp`;
    const callback = 'http://127.0.0.1:9/mcp/callback';
    const testDir = run.testDir('mcp-oauth-retained-postgres');
    const config = {
        testDir, port, dbProvider:'postgres' as const,
        extraEnv:{
            HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
            HAPPIER_PUBLIC_SERVER_URL:issuer,
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED:'1',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED:'1',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY:'optional',
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE:'e2ee',
        },
    };
    const json = (body:object, token?:string):RequestInit => ({
        method:'POST',
        headers:{'content-type':'application/json',accept:'application/json',...(token ? {authorization:`Bearer ${token}`} : {})},
        body:JSON.stringify(body),
    });
    let home:Awaited<ReturnType<typeof startServerLight>> | undefined;
    let accountToken:string | undefined;
    let primaryFailed = false;
    try {
        home = await startServerLight(config);
        const identity = async () => FeaturesResponseSchema.parse(await (await fetch(`${issuer}/v1/features`)).json())
            .capabilities.serverIdentity.serverIdentityId;
        const discovery = async () => {
            const response = await fetch(`${issuer}/.well-known/oauth-authorization-server`);
            expect(response.status).toBe(200);
            return response.json();
        };
        const beforeIdentity = await identity();
        expect(beforeIdentity).toBeTruthy();
        const endpoints = await discovery();
        expect(endpoints.issuer).toBe(issuer);
        const registration = await fetch(endpoints.registration_endpoint, json({client_name:'Retained QA client',
            redirect_uris:[callback],grant_types:['authorization_code'],response_types:['code'],token_endpoint_auth_method:'none'}));
        expect(registration.status).toBe(201);
        const {client_id} = await registration.json();
        const {auth} = await createPqEnrolledTestAccount(issuer,beforeIdentity!);
        accountToken = auth.token;
        const issue = async () => {
            const verifier = randomBytes(32).toString('base64url');
            const authorization = await fetch(endpoints.authorization_endpoint,json({decision:'approve',response_type:'code',
                client_id,redirect_uri:callback,resource,scope:'mcp:tools',code_challenge_method:'S256',
                code_challenge:createHash('sha256').update(verifier).digest('base64url'),grant:API_TOKEN_FULL_GRANT_V1},accountToken));
            expect(authorization.status).toBe(200);
            const {code} = await authorization.json();
            const exchange = await fetch(endpoints.token_endpoint,{method:'POST',
                body:new URLSearchParams({grant_type:'authorization_code',code,client_id,redirect_uri:callback,resource,code_verifier:verifier})});
            expect(exchange.status).toBe(200);
            const {access_token} = await exchange.json();
            expect(typeof access_token).toBe('string');
            return access_token as string;
        };
        const nativeCatalog = async (token:string) => {
            const response = await fetch(resource,{...json({jsonrpc:'2.0',id:1,method:'tools/list'},token),
                headers:{'content-type':'application/json',accept:'application/json, text/event-stream',authorization:`Bearer ${token}`}});
            expect(response.status).toBe(200);
            const body = await response.text();
            const data = body.split('\n').find(line => line.startsWith('data: '));
            const reply = JSON.parse(data ? data.slice(6) : body);
            expect(reply?.result?.tools?.length).toBeGreaterThan(0);
        };
        const original = await issue();
        await nativeCatalog(original);
        const databaseUrl = home.databaseUrl;
        expect(databaseUrl).toMatch(/^postgres(?:ql)?:/);
        await home.stop();
        home = undefined;
        home = await startServerLight({...config,dataDirMode:'reuse-existing'});
        expect(home.databaseUrl === databaseUrl).toBe(true);
        expect(await identity()).toBe(beforeIdentity);
        expect((await discovery()).issuer).toBe(issuer);
        await nativeCatalog(original);
        await nativeCatalog(await issue());
        console.info('Retained PostgreSQL Home served the original OAuth bearer and reauthorized the original client with the same issuer and identity.');
    } catch (error) {
        primaryFailed = true;
        throw error;
    } finally {
        const cleanupFailures: unknown[] = [];
        try {
            if (home && accountToken) {
                const erased = await fetch(`${issuer}/v1/auth/account/delete`,json({confirmation:'DELETE'},accountToken));
                expect(erased.status).toBe(200);
            }
        } catch (error) {
            cleanupFailures.push(error);
        }
        try {
            await home?.stop();
        } catch (error) {
            cleanupFailures.push(error);
        }
        if (cleanupFailures.length) {
            for (const cleanupFailure of cleanupFailures) {
                console.error('Retained PostgreSQL OAuth test cleanup failed:', cleanupFailure);
            }
            if (!primaryFailed) {
                throw cleanupFailures[0];
            }
        }
    }
});
