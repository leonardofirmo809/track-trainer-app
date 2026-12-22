// Garmin simulada, em memória e sem rede. Reproduz SOMENTE o que está na
// especificação oficial "OAuth2.0 PKCE" (authorize, token, user/id,
// user/permissions, user/registration). Webhooks, Training e Courses entram
// quando a documentação autorizada for validada — não presumir formatos aqui.
// Os códigos de erro (400/401) são suposição do mock, não da especificação.
import { createHash, randomBytes } from "node:crypto";

type Session = { userId: string; access: string; refresh: string };

export function createGarminMock(opts: {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}) {
  const codes = new Map<string, { challenge: string; userId: string }>();
  const sessions: Session[] = [];
  const permissions = new Map<string, string[]>();
  const token = () => randomBytes(24).toString("base64url");
  const json = (body: unknown, status = 200) => Response.json(body, { status });

  function issue(userId: string) {
    const session = { userId, access: token(), refresh: token() };
    sessions.push(session);
    return json({
      access_token: session.access,
      expires_in: 86400,
      token_type: "bearer",
      refresh_token: session.refresh,
      scope: "PARTNER_WRITE PARTNER_READ CONNECT_READ CONNECT_WRITE",
      jti: token(),
      refresh_token_expires_in: 7775998,
    });
  }

  /** Simula o atleta fictício aceitando na tela da Garmin; devolve a URL de retorno. */
  function approve(authorizeUrl: string, athlete: { userId: string; permissions: string[] }): URL {
    const url = new URL(authorizeUrl);
    const q = url.searchParams;
    if (url.origin + url.pathname !== "https://connect.garmin.com/oauth2Confirm")
      throw new Error("authorize URL inesperada");
    if (q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256")
      throw new Error("parâmetros PKCE inválidos");
    if (q.get("client_id") !== opts.clientId || q.get("redirect_uri") !== opts.redirectUri)
      throw new Error("client_id ou redirect_uri inválido");
    const code = token();
    codes.set(code, { challenge: q.get("code_challenge") ?? "", userId: athlete.userId });
    permissions.set(athlete.userId, athlete.permissions);
    const back = new URL(opts.redirectUri);
    back.searchParams.set("code", code);
    const state = q.get("state");
    if (state) back.searchParams.set("state", state);
    return back;
  }

  /** Substituto de `fetch`; qualquer URL fora da especificação falha. */
  async function fetchMock(input: string, init: RequestInit = {}): Promise<Response> {
    const method = init.method ?? "GET";
    const route = `${method} ${input}`;

    if (route === "POST https://connectapi.garmin.com/di-oauth2-service/oauth/token") {
      const p = new URLSearchParams(String(init.body));
      if (p.get("client_id") !== opts.clientId || p.get("client_secret") !== opts.clientSecret)
        return json({ error: "invalid_client" }, 401);
      if (p.get("grant_type") === "authorization_code") {
        const saved = codes.get(p.get("code") ?? "");
        codes.delete(p.get("code") ?? "");
        const challenge = createHash("sha256")
          .update(p.get("code_verifier") ?? "")
          .digest("base64url");
        if (!saved || saved.challenge !== challenge || p.get("redirect_uri") !== opts.redirectUri)
          return json({ error: "invalid_grant" }, 400);
        return issue(saved.userId);
      }
      if (p.get("grant_type") === "refresh_token") {
        const i = sessions.findIndex((s) => s.refresh === p.get("refresh_token"));
        if (i < 0) return json({ error: "invalid_grant" }, 400);
        const [old] = sessions.splice(i, 1);
        return issue(old.userId);
      }
      return json({ error: "unsupported_grant_type" }, 400);
    }

    const bearer = new Headers(init.headers).get("authorization")?.replace(/^Bearer /, "");
    const session = sessions.find((s) => s.access === bearer);
    const base = "https://apis.garmin.com/wellness-api/rest/user";
    const known = [`GET ${base}/id`, `GET ${base}/permissions`, `DELETE ${base}/registration`];
    if (!known.includes(route)) throw new Error(`Garmin simulada: rota não documentada: ${route}`);
    if (!session) return json({ error: "unauthorized" }, 401);
    if (route === known[0]) return json({ userId: session.userId });
    if (route === known[1]) return json(permissions.get(session.userId) ?? []);
    for (let i = sessions.length - 1; i >= 0; i--)
      if (sessions[i].userId === session.userId) sessions.splice(i, 1);
    return new Response(null, { status: 204 });
  }

  return { approve, fetch: fetchMock };
}
