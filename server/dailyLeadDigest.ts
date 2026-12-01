/**
 * Resumo Diário de Leads por Vendedor (tela CRM + disparo automático às 17h no WhatsApp).
 *
 * Agrupa todos os leads movimentados no dia/período por vendedor (coexistência + atribuídos),
 * trazendo métricas objetivas (ativos, sem resposta, maior atraso, quentes, visitas, crédito,
 * fechados) e o último resumo único da IA com próximo passo de cada lead prioritário.
 */
import { getDb, getSetting, upsertSetting } from "./db";
import { withJobLock } from "./jobLock";

export interface DailyDigestConfig {
  enabled: boolean;
  hour: string; // HH:mm no horário de Brasília (default "17:00")
  phones: string[]; // telefones que recebem o boletim
  includeWeekends: boolean;
  lastSentDate?: string; // YYYY-MM-DD (evita reenvio no mesmo dia)
}

export const DEFAULT_DIGEST_CONFIG: DailyDigestConfig = {
  enabled: false,
  hour: "17:00",
  phones: [],
  includeWeekends: false,
};

export interface DigestLeadItem {
  leadId: number;
  conversationId: number;
  name: string;
  phone: string;
  vehicle: string | null;
  funnelStatus: string;
  temperature: string;
  unanswered: boolean;
  waitingMinutes: number | null;
  visitedStore: boolean;
  creditApproved: string | null;
  quality: string | null;
  origin: string;
  summary: string | null;
  nextAction: string | null;
  instanceKey: string;
  instanceLabel: string;
  lastMessageAt: number | null;
  isNewInPeriod: boolean;
}

export interface DigestSellerGroup {
  sellerKey: string; // chave da instância (ex: official:123..., evolution:xyz, matriz)
  sellerId: number | null;
  sellerName: string; // nome legível da instância / vendedor
  channelType?: string; // Oficial | Zernio | Evolution | Instagram | Matriz
  instancePhone?: string | null;
  totalActive: number;
  newCount: number;
  unansweredCount: number;
  maxWaitMinutes: number | null;
  hotCount: number;
  negotiatingCount: number;
  visitedCount: number;
  creditApprovedCount: number;
  wonCount: number;
  lostCount: number;
  leads: DigestLeadItem[];
}

export interface DailyDigestResult {
  date: string; // YYYY-MM-DD (Brasília)
  days: number;
  periodLabel: string;
  generatedAt: string;
  totals: {
    totalActive: number;
    newCount: number;
    unansweredCount: number;
    hotCount: number;
    visitedCount: number;
    creditApprovedCount: number;
    wonCount: number;
    lostCount: number;
  };
  sellers: DigestSellerGroup[];
  unassigned: DigestSellerGroup | null;
}

/** Data/hora atual no fuso America/Sao_Paulo. */
export function nowBrazilParts(): { dateStr: string; hhmm: string; dayOfWeek: number } {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    weekday: "short",
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  const hh = parts.hour === "24" ? "00" : parts.hour;
  const hhmm = `${hh}:${parts.minute}`;
  const dowMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const dayOfWeek = dowMap[parts.weekday] ?? now.getDay();
  return { dateStr, hhmm, dayOfWeek };
}

function dateBoundsBR(dateStr: string, days = 1): { start: Date; end: Date } {
  const safeDays = Math.min(Math.max(days || 1, 1), 30);
  // Brasil está em UTC-3 (sem horário de verão desde 2019)
  const end = new Date(`${dateStr}T23:59:59.999-03:00`);
  const start = new Date(`${dateStr}T00:00:00.000-03:00`);
  if (safeDays > 1) {
    start.setTime(start.getTime() - (safeDays - 1) * 24 * 60 * 60 * 1000);
  }
  return { start, end };
}

export async function getDailyDigestConfig(): Promise<DailyDigestConfig> {
  try {
    const raw = await getSetting("daily_digest_config");
    if (raw) {
      const p = JSON.parse(raw);
      const phones = Array.isArray(p.phones)
        ? p.phones.map((s: any) => String(s || "").replace(/\D/g, "")).filter((s: string) => s.length >= 10)
        : [];
      return {
        enabled: !!p.enabled,
        hour: typeof p.hour === "string" && /^\d{2}:\d{2}$/.test(p.hour) ? p.hour : "17:00",
        phones,
        includeWeekends: !!p.includeWeekends,
        lastSentDate: typeof p.lastSentDate === "string" ? p.lastSentDate : undefined,
      };
    }
  } catch { /* fallback defaults */ }
  return { ...DEFAULT_DIGEST_CONFIG };
}

export async function saveDailyDigestConfig(patch: Partial<DailyDigestConfig>, userId?: number): Promise<DailyDigestConfig> {
  const current = await getDailyDigestConfig();
  const phones = patch.phones !== undefined
    ? patch.phones.map((s) => String(s || "").replace(/\D/g, "")).filter((s) => s.length >= 10)
    : current.phones;
  const next: DailyDigestConfig = {
    enabled: patch.enabled !== undefined ? !!patch.enabled : current.enabled,
    hour: patch.hour && /^\d{2}:\d{2}$/.test(patch.hour) ? patch.hour : current.hour,
    phones,
    includeWeekends: patch.includeWeekends !== undefined ? !!patch.includeWeekends : current.includeWeekends,
    lastSentDate: patch.lastSentDate !== undefined ? patch.lastSentDate : current.lastSentDate,
  };
  await upsertSetting("daily_digest_config", JSON.stringify(next), userId);
  return next;
}

export async function buildDailySellerDigest(opts?: {
  date?: string;
  days?: number;
  onlyMemberId?: number | null;
  allowedSources?: string[] | null;
}): Promise<DailyDigestResult> {
  const { dateStr: todayBR } = nowBrazilParts();
  const targetDate = opts?.date && /^\d{4}-\d{2}-\d{2}$/.test(opts.date) ? opts.date : todayBR;
  const days = Math.min(Math.max(opts?.days ?? 1, 1), 30);
  const { start, end } = dateBoundsBR(targetDate, days);
  const startMs = start.getTime();
  const endMs = end.getTime();

  const fmtDateBR = (iso: string) => {
    const [y, m, d] = iso.split("-");
    return `${d}/${m}/${y}`;
  };
  const periodLabel = days === 1
    ? (targetDate === todayBR ? `Hoje (${fmtDateBR(targetDate)})` : fmtDateBR(targetDate))
    : `Últimos ${days} dias (até ${fmtDateBR(targetDate)})`;

  const empty: DailyDigestResult = {
    date: targetDate,
    days,
    periodLabel,
    generatedAt: new Date().toISOString(),
    totals: {
      totalActive: 0, newCount: 0, unansweredCount: 0, hotCount: 0,
      visitedCount: 0, creditApprovedCount: 0, wonCount: 0, lostCount: 0,
    },
    sellers: [],
    unassigned: null,
  };

  const db = await getDb();
  if (!db) return empty;

  const {
    leads: leadsTable,
    conversations: convsTable,
    conversationInsights,
    teamMembers,
    whatsappNumbers,
    zernioInstances,
    evolutionInstances,
    vehicles: vehiclesTable,
  } = await import("../drizzle/schema");
  const { eq, and, gte, lte, or, inArray, desc, sql } = await import("drizzle-orm");

  // 1) Conversas movimentadas no período (para pegar leads que trocaram mensagem no dia)
  const activeConvs = await db.select({
    id: convsTable.id,
    leadId: convsTable.leadId,
    phone: convsTable.phone,
    contactName: convsTable.contactName,
    channel: convsTable.channel,
    instanceName: convsTable.instanceName,
    assignedTo: convsTable.assignedTo,
    lastMessageAt: convsTable.lastMessageAt,
    lastCustomerMessageAt: convsTable.lastCustomerMessageAt,
  }).from(convsTable)
    .where(and(
      gte(convsTable.lastMessageAt, startMs),
      lte(convsTable.lastMessageAt, endMs),
      eq(convsTable.archived, false),
    ))
    .orderBy(desc(convsTable.lastMessageAt))
    .limit(600);

  const convLeadIds = Array.from(new Set(activeConvs.map((c) => c.leadId).filter((x): x is number => typeof x === "number")));
  const convIdsFromMsg = activeConvs.map((c) => c.id);

  // 2) Leads atualizados/criados no período OU vinculados às conversas movimentadas no período
  const leadConds: any[] = [
    and(gte(leadsTable.updatedAt, start), lte(leadsTable.updatedAt, end)),
    and(gte(leadsTable.createdAt, start), lte(leadsTable.createdAt, end)),
  ];
  if (convLeadIds.length > 0) leadConds.push(inArray(leadsTable.id, convLeadIds));
  if (convIdsFromMsg.length > 0) leadConds.push(inArray(leadsTable.conversationId, convIdsFromMsg));

  const periodLeads = await db.select().from(leadsTable)
    .where(and(eq(leadsTable.isLead, true), or(...leadConds)!))
    .orderBy(desc(leadsTable.updatedAt))
    .limit(500);

  if (periodLeads.length === 0) return empty;

  const leadIds = periodLeads.map((l) => l.id);
  const directConvIds = periodLeads.map((l) => l.conversationId);

  // Carrega todas as conversas associadas a esses leads + metadados de instâncias e vendedores
  const [allLeadConvs, members, officialNums, zernioNums, evoNums] = await Promise.all([
    db.select({
      id: convsTable.id,
      leadId: convsTable.leadId,
      phone: convsTable.phone,
      contactName: convsTable.contactName,
      channel: convsTable.channel,
      instanceName: convsTable.instanceName,
      assignedTo: convsTable.assignedTo,
      lastMessageAt: convsTable.lastMessageAt,
      lastCustomerMessageAt: convsTable.lastCustomerMessageAt,
    }).from(convsTable).where(or(inArray(convsTable.leadId, leadIds), inArray(convsTable.id, directConvIds))!),
    db.select().from(teamMembers),
    db.select().from(whatsappNumbers).catch(() => [] as any[]),
    db.select().from(zernioInstances).catch(() => [] as any[]),
    db.select().from(evolutionInstances).catch(() => [] as any[]),
  ]);

  const memberById = new Map<number, any>(members.map((m) => [m.id, m]));
  const officialByPnid = new Map<string, any>(officialNums.map((n: any) => [String(n.phoneNumberId), n]));
  const zernioByAcc = new Map<string, any>(zernioNums.map((z: any) => [String(z.accountId), z]));
  const evoByName = new Map<string, any>(evoNums.map((e: any) => [String(e.instanceName), e]));

  // Última conversa de cada lead
  const recentConvByLead = new Map<number, any>();
  const convById = new Map<number, any>();
  for (const c of allLeadConvs) {
    convById.set(c.id, c);
    if (c.leadId != null) {
      const cur = recentConvByLead.get(c.leadId);
      if (!cur || Number(c.lastMessageAt || 0) > Number(cur.lastMessageAt || 0)) {
        recentConvByLead.set(c.leadId, c);
      }
    }
  }

  // Veículos vinculados + insights de IA + última mensagem (DISTINCT ON) em paralelo
  const vehIds = Array.from(new Set(periodLeads.map((l) => l.vehicleId).filter((x): x is number => typeof x === "number")));
  const relevantConvIds = Array.from(new Set(
    periodLeads.map((l) => recentConvByLead.get(l.id)?.id || l.conversationId).filter(Boolean)
  ));

  const [vehRows, insightRows, lastMsgRes] = await Promise.all([
    vehIds.length ? db.select({ id: vehiclesTable.id, brand: vehiclesTable.brand, model: vehiclesTable.model, year: vehiclesTable.year }).from(vehiclesTable).where(inArray(vehiclesTable.id, vehIds)) : Promise.resolve([]),
    relevantConvIds.length ? db.select().from(conversationInsights).where(inArray(conversationInsights.conversationId, relevantConvIds)) : Promise.resolve([]),
    relevantConvIds.length
      ? db.execute(sql`
          SELECT DISTINCT ON ("conversationId") "conversationId", "senderType", "createdAt"
          FROM messages
          WHERE "conversationId" IN (${sql.join(relevantConvIds.map((id) => sql`${id}`), sql`, `)})
            AND "senderType" <> 'internal'
          ORDER BY "conversationId", id DESC
        `).catch(() => [])
      : Promise.resolve([]),
  ]);

  const vehById = new Map<number, any>(vehRows.map((v: any) => [v.id, v]));
  const insightByConv = new Map<number, any>(insightRows.map((r: any) => [r.conversationId, r]));
  const lastMsgRows: any[] = Array.isArray(lastMsgRes) ? lastMsgRes : ((lastMsgRes as any)?.rows || []);
  const lastSenderByConv = new Map<number, { senderType: string; createdAt: Date }>();
  for (const r of lastMsgRows) {
    lastSenderByConv.set(Number(r.conversationId), { senderType: r.senderType, createdAt: new Date(r.createdAt) });
  }

  const groups = new Map<string, DigestSellerGroup>();
  const ensureGroup = (
    key: string,
    sellerId: number | null,
    sellerName: string,
    channelType?: string,
    instancePhone?: string | null,
  ): DigestSellerGroup => {
    let g = groups.get(key);
    if (!g) {
      g = {
        sellerKey: key,
        sellerId,
        sellerName,
        channelType,
        instancePhone: instancePhone || null,
        totalActive: 0,
        newCount: 0,
        unansweredCount: 0,
        maxWaitMinutes: null,
        hotCount: 0,
        negotiatingCount: 0,
        visitedCount: 0,
        creditApprovedCount: 0,
        wonCount: 0,
        lostCount: 0,
        leads: [],
      };
      groups.set(key, g);
    }
    return g;
  };

  const allowedSet = opts?.allowedSources ? new Set(opts.allowedSources) : null;
  const nowMs = Date.now();
  const totals = { ...empty.totals };

  for (const lead of periodLeads) {
    const conv = recentConvByLead.get(lead.id) || convById.get(lead.conversationId) || null;
    const convId = conv?.id || lead.conversationId;

    // Resolve INSTÂNCIA (cada instância = um vendedor / canal de atendimento)
    let instanceKey = "matriz";
    let instanceLabel = "WhatsApp Matriz";
    let channelType = "Matriz";
    let instancePhone: string | null = null;
    let linkedMemberId: number | null = lead.ownerId ?? conv?.assignedTo ?? null;

    if (conv) {
      if (conv.channel === "whatsapp" && conv.instanceName) {
        const pnid = String(conv.instanceName);
        const rec = officialByPnid.get(pnid);
        instanceKey = `official:${pnid}`;
        instanceLabel = rec?.displayName || rec?.phoneDisplay || pnid;
        channelType = rec?.mode === "agent_v2" ? "Recepção IA" : "Oficial";
        instancePhone = rec?.phoneDisplay || null;
        if (rec?.assignedUserId) linkedMemberId = rec.assignedUserId;
      } else if (conv.channel === "zernio" && conv.instanceName) {
        const acc = String(conv.instanceName);
        const rec = zernioByAcc.get(acc);
        instanceKey = `zernio:${acc}`;
        instanceLabel = rec?.displayName || rec?.phone || "Recepção";
        channelType = "Zernio";
        instancePhone = rec?.phone || null;
      } else if (conv.channel === "evolution" && conv.instanceName) {
        const ename = String(conv.instanceName);
        const rec = evoByName.get(ename);
        instanceKey = ename;
        instanceLabel = rec?.displayName || ename;
        channelType = "Evolution";
        instancePhone = rec?.phone || null;
      } else if (conv.channel === "instagram") {
        instanceKey = conv.instanceName ? `ig:${conv.instanceName}` : "instagram";
        instanceLabel = "Instagram";
        channelType = "Instagram";
      } else if (conv.channel === "facebook") {
        instanceKey = "facebook";
        instanceLabel = "Facebook";
        channelType = "Facebook";
      } else {
        instanceKey = "matriz";
        instanceLabel = "WhatsApp Matriz";
        channelType = "Matriz";
      }
    }

    // Escopo de vendedor logado: enxerga apenas suas instâncias (ou leads atribuídos a ele)
    if (allowedSet) {
      const inAllowedSource = allowedSet.has(instanceKey) || (conv?.channel === "instagram" && allowedSet.has("instagram"));
      const isOwner = opts?.onlyMemberId != null && linkedMemberId === opts.onlyMemberId;
      if (!inAllowedSource && !isOwner) continue;
    } else if (opts?.onlyMemberId && linkedMemberId !== opts.onlyMemberId) {
      continue;
    }

    const member = linkedMemberId ? memberById.get(linkedMemberId) : null;
    const lastMsg = lastSenderByConv.get(convId);
    const closedOrLost = lead.funnelStatus === "fechado" || lead.funnelStatus === "perdido";
    const unanswered = !closedOrLost && lastMsg?.senderType === "customer";
    let waitingMinutes: number | null = null;
    if (unanswered) {
      const since = Number(conv?.lastCustomerMessageAt || 0) || Number(conv?.lastMessageAt || 0) || (lastMsg?.createdAt ? lastMsg.createdAt.getTime() : 0);
      if (since > 0) waitingMinutes = Math.max(1, Math.round((nowMs - since) / 60000));
    }

    const insight = insightByConv.get(convId);
    const veh = lead.vehicleId ? vehById.get(lead.vehicleId) : null;
    const vehicleLabel = veh
      ? `${veh.brand} ${veh.model}${veh.year ? ` ${veh.year}` : ""}`
      : (lead.vehicleInterest || insight?.vehicleInterest || null);

    const origin = (lead as any).ctwaId
      ? "Meta Ads"
      : (lead as any).metaLeadId
        ? "Lead Ads"
        : (lead as any).utmSource
          ? String((lead as any).utmSource)
          : "Orgânico";

    const isNewInPeriod = Boolean(lead.createdAt && lead.createdAt.getTime() >= startMs && lead.createdAt.getTime() <= endMs);
    const isHot = lead.temperature === "quente" || lead.temperature === "muito_quente";

    const item: DigestLeadItem = {
      leadId: lead.id,
      conversationId: convId,
      name: lead.name || conv?.contactName || lead.phone,
      phone: lead.phone,
      vehicle: vehicleLabel,
      funnelStatus: lead.funnelStatus || "novo",
      temperature: lead.temperature || "frio",
      unanswered,
      waitingMinutes,
      visitedStore: !!lead.visitedStore,
      creditApproved: lead.creditApproved || null,
      quality: (lead as any).quality || null,
      origin,
      summary: (insight?.summary || lead.notes || null) ? String(insight?.summary || lead.notes).replace(/\s+/g, " ").trim().slice(0, 180) : null,
      nextAction: insight?.nextAction ? String(insight.nextAction).trim().slice(0, 140) : null,
      instanceKey,
      instanceLabel,
      lastMessageAt: conv?.lastMessageAt ? Number(conv.lastMessageAt) : null,
      isNewInPeriod,
    };

    const g = ensureGroup(instanceKey, member?.id ?? null, instanceLabel, channelType, instancePhone);
    g.totalActive += 1;
    if (isNewInPeriod) { g.newCount += 1; totals.newCount += 1; }
    if (unanswered) {
      g.unansweredCount += 1;
      totals.unansweredCount += 1;
      if (waitingMinutes != null && (g.maxWaitMinutes == null || waitingMinutes > g.maxWaitMinutes)) {
        g.maxWaitMinutes = waitingMinutes;
      }
    }
    if (isHot) { g.hotCount += 1; totals.hotCount += 1; }
    if (lead.funnelStatus === "negociando") g.negotiatingCount += 1;
    if (lead.visitedStore) { g.visitedCount += 1; totals.visitedCount += 1; }
    if (lead.creditApproved === "sim") { g.creditApprovedCount += 1; totals.creditApprovedCount += 1; }
    if (lead.funnelStatus === "fechado") { g.wonCount += 1; totals.wonCount += 1; }
    if (lead.funnelStatus === "perdido") { g.lostCount += 1; totals.lostCount += 1; }
    totals.totalActive += 1;
    g.leads.push(item);
  }

  const tempRank: Record<string, number> = { muito_quente: 4, quente: 3, morno: 2, frio: 1 };
  const sortLeads = (arr: DigestLeadItem[]) =>
    arr.sort((a, b) => {
      if (a.unanswered !== b.unanswered) return a.unanswered ? -1 : 1;
      if (a.unanswered && b.unanswered) return (b.waitingMinutes || 0) - (a.waitingMinutes || 0);
      const tr = (tempRank[b.temperature] || 0) - (tempRank[a.temperature] || 0);
      if (tr !== 0) return tr;
      return (b.lastMessageAt || 0) - (a.lastMessageAt || 0);
    });

  let unassigned: DigestSellerGroup | null = null;
  const sellers: DigestSellerGroup[] = [];
  for (const g of Array.from(groups.values())) {
    sortLeads(g.leads);
    if (g.sellerKey === "__unassigned__") unassigned = g;
    else sellers.push(g);
  }
  sellers.sort((a, b) => b.totalActive - a.totalActive || b.unansweredCount - a.unansweredCount);

  return {
    date: targetDate,
    days,
    periodLabel,
    generatedAt: new Date().toISOString(),
    totals,
    sellers,
    unassigned,
  };
}

function fmtWait(min: number | null): string {
  if (!min) return "";
  if (min < 60) return `${min}min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h${m}m` : `${h}h`;
}

const FUNNEL_PT: Record<string, string> = {
  novo: "Novo",
  interesse_definido: "Interesse",
  pagamento_definido: "Pagamento",
  dados_pessoais: "Dados",
  dados_troca: "Troca",
  encaminhado_vendedor: "Com vendedor",
  negociando: "Negociando",
  fechado: "Fechado",
  perdido: "Perdido",
};

/** Formata o Resumo Diário em texto enxuto e legível para envio no WhatsApp. */
export function formatDailyDigestForWhatsApp(d: DailyDigestResult): string {
  const lines: string[] = [];
  lines.push(`📊 *RESUMO DIÁRIO DE LEADS — AUTO INOVA*`);
  lines.push(`📅 ${d.periodLabel}`);
  lines.push("");
  lines.push(`*Placar Geral:*`);
  lines.push(
    `• Movimentados: *${d.totals.totalActive}* (${d.totals.newCount} novos)\n` +
    `• Aguardando resposta: *${d.totals.unansweredCount}*\n` +
    `• Quentes: *${d.totals.hotCount}* · Visitas: *${d.totals.visitedCount}* · Crédito OK: *${d.totals.creditApprovedCount}*\n` +
    `• Fechados: *${d.totals.wonCount}* · Perdidos: *${d.totals.lostCount}*`
  );

  for (const s of d.sellers) {
    lines.push("");
    const waitTxt = s.unansweredCount > 0 ? ` | ⚠️ ${s.unansweredCount} sem resp.${s.maxWaitMinutes ? ` (máx ${fmtWait(s.maxWaitMinutes)})` : ""}` : " | ✅ em dia";
    lines.push(`📱 *${s.sellerName}* — ${s.totalActive} lead(s)${waitTxt}`);
    const extras: string[] = [];
    if (s.hotCount) extras.push(`🔥 ${s.hotCount} quente(s)`);
    if (s.visitedCount) extras.push(`🏪 ${s.visitedCount} visita(s)`);
    if (s.creditApprovedCount) extras.push(`💳 ${s.creditApprovedCount} crédito`);
    if (s.wonCount) extras.push(`🏆 ${s.wonCount} fechado(s)`);
    if (extras.length) lines.push(`   ${extras.join(" · ")}`);

    // Top 4 leads prioritários do vendedor (sem resposta e quentes primeiro)
    for (const l of s.leads.slice(0, 4)) {
      const flag = l.unanswered ? `⏳${fmtWait(l.waitingMinutes)}` : l.temperature === "muito_quente" ? "🔥🔥" : l.temperature === "quente" ? "🔥" : "•";
      const carro = l.vehicle ? ` — ${l.vehicle}` : "";
      const etapa = FUNNEL_PT[l.funnelStatus] || l.funnelStatus;
      lines.push(`   ${flag} *${l.name}*${carro} (${etapa})`);
      if (l.nextAction) lines.push(`      ↳ ${l.nextAction.slice(0, 95)}`);
      else if (l.summary) lines.push(`      ↳ ${l.summary.slice(0, 95)}`);
    }
    if (s.leads.length > 4) {
      lines.push(`   _+ ${s.leads.length - 4} outro(s) lead(s) no CRM_`);
    }
  }

  if (d.unassigned && d.unassigned.totalActive > 0) {
    lines.push("");
    lines.push(`🤖 *Sem vendedor / Fila da IA:* ${d.unassigned.totalActive} lead(s) (${d.unassigned.unansweredCount} sem resposta)`);
  }

  const text = lines.join("\n").trim();
  // WhatsApp suporta até 4096 chars por mensagem de texto
  return text.length > 3900 ? text.slice(0, 3860) + "\n\n_(resumo completo disponível no CRM)_" : text;
}

/** Envia uma mensagem de texto pelo melhor canal disponível (Evolution → Oficial ativo → Matriz). */
async function sendDigestMessage(phone: string, text: string): Promise<{ success: boolean; error?: string }> {
  const digits = phone.replace(/\D/g, "");
  const target = digits.length >= 10 && digits.length <= 11 ? `55${digits}` : digits;

  // 1) Evolution de notificação, se configurada (sem janela de 24h)
  try {
    const evoInstance = await getSetting("seller_notify_evolution_instance");
    if (evoInstance) {
      const { evolutionSendText } = await import("./evolutionService");
      await evolutionSendText(evoInstance, target, text);
      return { success: true };
    }
  } catch (e: any) {
    console.warn("[DailyDigest] Evolution falhou, tentando número oficial:", e?.message);
  }

  // 2) Número oficial configurado para notificações ou primeiro número oficial ativo
  try {
    const notifyPnid = await getSetting("seller_notify_phone_number_id");
    const { listWhatsappNumbers, sendTextFromNumber } = await import("./whatsappMultiNumber");
    const nums = await listWhatsappNumbers();
    const chosen = (notifyPnid && nums.find((n: any) => n.phoneNumberId === notifyPnid && n.isActive))
      || nums.find((n: any) => n.isActive);
    if (chosen) {
      const res = await sendTextFromNumber(chosen.phoneNumberId, target, text);
      if (res?.success) return { success: true };
    }
  } catch (e: any) {
    console.warn("[DailyDigest] Oficial falhou, tentando Matriz:", e?.message);
  }

  // 3) Fallback: Matriz .env
  try {
    const { sendTextMessage, isConfigured } = await import("./whatsapp");
    if (isConfigured()) {
      const res = await sendTextMessage(target, text);
      if (res?.success) return { success: true };
      return { success: false, error: res?.error || "Falha ao enviar via Matriz" };
    }
  } catch (e: any) {
    return { success: false, error: e?.message || "Erro ao enviar" };
  }

  return { success: false, error: "Nenhum canal WhatsApp ativo para envio" };
}

export async function sendDailyDigestNow(opts?: { phone?: string; date?: string }): Promise<{ sent: number; failed: number; preview: string; errors: string[] }> {
  const cfg = await getDailyDigestConfig();
  const phones = opts?.phone
    ? [opts.phone.replace(/\D/g, "")].filter((p) => p.length >= 10)
    : cfg.phones;

  const digest = await buildDailySellerDigest({ date: opts?.date, days: 1 });
  const text = formatDailyDigestForWhatsApp(digest);

  if (phones.length === 0) {
    return { sent: 0, failed: 0, preview: text, errors: ["Nenhum telefone configurado para receber o resumo."] };
  }

  let sent = 0;
  let failed = 0;
  const errors: string[] = [];
  for (const ph of phones) {
    const res = await sendDigestMessage(ph, text);
    if (res.success) sent++;
    else {
      failed++;
      errors.push(`${ph}: ${res.error || "erro"}`);
    }
  }
  return { sent, failed, preview: text, errors };
}

let digestTimer: ReturnType<typeof setInterval> | null = null;

/** Job agendado: checa a cada 5 min e envia o resumo diário no horário configurado (padrão 17:00 BRT). */
export function startDailyDigestJob(): void {
  if (digestTimer) return;
  const tick = () => {
    void withJobLock("daily_digest", async () => {
      const cfg = await getDailyDigestConfig();
      if (!cfg.enabled || cfg.phones.length === 0) return;

      const { dateStr, hhmm, dayOfWeek } = nowBrazilParts();
      if (!cfg.includeWeekends && (dayOfWeek === 0 || dayOfWeek === 6)) return;
      if (cfg.lastSentDate === dateStr) return;
      if (hhmm < cfg.hour) return;

      console.log(`[DailyDigest] Disparando resumo diário (${dateStr} ${hhmm}) para ${cfg.phones.length} telefone(s)...`);
      const res = await sendDailyDigestNow({ date: dateStr });
      if (res.sent > 0) {
        await saveDailyDigestConfig({ lastSentDate: dateStr });
        console.log(`[DailyDigest] Resumo enviado com sucesso (${res.sent} ok, ${res.failed} falhas).`);
      } else {
        console.warn(`[DailyDigest] Falha no envio automático:`, res.errors);
      }
    }).catch((err) => console.error("[DailyDigest] erro no job:", err));
  };

  // Checa 60s após o boot e a cada 5 minutos
  setTimeout(tick, 60 * 1000);
  digestTimer = setInterval(tick, 5 * 60 * 1000);
}
