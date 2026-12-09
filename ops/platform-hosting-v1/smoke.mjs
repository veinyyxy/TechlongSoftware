// Runs INSIDE the candidate container with --network none; no cookie or auth POST.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

export async function assertPlatformHealth(response) {
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.data.status, 'ok');
  assert.equal(body.data.service, 'saas-platform');
  assert.equal(response.headers.get('cache-control'), 'no-store');
}

export async function assertPlatformLogin(response) {
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /登录/);
  return html;
}

async function smokeCandidate() {
  const base = 'http://127.0.0.1:3000';
  let ready = false;
  for (let n = 0; n < 45; n++) {
    try {
      const response = await fetch(base + '/api/health', { signal: AbortSignal.timeout(2000) });
      if (response.status === 200) {
        ready = true;
        break;
      }
    } catch { /* bounded liveness polling only, never a mutation retry */ }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  assert(ready, 'candidate liveness');
  await assertPlatformHealth(await fetch(base + '/api/health'));
  const html = await assertPlatformLogin(await fetch(base + '/login'));
  const assets = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/[^"<>]+)"/g)].map(match => match[1]))];
  assert(assets.length > 0 && assets.length <= 40, 'page must reference bounded local assets');
  for (const asset of assets) {
    const response = await fetch(base + asset, { signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200, 'browser asset ' + asset);
  }
  const admin = await fetch(base + '/admin', { redirect: 'manual' });
  assert([302, 303, 307, 308].includes(admin.status));
  assert.match(admin.headers.get('location') ?? '', /\/login/);
  const api = await fetch(base + '/api/admin/instances/app_e897a4377bce498b9c5ee9e64509dcad/deployment-control', { redirect: 'manual' });
  assert.equal(api.status, 401);
  const asset = await fetch(base + '/favicon.svg');
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type') ?? '', /svg/);
  console.log(JSON.stringify({ outcome: 'NODE_HOSTING_ANONYMOUS_SMOKE_PASSED', health: true, login: true, adminGuard: true,
    apiGuard: true, asset: true, browserAssets: assets.length, realDatabaseConfigured: false, realAuthenticationProved: false,
    cloudWrites: 0, deploymentControllerEnabled: false }));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await smokeCandidate();
