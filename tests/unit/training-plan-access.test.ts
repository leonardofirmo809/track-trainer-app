// Run with: node --test tests/unit
// Pure-logic tests for the Fase 2 commercial-plan gate: which distances a
// company's plan unlocks when CREATING a new training_plans row. No
// Supabase/DB involved — see company-permissions.server.ts
// (assertCanCreateTrainingPlan) for how real context is built, and
// scripts/verify-company-plan-rls.mjs for the RLS-level equivalent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canCreateTrainingPlan } from "../../src/lib/training-plan-access.ts";

const base = {
  companyPlan: null as "basico" | "completo" | null,
  planType: "10km" as const,
  hasCompany: true,
  isGlobalAdmin: false,
};

test("global admin can always create, regardless of distance or company plan", () => {
  assert.equal(canCreateTrainingPlan({ ...base, isGlobalAdmin: true, companyPlan: "basico", planType: "42km" }), true);
});

test("user with no company can always create, regardless of distance", () => {
  assert.equal(canCreateTrainingPlan({ ...base, hasCompany: false, companyPlan: null, planType: "42km" }), true);
});

test("5km is always allowed, even for a Plano Básico company", () => {
  assert.equal(canCreateTrainingPlan({ ...base, companyPlan: "basico", planType: "5km" }), true);
});

test("Plano Completo company can create every distance", () => {
  for (const planType of ["5km", "10km", "21km", "42km"] as const) {
    assert.equal(canCreateTrainingPlan({ ...base, companyPlan: "completo", planType }), true, planType);
  }
});

test("Plano Básico company is blocked from creating 10km", () => {
  assert.equal(canCreateTrainingPlan({ ...base, companyPlan: "basico", planType: "10km" }), false);
});

test("Plano Básico company is blocked from creating 21km", () => {
  assert.equal(canCreateTrainingPlan({ ...base, companyPlan: "basico", planType: "21km" }), false);
});

test("Plano Básico company is blocked from creating 42km", () => {
  assert.equal(canCreateTrainingPlan({ ...base, companyPlan: "basico", planType: "42km" }), false);
});

test("global admin bypass takes precedence even when hasCompany is true and plan is basico", () => {
  assert.equal(canCreateTrainingPlan({ ...base, isGlobalAdmin: true, hasCompany: true, companyPlan: "basico", planType: "21km" }), true);
});
