// SPDX-License-Identifier: MIT
/**
 * Host normalisation (PRD 6.4). Lowercase, IDNA to punycode, strip scheme, port, path, query, userinfo
 * and the trailing dot; reject IP addresses, wildcards and anything that isn't a multi-label DNS name.
 * The result is exactly what `PayeeFactory.isValidHost` accepts, and `hostHash = keccak256(host)`.
 */
export function normalizeHost(input: string | null | undefined): string | null {
  if (typeof input !== "string") return null;
  let s = input.trim();
  if (!s || s.includes("*")) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(s);
  if (scheme && !s.slice(scheme[0].length).startsWith("//")) {
    // `mailto:x@y`, `data:…` have no host; `example.com:8080` is a bare host with a port.
    if (!/^[^:/]+:\d+(?:[/?#]|$)/.test(s)) return null;
  }
  if (!s.includes("://")) s = "https://" + s;

  let hostname: string;
  try {
    hostname = new URL(s).hostname; // WHATWG URL: lowercases, IDNA → punycode, drops userinfo/port/path
  } catch {
    return null;
  }
  if (hostname.startsWith("[")) return null; // IPv6
  if (hostname.endsWith(".")) hostname = hostname.slice(0, -1);
  if (/^\d+(\.\d+){3}$/.test(hostname)) return null; // IPv4 (URL canonicalises other IPv4 spellings to this)
  return isValidHost(hostname) ? hostname : null;
}

/** Same rule as `PayeeFactory.isValidHost`. */
export function isValidHost(host: string): boolean {
  if (host.length === 0 || host.length > 253) return false;
  const labels = host.split(".");
  if (labels.length < 2) return false;
  return labels.every((l) => l.length >= 1 && l.length <= 63 && /^[a-z0-9-]+$/.test(l));
}

/** The normalised host of a URL, or null. */
export const hostOf = (url: string | null | undefined) => normalizeHost(url);
