-- Fecha o único bypass real encontrado na checagem final pré-deploy da
-- validade de planos: get_students_last_activity() é SECURITY DEFINER, então
-- NÃO passa pelas policies RESTRICTIVE de students/tests (que já bloqueiam
-- acesso a empresa vencida) — ela tem sua própria condição WHERE, escrita
-- antes de expires_at existir, que só checava companies.status = 'active'
-- (nunca vencimento). Um coach/owner/admin de uma empresa com status='active'
-- mas já vencida continuava recebendo student_id + last_test_at reais desta
-- RPC mesmo depois do RESTRICTIVE bloquear o SELECT direto em students/tests.
--
-- Fix mínimo, aditivo: mantém toda a lógica de QUEM pode ver (coach_id
-- direto, runner dono, admin, membro de empresa com papel/flag adequado)
-- exatamente como estava, e adiciona por cima o mesmo gate central usado nas
-- RESTRICTIVE policies (admin bypassa; aluno sem empresa nunca é afetado;
-- aluno com empresa exige company_access_active) — mesmo padrão de
-- "permissiva AND central", não uma reescrita da regra de negócio existente.
CREATE OR REPLACE FUNCTION public.get_students_last_activity()
 RETURNS TABLE(student_id uuid, last_test_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT t.student_id, MAX(t.created_at) AS last_test_at
  FROM public.tests t
  JOIN public.students s ON s.id = t.student_id
  WHERE (
      s.coach_id = auth.uid()
      OR s.user_id = auth.uid()
      OR public.has_role(auth.uid(), 'admin')
      OR (
        s.company_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM public.company_members cm
          JOIN public.companies co ON co.id = cm.company_id
          WHERE cm.company_id = s.company_id
            AND cm.user_id = auth.uid()
            AND co.status = 'active'
            AND (cm.role IN ('owner', 'admin') OR cm.can_manage_students = true OR cm.can_manage_training = true)
        )
      )
    )
    AND (public.has_role(auth.uid(), 'admin') OR public.student_company_access_active(s.id))
  GROUP BY t.student_id;
$function$;
