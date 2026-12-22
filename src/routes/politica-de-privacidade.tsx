import { createFileRoute, redirect } from "@tanstack/react-router";
import { PRIVACY_POLICY_URL } from "@/lib/legal";

// Endereço antigo, já divulgado (lojas de aplicativos). Só redireciona: uma
// cópia do texto aqui ficaria desatualizada.
export const Route = createFileRoute("/politica-de-privacidade")({
  beforeLoad: () => {
    throw redirect({ href: PRIVACY_POLICY_URL });
  },
});
