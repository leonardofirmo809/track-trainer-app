-- Corrige uma lacuna real encontrada durante a validação pós-deploy em
-- produção (não é uma nova funcionalidade — é um bug na migration anterior,
-- 20260804120000_add_company_plan.sql): company_plan_history.changed_by
-- tem `REFERENCES auth.users(id) ON DELETE SET NULL`, propositalmente, para
-- que o histórico sobreviva à exclusão futura do usuário responsável (mesmo
-- raciocínio de companies.created_by). Mas o trigger
-- protect_company_plan_history_writes() bloqueia QUALQUER UPDATE fora da
-- janela autorizada pelas RPCs — inclusive o UPDATE que a própria ação de
-- integridade referencial ON DELETE SET NULL dispara quando um usuário
-- referenciado em changed_by é excluído. Resultado real, reproduzido em
-- produção: excluir um usuário que já alterou o plano de alguma empresa
-- falha com "company_plan_history só pode ser escrita pelas RPCs...", em
-- vez de silenciosamente zerar changed_by como o schema pretende.
--
-- Correção: o trigger passa a reconhecer e permitir especificamente esse
-- formato de UPDATE (changed_by vira NULL, todas as outras colunas
-- permanecem idênticas) sem exigir a flag de autorização — é exatamente,
-- e apenas, o formato que a ação ON DELETE SET NULL produz. Qualquer outra
-- alteração (a qualquer outra coluna, ou changed_by para um valor não-nulo
-- diferente) continua exigindo a janela autorizada das RPCs, como antes.
CREATE OR REPLACE FUNCTION public.protect_company_plan_history_writes()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.changed_by IS NULL
     AND NEW.company_id IS NOT DISTINCT FROM OLD.company_id
     AND NEW.previous_plan IS NOT DISTINCT FROM OLD.previous_plan
     AND NEW.new_plan IS NOT DISTINCT FROM OLD.new_plan
     AND NEW.origin IS NOT DISTINCT FROM OLD.origin
     AND NEW.reason IS NOT DISTINCT FROM OLD.reason
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
  THEN
    RETURN NEW;
  END IF;

  IF current_setting('app.company_plan_write_authorized', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'company_plan_history só pode ser escrita pelas RPCs create_company_with_plan/update_company_plan.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;
