import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';

export interface SigningKeyMaterial {
  readonly privatePem: string;
  readonly publicPem: string;
  /** SHA-256 of the public key, used to detect a key swapped under the same id. */
  readonly fingerprint: string;
}

/** Loads the persistent Ed25519 key. It is never generated at startup. */
export function loadSigningKey(source: {
  readonly SIGNING_PRIVATE_KEY_PEM?: string | undefined;
  readonly SIGNING_PRIVATE_KEY_PATH?: string | undefined;
}): SigningKeyMaterial {
  const inline = source.SIGNING_PRIVATE_KEY_PEM?.replace(/\\n/g, '\n');
  const path = source.SIGNING_PRIVATE_KEY_PATH;
  const privatePem = path ? readFileSync(path, 'utf8') : inline;
  if (!privatePem) {
    throw new Error('Set SIGNING_PRIVATE_KEY_PATH or SIGNING_PRIVATE_KEY_PEM.');
  }
  const privateKey = createPrivateKey(privatePem);
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error('The signing key must be an Ed25519 private key.');
  }
  const publicKey = createPublicKey(privateKey);
  return {
    privatePem,
    publicPem: String(publicKey.export({ type: 'spki', format: 'pem' })),
    fingerprint: createHash('sha256')
      .update(publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex'),
  };
}
