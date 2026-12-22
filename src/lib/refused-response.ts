/**
 * Uma recusa do servidor (`throw new Response(texto, { status: 403 })`) chega ao
 * navegador como valor de retorno, não como erro: a tela seguia como se tivesse
 * dado certo. Devolve o erro a lançar, ou null se não for recusa.
 *
 * Continua sendo Response (as telas usam `instanceof Response` e `.text()`), com
 * `message` para quem só lê `error.message`.
 */
export async function asRefusal(result: unknown): Promise<(Response & { message: string }) | null> {
  if (!(result instanceof Response) || result.ok) return null;
  const isText = !/text\/html/i.test(result.headers.get("content-type") ?? "");
  const text =
    (isText && (await result.text().catch(() => ""))) ||
    "Não foi possível concluir. Tente novamente.";
  return Object.assign(new Response(text, { status: result.status }), { message: text });
}
