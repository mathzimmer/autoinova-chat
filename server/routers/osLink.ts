// ── Ligação com o Auto Inova OS (2026-12): painel do OS na conversa + "É cliente" / "Pessoal" ──
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { adminProcedure, protectedProcedure, router } from "../_core/trpc";
import { getDb, getSetting, upsertSetting, getConversationById, createActivityLog } from "../db";
import { canonicalInstanceKey } from "../instanceNames";
import { chamarOs, osConfig } from "../osLink";

async function conversaOuErro(id: number) {
  const conv = await getConversationById(id);
  if (!conv) throw new TRPCError({ code: "NOT_FOUND", message: "Conversa não encontrada" });
  return conv as any;
}

async function marcar(convId: number, decisao: "cliente" | "pessoal" | null) {
  const db = await getDb();
  if (!db) return;
  const { conversations } = await import("../../drizzle/schema");
  const { eq } = await import("drizzle-orm");
  const conv = await conversaOuErro(convId);
  const meta = { ...((conv.metadata as Record<string, unknown>) || {}) };
  const os = { ...((meta.os as Record<string, unknown>) || {}) };
  if (decisao) { os.decisao = decisao; os.em = new Date().toISOString(); } else { delete os.decisao; }
  meta.os = os;
  await db.update(conversations).set({ metadata: meta, updatedAt: new Date() }).where(eq(conversations.id, convId));
}

export const osLinkRouter = router({
  getConfig: adminProcedure.query(async () => {
    const raw = await getSetting("os_integracao");
    let endereco = "";
    try { endereco = raw ? String(JSON.parse(raw)?.endereco || "") : ""; } catch { /* vazio */ }
    return { endereco, valido: !!(await osConfig()) };
  }),

  setConfig: adminProcedure
    .input(z.object({ endereco: z.string().max(500) }))
    .mutation(async ({ ctx, input }) => {
      const endereco = input.endereco.trim();
      if (endereco && !/^https?:\/\/\S+\/integracoes\/receber\/[A-Za-z0-9_\-]{20,}\/?$/.test(endereco)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cole o endereço de retorno da integração “AutoInova Chat” no OS (…/integracoes/receber/…)." });
      }
      await upsertSetting("os_integracao", JSON.stringify({ endereco }), ctx.user?.id);
      return { ok: true, valido: !!(await osConfig()) };
    }),

  testar: adminProcedure.mutation(async () => {
    const r = await chamarOs("/lead", { query: { telefone: "51900000000", instancia: "" } });
    return { ok: true, resposta: r };
  }),

  // Painel: quem é o cliente no OS, etapa, resumo e link
  lead: protectedProcedure
    .input(z.object({ conversationId: z.number() }))
    .query(async ({ input }) => {
      const cfg = await osConfig();
      if (!cfg) return { configurado: false as const };
      const conv = await conversaOuErro(input.conversationId);
      const instancia = canonicalInstanceKey(conv.channel, conv.instanceName);
      const decisao = ((conv.metadata as any)?.os?.decisao as string | undefined) || null;
      if (!["whatsapp", "evolution", "zernio"].includes(String(conv.channel)) || !instancia) {
        return { configurado: true as const, suportado: false, decisao };
      }
      try {
        const os = await chamarOs("/lead", { query: { telefone: String(conv.phone || ""), instancia } });
        return { configurado: true as const, suportado: true, decisao, instancia, os };
      } catch (e: any) {
        return { configurado: true as const, suportado: true, decisao, instancia, erro: String(e?.message || e) };
      }
    }),

  marcarCliente: protectedProcedure
    .input(z.object({ conversationId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const conv = await conversaOuErro(input.conversationId);
      const instancia = canonicalInstanceKey(conv.channel, conv.instanceName);
      if (!instancia) throw new TRPCError({ code: "BAD_REQUEST", message: "Conversa sem número de vendedor." });
      const os = await chamarOs("/cliente", { method: "POST", body: {
        telefone: String(conv.phone || ""), instancia, nome: conv.contactName || null,
        chat_conversa_id: conv.id, usuario: (ctx.user as any)?.name || (ctx.user as any)?.email || null } });
      await marcar(input.conversationId, "cliente");
      try { await createActivityLog({ userId: ctx.user!.id, action: "os_marcou_cliente", conversationId: conv.id, details: { instancia } }); } catch { /* best-effort */ }
      return os;
    }),

  marcarPessoal: protectedProcedure
    .input(z.object({ conversationId: z.number(), desfazer: z.boolean().optional() }))
    .mutation(async ({ ctx, input }) => {
      await marcar(input.conversationId, input.desfazer ? null : "pessoal");
      try { await createActivityLog({ userId: ctx.user!.id, action: input.desfazer ? "os_desfez_pessoal" : "os_marcou_pessoal", conversationId: input.conversationId }); } catch { /* best-effort */ }
      return { ok: true };
    }),
});
