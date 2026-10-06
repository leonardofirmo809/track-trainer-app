import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

// ── getMyCompany ─────────────────────────────────────────────────────────────
//
// Retorna a empresa da qual o usuário chamador é owner, ou null se ele não
// for owner de nenhuma empresa (corredor, coach comum, admin/coach de
// empresa que não é owner, etc.) — a UI usa isto para decidir se mostra a
// seção "Empresa" em Minha Conta. Roda pela sessão do próprio usuário
// (context.supabase): a RLS de company_members ("user sees own membership")
// e de companies ("members see own company") já restringem naturalmente o
// resultado à própria empresa, sem precisar de nenhuma checagem adicional
// aqui — não há como este endpoint vazar dados de outra empresa.

export const getMyCompany = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("company_members")
      .select("companies(id, name, slug)")
      .eq("user_id", context.userId)
      .eq("role", "owner")
      .limit(1)
      .maybeSingle();

    if (error) throw new Response(error.message, { status: 500 });
    if (!data?.companies) return null;
    return data.companies;
  });

// ── updateMyCompanyName ──────────────────────────────────────────────────────
//
// Único campo alterável pelo owner: name. plan/status/created_by/slug nunca
// são aceitos aqui nem existem no schema — update_own_company_name (RPC)
// também só toca a coluna name, e confirma internamente que o chamador é
// owner daquela empresa específica (is_company_owner(auth.uid(), _company_id)),
// então não há como um owner alterar o nome de uma empresa alheia mesmo
// manipulando o companyId no client.

const updateNameSchema = z.object({
  companyId: z.string().uuid(),
  name: z.string().trim().min(2).max(120),
});

export const updateMyCompanyName = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => updateNameSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: company, error } = await context.supabase
      .rpc("update_own_company_name", { _company_id: data.companyId, _new_name: data.name })
      .single();

    if (error) throw new Response(error.message, { status: 400 });
    return company;
  });
