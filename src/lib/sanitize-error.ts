// Pure, dependency-free by design — same convention as company-plan.ts.
// Extracted out of coach-provisioning.ts so it can be unit-tested directly
// (that module imports supabaseAdmin and other "@/" aliases a plain
// `node --test` run can't resolve without a bundler). Used to sanitize any
// error before it is written into admin_audit_log.metadata — never grants
// nor denies anything, purely a redaction/formatting helper.

// Nunca grava o objeto de erro bruto no audit log — só message/code, com
// tamanho limitado, e uma redação defensiva de qualquer coisa que pareça
// um token/JWT/chave de serviço (nenhum destes deveria aparecer em um erro
// de Postgrest/GoTrue normal, mas a checagem é barata e evita qualquer
// vazamento acidental caso um erro futuro inclua cabeçalhos/payload).
export function sanitizeError(err: unknown): { message: string; code?: string } {
  const raw = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: string } | undefined)?.code;
  const redacted = raw
    .replace(/[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[redacted-jwt]")
    .replace(/sb_(publishable|secret)_[A-Za-z0-9_-]+/g, "[redacted-key]")
    .slice(0, 500);
  return { message: redacted, code };
}
