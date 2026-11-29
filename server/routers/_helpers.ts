// ── Helpers compartilhados entre routers (extraídos de routers.ts no PR #10) ─
import { publicProcedure } from "../_core/trpc";
import { getDb, getTeamMemberById } from "../db";

// Identifica o membro da equipe logado (via openId "team_member_<id>").
// Retorna { id, cargo } ou null (usuário base/admin do sistema).
export async function currentTeamMember(ctx: any): Promise<{ id: number; cargo: string } | null> {
  const openId = ctx?.user?.openId as string | undefined;
  if (!openId || !openId.startsWith("team_member_")) return null;
  const id = parseInt(openId.replace("team_member_", ""));
  if (!id) return null;
  try {
    const m = await getTeamMemberById(id);
    return m ? { id: m.id, cargo: m.cargo as string } : null;
  } catch { return null; }
}

// ─── Vendor API (Chrome Extension) ───────────────────────────────────────
export async function getVendorByApiKey(apiKey: string) {
  const db = await getDb();
  if (!db) return null;
  const { vendorApiKeys } = await import("../../drizzle/schema");
  const { eq, and } = await import("drizzle-orm");

  const result = await db
    .select()
    .from(vendorApiKeys)
    .where(and(eq(vendorApiKeys.apiKey, apiKey), eq(vendorApiKeys.active, true)))
    .limit(1);

  if (!result[0]) return null;

  db.update(vendorApiKeys)
    .set({ lastUsedAt: new Date() })
    .where(eq(vendorApiKeys.id, result[0].id))
    .catch(() => {});

  const { teamMembers } = await import("../../drizzle/schema");
  const member = await db
    .select()
    .from(teamMembers)
    .where(eq(teamMembers.id, result[0].teamMemberId))
    .limit(1);

  return member[0] ?? null;
}

export const vendorKeyProcedure = publicProcedure.use(async ({ ctx, next }) => {
  const apiKey = (ctx.req as any)?.headers?.["x-vendor-key"] as string | undefined;
  if (!apiKey) throw new Error("X-Vendor-Key header missing");
  const vendor = await getVendorByApiKey(apiKey);
  if (!vendor) throw new Error("Invalid or inactive API key");
  return next({ ctx: { ...ctx, vendor } });
});

// Deriva o valor da "fonte" (aba do inbox) de uma conversa
export function conversationSourceValue(conv: { channel?: string | null; instanceName?: string | null }): string {
  if (conv.channel === "evolution" && conv.instanceName) return conv.instanceName;
  if (conv.channel === "zernio" && conv.instanceName) return `zernio:${conv.instanceName}`;
  if (conv.channel === "whatsapp" && conv.instanceName) return `official:${conv.instanceName}`;
  if (conv.channel === "instagram") return conv.instanceName ? `ig:${conv.instanceName}` : "instagram";
  return "matriz";
}

/**
 * ID unificado para `conversations.assignedTo` / `leads.ownerId`:
 * usa `teamMembers.id` quando o usuário logado é membro da equipe (`team_member_<id>`),
 * eliminando a colisão `users.id` vs `teamMembers.id` que fazia conversas sumirem do Inbox.
 */
export async function currentAssigneeId(ctx: any): Promise<number | null> {
  const member = await currentTeamMember(ctx);
  if (member) return member.id;
  return ctx?.user?.id ?? null;
}

/**
 * Guard centralizado de acesso à conversa: impede IDOR de vendedores em
 * conversas de outros vendedores ou da Matriz.
 */
export async function assertCanAccessConversation(ctx: any, conversationId: number) {
  const { getConversationById, allowedInboxSourcesForMember } = await import("../db");
  const conv = await getConversationById(conversationId);
  if (!conv) throw new Error("Conversa não encontrada");
  const member = await currentTeamMember(ctx);
  if (member && member.cargo === "vendedor") {
    const allowed = await allowedInboxSourcesForMember(member.id);
    const src = conversationSourceValue(conv as any);
    if (!allowed.includes(src) && conv.assignedTo !== member.id) {
      throw new Error("Sem permissão para esta conversa");
    }
  }
  return conv;
}
