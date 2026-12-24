// Armazenamento em memória com as mesmas regras do banco. O comportamento real
// (concorrência, RLS, transações) é verificado em scripts/verify-garmin-*.mjs.
import type { GarminNewConnection, GarminStore } from "../../src/lib/garmin-oauth.server.ts";
import type {
  GarminAuditEvent,
  GarminDisconnectReason,
  GarminSessionStore,
} from "../../src/lib/garmin-session.server.ts";
import type { GarminPurpose } from "../../src/lib/garmin-consent.ts";

type Row = Omit<GarminNewConnection, "accessExpiresAt"> & {
  accessExpiresAt: string;
  connectedAt: string;
  status: "connected" | "suspended" | "disconnected";
  disconnectRequested: boolean;
  lockUntil: string | null;
  reason: GarminDisconnectReason | null;
  disconnectedAt?: string;
};

export function createGarminMemoryStore() {
  const states = new Map<string, Parameters<GarminStore["saveState"]>[0]>();
  const connections = new Map<string, Row>();
  const consents = new Map<string, Set<GarminPurpose>>();
  const events: GarminAuditEvent[] = [];
  const live = (userId: string) => {
    const row = connections.get(userId);
    return row && row.status !== "disconnected" ? row : null;
  };
  const view = (row: Row) => ({ ...row, status: row.status as "connected" | "suspended" });

  const store: GarminStore & GarminSessionStore = {
    async saveState(row) {
      states.set(row.stateHash, row);
    },
    async consumeState(stateHash, browserHash) {
      const row = states.get(stateHash);
      if (!row || row.browserHash !== browserHash) return null;
      states.delete(stateHash);
      return row;
    },
    async saveConnection(row) {
      for (const c of connections.values())
        if (
          c.garminUserId === row.garminUserId &&
          c.userId !== row.userId &&
          c.status !== "disconnected"
        )
          return "in_use";
      connections.set(row.userId, {
        ...row,
        connectedAt: new Date().toISOString(),
        status: "connected",
        disconnectRequested: false,
        lockUntil: null,
        reason: null,
      });
      return "saved";
    },
    async disconnectedSince(userId, since) {
      const row = connections.get(userId);
      return row?.status === "disconnected" && (row.disconnectedAt ?? "") > since;
    },
    async getLive(userId) {
      const row = live(userId);
      return row && view(row);
    },
    async findUserByGarminId(id) {
      for (const c of connections.values())
        if (c.garminUserId === id && c.status !== "disconnected") return c.userId;
      return null;
    },
    async lockRefresh(userId, enc, until) {
      const row = live(userId);
      if (!row || row.refreshTokenEnc !== enc) return false;
      if (row.lockUntil && row.lockUntil >= new Date().toISOString()) return false;
      row.lockUntil = until;
      return true;
    },
    async unlockRefresh(userId, enc) {
      const row = live(userId);
      if (row?.refreshTokenEnc === enc) row.lockUntil = null;
    },
    async saveRefreshed(userId, previous, tokens) {
      const row = live(userId);
      if (row?.refreshTokenEnc !== previous) return false;
      Object.assign(row, tokens, { lockUntil: null });
      return true;
    },
    async savePermissions(userId, permissions) {
      const row = live(userId);
      if (row && !row.disconnectRequested) Object.assign(row, { permissions, status: "connected" });
    },
    async suspend(userId) {
      const row = live(userId);
      if (row) row.status = "suspended";
    },
    async requestDisconnect(userId) {
      const row = live(userId);
      if (!row) return false;
      Object.assign(row, { status: "suspended", disconnectRequested: true });
      consents.delete(userId);
      return true;
    },
    async finishDisconnect(userId, reason, expected) {
      const row = live(userId);
      if (!row || (expected !== null && row.refreshTokenEnc !== expected)) return false;
      Object.assign(row, {
        status: "disconnected",
        disconnectedAt: new Date().toISOString(),
        reason,
        accessTokenEnc: "",
        refreshTokenEnc: "",
        permissions: [],
        disconnectRequested: false,
        lockUntil: null,
      });
      consents.delete(userId);
      return true;
    },
    async hasConsent(userId, purpose) {
      return consents.get(userId)?.has(purpose) ?? false;
    },
    async listForMaintenance(renewBefore, limit) {
      return [...connections.values()]
        .filter(
          (r) =>
            r.status === "suspended" ||
            (r.status === "connected" &&
              r.refreshExpiresAt !== null &&
              r.refreshExpiresAt < renewBefore),
        )
        .slice(0, limit)
        .map(view);
    },
    async audit(event) {
      events.push(event);
    },
  };
  return { store, states, connections, consents, events };
}
