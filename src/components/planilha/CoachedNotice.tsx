import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** Quem tem treinador não monta planilha nem avaliação: é o treinador que define. */
export function CoachedNotice({ hasPlan }: { hasPlan: boolean }) {
  return (
    <Card className="mx-auto max-w-xl">
      <CardHeader>
        <CardTitle>
          {hasPlan ? "Sua planilha é feita pelo seu treinador" : "Sua planilha está a caminho"}
        </CardTitle>
        <CardDescription>
          {hasPlan
            ? "Para mudar objetivo, avaliação ou dias de treino, fale com ele."
            : "Assim que seu treinador montar a planilha, ela aparece aqui."}
        </CardDescription>
      </CardHeader>
      {hasPlan && (
        <CardContent>
          <Button asChild>
            <Link to="/corredor/planilha">Ver minha planilha</Link>
          </Button>
        </CardContent>
      )}
    </Card>
  );
}
