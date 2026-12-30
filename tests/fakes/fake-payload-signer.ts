import { createHash } from 'node:crypto';
import type { PayloadSigner, SignPayloadResult } from '../../src/ports/payload-signer.js';

export class FakePayloadSigner implements PayloadSigner {
  readonly signedPayloads: string[] = [];
  failNextSignError: Error | null = null;

  constructor(private readonly keyId: string | null = 'kid_2026_12_test') {}

  async sign(canonicalPayload: string): Promise<SignPayloadResult> {
    if (this.failNextSignError) {
      const err = this.failNextSignError;
      this.failNextSignError = null;
      throw err;
    }
    this.signedPayloads.push(canonicalPayload);
    const digest = createHash('sha256').update(canonicalPayload).digest('hex').slice(0, 16);
    const token = this.keyId ? `sig.${this.keyId}.${digest}` : `opq.${digest}`;
    return { token, keyId: this.keyId };
  }
}
