import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import type { PayloadSigner, SignPayloadResult } from '../../ports/payload-signer.js';

export interface NodeCryptoSignerOptions {
  /** Active signing key identifier (`kid`) — never hardcode production secrets. */
  readonly activeKeyId: string;
  /** PEM-encoded Ed25519 private key (development-only; production uses managed KMS per SEC-003). */
  readonly activePrivateKeyPem: string;
  /** Public keys map supporting zero-downtime key rotation overlap windows. */
  readonly publicKeys: ReadonlyMap<string, string>;
}

export type VerifySignatureResult =
  | { readonly valid: true; readonly keyId: string }
  | {
      readonly valid: false;
      readonly reason: 'MALFORMED_TOKEN' | 'UNKNOWN_KEY_ID' | 'INVALID_SIGNATURE';
    };

/**
 * Provisional development-only Ed25519 signer/verifier using Node.js built-in `node:crypto`.
 * Does NOT replace a production KMS / Secrets Manager (SEC-003, OQ-007, OQ-014).
 */
export class NodeCryptoSigner implements PayloadSigner {
  private readonly privateKey;
  private readonly publicKeyObjects = new Map<string, ReturnType<typeof createPublicKey>>();

  constructor(private readonly options: NodeCryptoSignerOptions) {
    if (!options.activeKeyId || options.activeKeyId.includes('.')) {
      throw new Error('activeKeyId must be non-empty and must not contain dots.');
    }

    this.privateKey = createPrivateKey(options.activePrivateKeyPem);
    for (const [kid, pem] of options.publicKeys.entries()) {
      this.publicKeyObjects.set(kid, createPublicKey(pem));
    }
  }

  async sign(canonicalPayload: string): Promise<SignPayloadResult> {
    const signature = sign(null, Buffer.from(canonicalPayload, 'utf8'), this.privateKey);
    const sigBase64Url = signature.toString('base64url');
    return {
      token: `${this.options.activeKeyId}.${sigBase64Url}`,
      keyId: this.options.activeKeyId,
    };
  }

  verify(canonicalPayload: string, token: string): VerifySignatureResult {
    const dotIndex = token.indexOf('.');
    if (dotIndex <= 0 || dotIndex === token.length - 1) {
      return { valid: false, reason: 'MALFORMED_TOKEN' };
    }

    const keyId = token.slice(0, dotIndex);
    const sigEncoded = token.slice(dotIndex + 1);
    const publicKey = this.publicKeyObjects.get(keyId);
    if (!publicKey) {
      return { valid: false, reason: 'UNKNOWN_KEY_ID' };
    }

    try {
      const sigBuffer = Buffer.from(sigEncoded, 'base64url');
      const isValid = verify(null, Buffer.from(canonicalPayload, 'utf8'), publicKey, sigBuffer);
      return isValid ? { valid: true, keyId } : { valid: false, reason: 'INVALID_SIGNATURE' };
    } catch {
      return { valid: false, reason: 'INVALID_SIGNATURE' };
    }
  }
}
