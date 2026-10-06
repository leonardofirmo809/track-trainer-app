// Run with: node --test tests/unit
// Pure-logic tests for the commercial-plan foundation (Fase 1: Básico/Completo).
// No Supabase/DB involved — see admin-companies.functions.ts and the new
// create_company_with_plan/update_company_plan RPCs for how real writes and
// their atomicity/authorization are handled.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COMPANY_PLAN_VALUES,
  COMPANY_PLAN_LABEL,
  decidePlanChange,
} from "../../src/lib/company-plan.ts";

test("only two plans exist, in the exact values the DB enum expects", () => {
  assert.deepEqual(COMPANY_PLAN_VALUES, ["basico", "completo"]);
});

test("labels match the required PT-BR copy", () => {
  assert.equal(COMPANY_PLAN_LABEL.basico, "Plano Básico");
  assert.equal(COMPANY_PLAN_LABEL.completo, "Plano Completo");
});

test("basico -> completo is an upgrade", () => {
  const d = decidePlanChange("basico", "completo");
  assert.equal(d.ok, true);
  assert.equal(d.direction, "upgrade");
});

test("completo -> basico is a downgrade", () => {
  const d = decidePlanChange("completo", "basico");
  assert.equal(d.ok, true);
  assert.equal(d.direction, "downgrade");
});

test("basico -> basico is rejected as a no-op, with an explanatory message", () => {
  const d = decidePlanChange("basico", "basico");
  assert.equal(d.ok, false);
  assert.equal(d.direction, "same");
  assert.equal(d.error, "A empresa já está no Plano Básico.");
});

test("completo -> completo is rejected as a no-op, with an explanatory message", () => {
  const d = decidePlanChange("completo", "completo");
  assert.equal(d.ok, false);
  assert.equal(d.direction, "same");
  assert.equal(d.error, "A empresa já está no Plano Completo.");
});
