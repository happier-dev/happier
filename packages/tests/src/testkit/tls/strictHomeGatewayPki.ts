import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { certificateSerialNumber, createEphemeralTlsServerFixture } from './ephemeralTlsServerFixture.mjs';

const openssl = promisify(execFile);
type Label = 'A' | 'renewedA' | 'B' | 'rejected' | 'expired' | 'mappingCollision';
/** 'P-256' keeps RSA for the server and for B. 'P-384' uses it for every authority and certificate. */
export type FixtureKeys = 'P-256' | 'P-384';
export type FixtureIdentity = Readonly<{
  chainPath: string;
  keyPath: string;
  pkcs12Path: string;
}>;

export async function createStrictHomeGatewayPki(
  directory: string, host: string, includeMappingCollisionIdentity = false, keys: FixtureKeys = 'P-256',
) {
  const p384 = keys === 'P-384';
  const newEcKey = ['-newkey', 'ec', '-pkeyopt', `ec_paramgen_curve:${p384 ? 'secp384r1' : 'prime256v1'}`];
  const digest = p384 ? 'sha384' : 'sha256';
  const identitiesDirectory = join(directory, 'identities');
  const gatewayDirectory = join(directory, 'gateway');
  await Promise.all([
    mkdir(identitiesDirectory, { mode: 0o700 }),
    mkdir(gatewayDirectory, { mode: 0o700 }),
  ]);

  const serverCertificate = await createEphemeralTlsServerFixture({
    ...(isIP(host) ? { additionalIpAddresses: [host] } : { additionalDnsNames: [host] }),
    ...(p384 ? { keys: 'P-384' } : {}),
  });
  try {
    await Promise.all([
      copyFile(serverCertificate.caCertificatePath, join(directory, 'server-ca.pem')),
      copyFile(serverCertificate.leafCertificatePath, join(gatewayDirectory, 'server.pem')),
      copyFile(serverCertificate.privateKeyPath, join(gatewayDirectory, 'server.key')),
    ]);
  } finally {
    await serverCertificate.cleanup();
  }

  const run = async (...args: string[]) => {
    await openssl('openssl', args, { cwd: identitiesDirectory });
  };
  const pkcs12Password = randomBytes(12).toString('hex');
  const passwordFile = join(identitiesDirectory, 'pkcs12-password.txt');
  const malformedPkcs12Path = join(identitiesDirectory, 'malformed.p12');
  await writeFile(passwordFile, `${pkcs12Password}\n`, { mode: 0o600 });
  await writeFile(malformedPkcs12Path, Buffer.from([0x30, 0x82, 0x01]), { mode: 0o600 });

  const caExtensions = [
    'basicConstraints=critical,CA:TRUE,pathlen:0',
    'keyUsage=critical,keyCertSign,cRLSign',
    'subjectKeyIdentifier=hash',
    'authorityKeyIdentifier=keyid,issuer',
  ];
  await writeFile(join(identitiesDirectory, 'issuer.ext'), caExtensions.join('\n'), { mode: 0o600 });

  async function createCa(name: string, pathLength: number) {
    await run('req', '-new', '-x509', ...newEcKey, `-${digest}`,
      '-noenc', '-subj', `/CN=Happier QA ${name}`, '-days', '7', '-keyout', `${name}.key`, '-out', `${name}.pem`,
      '-addext', `basicConstraints=critical,CA:TRUE,pathlen:${pathLength}`,
      '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
      '-addext', 'subjectKeyIdentifier=hash');
  }

  await Promise.all([createCa('client-root', 1), createCa('untrusted-root', 0)]);
  await run('req', '-new', ...newEcKey, '-noenc',
    '-subj', '/CN=Happier QA client issuing CA', '-keyout', 'issuer.key', '-out', 'issuer.csr');
  await run('x509', '-req', `-${digest}`, '-in', 'issuer.csr', '-CA', 'client-root.pem', '-CAkey', 'client-root.key',
    '-set_serial', `0x${certificateSerialNumber()}`, '-days', '7', '-extfile', 'issuer.ext', '-out', 'issuer.pem');
  await copyFile(join(identitiesDirectory, 'client-root.pem'), join(gatewayDirectory, 'client-ca.pem'));

  async function issueIdentity(label: Label): Promise<FixtureIdentity> {
    const issuer = label === 'rejected' ? 'untrusted-root' : 'issuer';
    const keyArgs = label === 'B' && !p384 ? ['-newkey', 'rsa:2048'] : newEcKey;
    // A renewed certificate names the same person, with a new key and serial number.
    const name = label === 'renewedA' ? 'A' : label;
    const emailName = label === 'mappingCollision' ? 'a' : name.toLowerCase();
    const email = `${emailName}@mtls.example.test`;
    const extensions = [
      'basicConstraints=critical,CA:FALSE',
      'keyUsage=critical,digitalSignature',
      'extendedKeyUsage=clientAuth',
      'authorityKeyIdentifier=keyid,issuer',
      `subjectAltName=email:${email}`,
    ];
    await writeFile(join(identitiesDirectory, `${label}.ext`), extensions.join('\n'), { mode: 0o600 });
    await run('req', '-new', ...keyArgs, '-noenc', '-subj', `/CN=${name}`, '-keyout', `${label}.key`, '-out', `${label}.csr`);

    if (label === 'expired') {
      const caConfig = [
        '[ca]', 'default_ca=issuer',
        '[issuer]', 'database=expired.index', 'new_certs_dir=.',
        'serial=expired.serial', 'certificate=issuer.pem', 'private_key=issuer.key',
        `default_md=${digest}`, 'policy=subject', 'x509_extensions=leaf',
        '[subject]', 'commonName=supplied',
        '[leaf]', ...extensions,
      ];
      await Promise.all([
        writeFile(join(identitiesDirectory, 'expired.cnf'), caConfig.join('\n'), { mode: 0o600 }),
        writeFile(join(identitiesDirectory, 'expired.index'), '', { mode: 0o600 }),
        writeFile(join(identitiesDirectory, 'expired.serial'), `${certificateSerialNumber()}\n`, { mode: 0o600 }),
      ]);
      await run('ca', '-batch', '-notext', '-config', 'expired.cnf', '-in', 'expired.csr', '-out', 'expired.pem',
        '-startdate', '20200101000000Z', '-enddate', '20200102000000Z');
    } else {
      await run('x509', '-req', `-${digest}`, '-in', `${label}.csr`, '-CA', `${issuer}.pem`, '-CAkey', `${issuer}.key`,
        '-set_serial', `0x${certificateSerialNumber()}`, '-days', '7', '-extfile', `${label}.ext`, '-out', `${label}.pem`);
    }

    const chainPath = join(identitiesDirectory, `${label}-chain.pem`);
    const keyPath = join(identitiesDirectory, `${label}.key`);
    const pkcs12Path = join(identitiesDirectory, `${label}.p12`);
    // The rejected leaf has no intermediate. Its signing root is deliberately absent from the gateway.
    const extraChain = issuer === 'issuer' ? await readFile(join(identitiesDirectory, 'issuer.pem')) : Buffer.alloc(0);
    await writeFile(chainPath, Buffer.concat([
      await readFile(join(identitiesDirectory, `${label}.pem`)), extraChain,
    ]), { mode: 0o600 });
    await run('pkcs12', '-export', '-in', chainPath, '-inkey', keyPath, '-out', pkcs12Path, '-passout', `file:${passwordFile}`);
    await chmod(pkcs12Path, 0o600);
    return { chainPath, keyPath, pkcs12Path };
  }

  const [A, renewedA, B, rejected, expired, mappingCollision] = await Promise.all([
    issueIdentity('A'), issueIdentity('renewedA'), issueIdentity('B'), issueIdentity('rejected'), issueIdentity('expired'),
    includeMappingCollisionIdentity ? issueIdentity('mappingCollision') : undefined,
  ]);
  return {
    gatewayDirectory,
    serverCaPath: join(directory, 'server-ca.pem'),
    passwordFile,
    malformedPkcs12Path,
    identities: { A, renewedA, B, rejected, expired, ...(mappingCollision ? { mappingCollision } : {}) },
  };
}
