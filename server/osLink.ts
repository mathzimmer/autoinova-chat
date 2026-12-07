/**
 * Ligação com o Auto Inova OS (2026-12).
 *
 * A conversa com o cliente fica aqui no Chat (WhatsApp de cada vendedor); o funil fica no OS.
 * - O OS PUXA daqui, a cada minuto, só os DADOS de cada mensagem (telefone, enviada/recebida, hora, id)
 *   — nunca o texto — pelos endpoints /api/os/* (chave de API da tabela vendorApiKeys no X-Api-Key).
 * - Conversa marcada como "Pessoal" (conversation.metadata.os.decisao = "pessoal") nunca é enviada.
 * - O OS avisa o vendedor aqui (lead novo, agendamento daqui a 1 h) em POST /api/os/aviso → notificação.
 * - O painel do OS na conversa pergunta ao OS pelo telefone (server-side: o token do OS não vai ao navegador).
 * Configuração: Configurações → Integrações → Auto Inova OS (setting "os_integracao" = { endereco }).
 */
import type express from "express";
import { getDb, getSetting, createTeamNotification } from "./db";
import { canonicalInstanceKey } from "./instanceNames";

const CANAIS_WPP = ["whatsapp", "evolution", "zernio"] as const;

async function chaveValida(req: express.Request): Promise<boolean> {
  const apiKey = String(req.headers["x-api-key"] || "").trim();
  if (!apiKey) return false;
  const db = await getDb();
  if (!db) return false;
  const { vendorApiKeys } = await import("../drizzle/schema");
  const { eq, and } = await import("drizzle-orm");
  const row = await db.select().from(vendorApiKeys)
    .where(and(eq(vendorApiKeys.apiKey, apiKey), eq(vendorApiKeys.active, true))).limit(1);
  if (row.length === 0) return false;
  try { await db.update(vendorApiKeys).set({ lastUsedAt: new Date() }).where(eq(vendorApiKeys.id, row[0].id)); } catch { /* best-effort */ }
  return true;
}

function soDigitos(v: unknown): string {
  return String(v ?? "").replace(/\D/g, "");
}

/** Quem é o dono (usuário de login) de uma instância: o membro da equipe ligado a ela. */
async function donoDaInstancia(chave: string): Promise<{ userId: number | null; memberId: number | null }> {
  const db = await getDb();
  if (!db) return { userId: null, memberId: null };
  const { evolutionInstances, zernioInstances, whatsappNumbers, users } = await import("../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  let memberId: number | null = null;
  if (chave.startsWith("official:")) {
    const r = await db.select().from(whatsappNumbers).where(eq(whatsappNumbers.phoneNumberId, chave.slice(9))).limit(1);
    memberId = (r[0] as any)?.assignedUserId ?? null;
  } else if (chave.startsWith("zernio:")) {
    const r = await db.select().from(zernioInstances).where(eq(zernioInstances.accountId, chave.slice(7))).limit(1);
    memberId = (r[0] as any)?.assignedUserId ?? null;
  } else {
    const r = await db.select().from(evolutionInstances).where(eq(evolutionInstances.instanceName, chave)).limit(1);
    memberId = (r[0] as any)?.assignedUserId ?? null;
  }
  if (!memberId) return { userId: null, memberId: null };
  const u = await db.select().from(users).where(eq(users.openId, `team_member_${memberId}`)).limit(1);
  return { userId: u[0]?.id ?? null, memberId };
}

/** Conversa desta instância com este telefone (para a notificação abrir direto nela). */
async function conversaPorTelefone(chave: string, telefone: string): Promise<number | null> {
  const db = await getDb();
  if (!db) return null;
  const { conversations } = await import("../drizzle/schema");
  const { like, desc } = await import("drizzle-orm");
  const fim = soDigitos(telefone).slice(-8);
  if (fim.length < 8) return null;
  const rows = await db.select().from(conversations).where(like(conversations.phone, `%${fim}`))
    .orderBy(desc(conversations.lastMessageAt)).limit(20);
  const daInstancia = rows.find((c: any) => canonicalInstanceKey(c.channel, c.instanceName) === chave);
  return (daInstancia as any)?.id ?? null;
}

export function registerOsLinkRoutes(app: express.Express) {
  const exigir = async (req: express.Request, res: express.Response): Promise<boolean> => {
    try {
      if (await chaveValida(req)) return true;
      console.warn(`[OS] chave de API recusada (ip: ${req.ip})`);
      res.status(401).json({ error: "Chave de API inválida" });
    } catch (e) {
      console.error("[OS] falha ao validar a chave:", e);
      res.status(500).json({ error: "Falha ao validar a chave" });
    }
    return false;
  };

  // Números (instâncias) dos vendedores: o OS liga cada um a um vendedor dele
  app.get("/api/os/instancias", async (req, res) => {
    if (!(await exigir(req, res))) return;
    try {
      const db = await getDb();
      if (!db) return res.status(503).json({ error: "Banco indisponível" });
      const { evolutionInstances, zernioInstances, whatsappNumbers } = await import("../drizzle/schema");
      const [evo, zer, ofi] = await Promise.all([
        db.select().from(evolutionInstances), db.select().from(zernioInstances), db.select().from(whatsappNumbers)]);
      const instancias = [
        ...ofi.map((n: any) => ({ chave: `official:${n.phoneNumberId}`, rotulo: n.displayName || n.phoneDisplay || "WhatsApp Oficial",
          telefone: n.phoneDisplay || null, perfil: n.profile || null, conectada: !!n.isActive })),
        ...zer.map((z: any) => ({ chave: `zernio:${z.accountId}`, rotulo: z.displayName || z.phone || "Zernio",
          telefone: z.phone || null, perfil: null, conectada: !!z.active })),
        ...evo.map((e: any) => ({ chave: e.instanceName, rotulo: e.displayName || e.instanceName, telefone: e.phone || null,
          perfil: e.profile || null, conectada: e.status === "connected" })),
      ];
      res.json({ instancias });
    } catch (e) {
      console.error("[OS] /instancias:", e);
      res.status(500).json({ error: "Falha ao listar os números" });
    }
  });

  // Dados das mensagens novas (sem o texto), por cursor (id da mensagem)
  app.get("/api/os/mensagens", async (req, res) => {
    if (!(await exigir(req, res))) return;
    try {
      const db = await getDb();
      if (!db) return res.status(503).json({ error: "Banco indisponível" });
      const desde = Math.max(0, parseInt(String(req.query.desde ?? "0"), 10) || 0);
      const limite = Math.min(1000, Math.max(1, parseInt(String(req.query.limite ?? "500"), 10) || 500));
      const { messages, conversations } = await import("../drizzle/schema");
      const { and, asc, eq, gt, inArray, isNotNull, ne, sql } = await import("drizzle-orm");
      const rows = await db.select({
        id: messages.id, senderType: messages.senderType, messageType: messages.messageType, createdAt: messages.createdAt,
        conversaId: conversations.id, phone: conversations.phone, nome: conversations.contactName,
        channel: conversations.channel, instanceName: conversations.instanceName,
      }).from(messages).innerJoin(conversations, eq(conversations.id, messages.conversationId))
        .where(and(
          gt(messages.id, desde),
          inArray(conversations.channel, CANAIS_WPP as any),
          isNotNull(conversations.instanceName),
          ne(messages.senderType, "internal" as any),
          ne(messages.messageType, "system" as any),
          sql`coalesce(${conversations.metadata}->'os'->>'decisao', '') <> 'pessoal'`,
        ))
        .orderBy(asc(messages.id)).limit(limite);
      const mensagens = rows
        .filter((r: any) => soDigitos(r.phone).length >= 10)
        .map((r: any) => ({
          id: r.id, conversa_id: r.conversaId, telefone: soDigitos(r.phone), nome: r.nome || null,
          instancia: canonicalInstanceKey(r.channel, r.instanceName),
          direcao: r.senderType === "customer" ? "recebida" : "enviada",
          de: r.senderType === "customer" ? "cliente" : r.senderType === "bot" ? "bot" : "vendedor",
          em: new Date(r.createdAt).getTime(),
        }));
      const proximo = rows.length ? Math.max(...rows.map((r: any) => r.id)) : desde;
      res.json({ mensagens, proximo });
    } catch (e) {
      console.error("[OS] /mensagens:", e);
      res.status(500).json({ error: "Falha ao ler as mensagens" });
    }
  });

  // Aviso do OS para o vendedor dono do número (lead novo, agendamento daqui a 1 h)
  app.post("/api/os/aviso", async (req, res) => {
    if (!(await exigir(req, res))) return;
    try {
      const b = req.body || {};
      const chave = String(b.instancia || "");
      if (!chave) return res.status(400).json({ error: "Falta a instância" });
      const { userId } = await donoDaInstancia(chave);
      if (!userId) return res.json({ ok: false, motivo: "Número sem vendedor ligado no Chat" });
      const conversationId = b.telefone ? await conversaPorTelefone(chave, String(b.telefone)) : null;
      const linhas = [String(b.texto || "").slice(0, 900), b.link ? `Abrir no OS: ${b.link}` : ""].filter(Boolean);
      await createTeamNotification({
        userId, type: b.tipo === "agendamento" ? "os_agenda" : "os_lead",
        title: String(b.titulo || "Aviso do Auto Inova OS").slice(0, 250),
        message: linhas.join("\n"), conversationId: conversationId ?? undefined,
      });
      res.json({ ok: true, conversa: conversationId });
    } catch (e) {
      console.error("[OS] /aviso:", e);
      res.status(500).json({ error: "Falha ao registrar o aviso" });
    }
  });
}

// ─── chamadas do Chat para o OS (painel na conversa) ────────────────────────
export async function osConfig(): Promise<{ base: string; token: string } | null> {
  try {
    const raw = await getSetting("os_integracao");
    if (!raw) return null;
    const cfg = JSON.parse(raw);
    const endereco = String(cfg?.endereco || "").trim();
    const m = endereco.match(/^(https?:\/\/[^\s]+?)\/integracoes\/receber\/([A-Za-z0-9_\-]{20,})\/?$/);
    if (!m) return null;
    return { base: m[1], token: m[2] };
  } catch { return null; }
}

export async function chamarOs(caminho: string, init?: { method?: string; body?: unknown; query?: Record<string, string> }) {
  const cfg = await osConfig();
  if (!cfg) throw new Error("A ligação com o Auto Inova OS não está configurada (Configurações → Integrações).");
  const qs = init?.query ? "?" + new URLSearchParams(init.query).toString() : "";
  const url = `${cfg.base}/integracoes/chat/${cfg.token}${caminho}${qs}`;
  const r = await fetch(url, {
    method: init?.method || "GET",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: init?.body ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const txt = await r.text();
  let dados: any = null;
  try { dados = txt ? JSON.parse(txt) : null; } catch { /* resposta não-JSON */ }
  if (!r.ok) throw new Error(dados?.detail || `O OS respondeu ${r.status}`);
  return dados;
}
