import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Watch } from "lucide-react";
import { toast } from "sonner";
import {
  allowRunDetails,
  disconnectGarminAccount,
  getGarminStatus,
  revokeGarminPurpose,
  setCoachPermission,
  startGarminConnection,
} from "@/lib/garmin.functions";
import {
  GARMIN_OFFERED_PURPOSES,
  garminConsentSigner,
  type GarminPurpose,
} from "@/lib/garmin-consent";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { errorText } from "@/lib/error-text";
import { PRIVACY_POLICY_URL } from "@/lib/legal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

type Offered = (typeof GARMIN_OFFERED_PURPOSES)[number];

// Alterou estes textos? Atualize GARMIN_CONSENT_VERSION.
const PURPOSE_TEXT: Record<Offered, { title: string; description: string }> = {
  activities: {
    title: "Receber minhas atividades",
    description:
      "Tipo, data, horário, duração, distância, ritmo médio e frequência cardíaca média (dado de saúde) dos treinos gravados. O aviso da Garmin traz também a localização, que não guardamos.",
  },
  activity_details: {
    title: "Receber os detalhes das corridas",
    description:
      "Voltas e, ao longo da corrida, frequência cardíaca (dado de saúde), ritmo, altitude, cadência e potência. Também frequência cardíaca e ritmo máximos, subida, descida, calorias, passos e modelo do relógio. O trajeto não é guardado.",
  },
  workouts: {
    title: "Enviar treinos para o meu Garmin",
    description:
      "Os treinos da sua planilha aparecem no seu relógio. Se você adiantar um deles no Garmin, a planilha acompanha a data.",
  },
};

const OUTCOME_TEXT: Record<string, string> = {
  recusado: "A autorização não foi concluída na Garmin. Nenhuma conta foi conectada.",
  expirado: "O pedido de conexão expirou ou veio de outro navegador. Tente conectar de novo.",
  "em-uso": "Essa conta Garmin já está conectada a outro atleta no 8020Pace.",
  aguarde:
    "Você desconectou há pouco, e a Garmin leva alguns minutos para concluir. Espere 5 minutos e conecte de novo.",
  erro: "Não foi possível concluir a conexão com a Garmin. Tente novamente em alguns minutos.",
};

export function GarminCard({ outcome }: { outcome?: string }) {
  const [open, setOpen] = useState(false);
  const statusQ = useQuery({
    queryKey: ["garmin-status"],
    queryFn: () => getGarminStatus(),
    staleTime: 30_000,
  });
  const status = statusQ.data;
  if (!status?.available) return null;

  return (
    <section>
      <h2 className="text-lg font-semibold mb-3">Integrações</h2>
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Watch className="size-4 text-muted-foreground" />
            <CardTitle className="text-base">Garmin Connect™</CardTitle>
            {status.connected && status.state === "connected" && (
              <Badge variant="outline" className="text-xs border-emerald-500 text-emerald-600">
                <CheckCircle2 className="size-3 mr-1" />
                Conectado
              </Badge>
            )}
          </div>
          <CardDescription>
            {status.connected
              ? `Conectado em ${new Date(status.connectedAt).toLocaleDateString("pt-BR")}.`
              : "Conecte sua conta Garmin ao 8020Pace. Você escolhe o que compartilhar."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {!status.connected && outcome && OUTCOME_TEXT[outcome] && (
            <p role="alert" className="text-sm text-destructive">
              {OUTCOME_TEXT[outcome]}
            </p>
          )}
          {!status.connected && !outcome && status.endedByGarmin && (
            <p role="alert" className="text-sm text-destructive">
              A autorização foi encerrada na Garmin ou venceu. Conecte de novo para continuar.
            </p>
          )}
          {status.connected ? (
            <ConnectedPanel
              state={status.state}
              active={status.activePurposes}
              company={status.company}
              signer={status.signer}
            />
          ) : (
            <Button onClick={() => setOpen(true)}>Conectar ao Garmin Connect</Button>
          )}
        </CardContent>
        {!status.connected && (
          <ConsentDialog open={open} onOpenChange={setOpen} knownSigner={status.signer} />
        )}
      </Card>
    </section>
  );
}

const STATE_TEXT = {
  connected: null,
  suspended:
    "Não conseguimos confirmar sua autorização com a Garmin. Nenhum dado é usado até a confirmação, que tentamos de novo automaticamente.",
  leaving:
    "Já paramos de usar seus dados. Falta a Garmin confirmar a saída; tentamos de novo automaticamente.",
};

function ConnectedPanel({
  state,
  active,
  company,
  signer,
}: {
  state: keyof typeof STATE_TEXT;
  active: GarminPurpose[];
  company: Company | null;
  signer: ReturnType<typeof garminConsentSigner>;
}) {
  const qc = useQueryClient();
  // "all" = desconectar; uma finalidade = retirar só ela.
  const [confirming, setConfirming] = useState<Offered | "all" | null>(null);
  const [working, setWorking] = useState(false);
  const [allowing, setAllowing] = useState(false);
  // Os detalhes dependem das corridas: saem junto.
  const leavesAll =
    confirming === "all" ||
    (confirming !== null &&
      active.every(
        (p) => p === confirming || (confirming === "activities" && p === "activity_details"),
      ));

  async function handleConfirm() {
    if (!confirming) return;
    setWorking(true);
    try {
      const { result } =
        confirming === "all"
          ? await disconnectGarminAccount()
          : await revokeGarminPurpose({ data: { purpose: confirming } });
      toast.success(
        result === "revoked"
          ? "Autorização retirada."
          : result === "disconnected"
            ? "Garmin desconectada. Se quiser conectar de novo, espere uns 5 minutos."
            : "Paramos de usar seus dados. A Garmin ainda vai confirmar a saída.",
      );
    } catch (e) {
      toast.error(
        e instanceof Response
          ? await e.text()
          : e instanceof Error
            ? e.message
            : "Não foi possível concluir. Tente novamente.",
      );
    } finally {
      setWorking(false);
      setConfirming(null);
      await qc.invalidateQueries({ queryKey: ["garmin-status"] });
    }
  }

  return (
    <>
      {STATE_TEXT[state] ? (
        <p role="status" className="text-sm text-muted-foreground">
          {STATE_TEXT[state]}
        </p>
      ) : (
        <ul className="space-y-2 text-sm">
          {GARMIN_OFFERED_PURPOSES.map((p) => (
            <li key={p} className="flex items-center justify-between gap-4">
              <span>{PURPOSE_TEXT[p].title}</span>
              {active.includes(p) ? (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Retirar autorização: ${PURPOSE_TEXT[p].title}`}
                  onClick={() => setConfirming(p)}
                >
                  Retirar
                </Button>
              ) : p === "activity_details" && active.includes("activities") ? (
                <Button size="sm" variant="outline" onClick={() => setAllowing(true)}>
                  Autorizar
                </Button>
              ) : (
                <span className="text-muted-foreground">Não autorizado</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {state === "connected" && company && active.includes("workouts") && (
        <CoachSwitch company={company} permission="workouts" />
      )}
      {state === "connected" && company && active.includes("activities") && (
        <CoachSwitch company={company} permission="data" />
      )}
      {state === "connected" && company?.data && active.includes("activity_details") && (
        <CoachSwitch company={company} permission="details" />
      )}
      {allowing && <DetailsDialog signer={signer} onClose={() => setAllowing(false)} />}
      <Button size="sm" variant="outline" disabled={working} onClick={() => setConfirming("all")}>
        {state === "leaving" ? "Tentar de novo agora" : "Desconectar o Garmin Connect"}
      </Button>

      <AlertDialog open={confirming !== null} onOpenChange={(o) => !o && setConfirming(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {leavesAll ? "Desconectar o Garmin Connect?" : "Retirar esta autorização?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {leavesAll
                ? "O 8020Pace para de usar seus dados da Garmin e cancela a autorização também na Garmin. Você pode conectar de novo quando quiser."
                : confirming === "activity_details"
                  ? "O 8020Pace para na hora e apaga os detalhes guardados. As corridas continuam."
                  : "O 8020Pace para na hora. Para autorizar de novo, será preciso desconectar e conectar a Garmin."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 sm:gap-0">
            <AlertDialogCancel disabled={working}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={working}
              onClick={(e) => {
                e.preventDefault();
                void handleConfirm();
              }}
            >
              {working ? "Aguarde…" : leavesAll ? "Desconectar" : "Retirar"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

type Company = { name: string; workouts: boolean; data: boolean; details: boolean };

const COACH_TEXT = {
  workouts: {
    title: "Permitir que minha assessoria envie treinos",
    description:
      "poderá colocar os treinos da sua planilha no seu Garmin. Isso não mostra suas atividades nem seus dados de saúde.",
  },
  data: {
    title: "Permitir que minha assessoria veja minhas corridas",
    description:
      "verá data, duração, distância, ritmo e frequência cardíaca média (dado de saúde) das suas corridas. O trajeto não é guardado.",
  },
  details: {
    title: "Permitir que minha assessoria veja os detalhes das corridas",
    description:
      "verá também horário e tipo, voltas, frequência cardíaca (dado de saúde), ritmo, altitude, cadência e potência ao longo da corrida, máximos, subida, descida, calorias, passos e modelo do relógio.",
  },
};

function CoachSwitch({
  company,
  permission,
}: {
  company: Company;
  permission: keyof typeof COACH_TEXT;
}) {
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);

  async function handleChange(allowed: boolean) {
    setSaving(true);
    try {
      await setCoachPermission({ data: { permission, allowed } });
      await qc.invalidateQueries({ queryKey: ["garmin-status"] });
      toast.success(allowed ? "Assessoria autorizada." : "Autorização retirada.");
    } catch (e) {
      toast.error(
        e instanceof Response
          ? await e.text()
          : e instanceof Error
            ? e.message
            : "Não foi possível salvar. Tente novamente.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex items-start justify-between gap-4 rounded-md border p-3">
      <div>
        <Label htmlFor={`garmin-coach-${permission}`}>{COACH_TEXT[permission].title}</Label>
        <p className="mt-1 text-xs text-muted-foreground">
          {company.name} {COACH_TEXT[permission].description} Você pode desligar quando quiser.
        </p>
      </div>
      <Switch
        id={`garmin-coach-${permission}`}
        checked={company[permission]}
        disabled={saving}
        onCheckedChange={handleChange}
      />
    </div>
  );
}

/** Para quem já está conectado: aceita só os detalhes, sem voltar à Garmin. */
function DetailsDialog({
  signer,
  onClose,
}: {
  signer: ReturnType<typeof garminConsentSigner>;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [accepted, setAccepted] = useState(false);
  const [guardianName, setGuardianName] = useState("");
  const [sending, setSending] = useState(false);
  const ready = accepted && (signer !== "guardian" || guardianName.trim() !== "");

  async function handleSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    if (!ready) return;
    setSending(true);
    try {
      await allowRunDetails({
        data: { accepted: true, guardianName: signer === "guardian" ? guardianName : undefined },
      });
      await qc.invalidateQueries({ queryKey: ["garmin-status"] });
      toast.success("Autorizado. Os detalhes aparecem a partir da próxima corrida.");
      onClose();
    } catch (e) {
      toast.error(await errorText(e, "Não foi possível salvar. Tente novamente."));
      setSending(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{PURPOSE_TEXT.activity_details.title}</DialogTitle>
            <DialogDescription>{PURPOSE_TEXT.activity_details.description}</DialogDescription>
          </DialogHeader>
          {signer === "guardian" && (
            <GuardianField value={guardianName} onChange={setGuardianName} />
          )}
          <div className="flex items-start gap-3 border-t pt-4">
            <Checkbox
              id="garmin-details-accept"
              checked={accepted}
              onCheckedChange={(on) => setAccepted(on === true)}
            />
            <Label htmlFor="garmin-details-accept" className="leading-snug">
              {signer === "guardian"
                ? "Sou o responsável legal pelo atleta e autorizo o 8020Pace a usar estes dados."
                : "Autorizo o 8020Pace a usar estes dados."}
            </Label>
          </div>
          <p className="text-xs text-muted-foreground">
            Sua assessoria não vê estes dados sem uma autorização separada. Você pode retirar quando
            quiser.
          </p>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={!ready || sending}>
              {sending ? "Salvando…" : "Autorizar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function GuardianField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor="garmin-guardian">Nome completo do responsável legal</Label>
      <Input
        id="garmin-guardian"
        value={value}
        maxLength={120}
        onChange={(e) => onChange(e.target.value)}
      />
      <p className="text-xs text-muted-foreground">
        O atleta tem menos de 18 anos: quem autoriza é o responsável.
      </p>
    </div>
  );
}

function ConsentDialog({
  open,
  onOpenChange,
  knownSigner,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  knownSigner: ReturnType<typeof garminConsentSigner>;
}) {
  const [purposes, setPurposes] = useState<Offered[]>([]);
  const [accepted, setAccepted] = useState(false);
  const [birthDate, setBirthDate] = useState("");
  const [guardianName, setGuardianName] = useState("");
  const [sending, setSending] = useState(false);

  // O servidor refaz esta conta; aqui é só para mostrar os campos certos.
  const signer =
    knownSigner === "unknown"
      ? garminConsentSigner(birthDate, new Date().toLocaleDateString("en-CA"))
      : knownSigner;
  const ready =
    purposes.length > 0 &&
    accepted &&
    signer !== "unknown" &&
    (signer === "athlete" || guardianName.trim() !== "");

  async function handleSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    if (!ready) return;
    setSending(true);
    try {
      const { url } = await startGarminConnection({
        data: {
          purposes,
          accepted: true,
          birthDate: birthDate || undefined,
          guardianName: signer === "guardian" ? guardianName : undefined,
        },
      });
      window.location.href = url;
    } catch (e) {
      toast.error(
        e instanceof Response
          ? await e.text()
          : e instanceof Error
            ? e.message
            : "Não foi possível iniciar a conexão com a Garmin.",
      );
      setSending(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Conectar ao Garmin Connect™</DialogTitle>
            <DialogDescription>
              Escolha o que autorizar. Depois, você confirma na página da Garmin.
            </DialogDescription>
          </DialogHeader>

          {GARMIN_OFFERED_PURPOSES.map((p) => (
            <div key={p} className="flex items-start gap-3">
              <Checkbox
                id={`garmin-${p}`}
                checked={purposes.includes(p)}
                onCheckedChange={(on) =>
                  setPurposes((old) => {
                    // Detalhes só existem com as corridas: marcam e desmarcam juntos.
                    const linked: Offered[] =
                      on === true && p === "activity_details"
                        ? ["activities", p]
                        : on !== true && p === "activities"
                          ? [p, "activity_details"]
                          : [p];
                    const rest = old.filter((x) => !linked.includes(x));
                    return on === true ? [...rest, ...linked] : rest;
                  })
                }
              />
              <div className="space-y-1">
                <Label htmlFor={`garmin-${p}`}>{PURPOSE_TEXT[p].title}</Label>
                <p className="text-sm text-muted-foreground">{PURPOSE_TEXT[p].description}</p>
              </div>
            </div>
          ))}

          {knownSigner === "unknown" && (
            <div className="space-y-1.5">
              <Label htmlFor="garmin-birth">Data de nascimento do atleta</Label>
              <Input
                id="garmin-birth"
                type="date"
                value={birthDate}
                onChange={(e) => setBirthDate(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">Fica salva no seu cadastro.</p>
            </div>
          )}

          {signer === "guardian" && (
            <GuardianField value={guardianName} onChange={setGuardianName} />
          )}

          <div className="flex items-start gap-3 border-t pt-4">
            <Checkbox
              id="garmin-accept"
              checked={accepted}
              onCheckedChange={(on) => setAccepted(on === true)}
            />
            <Label htmlFor="garmin-accept" className="leading-snug">
              {signer === "guardian"
                ? "Sou o responsável legal pelo atleta e autorizo o 8020Pace a usar os dados marcados acima."
                : "Autorizo o 8020Pace a usar os dados marcados acima."}
            </Label>
          </div>
          <p className="text-xs text-muted-foreground">
            Sua assessoria não vê estes dados sem uma autorização separada. Saiba como tratamos os
            dados da Garmin na{" "}
            <a
              href={`${PRIVACY_POLICY_URL}#garmin`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary underline"
            >
              Política de Privacidade
            </a>
            .
          </p>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button type="submit" disabled={!ready || sending}>
              {sending ? "Abrindo a Garmin…" : "Continuar na Garmin"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
