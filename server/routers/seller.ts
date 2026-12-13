// ── Seller Router (extraído de routers.ts no PR #10 — só move, não muda) ────
import { z } from "zod";
import { protectedProcedure, adminProcedure, router } from "../_core/trpc";
import {
  listSellers, listActiveSellers, getSellerById, createSeller, updateSeller, deleteSeller,
  getNextSellerInQueue, createSellerAssignment, listSellerAssignments, updateSellerAssignment,
  getStoreLocationByVehicleId, getDistinctStoreLocations,
  getDb, logTimeline, getTeamMemberById, getLeadByConversationId, getConversationById,
  getSetting, upsertSetting,
} from "../db";
import { currentTeamMember } from "./_helpers";

// Textos padrão do handoff (editáveis no painel). Placeholders: {nome} {carro} {vendedor} {numero}
const HANDOFF_DEFAULTS = {
  presaleNotice: "✅ {vendedor} vai continuar seu atendimento e já vai te chamar aqui no WhatsApp pelo número {numero}. É só aguardar o contato dele 😉",
  sellerGreeting: "Oi {nome}! Aqui é o {vendedor} da Auto Inova 👋 Esse é o meu WhatsApp. Vou continuar o seu atendimento sobre o {carro}. Posso te ajudar?",
};

function fmtNumero(raw?: string | null): string {
  const d = String(raw || "").replace(/\D/g, "");
  if (!d) return "";
  const n = d.startsWith("55") && d.length > 11 ? d.slice(2) : d;
  if (n.length === 11) return `(${n.slice(0, 2)}) ${n.slice(2, 7)}-${n.slice(7)}`;
  if (n.length === 10) return `(${n.slice(0, 2)}) ${n.slice(2, 6)}-${n.slice(6)}`;
  return n;
}

function fillHandoff(tpl: string, vars: { nome: string; carro: string; vendedor: string; numero: string }): string {
  return tpl
    .replace(/\{nome\}/g, vars.nome || "")
    .replace(/\{carro\}/g, vars.carro || "o veículo")
    .replace(/\{vendedor\}/g, vars.vendedor || "o vendedor")
    .replace(/\{numero\}/g, vars.numero || "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export const sellerRouter = router({
  list: protectedProcedure
    .input(z.object({ storeLocation: z.string().optional() }).optional())
    .query(async ({ input }) => {
      return listSellers(input?.storeLocation);
    }),

  /** Fila do vendedor logado: leads que caíram pra ele e ainda não foram atendidos. */
  myQueue: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    const member = await currentTeamMember(ctx);
    if (!db || !member) return [] as any[];
    const { sellerAssignments, conversations, leads } = await import("../../drizzle/schema");
    const { and, eq, asc } = await import("drizzle-orm");
    const rows = await db
      .select({
        conversationId: sellerAssignments.conversationId,
        assignedAt: sellerAssignments.assignedAt,
        customerName: sellerAssignments.customerName,
        customerPhone: sellerAssignments.customerPhone,
        leadId: conversations.leadId,
        contactName: conversations.contactName,
        leadName: leads.name,
        vehicleInterest: leads.vehicleInterest,
        temperature: leads.temperature,
      })
      .from(sellerAssignments)
      .innerJoin(conversations, eq(conversations.id, sellerAssignments.conversationId))
      .leftJoin(leads, eq(leads.id, conversations.leadId))
      .where(and(eq(sellerAssignments.status, "pending"), eq(conversations.assignedTo, member.id)))
      .orderBy(asc(sellerAssignments.assignedAt))
      .limit(50);

    const now = Date.now();
    return rows.map((r: any) => ({
      conversationId: r.conversationId,
      leadId: r.leadId ?? null,
      name: r.leadName || r.contactName || r.customerName || r.customerPhone || "Cliente",
      phone: r.customerPhone || null,
      vehicle: r.vehicleInterest && r.vehicleInterest !== "não definido" ? r.vehicleInterest : null,
      temperature: r.temperature || null,
      assignedAt: r.assignedAt ? Number(new Date(r.assignedAt).getTime()) : now,
      waitingSeconds: r.assignedAt ? Math.max(0, Math.round((now - new Date(r.assignedAt).getTime()) / 1000)) : 0,
    }));
  }),

  /** "Atender": o vendedor assume o lead e para o cronômetro de SLA. */
  accept: protectedProcedure
    .input(z.object({ conversationId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      const member = await currentTeamMember(ctx);
      if (!db) throw new Error("DB indisponível");
      if (!member) throw new Error("Apenas membros da equipe podem atender");
      const { sellerAssignments, conversations } = await import("../../drizzle/schema");
      const { and, eq, desc } = await import("drizzle-orm");

      const pending = (await db
        .select()
        .from(sellerAssignments)
        .where(and(eq(sellerAssignments.conversationId, input.conversationId), eq(sellerAssignments.status, "pending")))
        .orderBy(desc(sellerAssignments.assignedAt))
        .limit(1))[0];

      const now = new Date();
      let slaSeconds: number | null = null;
      if (pending) {
        slaSeconds = Math.round((now.getTime() - new Date(pending.assignedAt).getTime()) / 1000);
        await db.update(sellerAssignments)
          .set({ status: "contacted", contactedAt: now })
          .where(eq(sellerAssignments.id, pending.id));
      }
      // Garante que a conversa fica comigo e sai do modo IA
      const conv = (await db.select({ leadId: conversations.leadId }).from(conversations).where(eq(conversations.id, input.conversationId)).limit(1))[0];
      await db.update(conversations)
        .set({ assignedTo: member.id, routingState: "handed_off", aiActive: false, updatedAt: now } as any)
        .where(eq(conversations.id, input.conversationId));

      await logTimeline({
        conversationId: input.conversationId,
        leadId: conv?.leadId ?? undefined,
        userId: member.id,
        action: "lead_aceito",
        details: { slaSegundos: slaSeconds, vendedorId: member.id },
      }).catch(() => {});

      // ── Handoff pro WhatsApp do vendedor (coexistência, iniciado por ele = grátis) ──
      const [fullMember, lead, convFull, cfgNotice, cfgGreeting] = await Promise.all([
        getTeamMemberById(member.id).catch(() => null),
        getLeadByConversationId(input.conversationId).catch(() => null),
        getConversationById(input.conversationId).catch(() => null),
        getSetting("handoff_presale_notice").catch(() => null),
        getSetting("handoff_seller_greeting").catch(() => null),
      ]);
      const vendedorNome = (fullMember?.name || "").split(/\s+/)[0] || fullMember?.name || "o vendedor";
      const vendedorNumero = fmtNumero((fullMember as any)?.whatsapp);
      const clienteNome = (lead?.name || (convFull as any)?.contactName || "").split(/\s+/)[0] || "";
      const carro = lead?.vehicleInterest && lead.vehicleInterest !== "não definido" ? lead.vehicleInterest : "";
      const vars = { nome: clienteNome, carro, vendedor: vendedorNome, numero: vendedorNumero };

      const notice = fillHandoff(cfgNotice || HANDOFF_DEFAULTS.presaleNotice, vars);
      const greeting = fillHandoff(cfgGreeting || HANDOFF_DEFAULTS.sellerGreeting, vars);

      // 1) Avisa o cliente no número de PRÉ-VENDA (dentro da janela de 24h = grátis)
      try {
        const { resolveChannelSender } = await import("../channelAdapter");
        const sender = await resolveChannelSender(input.conversationId);
        await sender.text(notice);
      } catch (e) {
        console.warn("[Handoff] não consegui avisar o cliente no pré-venda:", e);
      }

      // 2) Link pro WhatsApp do vendedor abrir já com a saudação pronta (ele toca enviar)
      const clienteDigits = String((convFull as any)?.phone || "").replace(/\D/g, "");
      const waLink = clienteDigits
        ? `https://wa.me/${clienteDigits}?text=${encodeURIComponent(greeting)}`
        : null;

      return { ok: true, slaSeconds, waLink, sellerName: fullMember?.name || null, sellerPhone: vendedorNumero || null };
    }),

  /** Textos editáveis do handoff (aviso no pré-venda + saudação do vendedor). */
  handoffConfig: protectedProcedure.query(async () => {
    const [notice, greeting] = await Promise.all([
      getSetting("handoff_presale_notice").catch(() => null),
      getSetting("handoff_seller_greeting").catch(() => null),
    ]);
    return {
      presaleNotice: notice ?? HANDOFF_DEFAULTS.presaleNotice,
      sellerGreeting: greeting ?? HANDOFF_DEFAULTS.sellerGreeting,
      defaults: HANDOFF_DEFAULTS,
    };
  }),

  saveHandoffConfig: adminProcedure
    .input(z.object({ presaleNotice: z.string().max(1000), sellerGreeting: z.string().max(1000) }))
    .mutation(async ({ input, ctx }) => {
      await upsertSetting("handoff_presale_notice", input.presaleNotice, (ctx as any)?.user?.id);
      await upsertSetting("handoff_seller_greeting", input.sellerGreeting, (ctx as any)?.user?.id);
      return { ok: true };
    }),

  getById: protectedProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const seller = await getSellerById(input.id);
      if (!seller) throw new Error("Seller not found");
      return seller;
    }),

  create: adminProcedure
    .input(z.object({
      name: z.string().min(1),
      phone: z.string().min(1),
      photoUrl: z.string().optional(),
      storeLocation: z.string().min(1),
      department: z.enum(["vendas", "compras", "posvenda"]).default("vendas"),
      sortOrder: z.number().default(0),
    }))
    .mutation(async ({ input }) => {
      const id = await createSeller({
        name: input.name,
        phone: input.phone,
        photoUrl: input.photoUrl || null,
        storeLocation: input.storeLocation,
        department: input.department,
        sortOrder: input.sortOrder,
        isActive: true,
        totalAssignments: 0,
      });
      return { id };
    }),

  update: adminProcedure
    .input(z.object({
      id: z.number(),
      name: z.string().min(1).optional(),
      phone: z.string().min(1).optional(),
      photoUrl: z.string().nullable().optional(),
      storeLocation: z.string().min(1).optional(),
      department: z.enum(["vendas", "compras", "posvenda"]).optional(),
      isActive: z.boolean().optional(),
      sortOrder: z.number().optional(),
    }))
    .mutation(async ({ input }) => {
      const { id, ...data } = input;
      await updateSeller(id, data as any);
      return { success: true };
    }),

  // Upload seller photo to S3
  uploadPhoto: adminProcedure
    .input(z.object({
      sellerId: z.number(),
      photoBase64: z.string(), // base64 encoded image
      mimeType: z.string().default("image/jpeg"),
    }))
    .mutation(async ({ input }) => {
      const { storagePut } = await import("../storage");
      const buffer = Buffer.from(input.photoBase64, "base64");
      const ext = input.mimeType.includes("png") ? "png" : "jpg";
      const randomSuffix = Math.random().toString(36).substring(2, 10);
      const fileKey = `sellers/${input.sellerId}-photo-${randomSuffix}.${ext}`;
      const { url } = await storagePut(fileKey, buffer, input.mimeType);
      await updateSeller(input.sellerId, { photoUrl: url });
      return { url };
    }),

  delete: adminProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      await deleteSeller(input.id);
      return { success: true };
    }),

  // Get distinct store locations from vehicles
  storeLocations: protectedProcedure.query(async () => {
    return getDistinctStoreLocations();
  }),

  // Assign next seller from queue for a store
  assignNext: protectedProcedure
    .input(z.object({
      storeLocation: z.string().min(1),
      conversationId: z.number(),
      vehicleId: z.number().optional(),
      customerPhone: z.string().optional(),
      customerName: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const seller = await getNextSellerInQueue(input.storeLocation);
      if (!seller) {
        throw new Error(`Nenhum vendedor ativo na loja: ${input.storeLocation}`);
      }

      // Create assignment record
      const assignmentId = await createSellerAssignment({
        sellerId: seller.id,
        conversationId: input.conversationId,
        storeLocation: input.storeLocation,
        vehicleId: input.vehicleId || null,
        customerPhone: input.customerPhone || null,
        customerName: input.customerName || null,
        status: "pending",
      });

      return { seller, assignmentId };
    }),

  // Get store location by vehicle ID
  getStoreByVehicle: protectedProcedure
    .input(z.object({ vehicleId: z.number() }))
    .query(async ({ input }) => {
      const store = await getStoreLocationByVehicleId(input.vehicleId);
      return { storeLocation: store };
    }),

  // List assignments (history)
  assignments: protectedProcedure
    .input(z.object({
      storeLocation: z.string().optional(),
      sellerId: z.number().optional(),
    }).optional())
    .query(async ({ input }) => {
      return listSellerAssignments(input?.storeLocation, input?.sellerId);
    }),

  // Update assignment status
  updateAssignment: protectedProcedure
    .input(z.object({
      id: z.number(),
      status: z.enum(["pending", "contacted", "completed", "expired"]),
    }))
    .mutation(async ({ input }) => {
      const data: any = { status: input.status };
      if (input.status === "contacted") data.contactedAt = new Date();
      if (input.status === "completed") data.completedAt = new Date();
      await updateSellerAssignment(input.id, data);
      return { success: true };
    }),
});

