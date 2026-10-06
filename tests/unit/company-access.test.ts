// Run with: node --test tests/unit
// Pure-logic tests for the company access gate display helper. No
// Supabase/DB involved — see supabase/migrations/20260810120000_add_company_validity.sql
// (company_access_active) for the real, server-side enforcement this mirrors.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isCompanyAccessActive } from "../../src/lib/company-access.ts";

const NOW = new Date("2026-08-10T12:00:00.000Z");

test("active status with a future expiry is active", () => {
  assert.equal(
    isCompanyAccessActive({ status: "active", expiresAt: "2026-09-10T12:00:00.000Z" }, NOW),
    true,
  );
});

test("active status with a past expiry is NOT active (vencida)", () => {
  assert.equal(
    isCompanyAccessActive({ status: "active", expiresAt: "2026-08-01T00:00:00.000Z" }, NOW),
    false,
  );
});

test("expiresAt exactly equal to now is NOT active (>, not >=)", () => {
  assert.equal(
    isCompanyAccessActive({ status: "active", expiresAt: NOW.toISOString() }, NOW),
    false,
  );
});

test("inactive status is never active, even with a far-future expiry", () => {
  assert.equal(
    isCompanyAccessActive({ status: "inactive", expiresAt: "2099-01-01T00:00:00.000Z" }, NOW),
    false,
  );
});

test("null expiresAt is never active", () => {
  assert.equal(isCompanyAccessActive({ status: "active", expiresAt: null }, NOW), false);
});
