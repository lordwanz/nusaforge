import { existsSync, readFileSync } from "node:fs";

export interface TlsRuntimeConfig {
  insecure: boolean;
  caFile?: string;
}

const runtime: TlsRuntimeConfig = {
  insecure: false,
  caFile: undefined,
};

let cachedCaPath: string | undefined;
let cachedCaPem: string | undefined;

export function setTlsRuntime(opts: Partial<TlsRuntimeConfig>): void {
  if (typeof opts.insecure === "boolean") runtime.insecure = opts.insecure;
  if ("caFile" in opts) {
    runtime.caFile = opts.caFile?.trim() || undefined;
    cachedCaPath = undefined;
    cachedCaPem = undefined;
  }
}

export function getTlsRuntime(): TlsRuntimeConfig {
  const envInsecure =
    process.env.NUSA_TLS_INSECURE === "1" ||
    process.env.NUSA_TLS_INSECURE === "true" ||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0";
  const envCa =
    process.env.NUSA_CA_CERT?.trim() ||
    process.env.NODE_EXTRA_CA_CERTS?.trim() ||
    process.env.SSL_CERT_FILE?.trim() ||
    undefined;
  return {
    insecure: runtime.insecure || envInsecure,
    caFile: runtime.caFile ?? envCa,
  };
}

export function getTlsFetchOptions(): { rejectUnauthorized?: boolean; ca?: string } | undefined {
  const cfg = getTlsRuntime();
  const out: { rejectUnauthorized?: boolean; ca?: string } = {};

  if (cfg.insecure) {
    out.rejectUnauthorized = false;
  }

  if (cfg.caFile && existsSync(cfg.caFile)) {
    if (cachedCaPath !== cfg.caFile) {
      try {
        cachedCaPem = readFileSync(cfg.caFile, "utf8");
        cachedCaPath = cfg.caFile;
      } catch {
        cachedCaPem = undefined;
      }
    }
    if (cachedCaPem) out.ca = cachedCaPem;
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

const TLS_ERROR_CODES = new Set([
  "EPROTO",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "ERR_TLS_HANDSHAKE_TIMEOUT",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
]);

export function isTlsError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown; cause?: unknown };
  if (typeof e.code === "string" && TLS_ERROR_CODES.has(e.code)) return true;
  const msg = typeof e.message === "string" ? e.message : "";
  if (
    /certificate|self[- ]signed|unable to verify|unable to get local issuer|tls|ssl|cert_has_expired|altname/i.test(
      msg
    )
  ) {
    return true;
  }
  if (e.cause && e.cause !== err) return isTlsError(e.cause);
  return false;
}

export function formatTlsError(err: unknown, url?: string): string {
  const e = err as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const detail = e?.cause?.message || e?.message || String(err);
  const code = e?.cause?.code || e?.code;
  const target = url ? ` (${url})` : "";
  const codeTag = code ? ` [${code}]` : "";
  const extra =
    code === "EPROTO" || /does the server speak tls/i.test(detail)
      ? `Server/proxy tidak merespons TLS (domain mungkin diblokir ISP atau proxy HTTP). `
      : "";
  return (
    `TLS/SSL error${target}${codeTag}: ${detail}. ${extra}` +
    `Solusi: jalankan /tls on (atau set NUSA_TLS_INSECURE=1), atau atur sertifikat CA via /tls ca <path-pem>.`
  );
}

export async function tlsFetch(
  input: string | URL,
  init?: RequestInit & { tls?: Record<string, unknown> }
): Promise<Response> {
  const tlsOpts = getTlsFetchOptions();
  const mergedInit: RequestInit & { tls?: Record<string, unknown> } = tlsOpts
    ? { ...init, tls: { ...tlsOpts, ...(init?.tls ?? {}) } }
    : init ?? {};

  try {
    return await fetch(input, mergedInit as RequestInit);
  } catch (err) {
    if (isTlsError(err)) {
      throw new Error(formatTlsError(err, String(input)));
    }
    throw err;
  }
}
