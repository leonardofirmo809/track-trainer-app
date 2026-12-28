# Garmin: responsabilidades e diagnóstico

## Quem controla o quê

| Assunto                                               | 8020Pace                                | Garmin Connect ou relógio                |
| ----------------------------------------------------- | --------------------------------------- | ---------------------------------------- |
| Etapas, repetições, tempo, distância e faixa de ritmo | Define e envia                          | Executa                                  |
| Atraso, sensibilidade e repetição do alerta de ritmo  | Sem campo na especificação              | Decide                                   |
| Passagem automática entre etapas                      | Só pela duração enviada                 | Executa                                  |
| Texto da etapa                                        | Envia (`description`)                   | Decide quando e por quanto tempo mostrar |
| Auto Pause, volta automática, telas e firmware        | Sem acesso                              | Decide                                   |
| Chegada do treino ao relógio                          | Não é informada pela API                | Sincroniza                               |
| Modelo do relógio                                     | Só depois de uma corrida (`deviceName`) | Informa                                  |

Fonte: `training-api-workouts.json` e `wellness-api.json`, do portal da Garmin. Nenhum dos
dois permite consultar capacidades ou firmware.

## Aceito não é sincronizado

`accepted` (e `sent`, em `garmin_workout_sends`) quer dizer que a API da Garmin criou o treino
e aceitou a data. O treino só chega ao relógio quando o atleta sincroniza, e a API não avisa.
Receber uma corrida no dia também não prova qual treino foi seguido.

## Consultas (somente leitura)

```sql
-- Envios que não deram certo nos últimos 7 dias
SELECT created_at, user_id, workout_date, workout_key, operation, result, step, http_status
FROM public.garmin_send_log
WHERE result <> 'accepted' AND created_at > now() - interval '7 days'
ORDER BY created_at DESC;

-- Por que avisos não foram aproveitados
SELECT l.kind, s.key AS motivo, sum(s.value::int) AS quantidade
FROM public.garmin_webhook_log l, jsonb_each_text(l.skipped) s
WHERE l.received_at > now() - interval '7 days'
GROUP BY 1, 2 ORDER BY 3 DESC;
```

| Etapa (`step`)  | O que conferir                                             |
| --------------- | ---------------------------------------------------------- |
| `authorization` | Conexão, permissão na Garmin e aceite do atleta            |
| `token`         | Renovação do acesso; ver `garmin_audit_events`             |
| `workout`       | A Garmin recusou criar ou apagar o treino                  |
| `structure`     | A Garmin devolveu etapas diferentes; o treino foi retirado |
| `schedule`      | O treino foi criado, mas a data foi recusada               |
| `internal`      | Falha nossa; ver o log do Worker                           |

`operation = 'cleanup'`: a cópia antiga pode ter ficado na Garmin e aparecer repetida.

| Motivo (`skipped`)          | Significado                                           |
| --------------------------- | ----------------------------------------------------- |
| `unknown_athlete`           | Nenhuma conta conectada com esse atleta               |
| `not_allowed`               | Sem conexão ativa, permissão ou aceite                |
| `other_sport`               | A atividade não é corrida                             |
| `unusable`                  | Detalhe de outro esporte ou sem amostras              |
| `no_data`                   | Aviso sem os dados; conferir se o portal está em Push |
| `too_large`, `invalid_body` | Corpo acima do limite ou que não é JSON               |
| `duplicate`                 | Nada mudou em relação ao gravado                      |
| `stale`                     | Versão anterior (ou menos completa) que a gravada     |
| `conflict`                  | Não dá para saber qual é a mais nova; ver abaixo      |
| `error`                     | Falha nossa; a Garmin recebe 503                      |

Os registros não têm conteúdo de treino, dado de saúde nem token, e são apagados após 30 dias.
O de envios também é apagado quando o atleta desconecta.

## Qual versão de uma corrida vale

A Garmin não envia a data de alteração. O único sinal documentado é `manual`, que só existe na
atividade criada ou editada à mão no Garmin Connect. A ordem de chegada nunca decide.

| Gravada    | Chegou     | Resultado                                                              |
| ---------- | ---------- | ---------------------------------------------------------------------- |
| Qualquer   | Igual      | Nada muda (`duplicate`)                                                |
| Qualquer   | Com campos | Completa o que faltava; campo ausente não apaga nada                   |
| Do relógio | Editada    | A editada entra; a anterior fica em `replaced` por 30 dias             |
| Editada    | Do relógio | Fica a editada (`stale`)                                               |
| Mesmo tipo | Diferente  | Fica a gravada; a outra vai para `garmin_activity_issues` (`conflict`) |

Entre versões sem ordem conhecida, e só enquanto ninguém escolhe, os indicadores usam a editada à
mão; se empatar, a de menor distância e depois a de menor duração. É provisório, não depende de qual
chegou primeiro e não aumenta o volume. A visão `garmin_runs` aplica essa regra e as decisões; toda
tela lê dela, nunca de `garmin_activities`.

## Decisões sobre corridas

A tela **Corridas para revisar** (`/resultados/revisar`) mostra as dúvidas. Cada decisão fica em
`garmin_run_decisions` (quem, quando, o quê e como desfazer) e o efeito em `garmin_run_choices` e
`garmin_run_links`. O que veio da Garmin não é alterado, então um aviso novo não desfaz a decisão: uma
versão diferente vira outra pergunta. O aluno com treinador só liga corridas a treinos; o resto é do
treinador. O corredor sem treinador decide tudo.

Na atividade composta contam as partes, não a principal (`counted = false`), a não ser que alguém
já tenha ligado a principal a um treino à mão.

```sql
-- Inconsistências à espera de análise (tem dado de corrida: consulte só o necessário)
SELECT kind, count(*), max(created_at) FROM public.garmin_activity_issues GROUP BY kind;
```

As inconsistências somem junto com a corrida, inclusive ao retirar a autorização ou desconectar.
