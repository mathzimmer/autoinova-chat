// ── Contacts Router (extraído de routers.ts no PR #10 — só move) ────────────
import { z } from "zod";
import { and, desc, eq, ilike, inArray, isNull, like, ne, or } from "drizzle-orm";
import { protectedProcedure, adminProcedure, router } from "../_core/trpc";
import {
  getDb, listContacts, exportContacts, getContactById, getContactByPhone, createContact, updateContact,
  deleteContact, bulkCreateContacts, getAllContactTags,
  createTemplateSend, listTemplateSends, getSetting, upsertSetting,
} from "../db";
import { normalizePhone, phoneVariations } from "../phoneNormalize";
import { sendWhatsAppTemplate } from "../whatsappTemplates";
import {
  loadInstanceCatalog,
  canonicalInstanceKey,
  resolveConversationInstance,
  resolveStoredInstanceKey,
  listAllInstanceOptions,
} from "../instanceNames";

export const contactsRouter = router({
  /** Lista todas as instâncias cadastradas com seus nomes salvos (para filtros e iniciar conversa) */
  instances: protectedProcedure.query(async () => {
    const db = await getDb();
    if (!db) return [];
    const catalog = await loadInstanceCatalog(db);
    return listAllInstanceOptions(catalog);
  }),

  /** Busca leve para o picker de nova conversa — nome OU número, case-insensitive */
  search: protectedProcedure
    .input(z.object({ q: z.string().min(1).max(100) }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) return [];
      const { contacts } = await import("../../drizzle/schema");
      const { ilike, like: likeOp, or: orOp, and: andOp, eq, desc } = await import("drizzle-orm");
      const term = `%${input.q.trim()}%`;
      const digits = input.q.replace(/\D/g, "");
      const nameCond = ilike(contacts.name, term);
      const cond = digits.length >= 3
        ? orOp(nameCond, likeOp(contacts.phone, `%${digits}%`))!
        : nameCond;
      const rows = await db.select({ id: contacts.id, name: contacts.name, phone: contacts.phone })
        .from(contacts)
        .where(andOp(eq(contacts.isActive, true), cond))
        .orderBy(desc(contacts.createdAt))
        .limit(10);
      return rows;
    }),

  /** Contadores reais da agenda de contatos (Total, Leads, Clientes, Perdidos p/ repescagem) */
  stats: adminProcedure.query(async () => {
    const db = await getDb();
    if (!db) return { total: 0, leads: 0, clientes: 0, lostLeads: 0 };
    const { contacts: contactsTable, leads: leadsTable } = await import("../../drizzle/schema");
    const { sql: sqlOp, eq: eqOp, and: andOp } = await import("drizzle-orm");
    const [byKind, lostRows] = await Promise.all([
      db.select({ kind: contactsTable.kind, cnt: sqlOp<number>`count(*)` })
        .from(contactsTable)
        .where(eqOp(contactsTable.isActive, true))
        .groupBy(contactsTable.kind),
      db.select({ cnt: sqlOp<number>`count(*)` })
        .from(leadsTable)
        .where(andOp(eqOp(leadsTable.isLead, true), eqOp(leadsTable.funnelStatus, "perdido" as any))),
    ]);
    let total = 0, leadsCount = 0, clientesCount = 0;
    for (const r of byKind) {
      const n = Number(r.cnt || 0);
      total += n;
      if (r.kind === "cliente") clientesCount += n;
      else if (r.kind === "lead") leadsCount += n;
    }
    return { total, leads: leadsCount, clientes: clientesCount, lostLeads: Number(lostRows[0]?.cnt || 0) };
  }),

  /** Exporta os contatos (respeitando os filtros atuais) já formatados para planilha. */
  exportRows: adminProcedure
    .input(z.object({
      search: z.string().optional(),
      tag: z.string().optional(),
      source: z.string().optional(),
      kind: z.string().optional(),
      createdByInstance: z.string().optional(),
      funnelStatus: z.string().optional(),
      campaignParticipant: z.boolean().optional(),
    }).optional())
    .query(async ({ input }) => {
      const FUNNEL: Record<string, string> = {
        novo: "Novo", interesse_definido: "Interesse definido", pagamento_definido: "Pagamento definido",
        dados_pessoais: "Dados pessoais", dados_troca: "Dados da troca", encaminhado_vendedor: "Encaminhado ao vendedor",
        negociando: "Negociando", fechado: "Fechado (ganho)", perdido: "Perdido",
      };
      const LOSS: Record<string, string> = {
        credito_reprovado: "Crédito reprovado", troca_avaliacao_baixa: "Troca abaixo", comprou_concorrente: "Comprou concorrente",
        vai_pensar: "Vai pensar", preco_alto: "Preço alto", nao_tinha_o_carro: "Não tinha o carro", sumiu: "Sumiu", outro: "Outro",
      };
      const DEAL: Record<string, string> = { venda: "Venda", compra: "Compra", consignacao: "Consignação" };
      const TEMP: Record<string, string> = { quente: "Quente", morno: "Morno", frio: "Frio" };
      const CRED: Record<string, string> = { sim: "Aprovado", nao: "Reprovado" };
      const fmtPhone = (p?: string | null) => {
        const d = String(p || "").replace(/\D/g, "");
        if (!d) return "";
        const n = d.startsWith("55") && d.length > 11 ? d.slice(2) : d;
        if (n.length === 11) return `(${n.slice(0, 2)}) ${n.slice(2, 7)}-${n.slice(7)}`;
        if (n.length === 10) return `(${n.slice(0, 2)}) ${n.slice(2, 6)}-${n.slice(6)}`;
        return n;
      };
      const fmtDate = (d?: Date | string | null) => {
        if (!d) return "";
        const dt = new Date(d);
        return isNaN(dt.getTime()) ? "" : dt.toLocaleDateString("pt-BR");
      };
      const rows = await exportContacts(input || {});
      return rows.map((c: any) => ({
        Nome: c.name || "",
        Telefone: fmtPhone(c.phone),
        Email: c.email || "",
        CPF: c.cpf || "",
        Nascimento: c.birthDate || "",
        Cidade: c.city || "",
        Endereço: c.address || "",
        Tipo: c.kind === "cliente" ? "Cliente" : c.kind === "lead" ? "Lead" : (c.kind || ""),
        Etapa: FUNNEL[c.leadFunnelStatus] || c.leadFunnelStatus || "",
        Temperatura: TEMP[c.leadTemperature] || c.leadTemperature || "",
        "Veículo de interesse": c.leadVehicleInterest || "",
        Crédito: CRED[c.creditApproved] || "",
        "Último resultado": DEAL[c.lastDealType] || "",
        "Motivo da perda": LOSS[c.lastLossReason] || "",
        "Veículo comprado": c.purchasedVehicle || "",
        "Valor do negócio": c.lastDealValue ? Number(c.lastDealValue) : "",
        Origem: c.source || "",
        Instância: c.createdByInstance || "",
        Tags: Array.isArray(c.tags) ? c.tags.join(", ") : "",
        Observações: c.notes || "",
        "Criado em": fmtDate(c.createdAt),
      }));
    }),

  list: adminProcedure
    .input(z.object({
      search: z.string().optional(),
      tag: z.string().optional(),
      source: z.string().optional(),
      kind: z.string().optional(), // lead | cliente | custom
      createdByInstance: z.string().optional(), // "matriz" ou nome da instância
      funnelStatus: z.string().optional(), // filtro integrado ao funil de leads (ex: "perdido", "fechado")
      limit: z.number().optional(),
      offset: z.number().optional(),
      campaignParticipant: z.boolean().optional(),
    }).optional())
    .query(async ({ input }) => {
      const result = await listContacts(input || {});
      const rows = (result as any).contacts || [];
      if (rows.length === 0) return result;

      // Enriquece cada contato com:
      // 1) originInstance (por onde entrou — sempre com nome salvo da instância)
      // 2) talkedInstances (TODAS as instâncias que conversaram em ordem cronológica, com nomes salvos)
      // 3) acquisitionOrigin (Meta Ads, Lead Ads, UTM, se houver no lead)
      // 4) dados vivos do Lead vinculado (etapa do funil, temperatura, veículo de interesse, reativações)
      // 5) lastConversation (última conversa em qualquer canal, com nome salvo da instância)
      try {
        const db = await getDb();
        if (db) {
          const { conversations: convTable, leads: leadsTable } = await import("../../drizzle/schema");
          const { inArray, asc } = await import("drizzle-orm");
          const catalog = await loadInstanceCatalog(db);

          const expandedPhones = new Set<string>();
          const contactNormKey = new Map<number, string>();
          for (const c of rows) {
            if (!c.phone) continue;
            const norm = normalizePhone(c.phone) || String(c.phone).replace(/\D/g, "");
            contactNormKey.set(c.id, norm);
            expandedPhones.add(c.phone);
            for (const v of phoneVariations(c.phone)) expandedPhones.add(v);
          }

          const phoneArr = Array.from(expandedPhones);
          const [convs, leadRows] = await Promise.all([
            phoneArr.length > 0
              ? db.select({
                  id: convTable.id,
                  phone: convTable.phone,
                  channel: convTable.channel,
                  instanceName: convTable.instanceName,
                  lastMessageAt: convTable.lastMessageAt,
                  lastMessagePreview: convTable.lastMessagePreview,
                  status: convTable.status,
                  createdAt: convTable.createdAt,
                }).from(convTable)
                  .where(inArray(convTable.phone, phoneArr))
                  .orderBy(asc(convTable.createdAt))
              : Promise.resolve([]),
            phoneArr.length > 0
              ? db.select({
                  id: leadsTable.id,
                  phone: leadsTable.phone,
                  funnelStatus: leadsTable.funnelStatus,
                  temperature: leadsTable.temperature,
                  vehicleInterest: leadsTable.vehicleInterest,
                  creditApproved: leadsTable.creditApproved,
                  reactivations: leadsTable.reactivations,
                  isLead: leadsTable.isLead,
                  ctwaId: leadsTable.ctwaId,
                  metaLeadId: leadsTable.metaLeadId,
                  gclid: leadsTable.gclid,
                  utmSource: leadsTable.utmSource,
                  utmCampaign: leadsTable.utmCampaign,
                  updatedAt: leadsTable.updatedAt,
                }).from(leadsTable)
                  .where(inArray(leadsTable.phone, phoneArr))
              : Promise.resolve([]),
          ]);

          const convsByNorm = new Map<string, any[]>();
          for (const cv of convs) {
            const norm = normalizePhone(cv.phone) || String(cv.phone || "").replace(/\D/g, "");
            if (!norm) continue;
            const arr = convsByNorm.get(norm) || [];
            arr.push(cv);
            convsByNorm.set(norm, arr);
          }

          const leadByNorm = new Map<string, any>();
          for (const ld of leadRows) {
            const norm = normalizePhone(ld.phone) || String(ld.phone || "").replace(/\D/g, "");
            if (!norm) continue;
            const prev = leadByNorm.get(norm);
            const score = (x: any) =>
              (x?.isLead ? 10 : 0) +
              (x?.ctwaId ? 3 : x?.metaLeadId ? 2 : x?.utmSource ? 1 : 0);
            if (!prev || score(ld) > score(prev) || (score(ld) === score(prev) && new Date(ld.updatedAt || 0).getTime() > new Date(prev.updatedAt || 0).getTime())) {
              leadByNorm.set(norm, ld);
            }
          }

          for (const c of rows) {
            const norm = contactNormKey.get(c.id) || "";
            const cConvs = convsByNorm.get(norm) || [];

            // Monta lista deduplicada (em ordem cronológica) de todas as instâncias que conversaram
            const talkedMap = new Map<string, {
              key: string;
              label: string;
              channelType: string;
              conversationId: number;
              firstAt: number;
              lastMessageAt: number | null;
            }>();
            let latestConv: any = null;

            for (const cv of cConvs) {
              const resolved = resolveConversationInstance(catalog, cv.channel, cv.instanceName);
              const firstAt = cv.createdAt ? new Date(cv.createdAt).getTime() : 0;
              const lastMsg = cv.lastMessageAt ? Number(cv.lastMessageAt) : null;
              const existing = talkedMap.get(resolved.key);
              if (!existing) {
                talkedMap.set(resolved.key, {
                  key: resolved.key,
                  label: resolved.label,
                  channelType: resolved.channelType,
                  conversationId: cv.id,
                  firstAt,
                  lastMessageAt: lastMsg,
                });
              } else if ((lastMsg || 0) >= (existing.lastMessageAt || 0)) {
                existing.conversationId = cv.id;
                existing.lastMessageAt = lastMsg;
              }
              if (!latestConv || (lastMsg || 0) > (Number(latestConv.lastMessageAt || 0))) {
                latestConv = { ...cv, _resolved: resolved };
              }
            }

            const talkedInstances = Array.from(talkedMap.values());
            const storedResolved = resolveStoredInstanceKey(catalog, c.createdByInstance, c.source);

            // Origem real: se foi Excel/Manual sem instância de entrada, mantém Planilha/Manual;
            // se veio via WhatsApp/conversas, a 1ª conversa cronológica é por onde o contato entrou.
            const originInstance =
              (c.source === "excel" || c.source === "manual") && !c.createdByInstance
                ? storedResolved
                : talkedInstances[0]
                  ? {
                      key: talkedInstances[0].key,
                      label: talkedInstances[0].label,
                      channelType: talkedInstances[0].channelType,
                    }
                  : storedResolved;

            const ld = leadByNorm.get(norm);
            const acquisitionOrigin = ld?.ctwaId
              ? "Meta Ads"
              : ld?.metaLeadId
                ? "Lead Ads"
                : ld?.gclid
                  ? "Google Ads"
                  : ld?.utmSource
                    ? String(ld.utmSource)
                    : null;

            c.originInstance = originInstance;
            c.originInstanceLabel = originInstance?.label || "WhatsApp Matriz";
            c.talkedInstances = talkedInstances;
            c.acquisitionOrigin = acquisitionOrigin;
            c.adTitle = ld?.utmCampaign || null;
            c.leadSummary = ld ? {
              leadId: ld.id,
              funnelStatus: ld.funnelStatus || "novo",
              temperature: ld.temperature || "frio",
              vehicleInterest: ld.vehicleInterest || null,
              creditApproved: ld.creditApproved || null,
              lossReason: (ld as any).lossReason || null,
              dealType: (ld as any).dealType || null,
              winPending: !!(ld as any).winPending,
              reactivations: ld.reactivations || 0,
            } : null;
            c.lastConversation = latestConv ? {
              conversationId: latestConv.id,
              lastMessageAt: latestConv.lastMessageAt,
              preview: latestConv.lastMessagePreview,
              status: latestConv.status,
              instanceLabel: latestConv._resolved?.label || null,
            } : null;
          }
        }
      } catch (err) {
        console.error("[Contacts.list] erro no enriquecimento:", err);
      }
      return result;
    }),

  getById: adminProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      return getContactById(input.id);
    }),

  create: adminProcedure
    .input(z.object({
      name: z.string().min(1),
      phone: z.string().min(1),
      email: z.string().optional(),
      tags: z.array(z.string()).optional(),
      notes: z.string().optional(),
      kind: z.string().max(40).default("lead"),
      createdByInstance: z.string().max(100).nullable().optional(),
      cpf: z.string().max(14).optional(),
      birthDate: z.string().max(10).optional(),
      address: z.string().max(500).optional(),
      city: z.string().max(100).optional(),
      purchasedVehicle: z.string().max(300).optional(),
      source: z.enum(["manual", "excel", "whatsapp", "lead"]).default("manual"),
    }))
    .mutation(async ({ input }) => {
      const existing = await getContactByPhone(input.phone);
      if (existing) throw new Error("Contato com este telefone já existe");
      return createContact(input);
    }),

  // Accessible by all authenticated users (vendors can save contacts from inbox)
  createFromInbox: protectedProcedure
    .input(z.object({
      name: z.string().min(1),
      phone: z.string().min(1),
      email: z.string().optional(),
      notes: z.string().optional(),
      conversationId: z.number().optional(),
      createdByInstance: z.string().max(100).nullable().optional(),
    }))
    .mutation(async ({ input }) => {
      const cleanPhone = input.phone.replace(/\D/g, "");
      let resolvedInstanceKey: string | null | undefined = input.createdByInstance;
      if (resolvedInstanceKey === undefined && input.conversationId) {
        try {
          const db = await getDb();
          if (db) {
            const { conversations: convTable } = await import("../../drizzle/schema");
            const conv = (await db.select({ channel: convTable.channel, instanceName: convTable.instanceName })
              .from(convTable).where(eq(convTable.id, input.conversationId)).limit(1))[0];
            if (conv) resolvedInstanceKey = canonicalInstanceKey(conv.channel, conv.instanceName);
          }
        } catch { /* não-crítico */ }
      }

      const existing = await getContactByPhone(cleanPhone);
      if (existing) {
        const patch: Record<string, any> = {};
        if (input.name && input.name !== existing.name) patch.name = input.name;
        if (!existing.createdByInstance && resolvedInstanceKey) patch.createdByInstance = resolvedInstanceKey;
        if (!existing.conversationId && input.conversationId) patch.conversationId = input.conversationId;
        if (Object.keys(patch).length > 0) await updateContact(existing.id, patch);
        return { ...existing, ...patch, updated: true };
      }
      const contact = await createContact({
        name: input.name,
        phone: cleanPhone,
        email: input.email,
        notes: input.notes,
        conversationId: input.conversationId,
        createdByInstance: resolvedInstanceKey ?? undefined,
        source: "whatsapp" as const,
      });
      return { ...contact, updated: false };
    }),

  // Accessible by all authenticated users (vendors can list contacts for lookup)
  listForInbox: protectedProcedure
    .input(z.object({ search: z.string().optional() }).optional())
    .query(async ({ input }) => {
      return listContacts({ search: input?.search, limit: 50 });
    }),

  update: adminProcedure
    .input(z.object({
      id: z.number(),
      name: z.string().optional(),
      phone: z.string().optional(),
      email: z.string().optional(),
      tags: z.array(z.string()).optional(),
      notes: z.string().optional(),
      kind: z.string().max(40).optional(),
      cpf: z.string().max(14).nullable().optional(),
      birthDate: z.string().max(10).nullable().optional(),
      address: z.string().max(500).nullable().optional(),
      city: z.string().max(100).nullable().optional(),
      purchasedVehicle: z.string().max(300).nullable().optional(),
      lastDealValue: z.number().nullable().optional(),
    }))
    .mutation(async ({ input }) => {
      const { id, ...data } = input;
      return updateContact(id, data);
    }),

  delete: adminProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      await deleteContact(input.id);
      return { success: true };
    }),

  bulkImport: adminProcedure
    .input(z.object({
      contacts: z.array(z.object({
        name: z.string().min(1),
        phone: z.string().min(1),
        email: z.string().optional(),
        tags: z.array(z.string()).optional(),
        notes: z.string().optional(),
        kind: z.enum(["lead", "cliente"]).optional(),
        cpf: z.string().max(14).optional(),
        birthDate: z.string().max(10).optional(),
        address: z.string().max(500).optional(),
        city: z.string().max(100).optional(),
        purchasedVehicle: z.string().max(300).optional(),
      })),
    }))
    .mutation(async ({ input }) => {
      const rows = input.contacts.map(c => ({ ...c, source: "excel" as const }));
      return bulkCreateContacts(rows);
    }),

  tags: adminProcedure.query(async () => {
    return getAllContactTags();
  }),

  // Diagnóstico de vínculos (DRY-RUN): só relata, não altera nada.
  reconcileDryRun: adminProcedure.query(async () => {
    const { dryRunReconcile } = await import("../reconcile");
    return dryRunReconcile();
  }),

  /**
   * Backfill: preenche e normaliza a origem (1ª instância cronológica) de contatos
   * cruzando telefone → TODAS as conversas (Oficial, Evolution, Zernio, Instagram, Matriz),
   * converte IDs legados nus (phoneNumberId) para `official:<id>`,
   * e sincroniza o vínculo Lead ↔ Contato (leadId + tag `lead_perdido` / cliente).
   */
  backfillInstances: adminProcedure.mutation(async () => {
    const db = await getDb();
    if (!db) throw new Error("Database not available");
    const { contacts: contactsTable, conversations: convTable, leads: leadsTable } = await import("../../drizzle/schema");
    const { eq, asc } = await import("drizzle-orm");
    const catalog = await loadInstanceCatalog(db);

    const [allContacts, allConvs, allLeads] = await Promise.all([
      db.select().from(contactsTable).where(eq(contactsTable.isActive, true)),
      db.select({
        id: convTable.id,
        phone: convTable.phone,
        channel: convTable.channel,
        instanceName: convTable.instanceName,
        createdAt: convTable.createdAt,
      }).from(convTable).orderBy(asc(convTable.createdAt)),
      db.select({
        id: leadsTable.id,
        phone: leadsTable.phone,
        funnelStatus: leadsTable.funnelStatus,
        isLead: leadsTable.isLead,
      }).from(leadsTable),
    ]);

    const firstConvByNorm = new Map<string, { channel: string | null; instanceName: string | null; id: number }>();
    for (const cv of allConvs) {
      const norm = normalizePhone(cv.phone) || String(cv.phone || "").replace(/\D/g, "");
      if (!norm || firstConvByNorm.has(norm)) continue;
      firstConvByNorm.set(norm, { channel: cv.channel, instanceName: cv.instanceName, id: cv.id });
    }

    const leadByNorm = new Map<string, { id: number; funnelStatus: string; isLead: boolean }>();
    for (const ld of allLeads) {
      const norm = normalizePhone(ld.phone) || String(ld.phone || "").replace(/\D/g, "");
      if (!norm) continue;
      const prev = leadByNorm.get(norm);
      if (!prev || (ld.isLead && !prev.isLead)) leadByNorm.set(norm, ld);
    }

    let matched = 0;
    let normalized = 0;
    let leadsSynced = 0;
    let matriz = 0;

    for (const c of allContacts) {
      const norm = normalizePhone(c.phone) || String(c.phone || "").replace(/\D/g, "");
      const firstConv = norm ? firstConvByNorm.get(norm) : undefined;
      const matchedLead = norm ? leadByNorm.get(norm) : undefined;
      const patch: Record<string, any> = {};

      // Normaliza chave legada (phoneNumberId numérico nu -> official:<pnid>)
      if (c.createdByInstance && !c.createdByInstance.startsWith("official:") && catalog.officialByPnid.has(c.createdByInstance)) {
        patch.createdByInstance = `official:${c.createdByInstance}`;
        normalized++;
      } else if (!c.createdByInstance && firstConv) {
        const key = canonicalInstanceKey(firstConv.channel, firstConv.instanceName);
        if (key) {
          patch.createdByInstance = key;
          if (!c.conversationId) patch.conversationId = firstConv.id;
          matched++;
        } else {
          matriz++;
        }
      } else if (!c.createdByInstance) {
        matriz++;
      }

      // Sincroniza vínculo com o Lead + tag automática `lead_perdido` / promoção `cliente`
      if (matchedLead && matchedLead.isLead) {
        if (c.leadId !== matchedLead.id) patch.leadId = matchedLead.id;
        const curTags = Array.isArray(c.tags) ? [...c.tags] : [];
        const tagSet = new Set(curTags);
        if (matchedLead.funnelStatus === "perdido") tagSet.add("lead_perdido");
        else tagSet.delete("lead_perdido");
        const nextTags = Array.from(tagSet);
        if (nextTags.length !== curTags.length || nextTags.some((t, i) => curTags[i] !== t)) {
          patch.tags = nextTags;
        }
        if (matchedLead.funnelStatus === "fechado" && c.kind !== "cliente") {
          patch.kind = "cliente";
        }
        if (patch.leadId || patch.tags || patch.kind) leadsSynced++;
      }

      if (Object.keys(patch).length > 0) {
        await db.update(contactsTable).set(patch).where(eq(contactsTable.id, c.id));
      }
    }
    return { total: allContacts.length, matched, normalized, leadsSynced, matriz };
  }),

  /** Tipos de contato customizados (além de lead/cliente) */
  kinds: protectedProcedure.query(async () => {
    const raw = await getSetting("contact_custom_kinds");
    let custom: string[] = [];
    try { custom = raw ? JSON.parse(raw) : []; } catch { custom = []; }
    return { builtin: ["lead", "cliente"], custom };
  }),

  addKind: adminProcedure
    .input(z.object({ name: z.string().min(1).max(40) }))
    .mutation(async ({ input }) => {
      const raw = await getSetting("contact_custom_kinds");
      let custom: string[] = [];
      try { custom = raw ? JSON.parse(raw) : []; } catch { custom = []; }
      const clean = input.name.trim().toLowerCase();
      if (["lead", "cliente"].includes(clean)) throw new Error("Esse tipo já existe");
      if (!custom.includes(clean)) custom.push(clean);
      await upsertSetting("contact_custom_kinds", JSON.stringify(custom));
      return { custom };
    }),

  removeKind: adminProcedure
    .input(z.object({ name: z.string() }))
    .mutation(async ({ input }) => {
      const raw = await getSetting("contact_custom_kinds");
      let custom: string[] = [];
      try { custom = raw ? JSON.parse(raw) : []; } catch { custom = []; }
      custom = custom.filter(k => k !== input.name.toLowerCase());
      await upsertSetting("contact_custom_kinds", JSON.stringify(custom));
      return { custom };
    }),

  // Send template to a single contact
  sendTemplate: adminProcedure
    .input(z.object({
      contactId: z.number(),
      phone: z.string(),
      templateName: z.string(),
      bodyParams: z.array(z.string()).default([]),
      language: z.string().default("pt_BR"),
    }))
    .mutation(async ({ input }) => {
      const result = await sendWhatsAppTemplate(
        input.phone,
        input.templateName,
        input.bodyParams,
        input.language
      );
      const sendId = await createTemplateSend({
        contactId: input.contactId,
        templateName: input.templateName,
        phone: input.phone,
        status: result.success ? "sent" : "failed",
        errorMessage: result.error || undefined,
      });
      if (!result.success) throw new Error(result.error ?? "Falha ao enviar template");
      return { success: true, sendId };
    }),

  // Send template to multiple contacts (bulk)
  sendTemplateBulk: adminProcedure
    .input(z.object({
      contactIds: z.array(z.number()),
      templateName: z.string(),
      bodyParams: z.array(z.string()).default([]),
      language: z.string().default("pt_BR"),
    }))
    .mutation(async ({ input }) => {
      let sent = 0;
      let failed = 0;
      for (const contactId of input.contactIds) {
        const contact = await getContactById(contactId);
        if (!contact) { failed++; continue; }
        try {
          const result = await sendWhatsAppTemplate(
            contact.phone,
            input.templateName,
            input.bodyParams,
            input.language
          );
          await createTemplateSend({
            contactId,
            templateName: input.templateName,
            phone: contact.phone,
            status: result.success ? "sent" : "failed",
            errorMessage: result.error || undefined,
          });
          if (result.success) sent++; else failed++;
          // Small delay between sends to avoid rate limiting
          await new Promise(r => setTimeout(r, 500));
        } catch {
          failed++;
        }
      }
      return { sent, failed, total: input.contactIds.length };
    }),

  // List template send history
  sendHistory: adminProcedure
    .input(z.object({
      contactId: z.number().optional(),
      templateName: z.string().optional(),
      limit: z.number().optional(),
    }).optional())
    .query(async ({ input }) => {
      return listTemplateSends(input || {});
    }),

  // Detect duplicate contacts by normalized phone
  findDuplicates: adminProcedure
    .query(async () => {
      const db = await getDb();
      if (!db) return [];
      const { contacts: contactsTable } = await import("../../drizzle/schema");
      const allContacts = await db.select().from(contactsTable).where(eq(contactsTable.isActive, true));

      // Group by normalized phone
      const groups = new Map<string, typeof allContacts>();
      for (const c of allContacts) {
        const norm = normalizePhone(c.phone);
        if (!norm) continue;
        const existing = groups.get(norm) || [];
        existing.push(c);
        groups.set(norm, existing);
      }

      // Return only groups with duplicates
      const duplicates: Array<{ normalizedPhone: string; contacts: typeof allContacts }> = [];
      for (const [norm, group] of Array.from(groups.entries())) {
        if (group.length > 1) {
          duplicates.push({ normalizedPhone: norm, contacts: group });
        }
      }
      return duplicates;
    }),

  // Merge two contacts: keep primary, merge data from secondary, deactivate secondary
  merge: adminProcedure
    .input(z.object({
      primaryId: z.number(),
      secondaryId: z.number(),
    }))
    .mutation(async ({ input }) => {
      const primary = await getContactById(input.primaryId);
      const secondary = await getContactById(input.secondaryId);
      if (!primary || !secondary) throw new Error("Contato não encontrado");

      const updates: Record<string, any> = {};

      // Merge name: prefer non-generic
      if ((!primary.name || primary.name === "Cliente") && secondary.name && secondary.name !== "Cliente") {
        updates.name = secondary.name;
      }
      // Merge email
      if (!primary.email && secondary.email) updates.email = secondary.email;
      // Merge notes
      if (secondary.notes) {
        updates.notes = primary.notes ? `${primary.notes}\n---\n${secondary.notes}` : secondary.notes;
      }
      // Merge tags
      const primaryTags = primary.tags || [];
      const secondaryTags = secondary.tags || [];
      const mergedTags = Array.from(new Set([...primaryTags, ...secondaryTags]));
      if (mergedTags.length > primaryTags.length) updates.tags = mergedTags;
      // Merge conversationId
      if (!primary.conversationId && secondary.conversationId) updates.conversationId = secondary.conversationId;
      // Merge leadId
      if (!primary.leadId && secondary.leadId) updates.leadId = secondary.leadId;
      // Normalize phone
      const normPhone = normalizePhone(primary.phone);
      if (normPhone && normPhone !== primary.phone) updates.phone = normPhone;

      if (Object.keys(updates).length > 0) {
        await updateContact(primary.id, updates);
      }

      // Deactivate secondary
      await deleteContact(secondary.id);

      return { success: true, primaryId: primary.id };
    }),

  // Auto-merge all detected duplicates
  autoMerge: adminProcedure
    .mutation(async () => {
      const db = await getDb();
      if (!db) throw new Error("DB not available");
      const { contacts: contactsTable } = await import("../../drizzle/schema");
      const allContacts = await db.select().from(contactsTable).where(eq(contactsTable.isActive, true));

      const groups = new Map<string, typeof allContacts>();
      for (const c of allContacts) {
        const norm = normalizePhone(c.phone);
        if (!norm) continue;
        const existing = groups.get(norm) || [];
        existing.push(c);
        groups.set(norm, existing);
      }

      let merged = 0;
      for (const [norm, group] of Array.from(groups.entries())) {
        if (group.length <= 1) continue;

        // Pick the best primary: prefer one with conversationId, then most data
        const sorted = [...group].sort((a, b) => {
          if (a.conversationId && !b.conversationId) return -1;
          if (!a.conversationId && b.conversationId) return 1;
          if (a.leadId && !b.leadId) return -1;
          if (!a.leadId && b.leadId) return 1;
          const aScore = (a.name && a.name !== "Cliente" ? 1 : 0) + (a.email ? 1 : 0) + (a.notes ? 1 : 0);
          const bScore = (b.name && b.name !== "Cliente" ? 1 : 0) + (b.email ? 1 : 0) + (b.notes ? 1 : 0);
          return bScore - aScore;
        });

        const primary = sorted[0];
        for (let i = 1; i < sorted.length; i++) {
          const secondary = sorted[i];
          const updates: Record<string, any> = {};
          if ((!primary.name || primary.name === "Cliente") && secondary.name && secondary.name !== "Cliente") {
            updates.name = secondary.name;
          }
          if (!primary.email && secondary.email) updates.email = secondary.email;
          if (secondary.notes) {
            updates.notes = primary.notes ? `${primary.notes}\n---\n${secondary.notes}` : secondary.notes;
          }
          const pTags = primary.tags || [];
          const sTags = secondary.tags || [];
          const mTags = Array.from(new Set([...pTags, ...sTags]));
          if (mTags.length > pTags.length) updates.tags = mTags;
          if (!primary.conversationId && secondary.conversationId) updates.conversationId = secondary.conversationId;
          if (!primary.leadId && secondary.leadId) updates.leadId = secondary.leadId;
          updates.phone = norm; // Normalize

          if (Object.keys(updates).length > 0) {
            await updateContact(primary.id, updates);
            // Update primary in memory for next iteration
            Object.assign(primary, updates);
          }
          await deleteContact(secondary.id);
          merged++;
        }
      }

      return { merged };
    }),

  // Sync contacts from existing conversations/leads (em ordem cronológica para preservar a 1ª instância de origem)
  syncFromConversations: adminProcedure
    .mutation(async () => {
      const db = await getDb();
      if (!db) throw new Error("DB not available");
      const { conversations, leads } = await import("../../drizzle/schema");
      const { asc } = await import("drizzle-orm");

      // Ordena da mais antiga para a mais nova para que a 1ª instância vire a origem
      const allConversations = await db.select({
        id: conversations.id,
        phone: conversations.phone,
        contactName: conversations.contactName,
        contactPhoto: conversations.contactPhoto,
        channel: conversations.channel,
        instanceName: conversations.instanceName,
        createdAt: conversations.createdAt,
      }).from(conversations).orderBy(asc(conversations.createdAt));

      let created = 0;
      let skipped = 0;
      let updated = 0;

      for (const conv of allConversations) {
        if (!conv.phone) { skipped++; continue; }
        const instanceKey = canonicalInstanceKey(conv.channel, conv.instanceName);

        try {
          const existing = await getContactByPhone(conv.phone);
          if (existing) {
            // Atualizar dados se necessário
            const updates: Record<string, any> = {};
            if (!existing.conversationId && conv.id) updates.conversationId = conv.id;
            if (!existing.createdByInstance && instanceKey) updates.createdByInstance = instanceKey;
            if (conv.contactName && (existing.name === "Cliente" || existing.name === existing.phone)) updates.name = conv.contactName;
            if (Object.keys(updates).length > 0) {
              await updateContact(existing.id, updates);
              updated++;
            } else {
              skipped++;
            }
          } else {
            // Buscar lead vinculado para enriquecer dados
            const lead = await db.select({
              id: leads.id,
              name: leads.name,
              email: leads.email,
              notes: leads.notes,
            }).from(leads).where(eq(leads.conversationId, conv.id as any)).limit(1);

            const leadData = lead[0];

            await createContact({
              name: conv.contactName || leadData?.name || "Cliente",
              phone: conv.phone,
              email: leadData?.email || undefined,
              notes: leadData?.notes || undefined,
              conversationId: conv.id,
              leadId: leadData?.id || undefined,
              createdByInstance: instanceKey ?? undefined,
              source: "whatsapp" as any,
              isActive: true,
            });
            created++;
          }
        } catch (err) {
          console.error(`[ContactSync] Erro ao sincronizar ${conv.phone}:`, err);
          skipped++;
        }
      }

      return { created, updated, skipped, total: allConversations.length };
    }),
});
