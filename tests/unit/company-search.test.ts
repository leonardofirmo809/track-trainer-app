// Run with: node --test tests/unit
// Pure-logic tests for the "Administração → Empresas" search box.
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeCompanySearch, matchesCompanySearch } from "../../src/lib/company-search.ts";

const company = {
  name: "Corrida  Livre   Assessoria",
  memberEmails: ["Coach.One@Example.com", "owner2@example.com"],
};

test("matches by company name, case-insensitive", () => {
  assert.equal(matchesCompanySearch(company, "corrida livre"), true);
  assert.equal(matchesCompanySearch(company, "CORRIDA LIVRE"), true);
});

test("matches by any linked member's e-mail, case-insensitive", () => {
  assert.equal(matchesCompanySearch(company, "coach.one@example.com"), true);
  assert.equal(matchesCompanySearch(company, "OWNER2@EXAMPLE.COM"), true);
});

test("ignores extra/duplicated whitespace on both the query and the stored name", () => {
  assert.equal(matchesCompanySearch(company, "  corrida    livre  "), true);
  assert.equal(normalizeCompanySearch("  a    b  c "), "a b c");
});

test("no match returns false", () => {
  assert.equal(matchesCompanySearch(company, "empresa que nao existe"), false);
  assert.equal(matchesCompanySearch(company, "random@other.com"), false);
});

test("empty/whitespace-only query matches everything (no filter applied)", () => {
  assert.equal(matchesCompanySearch(company, ""), true);
  assert.equal(matchesCompanySearch(company, "   "), true);
});

test("a company with no linked members can still be matched by name", () => {
  assert.equal(matchesCompanySearch({ name: "Sem Membros", memberEmails: [] }, "sem membros"), true);
  assert.equal(matchesCompanySearch({ name: "Sem Membros", memberEmails: [] }, "qualquer@email.com"), false);
});
