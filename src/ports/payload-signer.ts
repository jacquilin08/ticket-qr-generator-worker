export interface SignPayloadResult {
  /** Compact signed token or opaque reference placed inside the QR code. */
  readonly token: string;
  /** Public key identifier (`kid`), or null when opaque-token-only mode is used. */
  readonly keyId: string | null;
}

export interface PayloadSigner {
  sign(canonicalPayload: string): Promise<SignPayloadResult>;
}
