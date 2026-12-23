import assert from "node:assert/strict";
import { test } from "node:test";
import { planAnchorMonday } from "../../src/lib/plan-anchor.ts";

// O erro só aparece a oeste de Greenwich.
process.env.TZ = "America/Sao_Paulo";

test("a semana 1 começa na segunda da semana de início, inclusive se começar na segunda", () => {
  const monday = (start: string) => planAnchorMonday(start).toString().slice(0, 24);
  for (let day = 21; day <= 27; day++)
    assert.equal(monday(`2026-12-${day}`), "Mon Dec 21 2026 00:00:00", `início no dia ${day}`);
  assert.equal(monday("2026-12-28"), "Mon Dec 28 2026 00:00:00");
  // Data com hora (created_at) continua valendo pelo dia local.
  assert.equal(monday("2026-12-21T02:00:00Z"), "Mon Dec 14 2026 00:00:00");
});
