import { eq, ne, desc, and, sql, like, ilike, or, inArray, notInArray, lt, isNotNull, isNull, gte } from "drizzle-orm";
import { normalizePhone, phoneVariations } from "./phoneNormalize";
import { parseTradeYear, parseTradeKm, parseMoneyToCents, funnelToLeadStatus } from "./fieldParsing";
import { DEFAULT_STORE_LOCATION } from "./storeConfig";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import {
  InsertUser, users,
  conversations, InsertConversation, Conversation,
  messages, InsertMessage,
  leads, InsertLead,
  aiLogs, InsertAiLog,
  vehicles,
  settings,
  teamMembers, InsertTeamMember,
  conversationAssignments,
  activityLogs, InsertActivityLog,
  teamNotifications,
  teamPerformance,
  aiDecisions, InsertAiDecision,
  leadSummaries, InsertLeadSummary,
  chatFlows, InsertChatFlow,
  chatFlowNodes, InsertChatFlowNode,
  chatFlowEdges, InsertChatFlowEdge,
  chatFlowSessions, InsertChatFlowSession,
  flowEvents, InsertFlowEvent,
  aiAgents, InsertAiAgent,
  sellers, InsertSeller,
  sellerQueues, InsertSellerQueue,
  sellerAssignments, InsertSellerAssignment,
  rescueAttempts, InsertRescueAttempt,
  contacts, InsertContact,
  templateSends, InsertTemplateSend,
  campaigns, InsertCampaign,
  campaignDispatches, InsertCampaignDispatch,
  evolutionInstances, InsertEvolutionInstance,
  evolutionConversations, InsertEvolutionConversation,
  evolutionMessages, InsertEvolutionMessage,
  loginSessions, InsertLoginSession,
} from "../drizzle/schema";
import { ENV } from './_core/env';

let _db: ReturnType<typeof drizzle> | null = null;

export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      // Postgres local na VPS (sem o limite de 15 do pooler Supabase)
      const client = postgres(process.env.DATABASE_URL, {
        max: 20,
        idle_timeout: 30,      // fecha conexões ociosas
        max_lifetime: 60 * 30, // recicla conexões a cada 30min
        connect_timeout: 10,
      });
      _db = drizzle(client);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

// ─── User Queries ──────────────────────────────────────────────
export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) throw new Error("User openId is required for upsert");
  const db = await getDb();
  if (!db) { console.warn("[Database] Cannot upsert user: database not available"); return; }
  try {
    const values: InsertUser = { openId: user.openId };
    const updateSet: Record<string, unknown> = {};
    const textFields = ["name", "email", "loginMethod"] as const;
    type TextField = (typeof textFields)[number];
    const assignNullable = (field: TextField) => {
      const value = user[field];
      if (value === undefined) return;
      const normalized = value ?? null;
      values[field] = normalized;
      updateSet[field] = normalized;
    };
    textFields.forEach(assignNullable);
    if (user.lastSignedIn !== undefined) { values.lastSignedIn = user.lastSignedIn; updateSet.lastSignedIn = user.lastSignedIn; }
    if (user.role !== undefined) { values.role = user.role; updateSet.role = user.role; }
    else if (user.openId === ENV.ownerOpenId) { values.role = 'admin'; updateSet.role = 'admin'; }
    if (!values.lastSignedIn) values.lastSignedIn = new Date();
    if (Object.keys(updateSet).length === 0) updateSet.lastSignedIn = new Date();
    await db.insert(users).values(values).onConflictDoUpdate({ target: users.openId, set: updateSet });
  } catch (error) { console.error("[Database] Failed to upsert user:", error); throw error; }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function getUserById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

// ─── Conversation Queries ──────────────────────────────────────
export async function listConversations(filters?: {
  status?: string;
  search?: string;
  /** true = também procura dentro do TEXTO das mensagens da conversa */
  searchContent?: boolean;
  /** "matriz" (padrão) = canais oficiais; ou nome de instância Evolution */
  instance?: string;
  archived?: boolean;
  limit?: number;
  offset?: number;
}) {
  const db = await getDb();
  if (!db) return [];
  const conditions = [];
  // Por padrão esconde arquivadas; archived:true mostra só as arquivadas
  conditions.push(eq(conversations.archived, filters?.archived === true));
  if (filters?.status && filters.status !== "all") {
    conditions.push(eq(conversations.status, filters.status as any));
  }
  if (filters?.search) {
    const q = filters.search.trim();
    const digits = q.replace(/\D/g, "");
    const pattern = `%${q}%`;
    // Busca completa: nome, telefone (só dígitos), último preview, dados do lead (carro/troca/cidade/CPF)
    const ors: any[] = [
      ilike(conversations.contactName, pattern),
      ilike(conversations.lastMessagePreview, pattern),
    ];
    if (digits.length >= 3) {
      ors.push(sql`regexp_replace(${conversations.phone}, '[^0-9]', '', 'g') LIKE ${"%" + digits + "%"}`);
    } else {
      ors.push(ilike(conversations.phone, pattern));
    }
    if (q.length >= 2) {
      ors.push(sql`EXISTS (
        SELECT 1 FROM ${leads} l
        WHERE (l."conversationId" = ${conversations.id} OR l.id = ${conversations.leadId})
          AND (
            l."vehicleInterest" ILIKE ${pattern}
            OR l."tradeVehicle" ILIKE ${pattern}
            OR l.city ILIKE ${pattern}
            OR l.notes ILIKE ${pattern}
            OR l."utmCampaign" ILIKE ${pattern}
            ${digits.length >= 4 ? sql`OR regexp_replace(COALESCE(l.cpf, ''), '[^0-9]', '', 'g') LIKE ${"%" + digits + "%"}` : sql``}
          )
      )`);
    }
    // Opcional: procura no conteúdo das mensagens (inclui áudio transcrito em metadata->>'transcribedText')
    if (filters.searchContent && q.length >= 2) {
      ors.push(sql`EXISTS (
        SELECT 1 FROM ${messages} m
        WHERE m."conversationId" = ${conversations.id}
          AND (m.content ILIKE ${pattern} OR (m.metadata->>'transcribedText') ILIKE ${pattern})
      )`);
    }
    conditions.push(or(...ors)!);
  }
  // Filtro de fonte:
  //  • "matriz" (padrão) = canais oficiais (exclui Evolution E Zernio, que têm abas próprias)
  //  • "zernio:<accountId>" = uma conta Zernio específica
  //  • qualquer outro = instância Evolution
  const src = filters?.instance;
  if (!src || src === "matriz") {
    // Matriz = canais oficiais SEM instância (número da matriz via .env + FB/web).
    // Instagram tem aba própria; Números oficiais adicionais e Zernio/Evolution também.
    conditions.push(notInArray(conversations.channel, ["evolution", "zernio", "instagram"] as any));
    conditions.push(isNull(conversations.instanceName));
  } else if (src === "instagram") {
    // Aba geral do Instagram Direct (todas as contas).
    conditions.push(eq(conversations.channel, "instagram" as any));
  } else if (src.startsWith("ig:")) {
    // Aba de UMA conta Instagram específica (multi-conta).
    conditions.push(eq(conversations.channel, "instagram" as any));
    conditions.push(eq(conversations.instanceName, src.slice("ig:".length)));
  } else if (src.startsWith("zernio:")) {
    conditions.push(eq(conversations.channel, "zernio" as any));
    conditions.push(eq(conversations.instanceName, src.slice("zernio:".length)));
  } else if (src.startsWith("official:")) {
    conditions.push(eq(conversations.channel, "whatsapp" as any));
    conditions.push(eq(conversations.instanceName, src.slice("official:".length)));
  } else {
    conditions.push(eq(conversations.channel, "evolution" as any));
    conditions.push(eq(conversations.instanceName, src));
  }
  const limit = Math.min(Math.max(filters?.limit ?? 100, 1), 300);
  const offset = Math.max(filters?.offset ?? 0, 0);
  return db.select().from(conversations)
    .where(and(...conditions))
    .orderBy(desc(conversations.lastMessageAt))
    .limit(limit)
    .offset(offset);
}

/**
 * Espelha uma mensagem Evolution no inbox unificado (tabelas principais).
 * Retorna a mensagem criada (ou null se duplicada/ignorada).
 */
export async function mirrorEvolutionMessage(params: {
  instanceName: string;
  phone: string;
  /** JID exato para responder (pode ser @lid ou @s.whatsapp.net) — essencial para o envio */
  remoteJid: string;
  /** JID alternativo (ex.: o @lid original quando remoteJid foi resolvido para o número real) */
  altJid?: string;
  contactName?: string;
  content: string;
  transcript?: string; // transcrição do áudio, se houver
  messageType: string; // text|image|audio|video|document|sticker
  direction: "inbound" | "outbound";
  senderName: string;
  mediaUrl?: string;
  externalId?: string;
  timestamp: number; // epoch ms
  rawPayload?: any;
}): Promise<{ conversationId: number; message: any } | null> {
  const db = await getDb();
  if (!db) return null;

  // Dedupe por externalId (webhook pode reenviar)
  if (params.externalId) {
    const existing = await getMessageByExternalId(params.externalId);
    if (existing) return null;
  }

  // Nome/telefone podem estar melhores na tabela Evolution (sync de contatos,
  // pushName acumulado) — usa como fallback, especialmente em JIDs @lid
  let bestName = params.contactName;
  let bestPhone = params.phone;
  let evoInstanceId: number | null = null;
  try {
    const inst = (await db.select({ id: evolutionInstances.id }).from(evolutionInstances)
      .where(eq(evolutionInstances.instanceName, params.instanceName)).limit(1))[0];
    if (inst) evoInstanceId = inst.id;
  } catch { /* fallback opcional */ }

  try {
    const evoConv = (await db.select().from(evolutionConversations)
      .where(and(
        eq(evolutionConversations.instanceName, params.instanceName),
        eq(evolutionConversations.remoteJid, params.remoteJid),
      )).limit(1))[0];
    if (evoConv) {
      if (!bestName && evoConv.contactName && evoConv.contactName !== params.phone) bestName = evoConv.contactName;
      if (evoConv.phone && evoConv.phone !== params.phone && !params.remoteJid.endsWith("@lid")) bestPhone = evoConv.phone;
    }
  } catch { /* fallback opcional */ }

  // Localiza a conversa: pelo remoteJid salvo no metadata (atual OU alternativo,
  // ex.: @lid antigo agora resolvido para número real), depois pelo phone
  let conv = (await db.select().from(conversations)
    .where(and(
      eq(conversations.channel, "evolution" as any),
      eq(conversations.instanceName, params.instanceName),
      params.altJid
        ? sql`(metadata->>'evolutionRemoteJid' = ${params.remoteJid} OR metadata->>'evolutionRemoteJid' = ${params.altJid})`
        : sql`metadata->>'evolutionRemoteJid' = ${params.remoteJid}`,
    )).limit(1))[0];
  if (!conv) {
    // Também procura pelo phone atual OU pelos dígitos do LID (conversa antiga)
    const lidDigits = params.altJid?.endsWith("@lid") ? params.altJid.replace("@lid", "") : null;
    conv = (await db.select().from(conversations)
      .where(and(
        eq(conversations.channel, "evolution" as any),
        eq(conversations.instanceName, params.instanceName),
        lidDigits
          ? or(eq(conversations.phone, bestPhone), eq(conversations.phone, lidDigits))!
          : eq(conversations.phone, bestPhone),
      )).limit(1))[0];
  }

  const preview = (params.content || `[${params.messageType}]`).substring(0, 500);
  const isInbound = params.direction === "inbound";

  // JID @lid do contato (WhatsApp está migrando para endereçamento LID;
  // alguns contatos só aceitam envio pelo @lid — erro 463 se enviar pelo número)
  const lidJid = params.remoteJid.endsWith("@lid")
    ? params.remoteJid
    : (params.altJid?.endsWith("@lid") ? params.altJid : undefined);

  if (!conv) {
    const inserted = await db.insert(conversations).values({
      phone: bestPhone,
      contactName: bestName || null,
      channel: "evolution" as any,
      instanceName: params.instanceName,
      metadata: { evolutionRemoteJid: params.remoteJid, ...(lidJid ? { evolutionLidJid: lidJid } : {}) },
      status: "open",
      aiActive: await getConnectionAiAuto(`evolution:${params.instanceName}`), // IA automática só se a conexão estiver marcada
      unreadCount: 0, // createMessage logo abaixo soma +1 quando inbound
      lastMessageAt: params.timestamp,
      lastCustomerMessageAt: isInbound ? params.timestamp : null,
      lastMessagePreview: preview,
      // Novos campos unificados
      remoteJid: params.remoteJid,
      connectionType: "evolution",
      connectionId: evoInstanceId,
    }).returning();
    conv = inserted[0];
  } else {
    // Atualiza nome se conseguimos um melhor (antes só tinha o número/LID)
    const nameIsPlaceholder = !conv.contactName || conv.contactName === conv.phone;
    const existingMeta = (conv.metadata as Record<string, unknown>) || {};
    // Telefone real resolvido (remoteJid não é mais @lid) substitui o LID antigo
    const phoneUpgrade = !params.remoteJid.endsWith("@lid") && bestPhone && conv.phone !== bestPhone;
    await db.update(conversations).set({
      lastMessageAt: params.timestamp,
      lastMessagePreview: preview,
      metadata: { ...existingMeta, evolutionRemoteJid: params.remoteJid, ...(lidJid ? { evolutionLidJid: lidJid } : {}) },
      // Novos campos unificados
      remoteJid: conv.remoteJid || params.remoteJid,
      connectionType: conv.connectionType || "evolution",
      connectionId: conv.connectionId || evoInstanceId,
      ...(phoneUpgrade ? { phone: bestPhone } : {}),
      ...(bestName && nameIsPlaceholder ? { contactName: bestName } : {}),
      ...(isInbound ? {
        lastCustomerMessageAt: params.timestamp,
      } : {}),
      updatedAt: new Date(),
    }).where(eq(conversations.id, conv.id));
  }

  // Mapeia tipos não suportados pelo enum principal
  const typeMap: Record<string, string> = { sticker: "image", reaction: "text" };
  const mappedType = typeMap[params.messageType] || params.messageType;

  const message = await createMessage({
    conversationId: conv.id,
    content: params.content || (params.messageType === "audio" ? "[Áudio]" : params.messageType === "image" ? "[Imagem]" : params.messageType === "video" ? "[Vídeo]" : params.messageType === "document" ? "[Documento]" : `[${params.messageType}]`),
    senderType: isInbound ? "customer" : "agent",
    senderName: params.senderName,
    messageType: mappedType as any,
    metadata: (params.mediaUrl || params.transcript)
      ? { ...(params.mediaUrl ? { mediaUrl: params.mediaUrl } : {}), ...(params.transcript ? { transcribedText: params.transcript } : {}) }
      : undefined,
    externalId: params.externalId,
    // Novos campos unificados
    direction: params.direction,
    instanceId: evoInstanceId || undefined,
    instanceName: params.instanceName,
    rawPayload: params.rawPayload,
  });

  // Sincroniza a agenda de contatos: cria (marcando a instância) ou atualiza o
  // nome quando o cliente responde (contatos iniciados por nós nascem sem nome).
  try {
    const realName = (isInbound && bestName && bestName !== bestPhone) ? bestName : null;
    const existing = await getContactByPhone(bestPhone);
    if (!existing) {
      await createContact({
        name: realName || bestPhone,
        phone: bestPhone,
        conversationId: conv.id,
        source: "whatsapp",
        createdByInstance: params.instanceName,
        isActive: true,
      } as any);
    } else {
      const patch: Record<string, any> = {};
      if (realName && (!existing.name || existing.name === existing.phone || existing.name === "Cliente")) {
        patch.name = realName;
      }
      if (!existing.createdByInstance && params.instanceName) {
        patch.createdByInstance = params.instanceName;
      }
      if (!existing.conversationId) patch.conversationId = conv.id;
      if (Object.keys(patch).length > 0) await updateContact(existing.id, patch);
    }
  } catch (err) {
    console.error("[Evolution] sync contato falhou:", err);
  }

  if (isInbound && bestPhone) {
    try { await getOrCreateLeadByPhone({ phone: bestPhone, conversationId: conv.id, name: bestName }); } catch (err) { console.error("[Lead] ensure (evolution):", err); }
  }

  return { conversationId: conv.id, message };
}

export async function mirrorWNMessage(params: {
  whatsappNumberId: number;
  phoneNumberId: string;
  customerPhone: string;
  contactName?: string;
  content: string;
  messageType: string;
  direction: "inbound" | "outbound";
  senderName: string;
  mediaUrl?: string;
  externalId?: string;
  timestamp: number;
  rawPayload?: any;
}): Promise<{ conversationId: number; message: any } | null> {
  const db = await getDb();
  if (!db) return null;

  // Dedupe por externalId
  if (params.externalId) {
    const existing = await getMessageByExternalId(params.externalId);
    if (existing) return null;
  }

  let bestName = params.contactName;
  let bestPhone = params.customerPhone;

  // Localiza a conversa pelo phoneNumberId e pelo phone do cliente
  let conv = (await db.select().from(conversations)
    .where(and(
      eq(conversations.channel, "whatsapp" as any),
      eq(conversations.phoneNumberId, params.phoneNumberId),
      eq(conversations.phone, bestPhone),
    )).limit(1))[0];

  const preview = (params.content || `[${params.messageType}]`).substring(0, 500);
  const isInbound = params.direction === "inbound";

  if (!conv) {
    const inserted = await db.insert(conversations).values({
      phone: bestPhone,
      contactName: bestName || null,
      channel: "whatsapp" as any,
      instanceName: params.phoneNumberId, // usaremos phoneNumberId como identificador da aba
      status: "open",
      aiActive: await getConnectionAiAuto(`official:${params.phoneNumberId}`), // IA automática só se a conexão estiver marcada
      unreadCount: isInbound ? 1 : 0,
      lastMessageAt: params.timestamp,
      lastCustomerMessageAt: isInbound ? params.timestamp : null,
      lastMessagePreview: preview,
      // Novos campos unificados
      phoneNumberId: params.phoneNumberId,
      connectionType: "tech_provider",
      connectionId: params.whatsappNumberId,
    }).returning();
    conv = inserted[0];
  } else {
    await db.update(conversations).set({
      lastMessageAt: params.timestamp,
      lastCustomerMessageAt: isInbound ? params.timestamp : conv.lastCustomerMessageAt,
      lastMessagePreview: preview,
      unreadCount: isInbound ? sql`${conversations.unreadCount} + 1` : conversations.unreadCount,
      // Atualiza metadados se não estiverem configurados
      phoneNumberId: conv.phoneNumberId || params.phoneNumberId,
      connectionType: conv.connectionType || "tech_provider",
      connectionId: conv.connectionId || params.whatsappNumberId,
      contactName: (isInbound && bestName && bestName !== bestPhone) ? bestName : conv.contactName,
    }).where(eq(conversations.id, conv.id));
  }

  // Sincroniza contatos (salva chave canônica "official:<phoneNumberId>" para sempre resolver o nome salvo)
  try {
    const realName = (isInbound && bestName && bestName !== bestPhone) ? bestName : null;
    const canonicalKey = `official:${params.phoneNumberId}`;
    const { getContactByPhone, createContact, updateContact } = await import("./db");
    const existing = await getContactByPhone(bestPhone);
    if (!existing) {
      await createContact({
        name: realName || bestPhone,
        phone: bestPhone,
        conversationId: conv.id,
        source: "whatsapp",
        createdByInstance: canonicalKey,
        isActive: true,
      } as any);
    } else {
      const patch: Record<string, any> = {};
      if (realName && (!existing.name || existing.name === existing.phone || existing.name === "Cliente")) {
        patch.name = realName;
      }
      if (!existing.createdByInstance || existing.createdByInstance === params.phoneNumberId) {
        patch.createdByInstance = canonicalKey;
      }
      if (!existing.conversationId) patch.conversationId = conv.id;
      if (Object.keys(patch).length > 0) await updateContact(existing.id, patch);
    }
  } catch (err) {
    console.error("[WA-Multi] sync contato falhou:", err);
  }

  // Ensure Lead
  if (isInbound && bestPhone) {
    try {
      const { getOrCreateLeadByPhone } = await import("./db");
      await getOrCreateLeadByPhone({ phone: bestPhone, conversationId: conv.id, name: bestName });
    } catch (err) {
      console.error("[Lead] ensure (wn):", err);
    }
  }

  const typeMap: Record<string, string> = { sticker: "image", reaction: "text" };
  const mappedType = typeMap[params.messageType] || params.messageType;

  const result = await db.insert(messages).values({
    conversationId: conv.id,
    content: params.content || "",
    senderType: isInbound ? "customer" : "agent",
    senderName: params.senderName,
    messageType: mappedType as any,
    metadata: params.mediaUrl ? { mediaUrl: params.mediaUrl } : undefined,
    externalId: params.externalId,
    status: "delivered",
    // Novos campos
    direction: params.direction,
    instanceId: params.whatsappNumberId,
    instanceName: params.phoneNumberId,
    rawPayload: params.rawPayload,
  }).returning();

  return { conversationId: conv.id, message: result[0] };
}

// ─── CRUD de instâncias Zernio ────────────────────────────────────────────────
export async function listZernioInstances() {
  const db = await getDb();
  if (!db) return [];
  const { zernioInstances } = await import("../drizzle/schema");
  return db.select().from(zernioInstances).orderBy(desc(zernioInstances.createdAt));
}

export async function createZernioInstance(data: {
  accountId: string; displayName?: string; phone?: string; apiKey?: string; webhookSecret?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB indisponível");
  const { zernioInstances } = await import("../drizzle/schema");
  const inserted = await db.insert(zernioInstances).values({
    accountId: data.accountId,
    displayName: data.displayName || null,
    phone: data.phone || null,
    apiKey: data.apiKey || null,
    webhookSecret: data.webhookSecret || null,
    active: true,
  } as any).onConflictDoUpdate({
    target: zernioInstances.accountId,
    set: { displayName: data.displayName || null, phone: data.phone || null, ...(data.apiKey ? { apiKey: data.apiKey } : {}), ...(data.webhookSecret ? { webhookSecret: data.webhookSecret } : {}), active: true, updatedAt: new Date() } as any,
  }).returning();
  return inserted[0];
}

export async function deleteZernioInstance(id: number) {
  const db = await getDb();
  if (!db) return;
  const { zernioInstances } = await import("../drizzle/schema");
  await db.delete(zernioInstances).where(eq(zernioInstances.id, id));
}

export async function getZernioInstanceByAccount(accountId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const { zernioInstances } = await import("../drizzle/schema");
  return (await db.select().from(zernioInstances).where(eq(zernioInstances.accountId, accountId)).limit(1))[0];
}

/**
 * O webhook/sync só podem espelhar mensagens de contas Zernio CADASTRADAS e
 * ATIVAS no CRM. Sem este guard, um número desconectado ("excluído" do CRM)
 * continuava gerando conversas — a exclusão era só local e o Zernio seguia
 * entregando webhooks. Retorna false também quando o accountId não veio no
 * payload (não dá para saber de qual conta é → melhor ignorar e logar).
 */
export async function isZernioAccountAllowed(accountId?: string): Promise<boolean> {
  if (!accountId) return false;
  const inst = await getZernioInstanceByAccount(accountId);
  if (!inst) return false; // não cadastrada no CRM → ignora
  return (inst as any).active !== false;
}

/**
 * O número de DESTINO da mensagem Zernio já é atendido por outro canal?
 * Cobre o caso do número migrado (ex.: 555131919081 → Evolution) que segue
 * registrado na conta Zernio de outra pessoa — o webhook chega com o accountId
 * dela, mas o destino é o número migrado. Bloqueia quando:
 *  1. o telefone bate com uma instância Evolution cadastrada, OU
 *  2. consta na setting manual `zernio_blocked_phones` (CSV, qualquer formato).
 */
export async function isZernioBusinessPhoneBlocked(businessPhone?: string): Promise<boolean> {
  const digits = (businessPhone || "").replace(/\D/g, "");
  if (!digits) return false;
  const { normalizePhone } = await import("./phoneNormalize");
  const canon = normalizePhone(digits);
  const db = await getDb();
  if (db) {
    const rows = await db.select({ phone: evolutionInstances.phone }).from(evolutionInstances);
    for (const r of rows) {
      if (r.phone && normalizePhone(r.phone) === canon) return true;
    }
  }
  try {
    const raw = await getSetting("zernio_blocked_phones");
    if (raw) {
      const list = raw.split(/[,;\s]+/).map((p) => normalizePhone(p)).filter(Boolean);
      if (list.includes(canon)) return true;
    }
  } catch { /* setting opcional */ }
  return false;
}

// ─── Espelhamento de mensagens de um NÚMERO OFICIAL adicional (multi-número) ──
// Conversas ficam com channel "whatsapp" + instanceName = phoneNumberId, para
// aparecerem numa aba própria no inbox (o número da Matriz tem instanceName null).
export async function mirrorOfficialMessage(params: {
  phoneNumberId: string;
  phone: string;
  contactName?: string;
  content: string;
  transcript?: string;
  messageType: string; // text|image|audio|video|document
  direction: "inbound" | "outbound";
  senderName: string;
  mediaUrl?: string;
  externalId?: string;
  timestamp: number;
}): Promise<{ conversationId: number; message: any; isDuplicate?: boolean } | null> {
  const db = await getDb();
  if (!db) return null;

  if (params.externalId) {
    const existing = await getMessageByExternalId(params.externalId);
    if (existing) return null;
  }

  const isInbound = params.direction === "inbound";
  const bestPhone = params.phone;
  const bestName = params.contactName && params.contactName !== bestPhone ? params.contactName : undefined;

  let conv = (await db.select().from(conversations)
    .where(and(
      eq(conversations.channel, "whatsapp" as any),
      eq(conversations.instanceName, params.phoneNumberId),
      eq(conversations.phone, bestPhone),
    )).limit(1))[0];

  const preview = (params.content || `[${params.messageType}]`).substring(0, 500);

  if (!conv) {
    const inserted = await db.insert(conversations).values({
      phone: bestPhone,
      contactName: bestName || null,
      channel: "whatsapp" as any,
      instanceName: params.phoneNumberId,
      metadata: { officialPhoneNumberId: params.phoneNumberId },
      status: "open",
      aiActive: await getConnectionAiAuto(`official:${params.phoneNumberId}`), // IA automática só se a conexão estiver marcada
      unreadCount: 0, // createMessage logo abaixo soma +1 quando inbound
      lastMessageAt: params.timestamp,
      lastCustomerMessageAt: isInbound ? params.timestamp : null,
      lastMessagePreview: preview,
    }).returning();
    conv = inserted[0];
  } else {
    const nameIsPlaceholder = !conv.contactName || conv.contactName === conv.phone;
    await db.update(conversations).set({
      lastMessageAt: params.timestamp,
      lastMessagePreview: preview,
      ...(bestName && nameIsPlaceholder ? { contactName: bestName } : {}),
      ...(isInbound ? { lastCustomerMessageAt: params.timestamp } : {}),
      updatedAt: new Date(),
    }).where(eq(conversations.id, conv.id));
  }

  // Dedupe de eco (mensagens enviadas pelo próprio CRM nos últimos 2 minutos sem externalId ainda gravado).
  // Janela temporal impede engolir respostas curtas ("Ok", "Sim") ou 2 fotos seguidas do vendedor no celular.
  if (!isInbound && conv) {
    const recent = await db.select().from(messages)
      .where(and(eq(messages.conversationId, conv.id), inArray(messages.senderType, ["agent", "bot"] as any)))
      .orderBy(desc(messages.id)).limit(8);
    const nowMs = Date.now();
    const isMedia = !!params.messageType && params.messageType !== "text";
    const dup = recent.find(r => {
      if (r.externalId) return false; // já possui wamid próprio → mensagem distinta
      const ageMs = r.createdAt ? Math.abs(nowMs - new Date(r.createdAt).getTime()) : Infinity;
      if (ageMs > 120_000) return false;
      return isMedia
        ? r.messageType === params.messageType
        : (r.content || "").trim() === (params.content || "").trim();
    });
    if (dup) {
      if (params.externalId && !dup.externalId) { try { await updateMessageExternalId(dup.id, params.externalId); } catch { /* noop */ } }
      return { conversationId: conv.id, message: dup, isDuplicate: true };
    }
  }

  const typeMap: Record<string, string> = { sticker: "image", reaction: "text" };
  const mappedType = typeMap[params.messageType] || params.messageType;
  const message = await createMessage({
    conversationId: conv.id,
    content: params.content || `[${params.messageType}]`,
    senderType: isInbound ? "customer" : "agent",
    senderName: params.senderName,
    messageType: mappedType as any,
    metadata: (params.mediaUrl || params.transcript)
      ? { ...(params.mediaUrl ? { mediaUrl: params.mediaUrl } : {}), ...(params.transcript ? { transcribedText: params.transcript } : {}) }
      : undefined,
    externalId: params.externalId,
  });

  try {
    if (bestPhone) {
      const canonicalKey = `official:${params.phoneNumberId}`;
      const existing = await getContactByPhone(bestPhone);
      if (!existing) {
        await createContact({ name: bestName || bestPhone, phone: bestPhone, conversationId: conv.id, source: "whatsapp", createdByInstance: canonicalKey, isActive: true } as any);
      } else {
        const patch: Record<string, any> = {};
        if (isInbound && bestName && (!existing.name || existing.name === existing.phone || existing.name === "Cliente")) {
          patch.name = bestName;
        }
        if (!existing.createdByInstance || existing.createdByInstance === params.phoneNumberId) {
          patch.createdByInstance = canonicalKey;
        }
        if (!existing.conversationId) patch.conversationId = conv.id;
        if (Object.keys(patch).length > 0) await updateContact(existing.id, patch);
      }
    }
  } catch (err) { console.error("[Official] sync contato falhou:", err); }

  if (isInbound && bestPhone) {
    try { await getOrCreateLeadByPhone({ phone: bestPhone, conversationId: conv.id, name: bestName }); } catch (err) { console.error("[Lead] ensure (official):", err); }
  }

  return { conversationId: conv.id, message };
}

// ─── Espelhamento de mensagens do Zernio (coexistência WhatsApp oficial) ──────
// Isolado do fluxo Meta/Evolution. Conversas ficam com channel "zernio" e o
// zernioConversationId salvo em metadata (essencial para responder pela API).
export async function mirrorZernioMessage(params: {
  zernioConversationId?: string;
  accountId?: string;
  phone: string;
  contactName?: string;
  content: string;
  transcript?: string;
  messageType: string; // text|image|audio|video|document
  direction: "inbound" | "outbound";
  senderName: string;
  mediaUrl?: string;
  externalId?: string;
  timestamp: number; // epoch ms
  dedupeContent?: boolean; // sincronizador: deduplica por conteúdo (ids diferem entre webhook e GET)
  ctwaId?: string; // atribuição do anúncio (ctwa_clid) — grava JÁ na criação do lead
}): Promise<{ conversationId: number; message: any; isDuplicate?: boolean } | null> {
  const db = await getDb();
  if (!db) return null;

  // Dedupe por externalId (webhook é at-least-once)
  if (params.externalId) {
    const existing = await getMessageByExternalId(params.externalId);
    if (existing) return null;
  }

  const isInbound = params.direction === "inbound";
  const bestPhone = params.phone;
  const bestName = params.contactName && params.contactName !== bestPhone ? params.contactName : undefined;

  // Se o Zernio não mandou nome, reaproveita o nome já cadastrado desse telefone
  // (contato existente ou lead canônico) — evita conversa/lead ficarem só com o número.
  let resolvedName = bestName;
  if (!resolvedName && bestPhone) {
    try {
      const c = await getContactByPhone(bestPhone);
      if (c?.name && c.name !== c.phone && c.name !== "Cliente") resolvedName = c.name;
      if (!resolvedName) {
        const l = await getCanonicalLead(bestPhone);
        if (l?.name && l.name !== bestPhone) resolvedName = l.name;
      }
    } catch { /* noop */ }
  }

  // Localiza conversa: pelo zernioConversationId no metadata, senão pelo phone+canal.
  // REGRA DURA: busca por TELEFONE só com accountId — sem ele, casaria com a
  // conversa de OUTRA instância Zernio do mesmo cliente e a mensagem "vazaria"
  // de uma aba para outra (bug: conversa aparecendo em instância errada).
  const convScope = (extra: any) => {
    const conds = [eq(conversations.channel, "zernio" as any), extra];
    if (params.accountId) conds.push(eq(conversations.instanceName, params.accountId));
    return and(...conds);
  };
  // zernioConversationId é globalmente único → pode buscar sem escopo quando o
  // accountId faltar; o instanceName é backfillado depois (needsInstance).
  let conv = params.zernioConversationId
    ? (await db.select().from(conversations)
        .where(convScope(sql`metadata->>'zernioConversationId' = ${params.zernioConversationId}`)).limit(1))[0]
    : undefined;
  if (!conv && bestPhone) {
    if (!params.accountId) {
      console.warn(`[Zernio] mirror SEM accountId (phone ${bestPhone}) — busca por telefone pulada para não cruzar instâncias`);
    } else {
      // Escopo por INSTÂNCIA (accountId): o mesmo cliente pode falar com números
      // Zernio diferentes (bianca, deivid). Sem filtrar por instância, a mensagem
      // de um número "colaria" na conversa do outro.
      conv = (await db.select().from(conversations)
        .where(and(
          eq(conversations.channel, "zernio" as any),
          eq(conversations.phone, bestPhone),
          eq(conversations.instanceName, params.accountId),
        )).limit(1))[0];
    }
  }

  // Sincronizador: se a conversa já existe e já tem uma mensagem com o mesmo
  // remetente e conteúdo, é a mesma → sai ANTES de tocar em não-lida/última msg
  // (senão o backfill de histórico inflava o contador de não lidas).
  if (params.dedupeContent && conv) {
    const st = isInbound ? "customer" : "agent";
    const finalC = params.content || `[${params.messageType}]`;
    const ja = (await db.select({ id: messages.id }).from(messages)
      .where(and(eq(messages.conversationId, conv.id), eq(messages.senderType, st as any), eq(messages.content, finalC)))
      .limit(1))[0];
    if (ja) return { conversationId: conv.id, message: ja, isDuplicate: true };
  }

  const preview = (params.content || `[${params.messageType}]`).substring(0, 500);

  if (!conv) {
    const inserted = await db.insert(conversations).values({
      phone: bestPhone,
      contactName: resolvedName || null,
      channel: "zernio" as any,
      instanceName: params.accountId || null, // cada conta Zernio = uma instância separada
      metadata: {
        ...(params.zernioConversationId ? { zernioConversationId: params.zernioConversationId } : {}),
        ...(params.accountId ? { zernioAccountId: params.accountId } : {}),
      },
      status: "open",
      aiActive: await getConnectionAiAuto(`zernio:${params.accountId}`), // IA automática só se a conexão estiver marcada
      unreadCount: 0, // createMessage logo abaixo soma +1 quando inbound
      lastMessageAt: params.timestamp,
      lastCustomerMessageAt: isInbound ? params.timestamp : null,
      lastMessagePreview: preview,
    }).returning();
    conv = inserted[0];
  } else {
    const nameIsPlaceholder = !conv.contactName || conv.contactName === conv.phone;
    const existingMeta = (conv.metadata as Record<string, unknown>) || {};
    // Backfill: conversas antigas (criadas antes do fix do parser) podem estar
    // sem phone/instanceName — regrava quando vier um valor melhor.
    const needsPhone = (!conv.phone || conv.phone.trim() === "") && !!bestPhone;
    const needsInstance = (!(conv as any).instanceName) && !!params.accountId;
    // Sincronizador (backfill de histórico): NÃO mexe em não-lida/última mensagem —
    // essas refletem a atividade AO VIVO, não a recuperação de mensagens antigas.
    const recency = params.dedupeContent ? {} : {
      lastMessageAt: params.timestamp,
      lastMessagePreview: preview,
      ...(isInbound ? {
        lastCustomerMessageAt: params.timestamp,
      } : {}),
    };
    await db.update(conversations).set({
      ...recency,
      metadata: {
        ...existingMeta,
        ...(params.zernioConversationId ? { zernioConversationId: params.zernioConversationId } : {}),
        ...(params.accountId ? { zernioAccountId: params.accountId } : {}),
      },
      ...(needsPhone ? { phone: bestPhone } : {}),
      ...(needsInstance ? { instanceName: params.accountId } : {}),
      ...(resolvedName && nameIsPlaceholder ? { contactName: resolvedName } : {}),
      updatedAt: new Date(),
    }).where(eq(conversations.id, conv.id));
  }

  // Dedupe de ECO (janela de 2 minutos): quando enviamos pelo CRM (zernioReply), o
  // Zernio devolve um message.sent com id próprio. Restringimos a 2 min para não
  // descartar respostas curtas repetidas ("Sim", "Ok") ou 2 fotos enviadas pelo celular.
  if (!isInbound && conv) {
    const recent = await db.select().from(messages)
      .where(and(
        eq(messages.conversationId, conv.id),
        inArray(messages.senderType, ["agent", "bot"] as any),
      ))
      .orderBy(desc(messages.id)).limit(8);
    const nowMs = Date.now();
    const isMedia = !!params.messageType && params.messageType !== "text";
    const dup = recent.find(r => {
      if (params.externalId && r.externalId === params.externalId) return false;
      const ageMs = r.createdAt ? Math.abs(nowMs - new Date(r.createdAt).getTime()) : Infinity;
      if (ageMs > 120_000) return false;
      return isMedia
        ? r.messageType === params.messageType && !r.externalId
        : (r.content || "").trim() === (params.content || "").trim();
    });
    if (dup) {
      if (params.externalId && !dup.externalId) {
        try { await updateMessageExternalId(dup.id, params.externalId); } catch { /* noop */ }
      }
      return { conversationId: conv.id, message: dup, isDuplicate: true };
    }
  }

  const typeMap: Record<string, string> = { sticker: "image", reaction: "text" };
  const mappedType = typeMap[params.messageType] || params.messageType;
  const finalContent = params.content || `[${params.messageType}]`;
  const finalSenderType = isInbound ? "customer" : "agent";

  const message = await createMessage({
    conversationId: conv.id,
    content: finalContent,
    senderType: finalSenderType,
    senderName: params.senderName,
    messageType: mappedType as any,
    metadata: (params.mediaUrl || params.transcript)
      ? { ...(params.mediaUrl ? { mediaUrl: params.mediaUrl } : {}), ...(params.transcript ? { transcribedText: params.transcript } : {}) }
      : undefined,
    externalId: params.externalId,
  });

  // Sync agenda de contatos
  try {
    if (bestPhone) {
      const canonicalKey = params.accountId ? `zernio:${params.accountId}` : "zernio";
      const existing = await getContactByPhone(bestPhone);
      if (!existing) {
        await createContact({
          name: bestName || bestPhone,
          phone: bestPhone,
          conversationId: conv.id,
          source: "whatsapp",
          createdByInstance: canonicalKey,
          isActive: true,
        } as any);
      } else {
        const patch: Record<string, any> = {};
        if (isInbound && bestName && (!existing.name || existing.name === existing.phone || existing.name === "Cliente")) {
          patch.name = bestName;
        }
        if (!existing.createdByInstance || existing.createdByInstance === "zernio") {
          patch.createdByInstance = canonicalKey;
        }
        if (!existing.conversationId) patch.conversationId = conv.id;
        if (Object.keys(patch).length > 0) await updateContact(existing.id, patch);
      }
    }
  } catch (err) {
    console.error("[Zernio] sync contato falhou:", err);
  }

  if (isInbound && bestPhone) {
    // Passa o ctwaId JÁ na criação: assim o lead nasce atribuído ao anúncio e os
    // primeiros eventos do funil já vão pro Zernio (sem corrida com a captura tardia).
    try { await getOrCreateLeadByPhone({ phone: bestPhone, conversationId: conv.id, name: resolvedName, ctwaId: params.ctwaId }); } catch (err) { console.error("[Lead] ensure (zernio):", err); }
  }

  return { conversationId: conv.id, message };
}

export async function getConversationById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(conversations).where(eq(conversations.id, id)).limit(1);
  return result[0];
}

export async function getConversationByPhone(phone: string) {
  const db = await getDb();
  if (!db) return undefined;
  // IMPORTANTE: exclui conversas de instâncias Evolution E Zernio — este lookup é
  // usado apenas pelos canais oficiais (Cloud API/IG/FB). Sem esse filtro, uma
  // mensagem recebida no número oficial CAIA na conversa de outra instância do
  // mesmo telefone (bug: msg da WABA gravada na aba Zernio da Bianca).
  const notInstanceChannel = notInArray(conversations.channel, ["evolution", "zernio"] as any);
  // Try exact match first
  const exact = await db.select().from(conversations)
    .where(and(eq(conversations.phone, phone), notInstanceChannel)).limit(1);
  if (exact[0]) return exact[0];
  // Try all phone variations (handles 9th digit, formatting differences)
  const variations = phoneVariations(phone);
  for (const v of variations) {
    if (v === phone) continue; // already tried
    const row = await db.select().from(conversations)
      .where(and(eq(conversations.phone, v), notInstanceChannel)).limit(1);
    if (row[0]) return row[0];
  }
  return undefined;
}

export async function getConversationByPlatformUserId(platformUserId: string, channel: "instagram" | "facebook") {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(conversations)
    .where(and(eq(conversations.platformUserId, platformUserId), eq(conversations.channel, channel)))
    .limit(1);
  return result[0];
}

export async function createConversation(data: InsertConversation) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(conversations).values(data).returning({ id: conversations.id });
  const id = result[0].id;
  // Linha do tempo: entrada do lead (canal/instância de origem)
  logTimeline({
    conversationId: id,
    action: "lead_entrou",
    details: {
      channel: data.channel || "whatsapp",
      instance: (data as any).instanceName || null,
      phone: data.phone,
    },
  }).catch(() => {});
  return getConversationById(id);
}

export async function updateConversation(id: number, data: Partial<InsertConversation>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(conversations).set(data).where(eq(conversations.id, id));
  return getConversationById(id);
}

// ─── Message Queries ───────────────────────────────────────────
// Colunas leves para listagem/UI (omite `rawPayload` que guarda JSON cru gigante de webhook)
const MESSAGE_LIGHT_COLS = {
  id: messages.id,
  conversationId: messages.conversationId,
  content: messages.content,
  senderType: messages.senderType,
  senderName: messages.senderName,
  messageType: messages.messageType,
  status: messages.status,
  metadata: messages.metadata,
  externalId: messages.externalId,
  deliveryError: messages.deliveryError,
  direction: messages.direction,
  instanceId: messages.instanceId,
  instanceName: messages.instanceName,
  createdAt: messages.createdAt,
};

export async function listMessages(conversationId: number, limit = 100, beforeId?: number) {
  const db = await getDb();
  if (!db) return [];
  const safeLimit = Math.min(Math.max(limit || 100, 1), 500);
  const conds: any[] = [eq(messages.conversationId, conversationId)];
  if (beforeId && beforeId > 0) conds.push(lt(messages.id, beforeId));
  const result = await db.select(MESSAGE_LIGHT_COLS).from(messages)
    .where(and(...conds))
    .orderBy(desc(messages.id))
    .limit(safeLimit);
  return result.reverse();
}

/** Busca mensagens dentro de UMA conversa (inclui texto normal e áudio transcrito). */
export async function searchMessagesInConversation(conversationId: number, query: string, limit = 40) {
  const db = await getDb();
  if (!db) return [];
  const q = query.trim();
  if (q.length < 2) return [];
  const pattern = `%${q}%`;
  const rows = await db.select(MESSAGE_LIGHT_COLS).from(messages)
    .where(and(
      eq(messages.conversationId, conversationId),
      or(
        ilike(messages.content, pattern),
        sql`(${messages.metadata}->>'transcribedText') ILIKE ${pattern}`,
      )!,
    ))
    .orderBy(desc(messages.id))
    .limit(Math.min(Math.max(limit, 1), 100));
  return rows;
}

/** Busca GLOBAL em mensagens de todas as conversas (inclui áudios transcritos). */
export async function searchMessagesGlobal(query: string, opts?: { limit?: number; allowedSources?: string[] | null }) {
  const db = await getDb();
  if (!db) return [];
  const q = query.trim();
  if (q.length < 2) return [];
  const pattern = `%${q}%`;
  const maxRows = Math.min(Math.max(opts?.limit ?? 40, 1), 100);

  const rows = await db.select({
    id: messages.id,
    conversationId: messages.conversationId,
    content: messages.content,
    senderType: messages.senderType,
    senderName: messages.senderName,
    messageType: messages.messageType,
    metadata: messages.metadata,
    createdAt: messages.createdAt,
    contactName: conversations.contactName,
    phone: conversations.phone,
    channel: conversations.channel,
    instanceName: conversations.instanceName,
    archived: conversations.archived,
  })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(and(
      eq(conversations.archived, false),
      or(
        ilike(messages.content, pattern),
        sql`(${messages.metadata}->>'transcribedText') ILIKE ${pattern}`,
      )!,
    ))
    .orderBy(desc(messages.id))
    .limit(opts?.allowedSources ? maxRows * 4 : maxRows);

  if (!opts?.allowedSources) return rows;
  const allowed = new Set(opts.allowedSources);
  const filtered = rows.filter((r) => {
    if (r.channel === "evolution" && r.instanceName) return allowed.has(r.instanceName);
    if (r.channel === "zernio" && r.instanceName) return allowed.has(`zernio:${r.instanceName}`);
    if (r.channel === "whatsapp" && r.instanceName) return allowed.has(`official:${r.instanceName}`);
    if (r.channel === "instagram") return allowed.has("instagram") || (r.instanceName ? allowed.has(`ig:${r.instanceName}`) : false);
    return allowed.has("matriz");
  });
  return filtered.slice(0, maxRows);
}

export async function createMessage(data: InsertMessage) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const insertData = { ...data };
  if (!insertData.direction) {
    try {
      const conv = (await db.select({ channel: conversations.channel, instanceName: conversations.instanceName, connectionId: conversations.connectionId })
        .from(conversations).where(eq(conversations.id, data.conversationId)).limit(1))[0];
      if (conv) {
        insertData.direction = data.senderType === "customer" ? "inbound" : "outbound";
        insertData.instanceName = conv.instanceName || undefined;
        insertData.instanceId = conv.connectionId || undefined;
      }
    } catch { /* ignore fallback */ }
  }

  const result = await db.insert(messages).values(insertData).returning();
  const insertedMsg = result[0];
  // Notas internas não devem sobrescrever o preview nem reordenar o Inbox
  if (data.senderType !== "internal") {
    await db.update(conversations).set({
      lastMessageAt: Date.now(),
      lastMessagePreview: data.content.substring(0, 200),
      unreadCount: data.senderType === "customer"
        ? sql`${conversations.unreadCount} + 1`
        : sql`${conversations.unreadCount}`,
    }).where(eq(conversations.id, data.conversationId));
  }
  return insertedMsg;
}

export async function getMessageByExternalId(externalId: string) {
  const db = await getDb();
  if (!db) return null;
  const result = await db.select().from(messages).where(eq(messages.externalId, externalId)).limit(1);
  return result[0] || null;
}

export async function markMessagesAsRead(conversationId: number) {
  const db = await getDb();
  if (!db) return;
  await db.update(conversations).set({ unreadCount: 0 }).where(eq(conversations.id, conversationId));
}

// ─── Delivery Status Tracking ─────────────────────────────────

export async function updateMessageDeliveryStatus(
  whatsappMessageId: string,
  status: "sent" | "delivered" | "read" | "failed",
  errorMessage?: string
) {
  const db = await getDb();
  if (!db) return null;
  const result = await db.select().from(messages).where(eq(messages.externalId, whatsappMessageId)).limit(1);
  const msg = result[0];
  if (!msg) return null;

  // Only advance status forward: sent -> delivered -> read. Failed can come from any state.
  const statusOrder: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 0 };
  const currentOrder = statusOrder[msg.status] ?? 0;
  const newOrder = statusOrder[status] ?? 0;
  
  // Allow update if: moving forward, or setting to failed
  if (status !== "failed" && newOrder <= currentOrder) return msg;

  const updateData: any = { status };
  if (errorMessage) updateData.deliveryError = errorMessage;
  
  await db.update(messages).set(updateData).where(eq(messages.externalId, whatsappMessageId));
  return { ...msg, ...updateData };
}

export async function updateMessageExternalId(messageId: number, externalId: string) {
  const db = await getDb();
  if (!db) return;
  await db.update(messages).set({ externalId }).where(eq(messages.id, messageId));
}

/** Fontes de inbox (abas) que um vendedor pode ver: instâncias Zernio/Evolution
 *  atribuídas a ele. Retorna os valores no formato usado no filtro do inbox
 *  ("zernio:<accountId>" e o instanceName da Evolution). */
export async function allowedInboxSourcesForMember(memberId: number): Promise<string[]> {
  const db = await getDb();
  if (!db) return [];
  const { zernioInstances, evolutionInstances, whatsappNumbers } = await import("../drizzle/schema");
  const sources: string[] = [];
  try {
    const z = await db.select().from(zernioInstances).where(eq((zernioInstances as any).assignedUserId, memberId));
    for (const i of z) if ((i as any).accountId) sources.push(`zernio:${(i as any).accountId}`);
  } catch { /* coluna pode não existir ainda */ }
  try {
    const e = await db.select().from(evolutionInstances).where(eq(evolutionInstances.assignedUserId, memberId));
    for (const i of e) if (i.instanceName) sources.push(i.instanceName);
  } catch { /* opcional */ }
  try {
    const o = await db.select().from(whatsappNumbers).where(eq(whatsappNumbers.assignedUserId, memberId));
    for (const i of o) if (i.phoneNumberId) sources.push(`official:${i.phoneNumberId}`);
  } catch { /* opcional */ }
  return sources;
}

/** Acha a conversa Zernio de um telefone numa instância (accountId) e devolve o
 *  zernioConversationId — usado para enviar texto livre ao vendedor pela bianca. */
export async function findZernioConversationByPhone(phone: string, accountId?: string): Promise<string | undefined> {
  const db = await getDb();
  if (!db || !phone) return undefined;
  const digits = phone.replace(/\D/g, "");
  const conds = [eq(conversations.channel, "zernio" as any)];
  if (accountId) conds.push(eq(conversations.instanceName, accountId));
  const rows = await db.select({ phone: conversations.phone, metadata: conversations.metadata })
    .from(conversations).where(and(...conds));
  const hit = rows.find(r => (r.phone || "").replace(/\D/g, "").endsWith(digits.slice(-10)));
  return (hit?.metadata as any)?.zernioConversationId as string | undefined;
}

/** Mescla chaves no metadata de uma mensagem (preserva o que já existe). */
export async function updateMessageMetadata(messageId: number, patch: Record<string, unknown>) {
  const db = await getDb();
  if (!db) return;
  const row = (await db.select({ metadata: messages.metadata }).from(messages).where(eq(messages.id, messageId)).limit(1))[0];
  const merged = { ...((row?.metadata as Record<string, unknown>) || {}), ...patch };
  await db.update(messages).set({ metadata: merged as any }).where(eq(messages.id, messageId));
}

export async function updateLastCustomerMessageAt(conversationId: number, timestamp: number) {
  const db = await getDb();
  if (!db) return;
  await db.update(conversations).set({ 
    lastCustomerMessageAt: timestamp,
    windowExpired: 0 
  }).where(eq(conversations.id, conversationId));
}

export async function setWindowExpired(conversationId: number, expired: boolean) {
  const db = await getDb();
  if (!db) return;
  await db.update(conversations).set({ windowExpired: expired ? 1 : 0 }).where(eq(conversations.id, conversationId));
}

// ─── Lead Queries ──────────────────────────────────────────────
export async function listLeads(filters?: { status?: string }) {
  const db = await getDb();
  if (!db) return [];
  // Esconde os descartados (fornecedor/colega/…) do painel de leads
  const notDiscarded = eq(leads.isLead, true);
  if (filters?.status && filters.status !== "all") {
    return db.select().from(leads).where(and(eq(leads.status, filters.status as any), notDiscarded)).orderBy(desc(leads.updatedAt));
  }
  return db.select().from(leads).where(notDiscarded).orderBy(desc(leads.updatedAt));
}

/** Linha do tempo UNIFICADA do lead (todos os números/conversas). */
export async function listActivityLogsByLead(leadId: number, limit = 80) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(activityLogs).where(eq(activityLogs.leadId, leadId)).orderBy(desc(activityLogs.createdAt)).limit(limit);
}

/** Marca que o contato NÃO é um lead (fornecedor, colega, etc.) e o tira do funil. */
export async function setLeadNotLead(leadId: number, reason: string) {
  const db = await getDb();
  if (!db) return;
  const lead = (await db.select().from(leads).where(eq(leads.id, leadId)).limit(1))[0];
  if (!lead) return;
  await db.update(leads).set({ isLead: false, discardReason: reason, updatedAt: new Date() }).where(eq(leads.id, leadId));
  await closeOpenOpportunity(leadId, "lost", `não é lead: ${reason}`).catch(() => {});
  // Marca o contato com o tipo escolhido (fornecedor/colega/…)
  try {
    const contact = await getContactByPhone(lead.phone);
    if (contact) await updateContact(contact.id, { kind: reason } as any);
  } catch { /* opcional */ }
  await logTimeline({ conversationId: lead.conversationId, leadId, action: "nao_e_lead", details: { motivo: reason } }).catch(() => {});
}

/** Reverte: volta a ser um lead. */
export async function setLeadIsLead(leadId: number) {
  const db = await getDb();
  if (!db) return;
  await db.update(leads).set({ isLead: true, discardReason: null, updatedAt: new Date() }).where(eq(leads.id, leadId));
}

export async function getLeadByConversationId(conversationId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(leads).where(eq(leads.conversationId, conversationId)).limit(1);
  if (result[0]) return result[0];
  // Transferências (pré-venda → vendedor): a conversa nova aponta pro lead CANÔNICO
  // via conversations.leadId, sem um lead-row próprio. Sem este fallback, o painel
  // mostrava funil "novo" e parecia reiniciar. Agora enxerga o funil já progredido.
  const conv = (await db.select({ leadId: conversations.leadId }).from(conversations).where(eq(conversations.id, conversationId)).limit(1))[0];
  if (conv?.leadId) {
    const byId = (await db.select().from(leads).where(eq(leads.id, conv.leadId)).limit(1))[0];
    if (byId) return byId;
  }
  return undefined;
}

// Ordem do funil (para avanço monotônico da auto-qualificação)
export const FUNNEL_ORDER = [
  "novo", "interesse_definido", "pagamento_definido", "dados_pessoais",
  "dados_troca", "encaminhado_vendedor", "negociando", "fechado",
] as const;
export function funnelRank(status?: string | null): number {
  const i = FUNNEL_ORDER.indexOf(String(status || "novo") as any);
  return i < 0 ? 0 : i;
}

/**
 * Lead CANÔNICO da pessoa (por telefone): a mesma pessoa pode ter conversas em
 * vários números (recepção → vendedor), mas é UM lead. Prioriza o lead que tem
 * ctwaId (atribuição do anúncio) para o funil/CAPI ficarem unificados e a venda
 * no número do vendedor continuar atribuída ao anúncio.
 */
export async function getCanonicalLead(phone: string) {
  const db = await getDb();
  if (!db || !phone) return undefined;
  let norm = phone;
  norm = normalizePhone(phone) || phone;
  const rows = await db.select().from(leads).where(or(eq(leads.phone, phone), eq(leads.phone, norm))!);
  if (!rows.length) return undefined;
  const withCtwa = rows.filter(r => (r as any).ctwaId);
  const pool = withCtwa.length ? withCtwa : rows;
  return pool.sort((a, b) => a.id - b.id)[0]; // o mais antigo (origem)
}

// ─── Temperature Calculation ─────────────────────────────────
/**
 * Calcula a temperatura do lead automaticamente baseado no status do funil.
 * frio: novo
 * morno: interesse_definido
 * quente: pagamento_definido, dados_pessoais, dados_troca
 * muito_quente: encaminhado_vendedor, negociando, fechado
 */
export function calculateTemperature(funnelStatus: string): "frio" | "morno" | "quente" | "muito_quente" {
  switch (funnelStatus) {
    case "novo":
    case "perdido":
      return "frio";
    case "interesse_definido":
      return "morno";
    case "pagamento_definido":
    case "dados_pessoais":
    case "dados_troca":
      return "quente";
    case "encaminhado_vendedor":
    case "negociando":
    case "fechado":
      return "muito_quente";
    default:
      return "frio";
  }
}

// ─── Oportunidades (ciclos de compra) ────────────────────────────────────────
export async function openOpportunity(leadId: number, opts?: { funnelStatus?: string; vehicleId?: number; vehicleInterest?: string; isReactivation?: boolean }) {
  const db = await getDb();
  if (!db) return;
  const { leadOpportunities } = await import("../drizzle/schema");
  await db.insert(leadOpportunities).values({
    leadId,
    funnelStatus: (opts?.funnelStatus || "novo") as any,
    vehicleId: opts?.vehicleId ?? null,
    vehicleInterest: opts?.vehicleInterest ?? null,
    isReactivation: !!opts?.isReactivation,
    status: "open",
  }).catch(() => {});
}
export async function closeOpenOpportunity(leadId: number, status: "won" | "lost", outcome?: string | null, valueCents?: number | null) {
  const db = await getDb();
  if (!db) return;
  const { leadOpportunities } = await import("../drizzle/schema");
  await db.update(leadOpportunities)
    .set({ status, outcome: outcome ?? null, valueCents: valueCents ?? null, closedAt: new Date() })
    .where(and(eq(leadOpportunities.leadId, leadId), eq(leadOpportunities.status, "open"))).catch(() => {});
}
export async function setOpenOpportunityStage(leadId: number, funnelStatus: string) {
  const db = await getDb();
  if (!db) return;
  const { leadOpportunities } = await import("../drizzle/schema");
  await db.update(leadOpportunities)
    .set({ funnelStatus: funnelStatus as any })
    .where(and(eq(leadOpportunities.leadId, leadId), eq(leadOpportunities.status, "open"))).catch(() => {});
}

/**
 * Identidade única do lead pela PESSOA (telefone). Cria no 1º contato (em qualquer
 * número). Se já existe, continua nele. Se estava finalizado (fechado/perdido) e a
 * pessoa volta, REATIVA: abre nova oportunidade e reseta o funil, mantendo o histórico.
 */
export async function getOrCreateLeadByPhone(params: {
  phone: string; conversationId: number; name?: string; ctwaId?: string;
}): Promise<{ lead: any; created: boolean; reactivated: boolean }> {
  const db = await getDb();
  if (!db) throw new Error("DB indisponível");
  let norm = params.phone;
  norm = normalizePhone(params.phone) || params.phone;

  const existing = await getCanonicalLead(params.phone);
  if (existing) {
    await db.update(conversations).set({ leadId: existing.id }).where(eq(conversations.id, params.conversationId)).catch(() => {});
    // Backfill da atribuição: se o lead ainda não tem ctwaId e o anúncio chega
    // agora (1ª msg com referral), grava — assim os eventos do funil já atribuem.
    if (params.ctwaId && !(existing as any).ctwaId) {
      await db.update(leads).set({ ctwaId: params.ctwaId, updatedAt: new Date() } as any).where(eq(leads.id, existing.id)).catch(() => {});
      (existing as any).ctwaId = params.ctwaId;
    }
    const vendido = existing.funnelStatus === "fechado";
    const perdido = existing.funnelStatus === "perdido";
    const finalized = vendido || perdido;

    // CARÊNCIA PÓS-FECHAMENTO: depois de uma VENDA, mensagens nas semanas
    // seguintes são pós-venda (documentação, dúvidas, garantia) — NÃO é negócio
    // novo. Só reabre um ciclo depois do prazo. Para "perdido" a carência é
    // curta (se voltou, pode ser oportunidade real: conseguiu crédito, etc.).
    let dentroDaCarencia = false;
    if (finalized) {
      const diasCarencia = vendido
        ? (Number(await getSetting("reactivation_grace_days_sold")) || 90)
        : (Number(await getSetting("reactivation_grace_days_lost")) || 0);
      if (diasCarencia > 0) {
        const fechadoEm = new Date((existing as any).updatedAt || existing.createdAt).getTime();
        const diasDesde = (Date.now() - fechadoEm) / 86400000;
        dentroDaCarencia = diasDesde < diasCarencia;
      }
    }

    if (dentroDaCarencia) {
      // Mantém FECHADO/PERDIDO — só registra o contato pós-venda na linha do tempo
      await logTimeline({
        conversationId: params.conversationId, leadId: existing.id,
        action: "contato_pos_venda",
        details: { situacao: existing.funnelStatus, obs: "mensagem dentro da carência — não abriu novo ciclo" },
      }).catch(() => {});
      return { lead: existing, created: false, reactivated: false };
    }

    if (finalized) {
      await closeOpenOpportunity(existing.id, existing.funnelStatus === "fechado" ? "won" : "lost");
      await openOpportunity(existing.id, { funnelStatus: "novo", vehicleInterest: existing.vehicleInterest || undefined, isReactivation: true });
      // Ciclo NOVO = dados de crédito do ciclo anterior não valem mais (banco
      // reavalia). Se ficassem, bloqueariam o envio à Meta neste novo ciclo.
      // A qualidade definida pelo VENDEDOR é preservada (julgamento humano);
      // a que veio do crédito ou da IA é limpa para ser reavaliada.
      const qualidadeDoVendedor = (existing as any).qualitySource === "vendedor";
      await db.update(leads).set({
        funnelStatus: "novo" as any, temperature: "morno" as any, status: "new" as any,
        creditApproved: null, creditAmount: null, creditConditions: null, creditBank: null,
        ...(qualidadeDoVendedor ? {} : { quality: null, qualitySource: null, qualityReason: null }),
        reactivations: (existing.reactivations || 0) + 1, reopenedAt: new Date(), updatedAt: new Date(),
      } as any).where(eq(leads.id, existing.id));
      await logTimeline({
        conversationId: params.conversationId, leadId: existing.id, action: "lead_reativado",
        details: {
          de: existing.funnelStatus,
          creditoAnterior: (existing as any).creditApproved || "não avaliado",
          obs: "crédito zerado para reavaliação neste novo ciclo",
        },
      });
      // Reativou → remove tag lead_perdido do contato e garante vínculo
      syncLeadToContact(existing.id).catch(() => {});
      return { lead: { ...existing, funnelStatus: "novo", reactivated: true }, created: false, reactivated: true };
    }
    return { lead: existing, created: false, reactivated: false };
  }

  const inserted = await db.insert(leads).values({
    conversationId: params.conversationId,
    phone: norm || params.phone,
    name: params.name || null,
    funnelStatus: "novo" as any,
    ...(params.ctwaId ? { ctwaId: params.ctwaId } : {}),
  } as any).returning();
  const lead = inserted[0];
  await db.update(conversations).set({ leadId: lead.id }).where(eq(conversations.id, params.conversationId)).catch(() => {});
  syncLeadToContact(lead.id).catch(() => {});
  await openOpportunity(lead.id, { funnelStatus: "novo", isReactivation: false });
  // Registra a instância/canal do PRIMEIRO contato na timeline
  let origemInstancia = "matriz";
  try {
    const c = (await db.select({ channel: conversations.channel, instanceName: conversations.instanceName }).from(conversations).where(eq(conversations.id, params.conversationId)).limit(1))[0];
    origemInstancia = (c?.instanceName as string) || (c?.channel as string) || "matriz";
  } catch { /* opcional */ }
  await logTimeline({ conversationId: params.conversationId, leadId: lead.id, action: "lead_criado", details: { origem: params.ctwaId ? "anuncio" : "organico", instancia: origemInstancia } });
  return { lead, created: true, reactivated: false };
}

export async function upsertLead(data: InsertLead) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  // Prefere o lead JÁ vinculado à conversa (modelo por pessoa); senão por conversa.
  let existing = await getLeadByConversationId(data.conversationId);
  if (!existing) {
    const conv = (await db.select({ leadId: conversations.leadId }).from(conversations).where(eq(conversations.id, data.conversationId)).limit(1))[0];
    if (conv?.leadId) existing = (await db.select().from(leads).where(eq(leads.id, conv.leadId)).limit(1))[0];
  }
  if (existing) {
    // Update non-undefined fields (null is allowed to explicitly clear a field)
    const updateData: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined && key !== "id" && key !== "conversationId") {
        updateData[key] = value;
      }
    }
    // Limpeza de consistência da troca: evita sobrar ano/km de carro anterior (ex: "Compass 2022 2013")
    if (updateData.hasTrade === false) {
      updateData.tradeVehicle = null;
      updateData.tradeYear = null;
      updateData.tradeKm = null;
      updateData.tradeYearInt = null;
      updateData.tradeKmInt = null;
    } else if (
      typeof updateData.tradeVehicle === "string" &&
      updateData.tradeVehicle.trim() &&
      existing.tradeVehicle &&
      updateData.tradeVehicle.trim().toLowerCase() !== existing.tradeVehicle.trim().toLowerCase()
    ) {
      if (updateData.tradeYear === undefined) {
        updateData.tradeYear = null;
        updateData.tradeYearInt = null;
      }
      if (updateData.tradeKm === undefined) {
        updateData.tradeKm = null;
        updateData.tradeKmInt = null;
      }
    }
    // Auto-calculate temperature when funnelStatus changes
    if (updateData.funnelStatus && typeof updateData.funnelStatus === "string") {
      updateData.temperature = calculateTemperature(updateData.funnelStatus);
      // PR #8: funnelStatus vence — sincroniza leads.status (deprecado) se não veio explícito
      if (typeof updateData.status !== "string") {
        updateData.status = funnelToLeadStatus(updateData.funnelStatus);
      }
    }
    // PR #8: auto-preenche colunas tipadas a partir das varchar legadas
    if (typeof updateData.tradeYear === "string") updateData.tradeYearInt = parseTradeYear(updateData.tradeYear);
    if (typeof updateData.tradeKm === "string") updateData.tradeKmInt = parseTradeKm(updateData.tradeKm);
    if (typeof updateData.downPayment === "string") updateData.downPaymentCents = parseMoneyToCents(updateData.downPayment);
    await db.update(leads).set(updateData).where(eq(leads.id, existing.id));
    // PR #7: garante o customer canônico vinculado (fire-and-forget, best-effort)
    import("./customers").then(({ linkLeadToCustomer }) => linkLeadToCustomer(existing.id))
      .catch(err => console.error("[Customers] hook upsertLead:", err));
    // Meta CAPI: reporta progresso do funil/status (fire-and-forget)
    const funnelChanged = typeof updateData.funnelStatus === "string" && updateData.funnelStatus !== existing.funnelStatus;
    const statusChanged = typeof updateData.status === "string" && updateData.status !== existing.status;
    if (funnelChanged || statusChanged) {
      import("./metaConversions").then(({ trackLeadProgress }) =>
        trackLeadProgress(existing.id, {
          funnelStatus: funnelChanged ? (updateData.funnelStatus as string) : null,
          leadStatus: statusChanged ? (updateData.status as string) : null,
        })
      ).catch(err => console.error("[CAPI] hook upsertLead:", err));
      // Sincroniza contato automaticamente com a nova etapa (fechado → cliente, perdido → tag lead_perdido, ativa → limpa tag)
      if (updateData.funnelStatus === "fechado" || updateData.status === "converted") {
        closeOpenOpportunity(existing.id, "won").catch(() => {});
      } else if (updateData.funnelStatus === "perdido" || updateData.status === "lost") {
        closeOpenOpportunity(existing.id, "lost").catch(() => {});
      } else if (funnelChanged && updateData.funnelStatus) {
        setOpenOpportunityStage(existing.id, updateData.funnelStatus as string).catch(() => {});
      }
      syncLeadToContact(existing.id).catch(() => {});
    }
    return { ...existing, ...updateData };
  }
  // Auto-calculate temperature for new leads
  if (data.funnelStatus) {
    (data as any).temperature = calculateTemperature(data.funnelStatus);
    // PR #8: funnelStatus vence — status (deprecado) nasce sincronizado se não veio explícito
    if (!data.status) (data as any).status = funnelToLeadStatus(data.funnelStatus);
  }
  // PR #8: auto-preenche colunas tipadas a partir das varchar legadas
  if (data.tradeYear) (data as any).tradeYearInt = parseTradeYear(data.tradeYear);
  if (data.tradeKm) (data as any).tradeKmInt = parseTradeKm(data.tradeKm);
  if (data.downPayment) (data as any).downPaymentCents = parseMoneyToCents(data.downPayment);
  const result = await db.insert(leads).values(data).returning({ id: leads.id });
  // PR #7: lead novo já nasce vinculado ao customer canônico (fire-and-forget)
  import("./customers").then(({ linkLeadToCustomer }) => linkLeadToCustomer(result[0].id))
    .catch(err => console.error("[Customers] hook upsertLead(insert):", err));
  syncLeadToContact(result[0].id).catch(() => {});
  // Meta CAPI: lead novo já criado em etapa avançada do funil
  if (data.funnelStatus || data.status) {
    const newId = result[0].id;
    import("./metaConversions").then(({ trackLeadProgress }) =>
      trackLeadProgress(newId, { funnelStatus: data.funnelStatus ?? null, leadStatus: data.status ?? null })
    ).catch(err => console.error("[CAPI] hook upsertLead(insert):", err));
  }
  return { ...data, id: result[0].id };
}

/**
 * Sincronização viva Lead ↔ Contato:
 * - Garante que o contato exista e tenha `leadId` vinculado.
 * - `fechado`: promove a CLIENTE com carro/valor/CPF e remove tag `lead_perdido`.
 * - `perdido`: aplica tag automática `lead_perdido` para facilitar repescagem/disparos.
 * - Etapas ativas / reativação: remove tag `lead_perdido` automaticamente.
 */
export async function syncLeadToContact(leadId: number): Promise<number | null> {
  try {
    const db = await getDb();
    if (!db) return null;
    const leadRows = await db.select().from(leads).where(eq(leads.id, leadId)).limit(1);
    const lead = leadRows[0];
    if (!lead || !lead.phone) return null;

    let contact = await getContactByPhone(lead.phone);
    if (!contact) {
      // Descobre instância da conversa do lead para já nascer com a origem certa
      let createdByInstance: string | null = null;
      if (lead.conversationId) {
        const conv = (await db.select({ channel: conversations.channel, instanceName: conversations.instanceName })
          .from(conversations).where(eq(conversations.id, lead.conversationId)).limit(1))[0];
        if (conv) {
          const { canonicalInstanceKey } = await import("./instanceNames");
          createdByInstance = canonicalInstanceKey(conv.channel, conv.instanceName);
        }
      }
      contact = await createContact({
        name: lead.fullName || lead.name || lead.phone,
        phone: normalizePhone(lead.phone) || lead.phone,
        email: lead.email || undefined,
        cpf: lead.cpf || undefined,
        birthDate: lead.birthDate || undefined,
        city: lead.city || undefined,
        conversationId: lead.conversationId,
        leadId: lead.id,
        createdByInstance: createdByInstance ?? undefined,
        source: "whatsapp",
        kind: lead.funnelStatus === "fechado" ? "cliente" : "lead",
        tags: lead.funnelStatus === "perdido" ? ["lead_perdido"] : undefined,
        isActive: true,
      } as any);
      if (!contact) return null;
    }

    const currentTags = Array.isArray(contact.tags) ? [...contact.tags] : [];
    const tagSet = new Set<string>(currentTags);
    const patch: Record<string, any> = {};

    if (contact.leadId !== lead.id) patch.leadId = lead.id;
    if (!contact.conversationId && lead.conversationId) patch.conversationId = lead.conversationId;
    if (lead.cpf && !contact.cpf) patch.cpf = lead.cpf;
    if (lead.birthDate && !contact.birthDate) patch.birthDate = lead.birthDate;
    if (lead.city && !contact.city) patch.city = lead.city;
    if (lead.email && !contact.email) patch.email = lead.email;
    const betterName = lead.fullName || lead.name;
    if (betterName && (!contact.name || contact.name === "Cliente" || contact.name === contact.phone)) {
      patch.name = betterName;
    }

    if (lead.funnelStatus === "fechado") {
      tagSet.delete("lead_perdido");
      let purchasedVehicle: string | null = lead.vehicleInterest || null;
      let dealValue: number | null = null;
      if (lead.vehicleId) {
        const veh = (await db.select().from(vehicles).where(eq(vehicles.id, lead.vehicleId)).limit(1))[0];
        if (veh) {
          purchasedVehicle = veh.title || `${veh.brand} ${veh.model} ${veh.year}`;
          dealValue = veh.price ?? null;
        }
      }
      patch.kind = "cliente";
      if (lead.vehicleId) patch.purchasedVehicleId = lead.vehicleId;
      if (purchasedVehicle) patch.purchasedVehicle = purchasedVehicle;
      if (!contact.purchasedAt) patch.purchasedAt = new Date();
      if (dealValue != null) patch.lastDealValue = dealValue;
    } else if (lead.funnelStatus === "perdido") {
      tagSet.add("lead_perdido");
    } else {
      tagSet.delete("lead_perdido");
    }

    const nextTags = Array.from(tagSet);
    const tagsChanged = nextTags.length !== currentTags.length || nextTags.some((t, i) => currentTags[i] !== t);
    if (tagsChanged) patch.tags = nextTags;

    if (Object.keys(patch).length > 0) {
      patch.updatedAt = new Date();
      await db.update(contacts).set(patch).where(eq(contacts.id, contact.id));
    }
    return contact.id;
  } catch (err) {
    console.error("[Contatos] syncLeadToContact erro:", err);
    return null;
  }
}

/**
 * Promove o contato a CLIENTE quando o lead fecha negócio.
 * Preenche carro comprado, valor, data e CPF (se disponível no lead).
 */
export async function promoteContactToCliente(leadId: number): Promise<void> {
  await syncLeadToContact(leadId);
}

// ─── Update Lead Funnel Status ───────────────────────────────
export async function updateLeadFunnelStatus(conversationId: number, funnelStatus: string) {
  const db = await getDb();
  if (!db) return null;
  // Resolve o lead CANÔNICO da pessoa (por telefone) — assim uma transferência
  // para o número do vendedor atualiza o mesmo lead (com o ctwaId do anúncio),
  // mantendo funil e CAPI unificados.
  const conv = await getConversationById(conversationId);
  let lead = conv?.phone ? await getCanonicalLead(conv.phone) : undefined;
  if (!lead) lead = await getLeadByConversationId(conversationId);
  if (!lead) return null;
  const temperature = calculateTemperature(funnelStatus);
  await db.update(leads).set({ funnelStatus: funnelStatus as any, temperature: temperature as any, updatedAt: new Date() } as any).where(eq(leads.id, lead.id));
  // Meta CAPI: reporta progresso do funil (fire-and-forget)
  if (funnelStatus !== lead.funnelStatus) {
    import("./metaConversions").then(({ trackLeadProgress }) =>
      trackLeadProgress(lead.id, { funnelStatus })
    ).catch(err => console.error("[CAPI] hook updateLeadFunnelStatus:", err));
    // Oportunidade: fecha (ganho/perdido) ou atualiza o estágio da aberta
    if (funnelStatus === "fechado") {
      closeOpenOpportunity(lead.id, "won").catch(() => {});
    }
    else if (funnelStatus === "perdido") {
      closeOpenOpportunity(lead.id, "lost").catch(() => {});
    }
    else { setOpenOpportunityStage(lead.id, funnelStatus).catch(() => {}); }
    // Sincroniza contato automaticamente (cliente / lead_perdido / ativo)
    syncLeadToContact(lead.id).catch(() => {});
    // Linha do tempo: mudança de etapa (venda se "fechado")
    logTimeline({
      conversationId, leadId: lead.id,
      action: funnelStatus === "fechado" ? "negocio_fechado" : "etapa_funil",
      details: { de: lead.funnelStatus, para: funnelStatus },
    }).catch(() => {});
  }
  return { ...lead, funnelStatus, temperature };
}

// ─── Lead Summary Queries ─────────────────────────────────────
export async function getLeadSummaries(leadId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(leadSummaries).where(eq(leadSummaries.leadId, leadId)).orderBy(desc(leadSummaries.summaryDate));
}

export async function getLeadSummariesByConversation(conversationId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(leadSummaries).where(eq(leadSummaries.conversationId, conversationId)).orderBy(desc(leadSummaries.summaryDate));
}

export async function upsertLeadSummary(data: { leadId: number; conversationId: number; summaryDate: string; summary: string; messageCount: number }) {
  const db = await getDb();
  if (!db) return;
  const existing = await db.select().from(leadSummaries)
    .where(and(eq(leadSummaries.leadId, data.leadId), eq(leadSummaries.summaryDate, data.summaryDate)))
    .limit(1);
  if (existing[0]) {
    await db.update(leadSummaries).set({ summary: data.summary, messageCount: data.messageCount }).where(eq(leadSummaries.id, existing[0].id));
    return { ...existing[0], ...data };
  }
  const result = await db.insert(leadSummaries).values(data).returning({ id: leadSummaries.id });
  return { ...data, id: result[0].id };
}

export async function getFullLeadSummaryText(conversationId: number): Promise<string> {
  const summaries = await getLeadSummariesByConversation(conversationId);
  if (summaries.length === 0) return "";
  // Oldest first for chronological reading
  return summaries.reverse().map(s => `[${s.summaryDate}]\n${s.summary}`).join("\n\n");
}

// ─── AI Log Queries ────────────────────────────────────────────
export async function createAiLog(data: InsertAiLog) {
  const db = await getDb();
  if (!db) return;
  await db.insert(aiLogs).values(data);
}

// ─── AI Decision Queries ───────────────────────────────────────
export async function createAiDecision(data: InsertAiDecision) {
  const db = await getDb();
  if (!db) return;
  try {
    await db.insert(aiDecisions).values(data);
  } catch (err) {
    console.error("[DB] Failed to create AI decision log:", err);
  }
}

export async function createAiDecisionsBatch(decisions: InsertAiDecision[]) {
  const db = await getDb();
  if (!db || decisions.length === 0) return;
  try {
    await db.insert(aiDecisions).values(decisions);
  } catch (err) {
    console.error("[DB] Failed to batch create AI decision logs:", err);
  }
}

export async function listAiDecisions(opts: { conversationId?: number; toolName?: string; limit?: number; offset?: number }) {
  const db = await getDb();
  if (!db) return { decisions: [], total: 0 };
  const conditions: any[] = [eq(aiDecisions.conversationId, opts.conversationId ?? 0)];
  let query = db.select().from(aiDecisions);
  
  const whereConditions: any[] = [];
  if (opts.conversationId) whereConditions.push(eq(aiDecisions.conversationId, opts.conversationId));
  if (opts.toolName) whereConditions.push(eq(aiDecisions.toolName, opts.toolName));
  
  const limit = opts.limit || 50;
  const offset = opts.offset || 0;
  
  if (whereConditions.length > 0) {
    const results = await db.select().from(aiDecisions).where(and(...whereConditions)).orderBy(desc(aiDecisions.createdAt)).limit(limit).offset(offset);
    const countResult = await db.select({ count: sql<number>`COUNT(*)` }).from(aiDecisions).where(and(...whereConditions));
    return { decisions: results, total: countResult[0]?.count || 0 };
  }
  
  const results = await db.select().from(aiDecisions).orderBy(desc(aiDecisions.createdAt)).limit(limit).offset(offset);
  const countResult = await db.select({ count: sql<number>`COUNT(*)` }).from(aiDecisions);
  return { decisions: results, total: countResult[0]?.count || 0 };
}

export async function getAiDecisionsByConversation(conversationId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(aiDecisions).where(eq(aiDecisions.conversationId, conversationId)).orderBy(desc(aiDecisions.createdAt)).limit(50);
}

export async function getAiDecisionStats() {
  const db = await getDb();
  if (!db) return { totalDecisions: 0, toolBreakdown: [], successRate: 0, avgResponseTime: 0 };
  
  const total = await db.select({ count: sql<number>`COUNT(*)` }).from(aiDecisions);
  const breakdown = await db.select({
    toolName: aiDecisions.toolName,
    count: sql<number>`COUNT(*)`,
    successCount: sql<number>`SUM(CASE WHEN ${aiDecisions.success} = true THEN 1 ELSE 0 END)`,
    avgTime: sql<number>`COALESCE(AVG(${aiDecisions.responseTimeMs}), 0)`,
  }).from(aiDecisions).groupBy(aiDecisions.toolName);
  
  const successTotal = await db.select({
    successCount: sql<number>`SUM(CASE WHEN ${aiDecisions.success} = true THEN 1 ELSE 0 END)`,
    avgTime: sql<number>`COALESCE(AVG(${aiDecisions.responseTimeMs}), 0)`,
  }).from(aiDecisions);
  
  const totalCount = total[0]?.count || 0;
  const successCount = successTotal[0]?.successCount || 0;
  
  return {
    totalDecisions: totalCount,
    toolBreakdown: breakdown,
    successRate: totalCount > 0 ? Math.round((successCount / totalCount) * 100) : 0,
    avgResponseTime: Math.round(successTotal[0]?.avgTime || 0),
  };
}

export async function getAiStats() {
  const db = await getDb();
  if (!db) return { totalCalls: 0, totalTokens: 0, avgResponseTime: 0 };
  const result = await db.select({
    totalCalls: sql<number>`COUNT(*)`,
    totalTokens: sql<number>`COALESCE(SUM(${aiLogs.totalTokens}), 0)`,
    avgResponseTime: sql<number>`COALESCE(AVG(${aiLogs.responseTimeMs}), 0)`,
  }).from(aiLogs);
  return result[0];
}

// ─── Vehicle Queries ───────────────────────────────────────────
export async function searchVehicles(filters?: { brand?: string; model?: string; maxPrice?: number; category?: string; transmission?: string }) {
  const db = await getDb();
  if (!db) return [];
  const conditions = [eq(vehicles.available, true)];
  if (filters?.brand) conditions.push(like(vehicles.brand, `%${filters.brand}%`));
  if (filters?.model) conditions.push(like(vehicles.model, `%${filters.model}%`));
  if (filters?.maxPrice) conditions.push(sql`${vehicles.price} <= ${filters.maxPrice}`);
  if (filters?.category) conditions.push(like(vehicles.category, `%${filters.category}%`));
  if (filters?.transmission) conditions.push(eq(vehicles.transmission, filters.transmission as any));
  return db.select().from(vehicles).where(and(...conditions)).orderBy(vehicles.price);
}

export async function listVehicles() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(vehicles).orderBy(vehicles.brand);
}

export async function createVehicle(data: typeof vehicles.$inferInsert) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(vehicles).values(data).returning({ id: vehicles.id });
  return result[0].id;
}

// ─── Dashboard Stats ───────────────────────────────────────────
export async function getDashboardStats() {
  const db = await getDb();
  if (!db) return { totalConversations: 0, openConversations: 0, totalLeads: 0, qualifiedLeads: 0, totalVehicles: 0 };

  const [convStats] = await db.select({
    total: sql<number>`COUNT(*)`,
    open: sql<number>`SUM(CASE WHEN ${conversations.status} = 'open' THEN 1 ELSE 0 END)`,
  }).from(conversations);

  const [leadStats] = await db.select({
    total: sql<number>`COUNT(*)`,
    qualified: sql<number>`SUM(CASE WHEN ${leads.status} = 'qualified' THEN 1 ELSE 0 END)`,
  }).from(leads);

  const [vehicleStats] = await db.select({
    total: sql<number>`COUNT(*)`,
  }).from(vehicles).where(eq(vehicles.available, true));

  return {
    totalConversations: convStats?.total ?? 0,
    openConversations: convStats?.open ?? 0,
    totalLeads: leadStats?.total ?? 0,
    qualifiedLeads: leadStats?.qualified ?? 0,
    totalVehicles: vehicleStats?.total ?? 0,
  };
}

// ─── Settings Queries ──────────────────────────────────────────
export async function getSetting(key: string): Promise<string | null> {
  const db = await getDb();
  if (!db) return null;
  const result = await db.select().from(settings).where(eq(settings.key, key)).limit(1);
  return result.length > 0 ? result[0].value : null;
}

export async function upsertSetting(key: string, value: string, updatedBy?: number): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const existing = await db.select({ id: settings.id }).from(settings).where(eq(settings.key, key)).limit(1);
  if (existing.length > 0) {
    await db.update(settings).set({ value, updatedBy: updatedBy || null }).where(eq(settings.key, key));
  } else {
    await db.insert(settings).values({ key, value, updatedBy: updatedBy || null });
  }
}

export async function getAllSettings(): Promise<Record<string, string>> {
  const db = await getDb();
  if (!db) return {};
  const rows = await db.select().from(settings);
  const result: Record<string, string> = {};
  for (const row of rows) {
    result[row.key] = row.value;
  }
  return result;
}

// ─── Team Members Queries ─────────────────────────────────────
export async function listTeamMembers() {
  const db = await getDb();
  if (!db) return [];
  return db.select({
    id: teamMembers.id,
    name: teamMembers.name,
    email: teamMembers.email,
    cargo: teamMembers.cargo,
    status: teamMembers.status,
    createdAt: teamMembers.createdAt,
    updatedAt: teamMembers.updatedAt,
  }).from(teamMembers);
}

export async function getTeamMemberById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select({
    id: teamMembers.id,
    name: teamMembers.name,
    email: teamMembers.email,
    cargo: teamMembers.cargo,
    status: teamMembers.status,
    createdAt: teamMembers.createdAt,
    updatedAt: teamMembers.updatedAt,
  }).from(teamMembers).where(eq(teamMembers.id, id)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function getActiveTeamMembers() {
  const db = await getDb();
  if (!db) return [];
  return db.select({
    id: teamMembers.id,
    name: teamMembers.name,
    cargo: teamMembers.cargo,
  }).from(teamMembers).where(eq(teamMembers.status, "ativo"));
}

// ─── Activity Logs Queries ────────────────────────────────────
export async function createActivityLog(data: InsertActivityLog) {
  const db = await getDb();
  if (!db) return;
  await db.insert(activityLogs).values(data);
}

/**
 * Registra um evento na linha do tempo do lead/conversa.
 * userId 0 = sistema (evento automático). Nunca lança erro (best-effort).
 */
export async function logTimeline(params: {
  conversationId: number;
  leadId?: number;
  userId?: number;
  action: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    const db = await getDb();
    if (!db) return;
    // Resolve o lead (pessoa) da conversa para a timeline ficar unificada
    let leadId = params.leadId;
    if (!leadId) {
      const conv = (await db.select({ leadId: conversations.leadId }).from(conversations).where(eq(conversations.id, params.conversationId)).limit(1))[0];
      leadId = conv?.leadId ?? undefined;
    }
    await db.insert(activityLogs).values({
      conversationId: params.conversationId,
      leadId: leadId ?? null,
      userId: params.userId ?? 0,
      action: params.action,
      details: params.details ?? null,
    });
  } catch (err) {
    console.error("[Timeline] falha ao registrar:", err);
  }
}

export async function listActivityLogs(conversationId?: number, limit = 50) {
  const db = await getDb();
  if (!db) return [];
  if (conversationId) {
    return db.select().from(activityLogs)
      .where(eq(activityLogs.conversationId, conversationId))
      .orderBy(desc(activityLogs.createdAt))
      .limit(limit);
  }
  return db.select().from(activityLogs)
    .orderBy(desc(activityLogs.createdAt))
    .limit(limit);
}

// ─── Team Notifications Queries ───────────────────────────────
export async function createTeamNotification(data: {
  userId: number;
  type: string;
  title: string;
  message?: string;
  conversationId?: number;
}) {
  const db = await getDb();
  if (!db) return;
  const rows = await db.insert(teamNotifications).values(data).returning();
  const created = rows[0];
  if (created) {
    try {
      const { emitNotification } = await import("./socket");
      emitNotification(data.userId, created);
    } catch { /* best-effort */ }
  }
  return created;
}

export async function markSingleNotificationAsRead(notificationId: number, userId: number) {
  const db = await getDb();
  if (!db) return;
  await db.update(teamNotifications)
    .set({ read: true })
    .where(and(eq(teamNotifications.id, notificationId), eq(teamNotifications.userId, userId)));
}

export async function listTeamNotifications(userId: number, unreadOnly = false) {
  const db = await getDb();
  if (!db) return [];
  const conditions = [eq(teamNotifications.userId, userId)];
  if (unreadOnly) conditions.push(eq(teamNotifications.read, false));
  return db.select().from(teamNotifications)
    .where(and(...conditions))
    .orderBy(desc(teamNotifications.createdAt))
    .limit(50);
}

export async function markNotificationsAsRead(userId: number) {
  const db = await getDb();
  if (!db) return;
  await db.update(teamNotifications)
    .set({ read: true })
    .where(eq(teamNotifications.userId, userId));
}

export async function getUnreadNotificationCount(userId: number) {
  const db = await getDb();
  if (!db) return 0;
  const result = await db.select({ count: sql<number>`count(*)` })
    .from(teamNotifications)
    .where(and(eq(teamNotifications.userId, userId), eq(teamNotifications.read, false)));
  return Number(result[0]?.count ?? 0);
}


// ─── Chat Flows Queries ──────────────────────────────────────
export async function listChatFlows() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(chatFlows).orderBy(desc(chatFlows.updatedAt));
}

export async function getChatFlowById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(chatFlows).where(eq(chatFlows.id, id)).limit(1);
  return result[0];
}

export async function createChatFlow(data: InsertChatFlow) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(chatFlows).values(data).returning({ id: chatFlows.id });
  return result[0].id;
}

export async function updateChatFlow(id: number, data: Partial<InsertChatFlow>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(chatFlows).set(data).where(eq(chatFlows.id, id));
}

export async function deleteChatFlow(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  // Delete edges, nodes, sessions, then flow
  await db.delete(chatFlowEdges).where(eq(chatFlowEdges.flowId, id));
  await db.delete(chatFlowNodes).where(eq(chatFlowNodes.flowId, id));
  await db.delete(chatFlowSessions).where(eq(chatFlowSessions.flowId, id));
  await db.delete(chatFlows).where(eq(chatFlows.id, id));
}

export async function getActiveChatFlows() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(chatFlows)
    .where(eq(chatFlows.active, true))
    .orderBy(desc(chatFlows.priority));
}

// IA automática por conexão: define se conversas novas nessa conexão já nascem
// com a IA respondendo. Padrão OFF — a IA só entra por fluxo ou manualmente.
// key ex.: "evolution:rafael", "zernio:<accountId>", "official:<phoneNumberId>", "meta:instagram"
export async function getConnectionAiAuto(key: string): Promise<boolean> {
  try {
    const v = await getSetting(`ai_auto:${key}`);
    return v === "true";
  } catch {
    return false;
  }
}

// ─── Detector de origem do lead (portal/anúncio na 1ª mensagem) ───────────────
// Reconhece o link/nome do portal no texto e devolve a origem. Ordem importa.
const LEAD_ORIGIN_PATTERNS: { origin: string; test: RegExp }[] = [
  { origin: "Mercado Livre", test: /mercadolivre\.com|mercado\s*pago|\bMLB[-\s]?\d/i },
  { origin: "Facebook Marketplace", test: /facebook\.com\/marketplace/i },
  { origin: "Instagram", test: /instagram\.com/i },
  { origin: "Webmotors", test: /webmotors\.com/i },
  { origin: "Carros na Serra", test: /carrosnaserra|carros\s*na\s*serra/i },
  { origin: "Na Pista", test: /napista\.com|\bna\s*pista\b/i },
  { origin: "Site", test: /autoinovars\.com/i },
  { origin: "Autocarro", test: /autocarro/i },
];

export function detectLeadOrigin(text: string): string | null {
  if (!text) return null;
  for (const p of LEAD_ORIGIN_PATTERNS) if (p.test.test(text)) return p.origin;
  return null;
}

// Detecta a origem na 1ª mensagem e grava no campo utmSource do lead (a origem
// oficial, usada no painel e na lista/relatório). Idempotente e sem etiqueta.
export async function applyLeadOrigin(conversationId: number, text: string): Promise<void> {
  try {
    const origin = detectLeadOrigin(text);
    if (!origin) return;
    const db = await getDb();
    if (!db) return;

    // Grava a origem no lead (não sobrescreve anúncio já atribuído por ctwaId)
    const lead: any = await getLeadByConversationId(conversationId).catch(() => null);
    if (lead && !lead.utmSource && !lead.ctwaId) {
      await db.update(leads).set({ utmSource: origin } as any).where(eq(leads.id, lead.id));
      try { const { emitConversationUpdate } = await import("./socket"); emitConversationUpdate(conversationId, {}); } catch { /* noop */ }
      console.log(`[LeadOrigin] conv ${conversationId} → origem "${origin}"`);
    }
  } catch (err) {
    console.error("[LeadOrigin] erro:", err);
  }
}

// Monta a chave de conexão de uma conversa (pra consultar o toggle de IA automática).
export function connectionKeyForConversation(conv: any): string | null {
  if (!conv) return null;
  if (conv.channel === "evolution" && conv.instanceName) return `evolution:${conv.instanceName}`;
  if (conv.channel === "zernio" && conv.instanceName) return `zernio:${conv.instanceName}`;
  if (conv.channel === "whatsapp" && conv.instanceName) return `official:${conv.instanceName}`;
  if (conv.channel === "whatsapp" && !conv.instanceName) return "matriz";
  if (conv.channel === "instagram" || conv.channel === "facebook") return `meta:${conv.channel}`;
  return null;
}

// A IA "livre" pode responder nesta conversa? Sim se: a IA foi escolhida
// explicitamente (routingState='ai_agent', via seleção manual ou nó de fluxo),
// OU a conexão está com "IA automática" ligada. Caso contrário, não.
export async function isConnectionAiAllowed(conv: any): Promise<boolean> {
  if (conv?.routingState === "ai_agent") return true;
  const key = connectionKeyForConversation(conv);
  if (!key) return false;
  return getConnectionAiAuto(key);
}

// Aplica o toggle de IA automática também nas conversas ABERTAS da conexão,
// pra o efeito ser imediato (não só nas conversas novas). key ex.: "zernio:<accountId>".
export async function setConnectionConversationsAiActive(key: string, enabled: boolean): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const idx = key.indexOf(":");
  const type = idx >= 0 ? key.slice(0, idx) : key;
  const rest = idx >= 0 ? key.slice(idx + 1) : "";

  let connWhere: any;
  if (type === "evolution") connWhere = and(eq(conversations.channel, "evolution" as any), eq(conversations.instanceName, rest));
  else if (type === "zernio") connWhere = and(eq(conversations.channel, "zernio" as any), eq(conversations.instanceName, rest));
  else if (type === "official") connWhere = and(eq(conversations.channel, "whatsapp" as any), eq(conversations.instanceName, rest));
  else if (type === "matriz") connWhere = and(eq(conversations.channel, "whatsapp" as any), isNull(conversations.instanceName));
  else if (type === "meta") connWhere = eq(conversations.channel, rest as any); // instagram | facebook
  else return 0;

  const res = await db.update(conversations)
    .set({ aiActive: enabled })
    .where(and(
      connWhere,
      or(eq(conversations.status, "open"), eq(conversations.status, "pending"))
    ))
    .returning({ id: conversations.id });
  return res.length;
}

export async function getActiveFlowsForConnection(params: {
  connectionType?: string | null;
  connectionId?: number | null;
  instanceName?: string | null;
  channel?: string | null;
}) {
  const db = await getDb();
  if (!db) return [];

  const conditions = [];

  // 1. Condição específica por tipo e ID de conexão (Tech Provider / número oficial)
  if (params.connectionType && params.connectionId) {
    conditions.push(
      and(
        eq(chatFlows.connectionType, params.connectionType),
        eq(chatFlows.connectionId, params.connectionId)
      )
    );
  }

  // 2. Condição para Evolution (por nome de instância)
  if (params.connectionType === "evolution" && params.instanceName) {
    conditions.push(
      and(
        eq(chatFlows.connectionType, "evolution"),
        eq(chatFlows.instanceName, params.instanceName)
      )
    );
  }

  // 2b. Condição para Zernio (conversa tem channel=zernio + instanceName=accountId,
  // com connectionType nulo). O fluxo é salvo com connectionType="zernio".
  if (params.channel === "zernio" && params.instanceName) {
    conditions.push(
      and(
        eq(chatFlows.connectionType, "zernio"),
        eq(chatFlows.instanceName, params.instanceName)
      )
    );
  }

  // 2c. Condição para número oficial (conversa tem channel=whatsapp + instanceName=phoneNumberId).
  // O fluxo é salvo com connectionType="official" + instanceName=phoneNumberId.
  if (params.channel === "whatsapp" && params.instanceName) {
    conditions.push(
      and(
        eq(chatFlows.connectionType, "official"),
        eq(chatFlows.instanceName, params.instanceName)
      )
    );
  }

  // Fluxos rodam SOMENTE na conexão selecionada — sem fallback global.
  // Se a conversa não bate em nenhuma conexão específica, nenhum fluxo dispara.
  if (conditions.length === 0) return [];

  return db.select().from(chatFlows)
    .where(and(
      eq(chatFlows.active, true),
      or(...conditions)
    ))
    .orderBy(desc(chatFlows.priority));
}

// ─── Chat Flow Nodes Queries ─────────────────────────────────
export async function listChatFlowNodes(flowId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(chatFlowNodes).where(eq(chatFlowNodes.flowId, flowId));
}

export async function getChatFlowNodeById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(chatFlowNodes).where(eq(chatFlowNodes.id, id)).limit(1);
  return result[0];
}

export async function createChatFlowNode(data: InsertChatFlowNode) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(chatFlowNodes).values(data).returning({ id: chatFlowNodes.id });
  return result[0].id;
}

export async function updateChatFlowNode(id: number, data: Partial<InsertChatFlowNode>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(chatFlowNodes).set(data).where(eq(chatFlowNodes.id, id));
}

export async function deleteChatFlowNode(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  // Delete connected edges first
  await db.delete(chatFlowEdges).where(
    sql`${chatFlowEdges.sourceNodeId} = ${id} OR ${chatFlowEdges.targetNodeId} = ${id}`
  );
  await db.delete(chatFlowNodes).where(eq(chatFlowNodes.id, id));
}

export async function bulkUpsertNodes(flowId: number, nodes: Array<InsertChatFlowNode & { id?: number }>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const ids: number[] = [];
  for (const node of nodes) {
    if (node.id && node.id > 0) {
      await db.update(chatFlowNodes).set({
        nodeType: node.nodeType,
        label: node.label,
        data: node.data,
        positionX: node.positionX,
        positionY: node.positionY,
      }).where(eq(chatFlowNodes.id, node.id));
      ids.push(node.id);
    } else {
      const result = await db.insert(chatFlowNodes).values({ ...node, flowId }).returning({ id: chatFlowNodes.id });
      ids.push(result[0].id);
    }
  }
  return ids;
}

// ─── Chat Flow Edges Queries ─────────────────────────────────
export async function listChatFlowEdges(flowId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(chatFlowEdges).where(eq(chatFlowEdges.flowId, flowId));
}

export async function createChatFlowEdge(data: InsertChatFlowEdge) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(chatFlowEdges).values(data).returning({ id: chatFlowEdges.id });
  return result[0].id;
}

export async function deleteChatFlowEdge(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(chatFlowEdges).where(eq(chatFlowEdges.id, id));
}

export async function replaceFlowEdges(flowId: number, edges: InsertChatFlowEdge[]) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(chatFlowEdges).where(eq(chatFlowEdges.flowId, flowId));
  if (edges.length > 0) {
    await db.insert(chatFlowEdges).values(edges.map(e => ({ ...e, flowId })));
  }
}

// ─── Chat Flow Sessions Queries ──────────────────────────────
export async function getActiveFlowSession(conversationId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(chatFlowSessions)
    .where(and(
      eq(chatFlowSessions.conversationId, conversationId),
      eq(chatFlowSessions.status, "active")
    ))
    .orderBy(desc(chatFlowSessions.startedAt))
    .limit(1);
  return result[0];
}

export async function createFlowSession(data: InsertChatFlowSession) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(chatFlowSessions).values(data).returning({ id: chatFlowSessions.id });
  return result[0].id;
}

/** Todas as sessões de fluxo ativas (para o worker de sem-resposta). */
export async function listActiveFlowSessions() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(chatFlowSessions).where(eq(chatFlowSessions.status, "active"));
}

export async function updateFlowSession(id: number, data: Partial<InsertChatFlowSession>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(chatFlowSessions).set(data).where(eq(chatFlowSessions.id, id));
}

export async function getFlowSessionsByFlow(flowId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(chatFlowSessions)
    .where(eq(chatFlowSessions.flowId, flowId))
    .orderBy(desc(chatFlowSessions.startedAt))
    .limit(100);
}

// ─── Flow Events (decision log) ─────────────────────────────
/** Registra um evento da máquina de estados. Best-effort: nunca quebra o fluxo. */
export async function logFlowEvent(data: InsertFlowEvent): Promise<void> {
  try {
    const db = await getDb();
    if (!db) return;
    await db.insert(flowEvents).values(data);
  } catch (err) {
    console.error("[FlowEvents] Falha ao registrar evento:", err);
  }
}

/**
 * Estatísticas de saúde de uma jornada (painel "Saúde" do editor):
 * totais por tipo de evento + visitas por nó + últimos fallbacks.
 */
export async function getFlowHealthStats(flowId: number, sinceDays = 7) {
  const db = await getDb();
  if (!db) return null;
  const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000);
  const events = await db.select().from(flowEvents)
    .where(and(eq(flowEvents.flowId, flowId), gte(flowEvents.createdAt, since)))
    .orderBy(desc(flowEvents.createdAt))
    .limit(5000);

  const totals: Record<string, number> = {};
  const perNode: Record<string, number> = {};
  const sessions = new Set<number>();
  const conversations = new Set<number>();
  const fallbacks: { createdAt: Date; payload: any }[] = [];

  for (const e of events) {
    totals[e.event] = (totals[e.event] || 0) + 1;
    sessions.add(e.sessionId);
    conversations.add(e.conversationId);
    if (e.event === "STATE_TRANSITION" && e.nodeId != null) {
      const to = String((e.payload as any)?.toNodeId ?? e.nodeId);
      perNode[to] = (perNode[to] || 0) + 1;
    }
    if (e.event === "FALLBACK_TRIGGERED" && fallbacks.length < 10) {
      fallbacks.push({ createdAt: e.createdAt, payload: e.payload });
    }
  }

  return {
    flowId,
    sinceDays,
    totalEvents: events.length,
    sessionCount: sessions.size,
    conversationCount: conversations.size,
    totals,
    perNode,
    recentFallbacks: fallbacks,
  };
}

export async function pauseFlowSessionByConversation(conversationId: number) {
  const db = await getDb();
  if (!db) return false;
  const session = await getActiveFlowSession(conversationId);
  if (!session) return false;
  await db.update(chatFlowSessions)
    .set({ status: "paused" })
    .where(eq(chatFlowSessions.id, session.id));
  return true;
}

export async function pauseAllActiveSessionsByFlow(flowId: number) {
  const db = await getDb();
  if (!db) return 0;
  const result = await db.update(chatFlowSessions)
    .set({ status: "paused" })
    .where(and(
      eq(chatFlowSessions.flowId, flowId),
      eq(chatFlowSessions.status, "active")
    ));
  return 0;
}

// ─── AI Agents CRUD ──────────────────────────────────────────

export async function listAiAgents() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(aiAgents).orderBy(aiAgents.name);
}

export async function getAiAgentById(id: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(aiAgents).where(eq(aiAgents.id, id)).limit(1);
  return rows[0] || null;
}

export async function createAiAgent(data: InsertAiAgent) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(aiAgents).values(data).returning({ id: aiAgents.id });
  return { id: result[0].id };
}

export async function updateAiAgent(id: number, data: Partial<InsertAiAgent>) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(aiAgents).set(data).where(eq(aiAgents.id, id));
}

export async function deleteAiAgent(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  // Remove agent references from flows
  await db.update(chatFlows).set({ agentId: null }).where(eq(chatFlows.agentId, id));
  // Remove instance agent settings apontando para este agente
  const instanceSettings = await db.select().from(settings).where(like(settings.key, "instance_%_agent_id"));
  for (const setting of instanceSettings) {
    if (setting.value === String(id)) {
      await db.update(settings).set({ value: "" }).where(eq(settings.id, setting.id));
    }
  }
  await db.delete(aiAgents).where(eq(aiAgents.id, id));
}

export async function getActiveAiAgents() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(aiAgents).where(eq(aiAgents.active, true)).orderBy(aiAgents.name);
}

export async function getAiAgentForInstance(instanceName: string): Promise<typeof aiAgents.$inferSelect | null> {
  const agentIdStr = await getSetting(`instance_${instanceName}_agent_id`);
  if (!agentIdStr) return null;
  const agentId = parseInt(agentIdStr, 10);
  if (isNaN(agentId)) return null;
  const agent = await getAiAgentById(agentId);
  return agent && agent.active ? agent : null;
}

/** Agente marcado como padrão da loja (setting default_agent_id) */
export async function getDefaultAiAgent(): Promise<typeof aiAgents.$inferSelect | null> {
  const db = await getDb();
  // Prioridade: agente marcado como isDefault (fonte de verdade do PR A1)
  if (db) {
    const rows = await db.select().from(aiAgents)
      .where(and(eq(aiAgents.isDefault, true), eq(aiAgents.active, true)))
      .limit(1);
    if (rows[0]) return rows[0];
  }
  // Fallback legado: setting default_agent_id (deprecado — logar)
  const agentIdStr = await getSetting("default_agent_id");
  if (!agentIdStr) return null;
  const agentId = parseInt(agentIdStr, 10);
  if (isNaN(agentId)) return null;
  const agent = await getAiAgentById(agentId);
  if (agent && agent.active) {
    console.log(`[AI] getDefaultAiAgent via setting legado 'default_agent_id' (id=${agentId}). Marque o agente como padrão (isDefault) para migrar.`);
    return agent;
  }
  return null;
}

/**
 * Define (ou limpa) o agente padrão da loja. Garante no máximo 1 isDefault e
 * mantém o setting legado `default_agent_id` sincronizado para compatibilidade.
 */
export async function setDefaultAiAgent(agentId: number | null): Promise<void> {
  const db = await getDb();
  if (db) {
    await db.update(aiAgents).set({ isDefault: false }).where(eq(aiAgents.isDefault, true));
    if (agentId) {
      await db.update(aiAgents).set({ isDefault: true }).where(eq(aiAgents.id, agentId));
    }
  }
  await upsertSetting("default_agent_id", agentId ? String(agentId) : "");
}

export async function getAiAgentForFlow(flowId: number): Promise<typeof aiAgents.$inferSelect | null> {
  const db = await getDb();
  if (!db) return null;
  const flow = await getChatFlowById(flowId);
  if (!flow?.agentId) return null;
  const agent = await getAiAgentById(flow.agentId);
  if (agent && agent.active) return agent;
  return null;
}

// ─── Seller Queries ───────────────────────────────────────────
export async function listSellers(storeLocation?: string) {
  const db = await getDb();
  if (!db) return [];
  if (storeLocation) {
    return db.select().from(sellers).where(eq(sellers.storeLocation, storeLocation)).orderBy(sellers.sortOrder, sellers.id);
  }
  return db.select().from(sellers).orderBy(sellers.storeLocation, sellers.sortOrder, sellers.id);
}

export async function listActiveSellers(storeLocation: string) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(sellers)
    .where(and(eq(sellers.storeLocation, storeLocation), eq(sellers.isActive, true)))
    .orderBy(sellers.sortOrder, sellers.id);
}

export async function getSellerById(id: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(sellers).where(eq(sellers.id, id)).limit(1);
  return rows[0] || null;
}

export async function createSeller(data: Omit<InsertSeller, "id" | "createdAt" | "updatedAt">): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(sellers).values(data as any).returning({ id: sellers.id });
  return result[0].id;
}

export async function updateSeller(id: number, data: Partial<InsertSeller>): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(sellers).set(data as any).where(eq(sellers.id, id));
}

export async function deleteSeller(id: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.delete(sellers).where(eq(sellers.id, id));
}

// ─── Seller Queue (Round-Robin) ───────────────────────────────
export async function getSellerQueue(storeLocation: string) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(sellerQueues).where(eq(sellerQueues.storeLocation, storeLocation)).limit(1);
  return rows[0] || null;
}

export async function upsertSellerQueue(storeLocation: string, currentIndex: number): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const existing = await getSellerQueue(storeLocation);
  if (existing) {
    await db.update(sellerQueues).set({ currentIndex }).where(eq(sellerQueues.id, existing.id));
  } else {
    await db.insert(sellerQueues).values({ storeLocation, currentIndex } as any);
  }
}

/**
 * Get the next seller in the round-robin queue for a store.
 * Atomically advances the queue index.
 */
export async function getNextSellerInQueue(storeLocation: string) {
  // Só gente do departamento de VENDAS entra na fila por loja (compras/pós-venda
  // têm fila própria global, via getNextByDepartment).
  const activeSellers = (await listActiveSellers(storeLocation))
    .filter((s: any) => (s.department || "vendas") === "vendas");
  if (activeSellers.length === 0) return null;

  const queue = await getSellerQueue(storeLocation);
  const currentIndex = queue?.currentIndex ?? 0;

  // Ensure index is within bounds
  const safeIndex = currentIndex % activeSellers.length;
  const selectedSeller = activeSellers[safeIndex];

  // Advance to next index
  const nextIndex = (safeIndex + 1) % activeSellers.length;
  await upsertSellerQueue(storeLocation, nextIndex);

  // Increment total assignments
  const db = await getDb();
  if (db) {
    await db.update(sellers)
      .set({ totalAssignments: sql`${sellers.totalAssignments} + 1` })
      .where(eq(sellers.id, selectedSeller.id));
  }

  return selectedSeller;
}

// ─── Seller Assignments ───────────────────────────────────────
export async function createSellerAssignment(data: Omit<InsertSellerAssignment, "id" | "assignedAt">): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(sellerAssignments).values(data as any).returning({ id: sellerAssignments.id });
  return result[0].id;
}

export async function listSellerAssignments(storeLocation?: string, sellerId?: number) {
  const db = await getDb();
  if (!db) return [];
  const conditions = [];
  if (storeLocation) conditions.push(eq(sellerAssignments.storeLocation, storeLocation));
  if (sellerId) conditions.push(eq(sellerAssignments.sellerId, sellerId));
  if (conditions.length > 0) {
    return db.select().from(sellerAssignments).where(and(...conditions)).orderBy(desc(sellerAssignments.assignedAt));
  }
  return db.select().from(sellerAssignments).orderBy(desc(sellerAssignments.assignedAt));
}

export async function updateSellerAssignment(id: number, data: Partial<InsertSellerAssignment>): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(sellerAssignments).set(data as any).where(eq(sellerAssignments.id, id));
}

/**
 * Get the store location from a vehicle ID.
 * Used to determine which seller queue to use.
 */
export async function getStoreLocationByVehicleId(vehicleId: number): Promise<string | null> {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select({ seller: vehicles.seller }).from(vehicles).where(eq(vehicles.id, vehicleId)).limit(1);
  return rows[0]?.seller || null;
}

/**
 * Get distinct store locations from vehicles table.
 */
export async function getDistinctStoreLocations(): Promise<string[]> {
  const db = await getDb();
  if (!db) return [];
  const rows = await db.selectDistinct({ seller: vehicles.seller }).from(vehicles).where(eq(vehicles.available, true));
  return rows.map(r => r.seller).filter(Boolean) as string[];
}

/**
 * Resolve o nome exato de `sellers.storeLocation` a partir de um texto livre ou
 * `vehicles.seller` (ex: "estancia", "Loja 2", "Auto Inova - Matriz").
 */
async function resolveSellerStoreLocation(rawStore?: string | null): Promise<string | null> {
  const target = String(rawStore || "").trim();
  if (!target) return null;
  const db = await getDb();
  if (!db) return target;
  const rows = await db.selectDistinct({ storeLocation: sellers.storeLocation })
    .from(sellers)
    .where(eq(sellers.isActive, true));
  const locations = rows.map((r) => r.storeLocation).filter(Boolean) as string[];
  if (locations.length === 0) return target;
  const normText = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const nt = normText(target);
  // 1) Match exato (case/accent-insensitive)
  const exact = locations.find((loc) => normText(loc) === nt);
  if (exact) return exact;
  // 2) Match por substring (ex: "estancia" bate em "Auto Inova - Estância Velha")
  const sub = locations.find((loc) => normText(loc).includes(nt) || nt.includes(normText(loc)));
  if (sub) return sub;
  // 3) Palavras-chave conhecidas das lojas Auto Inova
  if (nt.includes("estancia") || nt.includes("portao")) {
    return locations.find((l) => normText(l).includes("estancia")) || target;
  }
  if (nt.includes("loja 2") || nt.includes("lucena") || nt.includes("bom jardim")) {
    return locations.find((l) => normText(l).includes("loja 2") || normText(l).includes("lucena")) || target;
  }
  if (nt.includes("matriz") || nt.includes("castro alves")) {
    return locations.find((l) => normText(l).includes("matriz")) || target;
  }
  return target;
}

/**
 * Atribui um vendedor à conversa pela fila de rodízio:
 *  1) Lead com veículo específico (`vehicleId`) → fila da LOJA onde o carro está.
 *  2) Lead com loja preferida explícita (`preferredStore`) → fila daquela loja.
 *  3) Lead genérico (sem carro/loja, ou loja sem vendedor ativo) → rodízio GLOBAL
 *     justo entre todos os vendedores ativos de vendas das 3 lojas.
 */
export async function assignSellerRoundRobin(
  conversationId: number,
  opts?: { phone?: string; contactName?: string; preferredStore?: string },
): Promise<{ seller: typeof sellers.$inferSelect; storeLocation: string; routingMode?: "vehicle_store" | "preferred_store" | "global_round_robin" } | null> {
  const lead = await getLeadByConversationId(conversationId);
  let seller: typeof sellers.$inferSelect | null = null;
  let storeLocation = "";
  let routingMode: "vehicle_store" | "preferred_store" | "global_round_robin" = "global_round_robin";

  // 1) Carro específico → loja onde o carro está fisicamente
  if (lead?.vehicleId) {
    const rawVehStore = await getStoreLocationByVehicleId(lead.vehicleId);
    const resolved = await resolveSellerStoreLocation(rawVehStore);
    if (resolved) {
      seller = await getNextSellerInQueue(resolved);
      if (seller) {
        storeLocation = resolved;
        routingMode = "vehicle_store";
      }
    }
  }

  // 2) Loja preferida mencionada explicitamente pelo cliente
  if (!seller && opts?.preferredStore) {
    const resolved = await resolveSellerStoreLocation(opts.preferredStore);
    if (resolved) {
      seller = await getNextSellerInQueue(resolved);
      if (seller) {
        storeLocation = resolved;
        routingMode = "preferred_store";
      }
    }
  }

  // 3) Lead genérico (ou loja sem vendedor ativo) → rodízio GLOBAL entre todas as lojas
  if (!seller) {
    seller = await getNextByDepartment("vendas");
    if (seller) {
      storeLocation = seller.storeLocation || DEFAULT_STORE_LOCATION;
      routingMode = "global_round_robin";
    }
  }

  if (!seller) return null;
  await createSellerAssignment({
    sellerId: seller.id,
    conversationId,
    storeLocation,
    vehicleId: lead?.vehicleId || null,
    customerPhone: opts?.phone || lead?.phone || "",
    customerName: opts?.contactName || lead?.name || null,
    status: "pending",
  });

  // Vincula seller -> teamMember (por telefone últimos 8 dígitos ou nome) para
  // atualizar conversations.assignedTo, leads.ownerId e notificar no Sino do CRM.
  try {
    const db = await getDb();
    if (db) {
      const members = await getActiveTeamMembers();
      const sellerDigits = String(seller.phone || "").replace(/\D/g, "");
      const sellerTail = sellerDigits.length >= 8 ? sellerDigits.slice(-8) : "";
      const sellerNormName = String(seller.name || "").trim().toLowerCase();
      const matched = members.find((m: any) => {
        const mDigits = String(m.whatsapp || "").replace(/\D/g, "");
        if (sellerTail && mDigits.length >= 8 && mDigits.slice(-8) === sellerTail) return true;
        return sellerNormName && String(m.name || "").trim().toLowerCase() === sellerNormName;
      });
      if (matched) {
        await db.update(conversations)
          .set({ assignedTo: matched.id, updatedAt: new Date() })
          .where(eq(conversations.id, conversationId));
        if (lead?.id) {
          await db.update(leads)
            .set({ ownerId: matched.id, updatedAt: new Date() })
            .where(eq(leads.id, lead.id));
        }
        const usr = await getUserByOpenId(`team_member_${matched.id}`).catch(() => null);
        const modeLabel = routingMode === "vehicle_store" ? storeLocation : `${storeLocation} · rodízio geral`;
        await createTeamNotification({
          userId: usr?.id || matched.id,
          type: "lead_assigned",
          title: `🔔 Novo lead atribuído: ${opts?.contactName || lead?.name || opts?.phone || "Cliente"}`,
          message: lead?.vehicleInterest
            ? `Interesse: ${lead.vehicleInterest} (${modeLabel})`
            : `Lead encaminhado para você (${modeLabel}).`,
          conversationId,
        });
      }
    }
  } catch (e) {
    console.error("[AssignSeller] vínculo seller->teamMember falhou:", e);
  }

  return { seller, storeLocation, routingMode };
}

// ─── Rodízio por DEPARTAMENTO (vendas / compras / posvenda) ───────────────────
// Vendas usa fila por loja quando há carro específico, ou fila GLOBAL para leads genéricos.
export async function listActiveByDepartment(department: string) {
  const db = await getDb();
  if (!db) return [];
  if (department === "vendas") {
    return db.select().from(sellers)
      .where(and(
        eq(sellers.isActive, true),
        or(eq(sellers.department, "vendas"), isNull(sellers.department)),
      ))
      .orderBy(sellers.sortOrder, sellers.id);
  }
  return db.select().from(sellers)
    .where(and(eq(sellers.department, department), eq(sellers.isActive, true)))
    .orderBy(sellers.sortOrder, sellers.id);
}

/** Próximo da fila global de um departamento (compras/posvenda) ou vendas-geral. */
export async function getNextByDepartment(department: string) {
  const active = await listActiveByDepartment(department);
  if (active.length === 0) return null;
  const queueKey = `__dept_${department}__`;
  const queue = await getSellerQueue(queueKey);
  const safeIndex = (queue?.currentIndex ?? 0) % active.length;
  const selected = active[safeIndex];
  await upsertSellerQueue(queueKey, (safeIndex + 1) % active.length);
  const db = await getDb();
  if (db) {
    await db.update(sellers)
      .set({ totalAssignments: sql`${sellers.totalAssignments} + 1` })
      .where(eq(sellers.id, selected.id));
  }
  return selected;
}

/**
 * Atribui a conversa ao grupo certo pela INTENÇÃO:
 *  - 'vendas'  → vendedor da loja do carro; se sem carro, rodízio GERAL de vendas.
 *  - 'compras' → rodízio global de compradores/consignadores.
 *  - 'posvenda'→ rodízio global de pós-venda.
 * Rótulo de loja no registro: a loja real (vendas c/ carro) ou o nome do grupo.
 */
export async function assignAgentByDepartment(
  conversationId: number,
  department: "vendas" | "compras" | "posvenda",
  opts?: { phone?: string; contactName?: string },
): Promise<{ seller: typeof sellers.$inferSelect; storeLocation: string; department: string } | null> {
  const lead = await getLeadByConversationId(conversationId);

  if (department === "vendas") {
    // Com carro → loja do carro (fila por loja). Sem carro → rodízio geral.
    if (lead?.vehicleId) {
      const storeLocation = (await getStoreLocationByVehicleId(lead.vehicleId)) || DEFAULT_STORE_LOCATION;
      const seller = await getNextSellerInQueue(storeLocation);
      if (seller) {
        await createSellerAssignment({ sellerId: seller.id, conversationId, storeLocation, vehicleId: lead.vehicleId, customerPhone: opts?.phone || lead?.phone || "", customerName: opts?.contactName || lead?.name || null, status: "pending" });
        return { seller, storeLocation, department };
      }
    }
    // Sem carro identificado (ou loja sem vendedor) → rodízio GERAL de vendas.
    const seller = await getNextByDepartment("vendas");
    if (!seller) return null;
    const storeLocation = (seller as any).storeLocation || DEFAULT_STORE_LOCATION;
    await createSellerAssignment({ sellerId: seller.id, conversationId, storeLocation, vehicleId: lead?.vehicleId || null, customerPhone: opts?.phone || lead?.phone || "", customerName: opts?.contactName || lead?.name || null, status: "pending" });
    return { seller, storeLocation, department };
  }

  // Compras/Consignação ou Pós-venda → fila global do departamento.
  const seller = await getNextByDepartment(department);
  if (!seller) return null;
  const label = department === "compras" ? "Compras/Consignação" : "Pós-venda";
  await createSellerAssignment({ sellerId: seller.id, conversationId, storeLocation: label, vehicleId: lead?.vehicleId || null, customerPhone: opts?.phone || lead?.phone || "", customerName: opts?.contactName || lead?.name || null, status: "pending" });
  return { seller, storeLocation: label, department };
}


/**
 * Get a vehicle by ID with all photos (images array).
 * Used by the send_vehicle_photos flow node.
 */
export async function getVehicleById(vehicleId: number) {
  const db = await getDb();
  if (!db) return null;
  try {
    const rows = await db.select().from(vehicles).where(eq(vehicles.id, vehicleId)).limit(1);
    return rows[0] || null;
  } catch (e: any) {
    // Fallback resiliente: se as colunas novas (Vehicle Knowledge Layer) ainda não
    // existem no banco (migração pendente), seleciona só as colunas legadas.
    console.warn("[getVehicleById] select-all falhou (rode a migração de vehicles). Fallback legado:", e?.message);
    const { selectVehiclesSafe } = await import("./stockSync");
    const rows = await selectVehiclesSafe(db, eq(vehicles.id, vehicleId));
    return rows[0] || null;
  }
}

// ─── Rescue Attempts Queries ─────────────────────────────────
export async function createRescueAttempt(data: Omit<InsertRescueAttempt, "id" | "createdAt">) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(rescueAttempts).values(data as any).returning({ id: rescueAttempts.id });
  return result[0].id;
}

export async function getRescueAttemptsByConversation(conversationId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(rescueAttempts)
    .where(eq(rescueAttempts.conversationId, conversationId))
    .orderBy(desc(rescueAttempts.sentAt));
}

export async function getLastRescueAttempt(conversationId: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(rescueAttempts)
    .where(eq(rescueAttempts.conversationId, conversationId))
    .orderBy(desc(rescueAttempts.sentAt))
    .limit(1);
  return rows[0] || null;
}

export async function updateRescueAttemptStatus(id: number, status: string, respondedAt?: Date) {
  const db = await getDb();
  if (!db) return;
  const updateData: Record<string, any> = { status };
  if (respondedAt) updateData.respondedAt = respondedAt;
  await db.update(rescueAttempts).set(updateData).where(eq(rescueAttempts.id, id));
}

/**
 * Busca leads inativos que são candidatos para resgate.
 * Critérios:
 * - Conversa aberta (não resolvida/fechada)
 * - Lead não está com funnelStatus "fechado" ou "perdido"
 * - Lead não está encaminhado para vendedor
 * - Última mensagem do cliente foi há mais de inactivityMinutes
 * - Não excedeu o máximo de tentativas
 */
export async function getInactiveLeadsForRescue(
  inactivityMinutes: number,
  maxAttempts: number,
  minIntervalMinutes: number,
) {
  const db = await getDb();
  if (!db) return [];

  const cutoffTime = Date.now() - (inactivityMinutes * 60 * 1000);
  const minIntervalTime = new Date(Date.now() - (minIntervalMinutes * 60 * 1000));

  // Get all open conversations with leads that have been inactive
  const allLeads = await db.select().from(leads)
    .innerJoin(conversations, eq(leads.conversationId, conversations.id))
    .where(
      and(
        // Conversa aberta ou pendente (não resolvida/fechada)
        inArray(conversations.status, ["open", "pending"]),
        // Lead não está fechado ou perdido
        notInArray(leads.funnelStatus, ["fechado", "perdido", "encaminhado_vendedor"]),
        // Última mensagem do cliente foi antes do cutoff
        lt(conversations.lastCustomerMessageAt, cutoffTime),
        // Tem última mensagem do cliente (não é conversa vazia)
        isNotNull(conversations.lastCustomerMessageAt),
      )
    );

  // Filter by rescue attempt count and interval
  const results = [];
  for (const row of allLeads) {
    const attempts = await getRescueAttemptsByConversation(row.conversations.id);
    const attemptCount = attempts.filter(a => a.status === "sent" || a.status === "responded").length;

    // Skip if max attempts reached
    if (attemptCount >= maxAttempts) continue;

    // Skip if last attempt was too recent
    if (attempts.length > 0) {
      const lastAttempt = attempts[0]; // Already sorted by sentAt desc
      if (lastAttempt.sentAt && lastAttempt.sentAt > minIntervalTime) continue;
    }

    results.push({
      lead: row.leads,
      conversation: row.conversations,
      attemptCount,
    });
  }

  return results;
}

// ─── Contacts ───────────────────────────────────────────────────────────────

type ContactListOpts = {
  search?: string;
  tag?: string;
  source?: string;
  kind?: string;
  createdByInstance?: string;
  funnelStatus?: string;
  limit?: number;
  offset?: number;
  campaignParticipant?: boolean;
};

/** Monta as condições de filtro da agenda (compartilhado por listContacts e exportContacts).
 *  Retorna `null` quando o filtro escolhido garante zero resultados. */
async function buildContactConditions(db: any, opts?: ContactListOpts): Promise<any[] | null> {
  const conditions: any[] = [eq(contacts.isActive, true)];
  // Esconde da agenda os contatos de rede social (DM Instagram/Facebook): o "telefone"
  // deles é um id de plataforma (instagram_… / facebook_…), não serve pra ligar/WhatsApp
  // e só polui a lista. Esses leads continuam no inbox/funil.
  conditions.push(sql`COALESCE(${contacts.phone}, '') !~* '^(instagram|facebook)_'`);
  if (opts?.kind) {
    conditions.push(eq(contacts.kind, opts.kind));
  }
  if (opts?.funnelStatus) {
    // Filtra contatos cujo lead vinculado (por leadId ou telefone) esteja na etapa escolhida
    const matchingLeads = await db
      .select({ id: leads.id, phone: leads.phone })
      .from(leads)
      .where(and(eq(leads.isLead, true), eq(leads.funnelStatus, opts.funnelStatus as any)));
    if (matchingLeads.length === 0) return null;
    const leadIds = matchingLeads.map((l: any) => l.id);
    const expanded = new Set<string>();
    for (const l of matchingLeads) {
      if (!l.phone) continue;
      expanded.add(l.phone);
      for (const v of phoneVariations(l.phone)) expanded.add(v);
    }
    const phoneArr = Array.from(expanded);
    const ors: any[] = [inArray(contacts.leadId, leadIds)];
    if (phoneArr.length > 0 && phoneArr.length <= 5000) {
      ors.push(inArray(contacts.phone, phoneArr));
    } else if (phoneArr.length > 5000) {
      ors.push(sql`EXISTS (SELECT 1 FROM leads l WHERE l."isLead" = true AND l."funnelStatus" = ${opts.funnelStatus} AND l.phone = ${contacts.phone})`);
    }
    conditions.push(or(...ors)!);
  }
  if (opts?.createdByInstance) {
    const instKey = opts.createdByInstance;
    const convCond = instKey === "matriz"
      ? and(eq(conversations.channel, "whatsapp" as any), isNull(conversations.instanceName))
      : instKey.startsWith("official:")
        ? and(eq(conversations.channel, "whatsapp" as any), eq(conversations.instanceName, instKey.slice("official:".length)))
        : instKey.startsWith("zernio:")
          ? and(eq(conversations.channel, "zernio" as any), eq(conversations.instanceName, instKey.slice("zernio:".length)))
          : instKey === "instagram"
            ? eq(conversations.channel, "instagram" as any)
            : and(eq(conversations.channel, "evolution" as any), eq(conversations.instanceName, instKey));

    // Inclui contatos que ENTRARAM por essa instância OU que CONVERSARAM com ela
    const convPhonesRows = await db
      .select({ phone: conversations.phone })
      .from(conversations)
      .where(convCond);
    const expandedPhones = new Set<string>();
    for (const r of convPhonesRows) {
      if (!r.phone) continue;
      expandedPhones.add(r.phone);
      for (const v of phoneVariations(r.phone)) expandedPhones.add(v);
    }

    const ors: any[] = [];
    if (instKey === "matriz") {
      ors.push(and(isNull(contacts.createdByInstance), eq(contacts.source, "whatsapp" as any)));
    } else if (instKey.startsWith("official:")) {
      const bare = instKey.slice("official:".length);
      ors.push(inArray(contacts.createdByInstance, [instKey, bare]));
    } else if (instKey.startsWith("zernio:")) {
      const bare = instKey.slice("zernio:".length);
      ors.push(inArray(contacts.createdByInstance, [instKey, bare]));
    } else {
      ors.push(eq(contacts.createdByInstance, instKey));
    }
    if (expandedPhones.size > 0) {
      const phoneArr = Array.from(expandedPhones);
      if (phoneArr.length <= 5000) {
        ors.push(inArray(contacts.phone, phoneArr));
      } else {
        ors.push(sql`EXISTS (SELECT 1 FROM conversations cv WHERE cv.phone = ${contacts.phone} AND ${convCond})`);
      }
    }
    conditions.push(or(...ors)!);
  }
  if (opts?.search && opts.search.trim()) {
    const q = opts.search.trim();
    const pattern = `%${q}%`;
    const digits = q.replace(/\D/g, "");
    const ors: any[] = [
      ilike(contacts.name, pattern),
      ilike(contacts.email, pattern),
      ilike(contacts.city, pattern),
      ilike(contacts.notes, pattern),
      ilike(contacts.purchasedVehicle, pattern),
      sql`COALESCE(${contacts.tags}::text, '') ILIKE ${pattern}`,
    ];
    if (digits.length >= 3) {
      ors.push(sql`regexp_replace(${contacts.phone}, '[^0-9]', '', 'g') LIKE ${"%" + digits + "%"}`);
      ors.push(sql`regexp_replace(COALESCE(${contacts.cpf}, ''), '[^0-9]', '', 'g') LIKE ${"%" + digits + "%"}`);
    } else {
      ors.push(ilike(contacts.phone, pattern));
    }
    conditions.push(or(...ors)!);
  }
  if (opts?.tag) {
    // Filtra tag direto no SQL (antes de LIMIT/OFFSET) para paginação e total ficarem exatos
    conditions.push(sql`COALESCE(${contacts.tags}, '[]'::jsonb) @> ${JSON.stringify([opts.tag])}::jsonb`);
  }
  if (opts?.source) {
    conditions.push(eq(contacts.source, opts.source as any));
  }
  // Filter contacts that participated in campaigns
  if (opts?.campaignParticipant) {
    conditions.push(
      sql`${contacts.id} IN (SELECT DISTINCT "contactId" FROM "campaignDispatches")`
    );
  }
  return conditions;
}

export async function listContacts(opts?: ContactListOpts) {
  const db = await getDb();
  if (!db) return { contacts: [], total: 0 };
  const conditions = await buildContactConditions(db, opts);
  if (conditions === null) return { contacts: [], total: 0 };
  const where = and(...conditions);
  const safeLimit = Math.min(Math.max(opts?.limit || 50, 1), 200);
  const safeOffset = Math.max(opts?.offset || 0, 0);
  const [rows, countResult] = await Promise.all([
    db.select().from(contacts).where(where).orderBy(desc(contacts.createdAt)).limit(safeLimit).offset(safeOffset),
    db.select({ count: sql<number>`count(*)` }).from(contacts).where(where),
  ]);
  return { contacts: rows, total: Number(countResult[0]?.count || 0) };
}

/** Exporta contatos (respeitando os MESMOS filtros da agenda), já com os campos
 *  vivos do lead vinculado (etapa, temperatura, veículo). Cap de segurança: 50k linhas. */
export async function exportContacts(opts?: ContactListOpts) {
  const db = await getDb();
  if (!db) return [] as any[];
  const conditions = await buildContactConditions(db, opts);
  if (conditions === null) return [] as any[];
  const where = and(...conditions);
  const rows = await db
    .select()
    .from(contacts)
    .where(where)
    .orderBy(desc(contacts.createdAt))
    .limit(50000);
  if (rows.length === 0) return [];

  // Enriquecimento: etapa do funil / temperatura / veículo de interesse do lead vinculado,
  // casando por qualquer variação de telefone.
  const expanded = new Set<string>();
  for (const c of rows) {
    if (!c.phone) continue;
    for (const v of phoneVariations(c.phone)) expanded.add(v);
    expanded.add(c.phone);
  }
  const phoneArr = Array.from(expanded);
  const leadRows = phoneArr.length
    ? await db
        .select({
          phone: leads.phone,
          funnelStatus: leads.funnelStatus,
          temperature: leads.temperature,
          vehicleInterest: leads.vehicleInterest,
        })
        .from(leads)
        .where(and(eq(leads.isLead, true), inArray(leads.phone, phoneArr.slice(0, 20000))))
    : [];
  const leadByNorm = new Map<string, any>();
  for (const ld of leadRows) {
    const norm = normalizePhone(ld.phone) || String(ld.phone || "").replace(/\D/g, "");
    if (norm && !leadByNorm.has(norm)) leadByNorm.set(norm, ld);
  }
  return rows.map((c: any) => {
    const norm = normalizePhone(c.phone) || String(c.phone || "").replace(/\D/g, "");
    const ld = leadByNorm.get(norm);
    return { ...c, leadFunnelStatus: ld?.funnelStatus ?? null, leadTemperature: ld?.temperature ?? null, leadVehicleInterest: ld?.vehicleInterest ?? null };
  });
}

export async function getContactById(id: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(contacts).where(eq(contacts.id, id)).limit(1);
  return rows[0] || null;
}

export async function getContactByPhone(phone: string) {
  const db = await getDb();
  if (!db) return null;
  // Try exact match first
  const exact = await db.select().from(contacts).where(and(eq(contacts.phone, phone), eq(contacts.isActive, true))).limit(1);
  if (exact[0]) return exact[0];
  // Try all phone variations (handles 9th digit, formatting differences)
  const variations = phoneVariations(phone);
  for (const v of variations) {
    if (v === phone) continue;
    const row = await db.select().from(contacts).where(and(eq(contacts.phone, v), eq(contacts.isActive, true))).limit(1);
    if (row[0]) return row[0];
  }
  return null;
}

export async function createContact(data: Omit<InsertContact, "id" | "createdAt" | "updatedAt">) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  // Não cria contato na agenda para DM de rede social (Instagram/Facebook) — polui a
  // agenda com ids de plataforma e sem telefone. Esses leads vivem no inbox/funil.
  if (/^(instagram|facebook)_/i.test(String((data as any).phone || ""))) return null;
  const result = await db.insert(contacts).values(data).returning({ id: contacts.id });
  const id = result[0].id;
  return getContactById(id);
}

export async function updateContact(id: number, data: Partial<InsertContact>) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  await db.update(contacts).set(data).where(eq(contacts.id, id));
  return getContactById(id);
}

export async function deleteContact(id: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  await db.update(contacts).set({ isActive: false }).where(eq(contacts.id, id));
}

export async function bulkCreateContacts(rows: Array<Omit<InsertContact, "id" | "createdAt" | "updatedAt">>) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  if (rows.length === 0) return { created: 0, skipped: 0, merged: 0 };
  let created = 0;
  let skipped = 0;
  let merged = 0;
  for (const row of rows) {
    // Normalize the phone before checking
    const normalizedPhone = normalizePhone(row.phone);
    const existing = await getContactByPhone(row.phone);
    if (existing) {
      // Merge: update existing with better data if available
      const updates: Partial<InsertContact> = {};
      if (row.name && row.name !== "Cliente" && (!existing.name || existing.name === "Cliente")) {
        updates.name = row.name;
      }
      if (row.email && !existing.email) updates.email = row.email;
      if (row.notes && !existing.notes) updates.notes = row.notes;
      if (row.conversationId && !existing.conversationId) updates.conversationId = row.conversationId;
      // Merge tags
      if (row.tags && row.tags.length > 0) {
        const existingTags = existing.tags || [];
        const mergedTags = Array.from(new Set([...existingTags, ...row.tags]));
        if (mergedTags.length > existingTags.length) updates.tags = mergedTags;
      }
      // Normalize phone on existing record if different
      if (existing.phone !== normalizedPhone && normalizedPhone.length >= 12) {
        updates.phone = normalizedPhone;
      }
      if (Object.keys(updates).length > 0) {
        await db.update(contacts).set(updates).where(eq(contacts.id, existing.id));
        merged++;
      } else {
        skipped++;
      }
      continue;
    }
    // Store with normalized phone
    await db.insert(contacts).values({ ...row, phone: normalizedPhone || row.phone });
    created++;
  }
  return { created, skipped, merged };
}

export async function getAllContactTags() {
  const db = await getDb();
  if (!db) return [];
  const rows = await db.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.isActive, true));
  const tagSet = new Set<string>();
  for (const row of rows) {
    if (row.tags && Array.isArray(row.tags)) {
      for (const tag of row.tags) tagSet.add(tag);
    }
  }
  return Array.from(tagSet).sort();
}

// ─── Template Sends ─────────────────────────────────────────────────────────

export async function createTemplateSend(data: Omit<InsertTemplateSend, "id" | "sentAt">) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const result = await db.insert(templateSends).values(data).returning({ id: templateSends.id });
  return result[0].id;
}

export async function listTemplateSends(opts?: { contactId?: number; templateName?: string; limit?: number; offset?: number }) {
  const db = await getDb();
  if (!db) return [];
  const conditions: any[] = [];
  if (opts?.contactId) conditions.push(eq(templateSends.contactId, opts.contactId));
  if (opts?.templateName) conditions.push(eq(templateSends.templateName, opts.templateName));
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  return db.select().from(templateSends).where(where).orderBy(desc(templateSends.sentAt)).limit(opts?.limit || 50).offset(opts?.offset || 0);
}

export async function updateTemplateSendStatus(id: number, status: string, errorMessage?: string) {
  const db = await getDb();
  if (!db) return;
  const data: any = { status };
  if (errorMessage) data.errorMessage = errorMessage;
  await db.update(templateSends).set(data).where(eq(templateSends.id, id));
}

// ─── Campaign Queries ──────────────────────────────────────────

export async function createCampaign(data: Omit<InsertCampaign, "id" | "createdAt" | "updatedAt">) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const result = await db.insert(campaigns).values(data).returning({ id: campaigns.id });
  const id = result[0].id;
  return getCampaignById(id);
}

export async function getCampaignById(id: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(campaigns).where(eq(campaigns.id, id)).limit(1);
  return rows[0] || null;
}

export async function listCampaigns(opts?: { status?: string; limit?: number; offset?: number }) {
  const db = await getDb();
  if (!db) return { campaigns: [], total: 0 };
  const conditions: any[] = [];
  if (opts?.status) conditions.push(eq(campaigns.status, opts.status as any));

  const query = conditions.length > 0
    ? db.select().from(campaigns).where(and(...conditions))
    : db.select().from(campaigns);

  const allRows = await query.orderBy(desc(campaigns.createdAt));
  const total = allRows.length;
  const limit = opts?.limit ?? 50;
  const offset = opts?.offset ?? 0;
  return { campaigns: allRows.slice(offset, offset + limit), total };
}

export async function updateCampaign(id: number, data: Partial<InsertCampaign>) {
  const db = await getDb();
  if (!db) return null;
  await db.update(campaigns).set(data).where(eq(campaigns.id, id));
  return getCampaignById(id);
}

export async function deleteCampaign(id: number) {
  const db = await getDb();
  if (!db) return;
  // Delete dispatches first
  await db.delete(campaignDispatches).where(eq(campaignDispatches.campaignId, id));
  await db.delete(campaigns).where(eq(campaigns.id, id));
}

// ─── Campaign Dispatch Queries ──────────────────────────────────

export async function createCampaignDispatch(data: Omit<InsertCampaignDispatch, "id" | "createdAt">) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const result = await db.insert(campaignDispatches).values(data).returning({ id: campaignDispatches.id });
  return result[0].id;
}

export async function createCampaignDispatchesBatch(dispatches: Omit<InsertCampaignDispatch, "id" | "createdAt">[]) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  if (dispatches.length === 0) return;
  await db.insert(campaignDispatches).values(dispatches);
}

export async function updateCampaignDispatch(id: number, data: Partial<InsertCampaignDispatch>) {
  const db = await getDb();
  if (!db) return;
  await db.update(campaignDispatches).set(data).where(eq(campaignDispatches.id, id));
}

export async function updateCampaignDispatchByWamid(wamid: string, data: Partial<InsertCampaignDispatch>) {
  const db = await getDb();
  if (!db) return;
  await db.update(campaignDispatches).set(data).where(eq(campaignDispatches.whatsappMessageId, wamid));
}

export async function getCampaignDispatchesByCampaign(campaignId: number, opts?: { runNumber?: number; status?: string; limit?: number; offset?: number }) {
  const db = await getDb();
  if (!db) return { dispatches: [], total: 0 };
  const conditions: any[] = [eq(campaignDispatches.campaignId, campaignId)];
  if (opts?.runNumber) conditions.push(eq(campaignDispatches.runNumber, opts.runNumber));
  if (opts?.status) conditions.push(eq(campaignDispatches.status, opts.status as any));

  const allRows = await db.select().from(campaignDispatches)
    .where(and(...conditions))
    .orderBy(desc(campaignDispatches.createdAt));
  const total = allRows.length;
  const limit = opts?.limit ?? 100;
  const offset = opts?.offset ?? 0;
  return { dispatches: allRows.slice(offset, offset + limit), total };
}

export async function getCampaignDispatchStats(campaignId: number) {
  const db = await getDb();
  if (!db) return { total: 0, sent: 0, delivered: 0, read: 0, failed: 0, responded: 0, pending: 0 };

  const rows = await db.select({
    status: campaignDispatches.status,
    count: sql<number>`count(*)`,
  }).from(campaignDispatches)
    .where(eq(campaignDispatches.campaignId, campaignId))
    .groupBy(campaignDispatches.status);

  const stats = { total: 0, sent: 0, delivered: 0, read: 0, failed: 0, responded: 0, pending: 0 };
  for (const row of rows) {
    const count = Number(row.count);
    stats.total += count;
    if (row.status === "sent") stats.sent = count;
    else if (row.status === "delivered") stats.delivered = count;
    else if (row.status === "read") stats.read = count;
    else if (row.status === "failed") stats.failed = count;
    else if (row.status === "responded") stats.responded = count;
    else if (row.status === "pending") stats.pending = count;
  }
  return stats;
}

export async function getScheduledCampaigns() {
  const db = await getDb();
  if (!db) return [];
  const now = Date.now();
  return db.select().from(campaigns)
    .where(
      and(
        eq(campaigns.status, "scheduled"),
        sql`${campaigns.nextRunAt} <= ${now}`
      )
    );
}

export async function getCampaignDispatchByWamid(wamid: string) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(campaignDispatches)
    .where(eq(campaignDispatches.whatsappMessageId, wamid))
    .limit(1);
  return rows[0] || null;
}

export async function getCampaignDispatchByPhoneAndCampaign(phone: string, campaignId: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(campaignDispatches)
    .where(and(
      eq(campaignDispatches.phone, phone),
      eq(campaignDispatches.campaignId, campaignId),
    ))
    .orderBy(desc(campaignDispatches.createdAt))
    .limit(1);
  return rows[0] || null;
}

// ─── Evolution Instance Queries ──────────────────────────────────

export async function listEvolutionInstances() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(evolutionInstances).orderBy(evolutionInstances.createdAt);
}

export async function getEvolutionInstanceById(id: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(evolutionInstances).where(eq(evolutionInstances.id, id)).limit(1);
  return rows[0] || null;
}

export async function getEvolutionInstanceByName(instanceName: string) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(evolutionInstances).where(eq(evolutionInstances.instanceName, instanceName)).limit(1);
  return rows[0] || null;
}

export async function createEvolutionInstance(data: Omit<InsertEvolutionInstance, "id" | "createdAt" | "updatedAt">) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  const result = await db.insert(evolutionInstances).values(data).returning({ id: evolutionInstances.id });
  return result[0].id;
}

export async function updateEvolutionInstance(id: number, data: Partial<InsertEvolutionInstance>) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  await db.update(evolutionInstances).set(data).where(eq(evolutionInstances.id, id));
}

export async function deleteEvolutionInstance(id: number) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  await db.delete(evolutionInstances).where(eq(evolutionInstances.id, id));
}

// ─── Evolution Conversation Queries ──────────────────────────────

export async function listEvolutionConversations(instanceId?: number) {
  const db = await getDb();
  if (!db) return [];
  const query = db.select().from(evolutionConversations);
  if (instanceId) {
    return query.where(eq(evolutionConversations.instanceId, instanceId))
      .orderBy(desc(evolutionConversations.lastMessageAt));
  }
  return query.orderBy(desc(evolutionConversations.lastMessageAt));
}

export async function getEvolutionConversationById(id: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(evolutionConversations)
    .where(eq(evolutionConversations.id, id))
    .limit(1);
  return rows[0] || null;
}

export async function getEvolutionConversationByJid(instanceId: number, remoteJid: string) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(evolutionConversations)
    .where(and(
      eq(evolutionConversations.instanceId, instanceId),
      eq(evolutionConversations.remoteJid, remoteJid),
    ))
    .limit(1);
  return rows[0] || null;
}

export async function upsertEvolutionConversation(data: Omit<InsertEvolutionConversation, "id" | "createdAt" | "updatedAt">) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");

  // First, try to find by exact remoteJid
  let existing = await getEvolutionConversationByJid(data.instanceId, data.remoteJid);

  // ── Self-healing: if incoming JID is a real number (@s.whatsapp.net) and no exact match,
  // check if there's an existing @lid conversation for the same instance with a matching phone.
  // This handles the case where WPP_LID_MODE=false is now set and new messages arrive with real numbers.
  if (!existing && data.remoteJid.endsWith("@s.whatsapp.net") && data.phone) {
    const cleanPhone = data.phone.replace(/@.*$/, "");
    // Look for any @lid conversation in the same instance with the same phone
    const lidRows = await db.select().from(evolutionConversations)
      .where(and(
        eq(evolutionConversations.instanceId, data.instanceId),
        eq(evolutionConversations.phone, cleanPhone),
        like(evolutionConversations.remoteJid, "%@lid"),
      ))
      .limit(1);
    if (lidRows.length > 0) {
      existing = lidRows[0];
      console.log(`[Evolution] Self-healing: updating @lid conversation ${existing.remoteJid} -> ${data.remoteJid} (phone: ${cleanPhone})`);
      // Update the remoteJid to the real one
      await db.update(evolutionConversations)
        .set({ remoteJid: data.remoteJid })
        .where(eq(evolutionConversations.id, existing.id));
    }
  }

  if (existing) {
    // Don't overwrite existing contactName with undefined/null — preserve the name already saved
    const updateData = { ...data, updatedAt: new Date() };
    if (data.contactName === undefined || data.contactName === null) {
      delete updateData.contactName;
    }
    // Auto-link contact if not already linked
    if (!existing.contactId && data.phone) {
      const linkedContactId = await autoLinkOrCreateContact(data.phone, data.contactName || existing.contactName || undefined);
      if (linkedContactId) {
        (updateData as any).contactId = linkedContactId;
      }
    }
    await db.update(evolutionConversations)
      .set(updateData)
      .where(eq(evolutionConversations.id, existing.id));
    return existing.id;
  }

  // ── Also check: if incoming JID is @lid but we already have a real JID conversation
  // for the same phone, merge into the existing real conversation instead of creating a new one
  if (!existing && data.remoteJid.endsWith("@lid") && data.phone) {
    const cleanPhone = data.phone.replace(/@.*$/, "");
    if (cleanPhone.length <= 15 && /^\d+$/.test(cleanPhone)) {
      const realRows = await db.select().from(evolutionConversations)
        .where(and(
          eq(evolutionConversations.instanceId, data.instanceId),
          eq(evolutionConversations.phone, cleanPhone),
        ))
        .limit(1);
      if (realRows.length > 0) {
        existing = realRows[0];
        console.log(`[Evolution] Merge: @lid message merged into existing conversation ${existing.remoteJid} (phone: ${cleanPhone})`);
        const updateData = { ...data, remoteJid: existing.remoteJid, updatedAt: new Date() };
        if (data.contactName === undefined || data.contactName === null) {
          delete (updateData as any).contactName;
        }
        await db.update(evolutionConversations)
          .set(updateData)
          .where(eq(evolutionConversations.id, existing.id));
        return existing.id;
      }
    }
  }

  // For new conversations, set contactName to phone if not provided
  const insertData = { ...data };
  if (!insertData.contactName) {
    insertData.contactName = data.phone || data.remoteJid;
  }
  // Auto-link or create contact for new conversations
  if (data.phone) {
    const linkedContactId = await autoLinkOrCreateContact(data.phone, insertData.contactName || undefined);
    if (linkedContactId) {
      (insertData as any).contactId = linkedContactId;
    }
  }
  const result = await db.insert(evolutionConversations).values(insertData).returning({ id: evolutionConversations.id });
  return result[0].id;
}

/**
 * Auto-link or create a contact based on phone number.
 * - If a contact with this phone exists, return its ID (merge)
 * - If not, create a new contact with source 'whatsapp' and return its ID
 */
export async function autoLinkOrCreateContact(phone: string, name?: string): Promise<number | null> {
  const db = await getDb();
  if (!db) return null;
  // Clean phone: remove @lid, @s.whatsapp.net, etc.
  const cleanPhone = phone.replace(/@.*$/, "");
  // Skip if phone looks like an internal @lid ID (not a real phone number)
  if (cleanPhone.length > 15 || !/^\d+$/.test(cleanPhone)) return null;
  try {
    // Check if contact already exists with this phone
    const existing = await db.select().from(contacts)
      .where(eq(contacts.phone, cleanPhone))
      .limit(1);
    if (existing.length > 0) {
      // Update name if we have a better one
      if (name && name !== cleanPhone && (!existing[0].name || existing[0].name === cleanPhone)) {
        await db.update(contacts).set({ name }).where(eq(contacts.id, existing[0].id));
      }
      return existing[0].id;
    }
    // Create new contact
    const result = await db.insert(contacts).values({
      name: name || cleanPhone,
      phone: cleanPhone,
      source: "whatsapp",
      isActive: true,
    }).returning({ id: contacts.id });
    return result[0].id;
  } catch (e) {
    console.error("[AutoLinkContact] Error:", e);
    return null;
  }
}

export async function updateEvolutionConversation(id: number, data: Partial<InsertEvolutionConversation>) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  await db.update(evolutionConversations).set(data).where(eq(evolutionConversations.id, id));
}

// ─── Evolution Message Queries ────────────────────────────────────

export async function listEvolutionMessages(conversationId: number, limit = 50) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(evolutionMessages)
    .where(eq(evolutionMessages.conversationId, conversationId))
    .orderBy(evolutionMessages.timestamp)
    .limit(limit);
}

export async function createEvolutionMessage(data: Omit<InsertEvolutionMessage, "id" | "createdAt">) {
  const db = await getDb();
  if (!db) throw new Error("DB not available");
  // Avoid duplicates by messageId
  if (data.messageId) {
    const existing = await db.select().from(evolutionMessages)
      .where(eq(evolutionMessages.messageId, data.messageId))
      .limit(1);
    if (existing.length > 0) return existing[0].id;
  }
  const result = await db.insert(evolutionMessages).values(data).returning({ id: evolutionMessages.id });
  return result[0].id;
}

// ─── Login Sessions (auditoria de acesso) ─────────────────────────

/** Minutos sem heartbeat para considerar a pessoa offline. */
export const ONLINE_WINDOW_MIN = 3;

/** Abre uma sessão de login e retorna o id. Fecha sessões antigas abertas do membro. */
export async function createLoginSession(data: {
  teamMemberId: number;
  memberName?: string | null;
  memberEmail?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}): Promise<number | null> {
  const db = await getDb();
  if (!db) return null;
  // Fecha qualquer sessão anterior ainda aberta do mesmo membro (novo login).
  await db.update(loginSessions)
    .set({ logoutAt: new Date(), endReason: "novo_login" })
    .where(and(eq(loginSessions.teamMemberId, data.teamMemberId), isNull(loginSessions.logoutAt)))
    .execute();
  const now = new Date();
  const result = await db.insert(loginSessions).values({
    teamMemberId: data.teamMemberId,
    memberName: data.memberName ?? null,
    memberEmail: data.memberEmail ?? null,
    ip: (data.ip ?? null)?.slice(0, 64) ?? null,
    userAgent: (data.userAgent ?? null)?.slice(0, 400) ?? null,
    loginAt: now,
    lastSeenAt: now,
  } as InsertLoginSession).returning({ id: loginSessions.id });
  return result[0]?.id ?? null;
}

/** Heartbeat: marca atividade. Usa o id da sessão se informado, senão a sessão aberta mais recente do membro. */
export async function touchLoginSession(teamMemberId: number, sessionId?: number | null): Promise<void> {
  const db = await getDb();
  if (!db) return;
  if (sessionId) {
    await db.update(loginSessions).set({ lastSeenAt: new Date() })
      .where(and(eq(loginSessions.id, sessionId), isNull(loginSessions.logoutAt))).execute();
    return;
  }
  const open = await db.select({ id: loginSessions.id }).from(loginSessions)
    .where(and(eq(loginSessions.teamMemberId, teamMemberId), isNull(loginSessions.logoutAt)))
    .orderBy(desc(loginSessions.loginAt)).limit(1);
  if (open[0]) {
    await db.update(loginSessions).set({ lastSeenAt: new Date() }).where(eq(loginSessions.id, open[0].id)).execute();
  }
}

/**
 * Heartbeat que TAMBÉM abre a sessão se não houver uma aberta. Necessário porque
 * o cookie dura ~1 ano: quem já está logado não passa mais pela tela de login,
 * então o registro só no login perderia essa pessoa. Aqui, ao detectar atividade
 * sem sessão aberta, criamos uma (loginAt = agora).
 */
export async function touchOrOpenLoginSession(data: {
  teamMemberId: number;
  sessionId?: number | null;
  memberName?: string | null;
  memberEmail?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const open = await db.select({ id: loginSessions.id }).from(loginSessions)
    .where(and(eq(loginSessions.teamMemberId, data.teamMemberId), isNull(loginSessions.logoutAt)))
    .orderBy(desc(loginSessions.loginAt)).limit(1);
  if (open[0]) {
    await db.update(loginSessions).set({ lastSeenAt: new Date() }).where(eq(loginSessions.id, open[0].id)).execute();
    return;
  }
  const now = new Date();
  await db.insert(loginSessions).values({
    teamMemberId: data.teamMemberId,
    memberName: data.memberName ?? null,
    memberEmail: data.memberEmail ?? null,
    ip: (data.ip ?? null)?.slice(0, 64) ?? null,
    userAgent: (data.userAgent ?? null)?.slice(0, 400) ?? null,
    loginAt: now,
    lastSeenAt: now,
  } as InsertLoginSession).execute();
}

/** Fecha a sessão (logout). Por id, ou a sessão aberta mais recente do membro. */
export async function closeLoginSession(teamMemberId: number, sessionId?: number | null, reason = "logout"): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const now = new Date();
  if (sessionId) {
    await db.update(loginSessions).set({ logoutAt: now, endReason: reason })
      .where(and(eq(loginSessions.id, sessionId), isNull(loginSessions.logoutAt))).execute();
    return;
  }
  await db.update(loginSessions).set({ logoutAt: now, endReason: reason })
    .where(and(eq(loginSessions.teamMemberId, teamMemberId), isNull(loginSessions.logoutAt))).execute();
}

/** Sessões abertas com heartbeat recente = pessoas online agora. */
export async function listOnlineSessions() {
  const db = await getDb();
  if (!db) return [];
  const cutoff = new Date(Date.now() - ONLINE_WINDOW_MIN * 60 * 1000);
  return db.select().from(loginSessions)
    .where(and(isNull(loginSessions.logoutAt), gte(loginSessions.lastSeenAt, cutoff)))
    .orderBy(desc(loginSessions.lastSeenAt));
}

/** Histórico de sessões (mais recentes primeiro). */
export async function listRecentLoginSessions(limit = 100) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(loginSessions)
    .orderBy(desc(loginSessions.loginAt)).limit(limit);
}
