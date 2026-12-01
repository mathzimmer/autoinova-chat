/**
 * Caixa de Entrada Persistente (Write-Ahead Log) para Webhooks Oficiais da Meta.
 *
 * Como funciona (perda zero na Coexistência):
 *  1. Chegou POST autenticado em `/api/webhook/whatsapp` contendo `messages` ou `message_echoes`
 *     → grava em `whatsappWebhookInbox` (status='pending') ANTES de responder 200 OK (~3ms).
 *     Se o banco falhar, responde 500 e a Meta reenvia automaticamente.
 *  2. Devolve 200 OK e dispara `processInboxItem(id)` imediatamente em background.
 *  3. Em sucesso, marca `status='done'`. Em falha, marca `status='failed'` e guarda `lastError`.
 *  4. Worker no boot (15s) e a cada 2 min reprocessa automaticamente itens `pending` (>20s) ou
 *     `failed` (<5 tentativas) — recuperando qualquer evento interrompido por `./deploy.sh`!
 *  5. Alimenta o painel "Saúde da Coexistência" (última msg cliente, último eco celular, falhas).
 */
import { getDb } from "./db";
import { withJobLock } from "./jobLock";

export type WebhookPayloadProcessor = (body: any) => Promise<void>;

let registeredProcessor: WebhookPayloadProcessor | null = null;
let workerTimer: ReturnType<typeof setInterval> | null = null;

export interface ClassifiedWebhook {
  phoneNumberId: string | null;
  field: "messages" | "smb_message_echoes" | "statuses" | "unknown";
  eventCount: number;
  hasPersistableEvent: boolean;
}

export function classifyWhatsappWebhook(body: any): ClassifiedWebhook {
  const entries: any[] = Array.isArray(body?.entry) ? body.entry : [];
  let phoneNumberId: string | null = null;
  let msgCount = 0;
  let echoCount = 0;
  let statusCount = 0;

  for (const entry of entries) {
    const changes: any[] = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const ch of changes) {
      const val = ch?.value;
      if (!val) continue;
      if (!phoneNumberId && val?.metadata?.phone_number_id) {
        phoneNumberId = String(val.metadata.phone_number_id);
      }
      if (Array.isArray(val.messages)) msgCount += val.messages.length;
      if (Array.isArray(val.message_echoes)) echoCount += val.message_echoes.length;
      if (Array.isArray(val.statuses)) statusCount += val.statuses.length;
    }
  }

  if (echoCount > 0) {
    return { phoneNumberId, field: "smb_message_echoes", eventCount: echoCount + msgCount, hasPersistableEvent: true };
  }
  if (msgCount > 0) {
    return { phoneNumberId, field: "messages", eventCount: msgCount, hasPersistableEvent: true };
  }
  if (statusCount > 0) {
    return { phoneNumberId, field: "statuses", eventCount: statusCount, hasPersistableEvent: false };
  }
  return { phoneNumberId, field: "unknown", eventCount: 1, hasPersistableEvent: false };
}

/**
 * Grava o webhook no WAL do PostgreSQL ANTES de responder 200 OK à Meta.
 * Eventos somente de `statuses` (tiques sent/delivered/read) não poluem o WAL.
 */
export async function enqueueWhatsappWebhook(body: any): Promise<{ id: number | null; info: ClassifiedWebhook }> {
  const info = classifyWhatsappWebhook(body);
  if (!info.hasPersistableEvent) {
    return { id: null, info };
  }
  const db = await getDb();
  if (!db) throw new Error("Database unavailable for webhook WAL");
  const { whatsappWebhookInbox } = await import("../drizzle/schema");
  const inserted = await db.insert(whatsappWebhookInbox).values({
    phoneNumberId: info.phoneNumberId,
    field: info.field,
    eventCount: info.eventCount,
    payload: body,
    status: "pending",
    attempts: 0,
  } as any).returning({ id: whatsappWebhookInbox.id });
  return { id: inserted[0]?.id ?? null, info };
}

/** Processa um item salvo na caixa de entrada e atualiza seu status (done / failed). */
export async function processInboxItem(id: number, processor?: WebhookPayloadProcessor): Promise<boolean> {
  const fn = processor || registeredProcessor;
  if (!fn) return false;
  const db = await getDb();
  if (!db) return false;

  const { whatsappWebhookInbox } = await import("../drizzle/schema");
  const { eq, sql } = await import("drizzle-orm");

  const rows = await db.select().from(whatsappWebhookInbox).where(eq(whatsappWebhookInbox.id, id)).limit(1);
  const item = rows[0];
  if (!item || item.status === "done") return true;

  const nextAttempt = (item.attempts || 0) + 1;
  await db.update(whatsappWebhookInbox)
    .set({ attempts: nextAttempt })
    .where(eq(whatsappWebhookInbox.id, id));

  try {
    await fn(item.payload);
    await db.update(whatsappWebhookInbox)
      .set({ status: "done", lastError: null, processedAt: new Date() })
      .where(eq(whatsappWebhookInbox.id, id));
    return true;
  } catch (err: any) {
    const errMsg = String(err?.message || err || "erro desconhecido").slice(0, 500);
    await db.update(whatsappWebhookInbox)
      .set({ status: "failed", lastError: errMsg })
      .where(eq(whatsappWebhookInbox.id, id))
      .catch(() => {});
    console.error(`[WebhookInbox] Falha ao processar evento #${id} (tentativa ${nextAttempt}, pnid=${item.phoneNumberId}):`, errMsg);

    // Alerta administradores no Sino se falhou 3+ vezes
    if (nextAttempt === 3) {
      void (async () => {
        try {
          const { createTeamNotification, getActiveTeamMembers, getUserByOpenId } = await import("./db");
          const admins = (await getActiveTeamMembers()).filter((m: any) => m.cargo === "admin" || m.cargo === "gerente");
          for (const adm of admins.slice(0, 3)) {
            const usr = await getUserByOpenId(`team_member_${adm.id}`).catch(() => null);
            await createTeamNotification({
              userId: usr?.id || adm.id,
              type: "webhook_error",
              title: `⚠️ Falha ao processar mensagem (${item.phoneNumberId || "WhatsApp"})`,
              message: `Evento #${id} (${item.field}) falhou 3x: ${errMsg.slice(0, 180)}`,
            });
          }
        } catch { /* best-effort */ }
      })();
    }
    return false;
  }
}

/** Reprocessa eventos pendentes/falhos (chamado pelo worker automático e pelo botão manual no CRM). */
export async function reprocessFailedWebhooks(opts?: {
  phoneNumberId?: string;
  includeAllFailed?: boolean;
  limit?: number;
}): Promise<{ processed: number; succeeded: number; failed: number }> {
  if (!registeredProcessor) return { processed: 0, succeeded: 0, failed: 0 };
  const db = await getDb();
  if (!db) return { processed: 0, succeeded: 0, failed: 0 };

  const { whatsappWebhookInbox } = await import("../drizzle/schema");
  const { and, eq, lt, or, asc } = await import("drizzle-orm");

  const stalePendingCutoff = new Date(Date.now() - 20_000);
  const statusCond = opts?.includeAllFailed
    ? or(eq(whatsappWebhookInbox.status, "failed"), and(eq(whatsappWebhookInbox.status, "pending"), lt(whatsappWebhookInbox.receivedAt, stalePendingCutoff)))!
    : or(
        and(eq(whatsappWebhookInbox.status, "pending"), lt(whatsappWebhookInbox.receivedAt, stalePendingCutoff)),
        and(eq(whatsappWebhookInbox.status, "failed"), lt(whatsappWebhookInbox.attempts, 5)),
      )!;

  const conds: any[] = [statusCond];
  if (opts?.phoneNumberId) conds.push(eq(whatsappWebhookInbox.phoneNumberId, opts.phoneNumberId));

  const items = await db.select({ id: whatsappWebhookInbox.id })
    .from(whatsappWebhookInbox)
    .where(and(...conds))
    .orderBy(asc(whatsappWebhookInbox.id))
    .limit(opts?.limit ?? 25);

  let succeeded = 0;
  let failed = 0;
  for (const row of items) {
    const ok = await processInboxItem(row.id);
    if (ok) succeeded++;
    else failed++;
  }
  return { processed: items.length, succeeded, failed };
}

/** Remove eventos já concluídos há mais de 7 dias para manter a tabela enxuta. */
async function cleanupOldInboxEvents(): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const { whatsappWebhookInbox } = await import("../drizzle/schema");
  const { and, eq, lt } = await import("drizzle-orm");
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  await db.delete(whatsappWebhookInbox)
    .where(and(eq(whatsappWebhookInbox.status, "done"), lt(whatsappWebhookInbox.receivedAt, cutoff)))
    .catch(() => {});
}

/** Inicia o worker de recuperação automática (15s após boot + a cada 2 min). */
export function startWebhookInboxWorker(processor: WebhookPayloadProcessor): void {
  registeredProcessor = processor;
  if (workerTimer) return;

  const tick = () => {
    void withJobLock("webhook_inbox_retry", async () => {
      const res = await reprocessFailedWebhooks({ limit: 25 });
      if (res.processed > 0) {
        console.log(`[WebhookInbox] Recuperação automática: ${res.succeeded} ok, ${res.failed} falha(s) de ${res.processed}.`);
      }
      await cleanupOldInboxEvents();
    }).catch((err) => console.error("[WebhookInbox] erro no worker:", err));
  };

  setTimeout(tick, 15_000);
  workerTimer = setInterval(tick, 2 * 60 * 1000);
}

export interface NumberCoexistenceHealth {
  phoneNumberId: string;
  lastInboundAt: string | null;
  lastEchoAt: string | null;
  lastEventAt: string | null;
  events24h: number;
  inbound24h: number;
  echo24h: number;
  failed24h: number;
  pendingCount: number;
  lastError: string | null;
}

/** Métricas em tempo real de saúde da Coexistência por número oficial. */
export async function getCoexistenceHealthByNumber(): Promise<{
  byNumber: Record<string, NumberCoexistenceHealth>;
  summary: { events24h: number; failed24h: number; pendingCount: number };
}> {
  const empty = { byNumber: {}, summary: { events24h: 0, failed24h: 0, pendingCount: 0 } };
  const db = await getDb();
  if (!db) return empty;
  const { sql } = await import("drizzle-orm");

  try {
    const res: any = await db.execute(sql`
      SELECT
        COALESCE("phoneNumberId", 'unknown') AS pnid,
        MAX(CASE WHEN field = 'messages' THEN "receivedAt" END) AS last_inbound_at,
        MAX(CASE WHEN field = 'smb_message_echoes' THEN "receivedAt" END) AS last_echo_at,
        MAX("receivedAt") AS last_event_at,
        COUNT(*) FILTER (WHERE "receivedAt" >= NOW() - INTERVAL '24 hours') AS events_24h,
        COUNT(*) FILTER (WHERE field = 'messages' AND "receivedAt" >= NOW() - INTERVAL '24 hours') AS inbound_24h,
        COUNT(*) FILTER (WHERE field = 'smb_message_echoes' AND "receivedAt" >= NOW() - INTERVAL '24 hours') AS echo_24h,
        COUNT(*) FILTER (WHERE status = 'failed' AND "receivedAt" >= NOW() - INTERVAL '24 hours') AS failed_24h,
        COUNT(*) FILTER (WHERE status = 'pending') AS pending_count,
        (ARRAY_AGG("lastError" ORDER BY id DESC) FILTER (WHERE status = 'failed' AND "lastError" IS NOT NULL))[1] AS last_error
      FROM "whatsappWebhookInbox"
      GROUP BY COALESCE("phoneNumberId", 'unknown')
    `);

    const rows: any[] = Array.isArray(res) ? res : (res?.rows || []);
    const byNumber: Record<string, NumberCoexistenceHealth> = {};
    let events24h = 0, failed24h = 0, pendingCount = 0;

    for (const r of rows) {
      const pnid = String(r.pnid);
      const e24 = Number(r.events_24h || 0);
      const f24 = Number(r.failed_24h || 0);
      const pend = Number(r.pending_count || 0);
      events24h += e24;
      failed24h += f24;
      pendingCount += pend;

      byNumber[pnid] = {
        phoneNumberId: pnid,
        lastInboundAt: r.last_inbound_at ? new Date(r.last_inbound_at).toISOString() : null,
        lastEchoAt: r.last_echo_at ? new Date(r.last_echo_at).toISOString() : null,
        lastEventAt: r.last_event_at ? new Date(r.last_event_at).toISOString() : null,
        events24h: e24,
        inbound24h: Number(r.inbound_24h || 0),
        echo24h: Number(r.echo_24h || 0),
        failed24h: f24,
        pendingCount: pend,
        lastError: r.last_error || null,
      };
    }
    return { byNumber, summary: { events24h, failed24h, pendingCount } };
  } catch (err) {
    console.warn("[WebhookInbox] getCoexistenceHealthByNumber falhou (tabela ainda não migrada?):", (err as any)?.message);
    return empty;
  }
}
