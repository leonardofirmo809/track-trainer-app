import { createStart, createMiddleware } from "@tanstack/react-start";

import { renderErrorPage } from "./lib/error-page";
import { asRefusal } from "./lib/refused-response";
import { attachSupabaseAuth } from "@/integrations/supabase/auth-attacher";

const errorMiddleware = createMiddleware().server(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    if (error != null && typeof error === "object" && "statusCode" in error) {
      throw error;
    }
    console.error(error);
    return new Response(renderErrorPage(), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
});

// Recusa do servidor vira erro na tela, em vez de parecer sucesso.
const refusalMiddleware = createMiddleware({ type: "function" }).client(async ({ next }) => {
  const outcome = await next();
  const refusal = await asRefusal((outcome as { result?: unknown }).result);
  if (refusal) throw refusal;
  return outcome;
});

export const startInstance = createStart(() => ({
  functionMiddleware: [refusalMiddleware, attachSupabaseAuth],
  requestMiddleware: [errorMiddleware],
}));
