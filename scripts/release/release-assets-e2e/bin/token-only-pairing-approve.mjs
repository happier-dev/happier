#!/usr/bin/env node
// Test-only approver for the opaque response hsetup supplied. Mirrors the desktop's
// authApproveAtEndpoint HTTP boundary; it never creates pairing or encryption material.
import { pathToFileURL } from 'node:url';

export async function approveTokenOnlyPairing({ relayUrl, token, publicKey, response, fetchImpl = fetch }) {
  const statusResponse = await fetchImpl(`${relayUrl}/v1/auth/request/status?publicKey=${encodeURIComponent(publicKey)}`);
  if (!statusResponse.ok) throw new Error(`auth_status_http_${statusResponse.status}`);
  const status = await statusResponse.json();
  if (status.status === 'authorized') return;
  if (status.status !== 'pending') throw new Error('request_not_found');
  const approved = await fetchImpl(`${relayUrl}/v1/auth/response`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ publicKey, response, responseKind: 'tokenOnly', authorizeUnattendedTeamAccess: true }),
  });
  if (!approved.ok) throw new Error(`auth_approve_http_${approved.status}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [relayUrl, publicKey, response] = process.argv.slice(2);
  approveTokenOnlyPairing({ relayUrl, token: process.env.TOKEN, publicKey, response })
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
