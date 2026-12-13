import { describe, expect, it } from 'vitest';
import { isSensitivePath } from '../src/permissions/sensitive-paths';

describe('sensitive paths', () => {
  it.each([
    '/repo/.env',
    '/repo/.env.production',
    '/repo/.env.local',
    '/repo/certs/server.pem',
    '/repo/certs/server.key',
    '/repo/store.p12',
    '/home/u/.ssh/config',
    '/home/u/.ssh',
    '/home/u/.aws/credentials',
    '/home/u/.gnupg/pubring.kbx',
    '/home/u/.kube/config',
    '/home/u/.docker/config.json',
    '/home/u/.npmrc',
    '/home/u/.netrc',
    '/home/u/.pgpass',
    '/repo/.git/config',
    '/repo/.git-credentials',
    '/home/u/.config/gcloud/application_default_credentials.json',
    '/home/u/id_rsa',
    '/home/u/id_ecdsa',
    '/home/u/id_ed25519',
    '/REPO/.ENV',
  ])('denies %s', (file) => {
    expect(isSensitivePath(file)).toBe(true);
  });

  it.each([
    '/repo/src/index.ts',
    '/repo/.env.example',
    '/repo/.env.sample',
    '/repo/README.md',
    '/repo/.git/HEAD',
    '/repo/.docker/compose.yml',
    '/home/u/id_rsa.pub',
    '/repo/environment.ts',
  ])('allows %s', (file) => {
    expect(isSensitivePath(file)).toBe(false);
  });
});
