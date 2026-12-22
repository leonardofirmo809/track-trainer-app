// Cifra tokens e code_verifier da Garmin antes de irem para o banco.
//
// Secret GARMIN_TOKEN_KEYS (Cloudflare; nunca no repositório):
//   "1:<32 bytes em base64>" ou, após rotação, "1:<antiga>,2:<nova>".
// A maior versão cifra; as demais só decifram o que já existe.
// Formato gravado: v<versão>.<iv>.<cifra+tag>, em base64url.

export type GarminKeyring = { current: number; keys: ReadonlyMap<number, CryptoKey> };

/** Amarra a cifra ao dono e ao campo: copiada para outra linha, não abre. */
export type GarminSecretContext = {
  userId: string;
  field: "access_token" | "refresh_token" | "code_verifier";
};

const ENVELOPE = /^v(\d+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;

export function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const bin = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function additionalData(ctx: GarminSecretContext): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`garmin:${ctx.field}:${ctx.userId}`);
}

// As mensagens de erro nunca incluem a chave nem o valor recebido.
export async function loadGarminKeyring(secret: string | undefined): Promise<GarminKeyring> {
  if (!secret?.trim()) throw new Error("GARMIN_TOKEN_KEYS não configurado.");
  const keys = new Map<number, CryptoKey>();
  for (const entry of secret.split(",")) {
    const match = /^([1-9]\d*):([A-Za-z0-9+/_-]+={0,2})$/.exec(entry.trim());
    if (!match) throw new Error("GARMIN_TOKEN_KEYS em formato inválido.");
    const version = Number(match[1]);
    if (keys.has(version)) throw new Error("GARMIN_TOKEN_KEYS com versão repetida.");
    let raw: Uint8Array<ArrayBuffer>;
    try {
      raw = fromBase64(match[2]);
    } catch {
      throw new Error("GARMIN_TOKEN_KEYS em formato inválido.");
    }
    if (raw.length !== 32) throw new Error("Cada chave de GARMIN_TOKEN_KEYS deve ter 32 bytes.");
    keys.set(
      version,
      await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]),
    );
  }
  return { current: Math.max(...keys.keys()), keys };
}

export async function encryptGarminSecret(
  ring: GarminKeyring,
  plaintext: string,
  ctx: GarminSecretContext,
): Promise<string> {
  if (!plaintext) throw new Error("Nada para cifrar.");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: additionalData(ctx) },
    ring.keys.get(ring.current)!,
    new TextEncoder().encode(plaintext),
  );
  return `v${ring.current}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(cipher))}`;
}

export async function decryptGarminSecret(
  ring: GarminKeyring,
  envelope: string,
  ctx: GarminSecretContext,
): Promise<string> {
  const match = ENVELOPE.exec(envelope);
  const key = match ? ring.keys.get(Number(match[1])) : undefined;
  if (!match || !key) throw new Error("Não foi possível decifrar o dado Garmin.");
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(match[2]), additionalData: additionalData(ctx) },
      key,
      fromBase64(match[3]),
    );
    return new TextDecoder().decode(plain);
  } catch {
    throw new Error("Não foi possível decifrar o dado Garmin.");
  }
}

/** true quando o valor usa uma chave antiga e deve ser regravado. */
export function needsGarminReencryption(ring: GarminKeyring, envelope: string): boolean {
  const match = ENVELOPE.exec(envelope);
  return !!match && Number(match[1]) !== ring.current;
}

/** Valor aleatório de 256 bits (43 caracteres): serve de state, cookie e code_verifier PKCE. */
export function randomGarminToken(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

/** code_challenge S256 = base64url(sha256(code_verifier)), conforme a especificação da Garmin. */
export async function garminCodeChallenge(verifier: string): Promise<string> {
  return toBase64Url(await sha256(verifier));
}

/** Hash hexadecimal gravado no lugar do state e do cookie do navegador. */
export async function hashGarminToken(value: string): Promise<string> {
  return Array.from(await sha256(value), (b) => b.toString(16).padStart(2, "0")).join("");
}
