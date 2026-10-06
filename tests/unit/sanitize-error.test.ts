// Run with: node --test tests/unit
// Pure-logic tests for the error redaction used before writing to
// admin_audit_log.metadata in the coach provisioning flow (see
// src/lib/coach-provisioning.ts). No Supabase/DB involved — the actual
// RPC/Auth API behavior is covered by
// scripts/verify-coach-provisioning-rls.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeError } from "../../src/lib/sanitize-error.ts";

test("plain Error is reduced to message + no code", () => {
  const result = sanitizeError(new Error("Solicitação não encontrada."));
  assert.equal(result.message, "Solicitação não encontrada.");
  assert.equal(result.code, undefined);
});

test("Postgrest-shaped error preserves its code", () => {
  const err = Object.assign(new Error("Empresa não encontrada."), { code: "P0002" });
  const result = sanitizeError(err);
  assert.equal(result.message, "Empresa não encontrada.");
  assert.equal(result.code, "P0002");
});

test("non-Error values are stringified, never thrown further", () => {
  const result = sanitizeError("plain string failure");
  assert.equal(result.message, "plain string failure");
});

test("something resembling a JWT is redacted, never logged verbatim", () => {
  const fakeJwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dGhpc19pc19hX2Zha2Vfc2lnbmF0dXJl";
  const result = sanitizeError(new Error(`Auth failed with token ${fakeJwt} attached`));
  assert.ok(!result.message.includes(fakeJwt), "raw JWT must never survive sanitizeError");
  assert.ok(result.message.includes("[redacted-jwt]"));
});

test("something resembling a Supabase service-role/publishable key is redacted", () => {
  const fakeKey = "sb_secret_" + "not-a-real-key_0000000000";
  const result = sanitizeError(new Error(`connection refused for key ${fakeKey}`));
  assert.ok(!result.message.includes(fakeKey), "raw service key must never survive sanitizeError");
  assert.ok(result.message.includes("[redacted-key]"));
});

test("very long messages are truncated (never grow admin_audit_log.metadata unbounded)", () => {
  const long = "x".repeat(5000);
  const result = sanitizeError(new Error(long));
  assert.ok(result.message.length <= 500);
});
