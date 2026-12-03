// ── WhatsApp Number Router (extraído de routers.ts no PR #10 — só move) ─────
import { z } from "zod";
import { protectedProcedure, router } from "../_core/trpc";
import { currentTeamMember } from "./_helpers";

export const whatsappNumberRouter = router({
  // Lista números oficiais adicionais como "instâncias" (abas no inbox)
  listInstances: protectedProcedure.query(async ({ ctx }) => {
    const member = await currentTeamMember(ctx);
    const { listWhatsappNumbers } = await import("../whatsappMultiNumber");
    const rows = await listWhatsappNumbers();
    let filtered = rows || [];
    // Vendedor vê APENAS os números oficiais/coexistência atribuídos a ele
    if (member && member.cargo === "vendedor") {
      const { allowedInboxSourcesForMember } = await import("../db");
      const allowed = await allowedInboxSourcesForMember(member.id);
      filtered = filtered.filter((r: any) => allowed.includes(`official:${r.phoneNumberId}`));
    }
    return filtered.map((r: any) => ({
      id: r.id,
      instanceName: `official:${r.phoneNumberId}`,
      phoneNumberId: r.phoneNumberId,
      displayName: r.displayName,
      phone: r.phoneDisplay,
      status: r.isActive ? "connected" : "disconnected",
      receiving: !!r.isActive,       // recebimento (assinatura da WABA) ligado?
      wabaId: r.wabaId || null,
      mode: r.mode || "normal",      // 'normal' | 'meta_agent' | 'agent_v2'
      assignedUserId: r.assignedUserId || null,
      channel: "whatsapp" as const,
    }));
  }),

  // Marca/desmarca o número como gerido pelo Meta Business Agent
  // (mode = meta_agent → o CRM só observa + trata handoff, não responde pela IA).
  setMode: protectedProcedure
    .input(z.object({ id: z.number(), mode: z.enum(["normal", "meta_agent", "agent_v2"]) }))
    .mutation(async ({ ctx, input }) => {
      const member = await currentTeamMember(ctx);
      if (member && member.cargo === "vendedor") throw new Error("Apenas administradores");
      const { getWhatsappNumberById, updateWhatsappNumber } = await import("../whatsappMultiNumber");
      const rec: any = await getWhatsappNumberById(input.id);
      await updateWhatsappNumber(input.id, { mode: input.mode } as any);
      // Mantém 1 única verdade entre Conexões e Canais com IA:
      // agent_v2 → liga ai_auto | normal → desliga ai_auto (coexistência pura).
      if (rec?.phoneNumberId && (input.mode === "agent_v2" || input.mode === "normal")) {
        const { upsertSetting, setConnectionConversationsAiActive } = await import("../db");
        const key = `official:${rec.phoneNumberId}`;
        const enabled = input.mode === "agent_v2";
        await upsertSetting(`ai_auto:${key}`, String(enabled), ctx.user?.id).catch(() => {});
        await setConnectionConversationsAiActive(key, enabled).catch(() => {});
      }
      return { success: true, mode: input.mode };
    }),

  // Pausa/retoma o RECEBIMENTO pela API oficial: assina/desassina a WABA no app
  // (a Meta para/volta a mandar webhooks) e marca isActive. Mantém o cadastro.
  setReceiving: protectedProcedure
    .input(z.object({ id: z.number(), enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const member = await currentTeamMember(ctx);
      if (member && member.cargo === "vendedor") throw new Error("Apenas administradores");
      const {
        getWhatsappNumberById, updateWhatsappNumber, subscribeWabaToApp, unsubscribeWabaFromApp,
      } = await import("../whatsappMultiNumber");
      const rec: any = await getWhatsappNumberById(input.id);
      if (!rec) throw new Error("Número não encontrado");
      if (!rec.wabaId) throw new Error("Número sem WABA cadastrada — não dá para pausar/retomar o recebimento");
      const token = rec.accessToken || undefined;
      const res = input.enabled
        ? await subscribeWabaToApp(rec.wabaId, token)
        : await unsubscribeWabaFromApp(rec.wabaId, token);
      if (!res.success) throw new Error(res.error || "Falha ao alterar a assinatura na Meta");
      await updateWhatsappNumber(input.id, { isActive: input.enabled });
      return { success: true, receiving: input.enabled };
    }),

  createInstance: protectedProcedure
    .input(z.object({
      phoneNumberId: z.string().min(4),
      displayName: z.string().min(1),
      phoneDisplay: z.string().optional(),
      accessToken: z.string().optional(),
      wabaId: z.string().optional(),
      mode: z.enum(["normal", "meta_agent", "agent_v2"]).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const member = await currentTeamMember(ctx);
      if (member && member.cargo === "vendedor") throw new Error("Apenas administradores");
      const { createWhatsappNumber } = await import("../whatsappMultiNumber");
      return createWhatsappNumber(input);
    }),

  // Conexão de 1 clique a partir do Embedded Signup: assina a WABA no app do
  // provedor + salva o número (usa o token do provedor). Só admin.
  connectFromSignup: protectedProcedure
    .input(z.object({
      wabaId: z.string().min(4),
      phoneNumberId: z.string().min(4),
      displayName: z.string().optional(),
      phoneDisplay: z.string().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const member = await currentTeamMember(ctx);
      if (member && member.cargo === "vendedor") throw new Error("Apenas administradores");
      const { connectNumberFromSignup } = await import("../whatsappMultiNumber");
      return connectNumberFromSignup(input);
    }),

  // Renomear (apelido de exibição) — não muda credenciais, só o nome na tela.
  updateInstance: protectedProcedure
    .input(z.object({
      id: z.number(),
      displayName: z.string().min(1).max(120).optional(),
      assignedUserId: z.number().nullable().optional(),
      profile: z.enum(["vendedor","pre_venda","pos_venda","financeiro","despachante","consignadora","marketing","manutencao"]).nullable().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const member = await currentTeamMember(ctx);
      if (member && member.cargo === "vendedor") throw new Error("Apenas administradores");
      const { updateWhatsappNumber } = await import("../whatsappMultiNumber");
      const patch: any = {};
      if (input.displayName !== undefined) patch.displayName = input.displayName.trim();
      if (input.assignedUserId !== undefined) patch.assignedUserId = input.assignedUserId;
      if (input.profile !== undefined) patch.profile = input.profile;
      await updateWhatsappNumber(input.id, patch);
      return { success: true };
    }),

  deleteInstance: protectedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const member = await currentTeamMember(ctx);
      if (member && member.cargo === "vendedor") throw new Error("Apenas administradores");
      const { deleteWhatsappNumber } = await import("../whatsappMultiNumber");
      await deleteWhatsappNumber(input.id);
      return { success: true };
    }),

  // Thread Control do Meta agent: assumir / devolver / passar a conversa.
  metaThreadControl: protectedProcedure
    .input(z.object({
      phoneNumberId: z.string().min(4),
      action: z.enum(["take", "release", "pass"]),
      to: z.string().optional(),          // telefone do cliente (obrigatório p/ take/release)
      targetRole: z.literal("ai_agent").optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const member = await currentTeamMember(ctx);
      if (member && member.cargo === "vendedor") throw new Error("Apenas administradores");
      const { metaThreadControl } = await import("../metaAgent");
      const r = await metaThreadControl(input.phoneNumberId, input.action, { to: input.to, targetRole: input.targetRole });
      if (!r.ok) throw new Error(r.error || "Falha no thread control");
      return { success: true };
    }),

  // Saúde da Coexistência por número (última msg cliente, último eco celular, falhas WAL + token)
  coexistenceHealth: protectedProcedure.query(async () => {
    const { getCoexistenceHealthByNumber } = await import("../webhookInbox");
    const { getLastCheckResults } = await import("../tokenMonitor");
    const [wal, tokenChecks] = await Promise.all([
      getCoexistenceHealthByNumber(),
      Promise.resolve(getLastCheckResults()),
    ]);
    const tokensByNumber: Record<string, { status: string; message: string; lastCheckedAt: number }> = {};
    for (const t of tokenChecks) {
      if (t.phoneNumberId) {
        tokensByNumber[t.phoneNumberId] = {
          status: t.status,
          message: t.message,
          lastCheckedAt: t.lastCheckedAt,
        };
      }
    }
    return { ...wal, tokensByNumber };
  }),

  // Reprocessa manualmente eventos falhos/pendentes da caixa de entrada WAL
  reprocessFailed: protectedProcedure
    .input(z.object({ phoneNumberId: z.string().optional() }).optional())
    .mutation(async ({ ctx, input }) => {
      const member = await currentTeamMember(ctx);
      if (member && member.cargo === "vendedor") throw new Error("Apenas administradores");
      const { reprocessFailedWebhooks } = await import("../webhookInbox");
      return reprocessFailedWebhooks({
        phoneNumberId: input?.phoneNumberId,
        includeAllFailed: true,
        limit: 50,
      });
    }),
});
