// Run with: node --test tests/unit
// Pure-logic tests for the "Com empresa / Sem empresa" filter on the admin
// Usuários screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { matchesCompanyFilter, USER_COMPANY_FILTER_VALUES } from "../../src/lib/user-company-filter.ts";

test("only three filter values exist, in the exact strings the UI expects", () => {
  assert.deepEqual(USER_COMPANY_FILTER_VALUES, ["all", "with", "without"]);
});

test("'all' matches everyone regardless of company/role", () => {
  assert.equal(matchesCompanyFilter({ roles: ["coach"], hasCompany: false }, "all"), true);
  assert.equal(matchesCompanyFilter({ roles: ["admin"], hasCompany: true }, "all"), true);
});

test("coach without company appears under 'without'", () => {
  assert.equal(matchesCompanyFilter({ roles: ["coach"], hasCompany: false }, "without"), true);
});

test("runner without company appears under 'without'", () => {
  assert.equal(matchesCompanyFilter({ roles: ["runner"], hasCompany: false }, "without"), true);
});

test("coach WITH company does not appear under 'without'", () => {
  assert.equal(matchesCompanyFilter({ roles: ["coach"], hasCompany: true }, "without"), false);
});

test("runner WITH company (students.company_id set) does not appear under 'without'", () => {
  assert.equal(matchesCompanyFilter({ roles: ["runner"], hasCompany: true }, "without"), false);
});

test("global admin NEVER appears under 'without', even without a company", () => {
  assert.equal(matchesCompanyFilter({ roles: ["admin"], hasCompany: false }, "without"), false);
  assert.equal(matchesCompanyFilter({ roles: ["admin", "coach"], hasCompany: false }, "without"), false);
});

test("global admin CAN appear under 'with' if they do have a company", () => {
  assert.equal(matchesCompanyFilter({ roles: ["admin", "coach"], hasCompany: true }, "with"), true);
});

test("coach+runner without company appears under 'without' (not excluded just for being dual-role)", () => {
  assert.equal(matchesCompanyFilter({ roles: ["coach", "runner"], hasCompany: false }, "without"), true);
});

test("'with' only matches users that actually have a company", () => {
  assert.equal(matchesCompanyFilter({ roles: ["coach"], hasCompany: false }, "with"), false);
  assert.equal(matchesCompanyFilter({ roles: ["runner"], hasCompany: true }, "with"), true);
});
