import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  formatTlsError,
  getTlsFetchOptions,
  isTlsError,
  setTlsRuntime,
} from "../src/tls";

afterEach(() => {
  setTlsRuntime({ insecure: false, caFile: undefined });
});

describe("tls helper", () => {
  test("isTlsError detects certificate and TLS error codes/messages", () => {
    expect(isTlsError({ code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" })).toBe(true);
    expect(isTlsError({ code: "EPROTO" })).toBe(true);
    expect(isTlsError({ code: "SELF_SIGNED_CERT_IN_CHAIN" })).toBe(true);
    expect(isTlsError(new Error("unable to get local issuer certificate"))).toBe(true);
    expect(isTlsError({ message: "fetch failed", cause: { code: "CERT_HAS_EXPIRED" } })).toBe(true);
    expect(isTlsError(new Error("ECONNREFUSED"))).toBe(false);
  });

  test("formatTlsError includes actionable /tls guidance", () => {
    const msg = formatTlsError(
      { code: "SELF_SIGNED_CERT_IN_CHAIN", message: "self-signed certificate" },
      "https://example.local"
    );
    expect(msg).toContain("https://example.local");
    expect(msg).toContain("SELF_SIGNED_CERT_IN_CHAIN");
    expect(msg).toContain("/tls on");
    expect(msg).toContain("/tls ca");
  });

  test("getTlsFetchOptions reflects insecure flag and custom CA PEM file", () => {
    expect(getTlsFetchOptions()).toBeUndefined();

    setTlsRuntime({ insecure: true });
    expect(getTlsFetchOptions()).toEqual({ rejectUnauthorized: false });

    const dir = mkdtempSync(join(tmpdir(), "nf-tls-"));
    const pem = join(dir, "ca.pem");
    writeFileSync(pem, "-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n", "utf8");
    setTlsRuntime({ insecure: false, caFile: pem });
    const opts = getTlsFetchOptions();
    expect(opts?.rejectUnauthorized).toBeUndefined();
    expect(opts?.ca).toContain("BEGIN CERTIFICATE");
  });
});
