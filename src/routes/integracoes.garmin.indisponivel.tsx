import { createFileRoute, Link } from "@tanstack/react-router";
import { BrandLogo } from "@/components/brand-logo";
import { Button } from "@/components/ui/button";
import { GARMIN_UNAVAILABLE_MESSAGE } from "@/lib/garmin-feature";

export const Route = createFileRoute("/integracoes/garmin/indisponivel")({
  head: () => ({
    meta: [{ title: "Garmin Connect — 8020Pace" }, { name: "robots", content: "noindex" }],
  }),
  component: GarminUnavailablePage,
});

function GarminUnavailablePage() {
  return (
    <main className="min-h-screen flex flex-col items-center justify-center gap-6 px-6 text-center bg-background">
      <BrandLogo size={48} showWordmark />
      <div className="max-w-md space-y-2">
        <h1 className="text-xl font-semibold text-foreground">Integração indisponível</h1>
        <p className="text-sm text-muted-foreground">
          {GARMIN_UNAVAILABLE_MESSAGE} Nenhuma conta foi conectada e nenhum dado foi importado.
        </p>
      </div>
      <Button asChild>
        <Link to="/">Voltar ao 8020Pace</Link>
      </Button>
    </main>
  );
}
