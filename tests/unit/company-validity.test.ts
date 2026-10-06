// Run with: node --test tests/unit
// Pure-logic tests for the billing-cycle vocabulary and the renewal preview
// calculator shown in the admin "Renovar acesso" dialog before confirmation.
// No Supabase/DB involved — renew_company_access (RPC) is the real authority
// and recomputes this same math server-side; see
// supabase/migrations/20260810120000_add_company_validity.sql.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BILLING_CYCLE_VALUES,
  BILLING_CYCLE_LABEL,
  BILLING_CYCLE_MONTHS,
  addBillingCycle,
  previewRenewal,
} from "../../src/lib/company-validity.ts";

test("exactly the 4 cycles required by spec, in the exact enum values the DB expects", () => {
  assert.deepEqual(BILLING_CYCLE_VALUES, ["monthly", "quarterly", "semiannual", "annual"]);
});

test("labels match the required PT-BR copy", () => {
  assert.equal(BILLING_CYCLE_LABEL.monthly, "Mensal");
  assert.equal(BILLING_CYCLE_LABEL.quarterly, "Trimestral");
  assert.equal(BILLING_CYCLE_LABEL.semiannual, "Semestral");
  assert.equal(BILLING_CYCLE_LABEL.annual, "Anual");
});

test("months mapping matches spec: 1/3/6/12", () => {
  assert.deepEqual(BILLING_CYCLE_MONTHS, { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 });
});

test("addBillingCycle adds the right number of months", () => {
  const base = new Date("2026-01-15T00:00:00.000Z");
  assert.equal(addBillingCycle(base, "monthly").toISOString(), "2026-02-15T00:00:00.000Z");
  assert.equal(addBillingCycle(base, "quarterly").toISOString(), "2026-04-15T00:00:00.000Z");
  assert.equal(addBillingCycle(base, "semiannual").toISOString(), "2026-07-15T00:00:00.000Z");
  assert.equal(addBillingCycle(base, "annual").toISOString(), "2027-01-15T00:00:00.000Z");
});

test("renewal while still active adds the chosen period to the CURRENT expiry, not to now", () => {
  const now = new Date("2026-08-10T12:00:00.000Z");
  const currentExpiresAt = new Date("2026-09-01T00:00:00.000Z"); // still in the future
  const preview = previewRenewal(currentExpiresAt, "monthly", now);
  assert.equal(preview.wasExpired, false);
  assert.equal(preview.baseDate.toISOString(), currentExpiresAt.toISOString());
  assert.equal(preview.newExpiresAt.toISOString(), "2026-10-01T00:00:00.000Z");
});

test("renewal after expiry starts from NOW, not from the old (already-past) expiry", () => {
  const now = new Date("2026-08-10T12:00:00.000Z");
  const currentExpiresAt = new Date("2026-07-01T00:00:00.000Z"); // already in the past
  const preview = previewRenewal(currentExpiresAt, "quarterly", now);
  assert.equal(preview.wasExpired, true);
  assert.equal(preview.baseDate.toISOString(), now.toISOString());
  assert.equal(preview.newExpiresAt.toISOString(), "2026-11-10T12:00:00.000Z");
});

test("renewal exactly at the expiry instant counts as expired (base = now)", () => {
  const now = new Date("2026-08-10T12:00:00.000Z");
  const preview = previewRenewal(now, "annual", now);
  assert.equal(preview.wasExpired, true);
});

test("the chosen renewal cycle may differ from whatever the company had before — previewRenewal doesn't know or care about the previous cycle", () => {
  const now = new Date("2026-08-10T12:00:00.000Z");
  const currentExpiresAt = new Date("2027-08-10T12:00:00.000Z"); // was annual
  const preview = previewRenewal(currentExpiresAt, "monthly", now); // renews monthly instead
  assert.equal(preview.newExpiresAt.toISOString(), "2027-09-10T12:00:00.000Z");
});
