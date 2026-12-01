// ── Automation AI Router (extraído de routers.ts no PR #10 — só move) ───────
import { z } from "zod";
import { protectedProcedure, adminProcedure, router } from "../_core/trpc";
import { upsertSetting } from "../db";

export const automationAiRouter = router({
  listConnections: protectedProcedure.query(async () => {
    const { getConnectionAiAuto, listEvolutionInstances, listZernioInstances } = await import("../db");
    const { isMatrizActive } = await import("../matrizConfig");
    const { isConfigured: isWaConfigured } = await import("../whatsapp");
    const out: { key: string; type: string; label: string; phone?: string | null; mode?: string; aiAuto: boolean }[] = [];

    // 1) Números Oficiais WhatsApp (prioridade na lista — incluem coexistência e número principal)
    try {
      const { listWhatsappNumbers } = await import("../whatsappMultiNumber");
      const ns = await listWhatsappNumbers();
      for (const n of (ns || []) as any[]) {
        const key = `official:${n.phoneNumberId}`;
        const aiSetting = await getConnectionAiAuto(key);
        // Sincronizado: agent_v2 conta como IA Principal ligada (exceto se meta_agent)
        const aiAuto = n.mode === "meta_agent" ? false : (aiSetting || n.mode === "agent_v2");
        out.push({
          key,
          type: "Oficial",
          label: n.displayName || n.phoneDisplay || n.phoneNumberId,
          phone: n.phoneDisplay || null,
          mode: n.mode || "normal",
          aiAuto,
        });
      }
    } catch { /* noop */ }

    // 2) Número Matriz (.env), se configurado e ativo
    try {
      if (isWaConfigured() && (await isMatrizActive())) {
        out.push({
          key: "matriz",
          type: "Oficial",
          label: "WhatsApp Matriz (padrão .env)",
          phone: null,
          mode: "normal",
          aiAuto: await getConnectionAiAuto("matriz"),
        });
      }
    } catch { /* noop */ }

    // 3) Meta (Instagram / Facebook)
    for (const ch of ["instagram", "facebook"] as const) {
      const key = `meta:${ch}`;
      out.push({ key, type: "Meta", label: ch === "instagram" ? "Instagram Direct" : "Facebook Messenger", aiAuto: await getConnectionAiAuto(key) });
    }

    // 4) Evolution / Zernio (se houver cadastrados)
    try {
      const evos = await listEvolutionInstances();
      for (const e of (evos || []) as any[]) {
        const key = `evolution:${e.instanceName}`;
        out.push({ key, type: "Evolution", label: e.displayName || e.instanceName, aiAuto: await getConnectionAiAuto(key) });
      }
    } catch { /* noop */ }

    try {
      const zs = await listZernioInstances();
      for (const zi of (zs || []) as any[]) {
        const key = `zernio:${zi.accountId}`;
        out.push({ key, type: "Zernio", label: zi.displayName || zi.phone || zi.accountId, aiAuto: await getConnectionAiAuto(key) });
      }
    } catch { /* noop */ }

    return out;
  }),

  setConnectionAiAuto: adminProcedure
    .input(z.object({ key: z.string().min(1), enabled: z.boolean() }))
    .mutation(async ({ input, ctx }) => {
      const { upsertSetting, setConnectionConversationsAiActive } = await import("../db");
      await upsertSetting(`ai_auto:${input.key}`, String(input.enabled), ctx.user.id);
      // Sincroniza o modo do número oficial (1 única verdade entre Conexões e Canais com IA)
      if (input.key.startsWith("official:")) {
        try {
          const pnid = input.key.slice("official:".length);
          const { getWhatsappNumberByPhoneNumberId, updateWhatsappNumber } = await import("../whatsappMultiNumber");
          const rec: any = await getWhatsappNumberByPhoneNumberId(pnid);
          if (rec && rec.mode !== "meta_agent") {
            const nextMode = input.enabled ? "agent_v2" : "normal";
            if (rec.mode !== nextMode) {
              await updateWhatsappNumber(rec.id, { mode: nextMode } as any);
            }
          }
        } catch { /* best-effort */ }
      }
      // Efeito imediato: aplica também nas conversas abertas dessa conexão
      const affected = await setConnectionConversationsAiActive(input.key, input.enabled).catch(() => 0);
      return { success: true, affected };
    }),
});
