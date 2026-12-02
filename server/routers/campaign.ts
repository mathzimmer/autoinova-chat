// ── Campaign Router (extraído de routers.ts no PR #10 — só move, não muda) ──
import { z } from "zod";
import { adminProcedure, router } from "../_core/trpc";
import { executeCampaign, resolveAudienceByFilter } from "../campaignService";
import {
  createCampaign as createCampaignDb,
  getCampaignById as getCampaignByIdDb,
  listCampaigns as listCampaignsDb,
  updateCampaign as updateCampaignDb,
  deleteCampaign as deleteCampaignDb,
  getCampaignDispatchesByCampaign,
  getCampaignDispatchStats,
  getDb,
} from "../db";

// ── Campaign (Envio em Massa) Router ────────────────────────────────────────

const audienceFilterSchema = z.object({
  funnelStatuses: z.array(z.string()).optional(),
  temperatures: z.array(z.string()).optional(),
  inactiveDaysMin: z.number().min(0).max(365).optional(),
  vehicleQuery: z.string().max(100).optional(),
  instanceKey: z.string().max(100).optional(),
  excludeWon: z.boolean().optional(),
  excludeRecentDispatchDays: z.number().min(0).max(365).optional(),
}).nullable().optional();

export const campaignRouter = router({
  // Prévia ao vivo de quantos contatos/leads casam com a segmentação por funil antes de salvar/disparar
  previewAudience: adminProcedure
    .input(z.object({
      audienceFilter: audienceFilterSchema,
      filterKind: z.enum(["lead", "cliente"]).nullable().optional(),
      filterTags: z.array(z.string()).nullable().optional(),
    }))
    .query(async ({ input }) => {
      if (!input.audienceFilter) return { total: 0, sample: [] as any[] };
      const list = await resolveAudienceByFilter(input.audienceFilter, {
        filterKind: input.filterKind,
        filterTags: input.filterTags,
        ensureContacts: false,
      });
      return {
        total: list.length,
        sample: list.slice(0, 8),
      };
    }),

  // List all campaigns
  list: adminProcedure
    .input(z.object({
      status: z.string().optional(),
      limit: z.number().min(1).max(100).default(50),
      offset: z.number().min(0).default(0),
    }).optional())
    .query(async ({ input }) => {
      return listCampaignsDb(input || {});
    }),

  // Get campaign by ID
  getById: adminProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const campaign = await getCampaignByIdDb(input.id);
      if (!campaign) throw new Error("Campanha não encontrada");
      return campaign;
    }),

  // Create new campaign
  create: adminProcedure
    .input(z.object({
      name: z.string().min(1),
      description: z.string().optional(),
      templateName: z.string().min(1),
      templateLanguage: z.string().default("pt_BR"),
      senderPhoneNumberId: z.string().nullable().optional(), // número oficial de envio
      bodyParams: z.array(z.string()).optional(),
      contactIds: z.array(z.number()).optional(),
      filterTags: z.array(z.string()).optional(),
      filterKind: z.enum(["lead", "cliente"]).nullable().optional(), // público: só leads ou só clientes
      audienceFilter: audienceFilterSchema,
      scheduleType: z.enum(["once", "recurring"]).default("once"),
      scheduledAt: z.number().optional(),
      intervalDays: z.number().min(1).max(365).optional(),
      responseFlowId: z.number().optional(),
      conversationTag: z.string().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const nextRunAt = input.scheduledAt || undefined;
      let totalContacts = input.contactIds?.length || 0;
      if (!totalContacts && input.audienceFilter) {
        const preview = await resolveAudienceByFilter(input.audienceFilter, {
          filterKind: input.filterKind,
          filterTags: input.filterTags,
          ensureContacts: false,
        });
        totalContacts = preview.length;
      }
      const campaign = await createCampaignDb({
        ...input,
        bodyParams: input.bodyParams || null,
        contactIds: input.contactIds || null,
        filterTags: input.filterTags || null,
        filterKind: input.filterKind || null,
        audienceFilter: input.audienceFilter || null,
        nextRunAt,
        status: input.scheduledAt ? "scheduled" : "draft",
        totalContacts,
        createdBy: ctx.user.id,
      });
      return campaign;
    }),

  // Update campaign
  update: adminProcedure
    .input(z.object({
      id: z.number(),
      name: z.string().optional(),
      description: z.string().optional(),
      templateName: z.string().optional(),
      templateLanguage: z.string().optional(),
      senderPhoneNumberId: z.string().nullable().optional(),
      bodyParams: z.array(z.string()).optional(),
      contactIds: z.array(z.number()).nullable().optional(),
      filterTags: z.array(z.string()).nullable().optional(),
      filterKind: z.enum(["lead", "cliente"]).nullable().optional(),
      audienceFilter: audienceFilterSchema,
      scheduleType: z.enum(["once", "recurring"]).optional(),
      scheduledAt: z.number().optional(),
      intervalDays: z.number().min(1).max(365).optional(),
      responseFlowId: z.number().nullable().optional(),
      conversationTag: z.string().nullable().optional(),
      status: z.enum(["draft", "scheduled", "paused"]).optional(),
    }))
    .mutation(async ({ input }) => {
      const { id, ...data } = input;
      const updateData: any = { ...data };
      if (data.contactIds && data.contactIds.length > 0) {
        updateData.totalContacts = data.contactIds.length;
      } else if (data.audienceFilter) {
        const preview = await resolveAudienceByFilter(data.audienceFilter, {
          filterKind: data.filterKind,
          filterTags: data.filterTags,
          ensureContacts: false,
        });
        updateData.totalContacts = preview.length;
      }
      if (data.scheduledAt) updateData.nextRunAt = data.scheduledAt;
      return updateCampaignDb(id, updateData);
    }),

  // Delete campaign
  delete: adminProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      await deleteCampaignDb(input.id);
      return { success: true };
    }),

  // Execute campaign immediately
  execute: adminProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      return executeCampaign(input.id);
    }),

  // Schedule campaign (set status to scheduled)
  schedule: adminProcedure
    .input(z.object({
      id: z.number(),
      scheduledAt: z.number(),
      intervalDays: z.number().optional(),
    }))
    .mutation(async ({ input }) => {
      return updateCampaignDb(input.id, {
        status: "scheduled",
        scheduledAt: input.scheduledAt,
        nextRunAt: input.scheduledAt,
        intervalDays: input.intervalDays,
        scheduleType: input.intervalDays ? "recurring" : "once",
      });
    }),

  // Pause campaign
  pause: adminProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      return updateCampaignDb(input.id, { status: "paused" });
    }),

  // Get dispatch history for a campaign
  dispatches: adminProcedure
    .input(z.object({
      campaignId: z.number(),
      runNumber: z.number().optional(),
      status: z.string().optional(),
      limit: z.number().optional(),
      offset: z.number().optional(),
    }))
    .query(async ({ input }) => {
      return getCampaignDispatchesByCampaign(input.campaignId, input);
    }),

  // Get stats for a campaign
  stats: adminProcedure
    .input(z.object({ campaignId: z.number() }))
    .query(async ({ input }) => {
      return getCampaignDispatchStats(input.campaignId);
    }),

  // List official numbers available as sender (coexistência / API oficial).
  // Inclui o número padrão do .env como primeira opção.
  senderNumbers: adminProcedure.query(async () => {
    const { listWhatsappNumbers } = await import("../whatsappMultiNumber");
    const rows = await listWhatsappNumbers().catch(() => [] as any[]);
    const list = rows.map((r: any) => ({
      phoneNumberId: r.phoneNumberId as string,
      displayName: (r.displayName || r.phoneDisplay || `WhatsApp ${String(r.phoneNumberId).slice(-4)}`) as string,
      phoneDisplay: (r.phoneDisplay || "") as string,
    }));
    const envId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    // Opção padrão (só se não estiver já na lista de números cadastrados).
    const hasEnv = envId && list.some((n) => n.phoneNumberId === envId);
    const defaultOpt = { phoneNumberId: "", displayName: "Número padrão (Matriz)", phoneDisplay: "" };
    return hasEnv ? list : [defaultOpt, ...list];
  }),

  // List available flows for response trigger
  availableFlows: adminProcedure.query(async () => {
    const db = await getDb();
    if (!db) return [];
    const { chatFlows } = await import("../../drizzle/schema");
    return db.select({
      id: chatFlows.id,
      name: chatFlows.name,
      trigger: chatFlows.trigger,
      active: chatFlows.active,
    }).from(chatFlows);
  }),

  // Add contact to campaign
  addContact: adminProcedure
    .input(z.object({
      campaignId: z.number(),
      contactId: z.number(),
    }))
    .mutation(async ({ input }) => {
      const campaign = await getCampaignByIdDb(input.campaignId);
      if (!campaign) throw new Error("Campanha nao encontrada");
      
      const currentIds = campaign.contactIds || [];
      if (!currentIds.includes(input.contactId)) {
        currentIds.push(input.contactId);
      }
      
      return updateCampaignDb(input.campaignId, {
        contactIds: currentIds,
        totalContacts: currentIds.length,
      });
    }),

  // Remove contact from campaign
  removeContact: adminProcedure
    .input(z.object({
      campaignId: z.number(),
      contactId: z.number(),
    }))
    .mutation(async ({ input }) => {
      const campaign = await getCampaignByIdDb(input.campaignId);
      if (!campaign) throw new Error("Campanha nao encontrada");
      
      const currentIds = (campaign.contactIds || []).filter(id => id !== input.contactId);
      
      return updateCampaignDb(input.campaignId, {
        contactIds: currentIds,
        totalContacts: currentIds.length,
      });
    }),

  // Add multiple contacts to campaign
  addContacts: adminProcedure
    .input(z.object({
      campaignId: z.number(),
      contactIds: z.array(z.number()),
    }))
    .mutation(async ({ input }) => {
      const campaign = await getCampaignByIdDb(input.campaignId);
      if (!campaign) throw new Error("Campanha nao encontrada");
      
      const currentIds = campaign.contactIds || [];
      const newIds = new Set([...currentIds, ...input.contactIds]);
      const mergedIds = Array.from(newIds);
      
      return updateCampaignDb(input.campaignId, {
        contactIds: mergedIds,
        totalContacts: mergedIds.length,
      });
    }),

  // Remove multiple contacts from campaign
  removeContacts: adminProcedure
    .input(z.object({
      campaignId: z.number(),
      contactIds: z.array(z.number()),
    }))
    .mutation(async ({ input }) => {
      const campaign = await getCampaignByIdDb(input.campaignId);
      if (!campaign) throw new Error("Campanha nao encontrada");
      
      const removeSet = new Set(input.contactIds);
      const currentIds = (campaign.contactIds || []).filter(id => !removeSet.has(id));
      
      return updateCampaignDb(input.campaignId, {
        contactIds: currentIds,
        totalContacts: currentIds.length,
      });
    }),
});
