/** Texto para mostrar ao usuário a partir do erro de uma server function. */
export async function errorText(e: unknown, fallback: string): Promise<string> {
  if (e instanceof Response) return (await e.text()) || fallback;
  return e instanceof Error && e.message ? e.message : fallback;
}
