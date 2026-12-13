/**
 * SLA de atendimento de leads (rodízio "fica até alguém atender").
 *
 * Quando a IA encaminha um lead para um vendedor, cria-se um sellerAssignment
 * com status "pending". O vendedor vê no app o botão "Atender". Se ele NÃO
 * atender dentro de X minutos, este job reatribui o lead para o próximo
 * vendedor da fila (novo pending + reaponta conversation.assignedTo + notifica),
 * repetindo até alguém atender (com um teto de reatribuições para não rodar
 * infinito quando ninguém está online).
 */
import { and, eq, lt, sql } from "drizzle-orm";
import { getDb, getSetting, assignSellerRoundRobin, logTimeline } from "./db";
import { sellerAssignments } from "../drizzle/schema";

const TICK_MS = 60 * 1000; // confere a cada 1 min

export type SlaConfig = { enabled: boolean; acceptMinutes: number; maxReassigns: number };

/** Config do SLA (settings, com defaults seguros). */
export async function getSlaConfig(): Promise<SlaConfig> {
  const [enabled, mins, maxRe] = await Promise.all([
    getSetting("sla_reassign_enabled").catch(() => null),
    getSetting("sla_accept_minutes").catch(() => null),
    getSetting("sla_max_reassigns").catch(() => null),
  ]);
  return {
    enabled: enabled == null ? true : enabled === "true",
    acceptMinutes: Math.max(1, Number(mins) || 5),
    maxReassigns: Math.max(1, Number(maxRe) || 5),
  };
}

/** Reatribui os leads pendentes que estouraram o SLA. Retorna quantos moveu. */
export async function reassignStalePending(): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const cfg = await getSlaConfig();
  if (!cfg.enabled) return 0;

  const cutoff = new Date(Date.now() - cfg.acceptMinutes * 60 * 1000);
  const stale = await db
    .select()
    .from(sellerAssignments)
    .where(and(eq(sellerAssignments.status, "pending"), lt(sellerAssignments.assignedAt, cutoff)))
    .limit(50);

  let moved = 0;
  for (const a of stale) {
    try {
      // Quantas vezes esse lead já rodou? (evita rodízio infinito sem ninguém online)
      const cntRows = await db
        .select({ c: sql<number>`count(*)` })
        .from(sellerAssignments)
        .where(eq(sellerAssignments.conversationId, a.conversationId));
      const total = Number(cntRows[0]?.c || 1);
      if (total >= cfg.maxReassigns) {
        // Teto atingido: deixa como está (ainda aparece "para atender") e segue.
        continue;
      }

      // Expira o atual e manda pro próximo da fila (cria novo pending + reaponta + notifica)
      await db
        .update(sellerAssignments)
        .set({ status: "expired", completedAt: new Date() })
        .where(eq(sellerAssignments.id, a.id));

      const res = await assignSellerRoundRobin(a.conversationId, {
        phone: a.customerPhone || undefined,
        contactName: a.customerName || undefined,
      });
      if (res?.seller) {
        moved++;
        await logTimeline({
          conversationId: a.conversationId,
          action: "sla_reatribuido",
          details: { motivo: `sem atendimento em ${cfg.acceptMinutes}min`, novoVendedor: res.seller.name, tentativa: total + 1 },
        }).catch(() => {});
      }
    } catch (e) {
      console.error("[SLA] falha ao reatribuir assignment", a.id, e);
    }
  }
  if (moved > 0) console.log(`[SLA] ${moved} lead(s) reatribuído(s) por falta de atendimento`);
  return moved;
}

let slaInterval: ReturnType<typeof setInterval> | null = null;
let running = false;

export function startLeadAssignmentSla(): void {
  if (slaInterval) return;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { withJobLock } = await import("./jobLock");
      await withJobLock("lead_sla_tick", async () => {
        await reassignStalePending();
      });
    } catch (e) {
      console.error("[SLA] erro no tick:", e);
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 20_000);
  slaInterval = setInterval(() => void tick(), TICK_MS);
  console.log("[SLA] Worker de rodízio por atendimento iniciado (a cada 1min)");
}

export function stopLeadAssignmentSla(): void {
  if (slaInterval) { clearInterval(slaInterval); slaInterval = null; }
}
