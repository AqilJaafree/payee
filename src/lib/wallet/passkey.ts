// SPDX-License-Identifier: MIT
import { bytesToHex, encodeAbiParameters, hexToBytes, type Hex } from "viem";

/**
 * Passkeys (WebAuthn, P-256) as wallet keys. The private key never leaves the device's authenticator
 * (iCloud Keychain, Google Password Manager, a security key); we only ever see the public key and
 * signatures. The wallet contract verifies those signatures on-chain (Solady WebAuthn + P256VERIFY).
 */

const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

export type Passkey = { credentialId: Hex; x: Hex; y: Hex };

export const passkeysSupported = () =>
  typeof window !== "undefined" && !!window.PublicKeyCredential && !!navigator.credentials?.create;

const buf = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

/** Creates a new discoverable passkey for `<label>.wallet.payee.eth`. The user handle starts with the
 * label, so signing in later can find the wallet from the passkey alone (see `labelOfHandle`).
 *
 * A recovery passkey gets its own handle, `<label>#<time>`. A password manager keeps one passkey per
 * site and user handle and silently overwrites the old one, so reusing the bare label would delete the
 * passkey the wallet still trusts, and with it the owner's power to cancel a recovery. */
export async function createPasskey(label: string, opts: { recovery?: boolean } = {}): Promise<Passkey> {
  const name = `${label}.wallet.payee.eth`;
  const handle = opts.recovery ? `${label}#${Date.now().toString(36)}` : label;
  const displayName = opts.recovery ? `${name} (recovered ${new Date().toISOString().slice(0, 10)})` : name;
  const cred = (await navigator.credentials.create({
    publicKey: {
      rp: { name: "Payee", id: location.hostname },
      user: { id: buf(new TextEncoder().encode(handle)), name, displayName },
      challenge: buf(crypto.getRandomValues(new Uint8Array(32))),
      pubKeyCredParams: [{ type: "public-key", alg: -7 }], // ES256 = P-256
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      attestation: "none",
      timeout: 120_000,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("No passkey was created.");
  const response = cred.response as AuthenticatorAttestationResponse;
  const spki = response.getPublicKey?.();
  if (!spki) throw new Error("This browser can't export the passkey's public key. Try a recent Chrome, Safari or Firefox.");
  const raw = new Uint8Array(spki); // SPKI for P-256 ends with 0x04 || x (32) || y (32)
  return {
    credentialId: bytesToHex(new Uint8Array(cred.rawId)),
    x: bytesToHex(raw.slice(-64, -32)),
    y: bytesToHex(raw.slice(-32)),
  };
}

/** The wallet label in a passkey's user handle: `alice` or, for a recovery passkey, `alice#<time>`. */
export const labelOfHandle = (handle: string) => handle.split("#")[0];

export type Assertion = { signature: Hex; credentialId: Hex; userHandle?: string };

/** Signs a 32-byte challenge with the passkey and returns it encoded as Solady's `WebAuthnAuth`.
 * Without `credentialId` the browser lets the user pick any of their Payee passkeys (sign in). */
export async function signWithPasskey(challenge: Hex, credentialId?: Hex): Promise<Assertion> {
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: buf(hexToBytes(challenge)),
      rpId: location.hostname,
      allowCredentials: credentialId ? [{ type: "public-key", id: buf(hexToBytes(credentialId)) }] : [],
      userVerification: "required",
      timeout: 120_000,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error("The passkey didn't sign.");
  const res = cred.response as AuthenticatorAssertionResponse;
  const clientDataJSON = new TextDecoder().decode(res.clientDataJSON);
  const challengeIndex = clientDataJSON.indexOf('"challenge":"');
  const typeIndex = clientDataJSON.indexOf('"type":"webauthn.get"');
  if (challengeIndex < 0 || typeIndex < 0) throw new Error("Unexpected passkey response.");
  const [r, s] = parseDerSignature(new Uint8Array(res.signature));
  const signature = encodeAbiParameters(
    [
      {
        type: "tuple",
        components: [
          { name: "authenticatorData", type: "bytes" },
          { name: "clientDataJSON", type: "string" },
          { name: "challengeIndex", type: "uint256" },
          { name: "typeIndex", type: "uint256" },
          { name: "r", type: "bytes32" },
          { name: "s", type: "bytes32" },
        ],
      },
    ],
    [
      {
        authenticatorData: bytesToHex(new Uint8Array(res.authenticatorData)),
        clientDataJSON,
        challengeIndex: BigInt(challengeIndex),
        typeIndex: BigInt(typeIndex),
        r,
        s,
      },
    ],
  );
  return {
    signature,
    credentialId: bytesToHex(new Uint8Array(cred.rawId)),
    userHandle: res.userHandle ? new TextDecoder().decode(res.userHandle) : undefined,
  };
}

/** ASN.1 DER `SEQUENCE { INTEGER r, INTEGER s }` → 32-byte r and low-s (the contract rejects high s). */
function parseDerSignature(der: Uint8Array): [Hex, Hex] {
  let o = 2;
  if (der[1] & 0x80) o += der[1] & 0x7f;
  const read = () => {
    if (der[o] !== 0x02) throw new Error("Bad signature encoding.");
    const len = der[o + 1];
    const v = der.slice(o + 2, o + 2 + len);
    o += 2 + len;
    return BigInt(bytesToHex(v));
  };
  const r = read();
  let s = read();
  if (s > P256_N / 2n) s = P256_N - s;
  const to32 = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
  return [to32(r), to32(s)];
}

/** Short, human-checkable fingerprint of a public key. */
export const keyFingerprint = (x: Hex) => `${x.slice(2, 6)}…${x.slice(-4)}`.toUpperCase();
