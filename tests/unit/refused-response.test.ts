import assert from "node:assert/strict";
import { test } from "node:test";
import { asRefusal } from "../../src/lib/refused-response.ts";

test("a refusal becomes an error that screens can read either way", async () => {
  const refusal = await asRefusal(new Response("Sem permissão.", { status: 403 }));
  assert.ok(refusal instanceof Response);
  assert.equal(refusal.status, 403);
  assert.equal(refusal.message, "Sem permissão.");
  assert.equal(await refusal.text(), "Sem permissão.");
});

test("an empty or HTML refusal shows a generic message", async () => {
  for (const res of [
    new Response(null, { status: 500 }),
    new Response("<html>erro</html>", { status: 502, headers: { "content-type": "text/html" } }),
  ])
    assert.match((await asRefusal(res))!.message, /^Não foi possível concluir/);
});

test("normal results and successful responses pass through", async () => {
  for (const value of [
    undefined,
    null,
    { ok: true },
    [],
    new Response("x"),
    new Response(null, { status: 204 }),
  ])
    assert.equal(await asRefusal(value), null);
});
