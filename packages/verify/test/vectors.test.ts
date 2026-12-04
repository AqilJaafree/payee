// SPDX-License-Identifier: MIT
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hostHash, isValidHost, normalizeHost, payeeAddress } from "../src/index.ts";

const inputs = JSON.parse(readFileSync(new URL("./vectors.inputs.json", import.meta.url), "utf8"));
const vectors = JSON.parse(readFileSync(new URL("./vectors.json", import.meta.url), "utf8"));
const chain = { factory: vectors.factory, vaultInitCodeHash: vectors.vaultInitCodeHash };

test("6.4 host normalisation matches the shared inputs", () => {
  for (const { input, expected } of inputs.hosts) {
    assert.equal(normalizeHost(input), expected, `normalizeHost(${JSON.stringify(input)})`);
  }
});

test("FAC-1 / VFY-1: payeeAddress matches PayeeFactory.addressOf on every vector", () => {
  assert.ok(vectors.vectors.length > 10);
  for (const v of vectors.vectors) {
    assert.equal(hostHash(v.host), v.hostHash, v.host);
    assert.equal(isValidHost(v.host), v.valid, v.host);
    assert.equal(payeeAddress(v.host, chain), v.address, v.host);
  }
});

test("payeeAddress normalises its input and refuses non-hosts", () => {
  const v = vectors.vectors.find((x: { host: string }) => x.host === "api.weather.xyz");
  assert.equal(payeeAddress("https://API.weather.xyz:443/forecast", chain), v.address);
  assert.throws(() => payeeAddress("http://127.0.0.1/", chain));
  assert.throws(() => payeeAddress("localhost", chain));
});

test("subdomains are distinct", () => {
  assert.notEqual(payeeAddress("api.weather.xyz", chain), payeeAddress("weather.xyz", chain));
});
