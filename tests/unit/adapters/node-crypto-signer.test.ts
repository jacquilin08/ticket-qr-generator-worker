import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { NodeCryptoSigner } from '../../../src/adapters/signing/node-crypto-signer.js';

function createEd25519Pair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKey, privateKey };
}

describe('NodeCryptoSigner (development-only Ed25519 adapter)', () => {
  it('signs a canonical payload and verifies a valid signature with matching kid', async () => {
    const key1 = createEd25519Pair();
    const signer = new NodeCryptoSigner({
      activeKeyId: 'kid_dev_1',
      activePrivateKeyPem: key1.privateKey,
      publicKeys: new Map([['kid_dev_1', key1.publicKey]]),
    });

    const canonical = JSON.stringify({ t: 'acme', k: 'TKT-1', v: 1 });
    const signed = await signer.sign(canonical);

    expect(signed.keyId).toBe('kid_dev_1');
    expect(signed.token).toContain('kid_dev_1.');
    expect(signer.verify(canonical, signed.token)).toEqual({
      valid: true,
      keyId: 'kid_dev_1',
    });
  });

  it('rejects tampered payload or tampered signature', async () => {
    const key1 = createEd25519Pair();
    const signer = new NodeCryptoSigner({
      activeKeyId: 'kid_dev_1',
      activePrivateKeyPem: key1.privateKey,
      publicKeys: new Map([['kid_dev_1', key1.publicKey]]),
    });

    const original = JSON.stringify({ t: 'acme', k: 'TKT-1', v: 1 });
    const tampered = JSON.stringify({ t: 'acme', k: 'TKT-999', v: 1 });
    const signed = await signer.sign(original);

    expect(signer.verify(tampered, signed.token)).toEqual({
      valid: false,
      reason: 'INVALID_SIGNATURE',
    });
    expect(signer.verify(original, `${signed.token}tamper`)).toEqual({
      valid: false,
      reason: 'INVALID_SIGNATURE',
    });
  });

  it('rejects tokens referencing an unknown key identifier (kid)', async () => {
    const key1 = createEd25519Pair();
    const key2 = createEd25519Pair();
    const oldSigner = new NodeCryptoSigner({
      activeKeyId: 'kid_unknown',
      activePrivateKeyPem: key1.privateKey,
      publicKeys: new Map([['kid_unknown', key1.publicKey]]),
    });
    const verifier = new NodeCryptoSigner({
      activeKeyId: 'kid_current',
      activePrivateKeyPem: key2.privateKey,
      publicKeys: new Map([['kid_current', key2.publicKey]]),
    });

    const signed = await oldSigner.sign('payload');
    expect(verifier.verify('payload', signed.token)).toEqual({
      valid: false,
      reason: 'UNKNOWN_KEY_ID',
    });
  });

  it('supports zero-downtime key rotation overlap with previous public key', async () => {
    const oldKey = createEd25519Pair();
    const newKey = createEd25519Pair();

    const oldSigner = new NodeCryptoSigner({
      activeKeyId: 'kid_old',
      activePrivateKeyPem: oldKey.privateKey,
      publicKeys: new Map([['kid_old', oldKey.publicKey]]),
    });
    const rotated = new NodeCryptoSigner({
      activeKeyId: 'kid_new',
      activePrivateKeyPem: newKey.privateKey,
      publicKeys: new Map([
        ['kid_old', oldKey.publicKey],
        ['kid_new', newKey.publicKey],
      ]),
    });

    const oldSigned = await oldSigner.sign('ticket-payload');
    const newSigned = await rotated.sign('ticket-payload');

    expect(rotated.verify('ticket-payload', oldSigned.token)).toEqual({
      valid: true,
      keyId: 'kid_old',
    });
    expect(rotated.verify('ticket-payload', newSigned.token)).toEqual({
      valid: true,
      keyId: 'kid_new',
    });
  });
});
