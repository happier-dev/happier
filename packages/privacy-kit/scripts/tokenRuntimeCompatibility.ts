import {
    createPersistentToken,
    createReleasedPersistentTokenVerifier,
    resolveReleasedPersistentTokenPublicKey,
} from '../src/index';
import { createReleasedTokenGenerator } from '../src/modules/tokens/releasedToken.testkit';

const signer = { service: 'handy', seed: 'compat-probe-0' };

const tokens = await createPersistentToken(signer);
if ((await tokens.verify(await tokens.new({ user: 'runtime-user' })))?.user !== 'runtime-user') {
    throw new Error('Token did not round-trip through the runtime');
}

const released = await createReleasedPersistentTokenVerifier({
    service: signer.service,
    publicKey: await resolveReleasedPersistentTokenPublicKey(signer),
});
const releasedToken = await (await createReleasedTokenGenerator(signer)).new({ user: 'released-user' });
if ((await released.verify(releasedToken))?.user !== 'released-user') {
    throw new Error('Happier 0.2 token was not readable in the runtime');
}

console.log('Token flows passed');
