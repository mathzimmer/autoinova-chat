/**
 * Comentários do Instagram — Fase 1: captar e guardar.
 *
 * O webhook de `comments` manda cada comentário novo em post/reel. Aqui a gente
 * parseia, ignora os nossos próprios comentários, deduplica por commentId e grava.
 * A automação (responder / comentário→DM) virá numa Fase 2 em cima disto.
 */
import { and, desc, eq } from "drizzle-orm";
import { getDb } from "./db";
import { instagramComments } from "../drizzle/schema";

// ─── Regras de automação (comentário → resposta pública + DM) ────────────────
export type CommentRule = {
  id?: string;
  enabled: boolean;
  keyword?: string;       // vazio = qualquer comentário (catch-all)
  igAccountId?: string;   // vazio = todas as contas
  publicReply?: string;   // resposta pública no comentário (opcional)
  dmText?: string;        // DM com texto FIXO (usado quando useAi = false)
  useAi?: boolean;        // true = a IA gera a DM conforme o comentário (ignora dmText)
  aiInstruction?: string; // como a IA deve CONDUZIR a conversa (tom, o que perguntar, objetivo)
};

/** Gera uma resposta da IA baseada no texto do comentário (usa o agente do estoque). */
async function aiReplyForComment(commentText: string, instruction?: string): Promise<string | null> {
  const tempSessionId = `ig_comment_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    const { runAgentV2Turn, resetSession } = await import("./agentV2");
    try {
      const guia = instruction?.trim()
        ? `\nComo conduzir a conversa (siga à risca): ${instruction.trim()}`
        : ` Não invente informação; se ele perguntou de um carro específico, diga que pode ajudar e peça o que ele procura.`;
      const prompt = `Um seguidor comentou no nosso Instagram: "${commentText}".\n` +
        `Responda em 1 a 2 frases, em português do Brasil, simpático e natural, ` +
        `tratando do que ele disse e convidando a continuar a conversa aqui no direct.${guia}`;
      const out: any = await runAgentV2Turn({ sessionId: tempSessionId, history: [], message: prompt });
      const reply = (out?.reply || (Array.isArray(out?.messages) ? out.messages[0] : "") || "").toString().trim();
      return reply || null;
    } finally {
      // Limpa sessão temporária da RAM para evitar memory leak
      resetSession(tempSessionId);
    }
  } catch (e) {
    console.error("[instagram] IA do comentário falhou:", e);
    return null;
  }
}

const _norm = (s: any) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

export async function getCommentRules(): Promise<CommentRule[]> {
  try {
    const { getSetting } = await import("./db");
    const raw = await getSetting("instagram_comment_rules");
    if (raw) { const arr = JSON.parse(raw); if (Array.isArray(arr)) return arr; }
  } catch { /* vazio */ }
  return [];
}
export async function saveCommentRules(rules: CommentRule[], userId?: number): Promise<void> {
  const { upsertSetting } = await import("./db");
  await upsertSetting("instagram_comment_rules", JSON.stringify(rules || []), userId);
}

/** Acha a 1ª regra que casa com o comentário (palavra-chave + conta). */
function matchRule(rules: CommentRule[], text: string, igAccountId?: string): CommentRule | null {
  const t = _norm(text);
  for (const r of rules) {
    if (!r.enabled) continue;
    if (r.igAccountId && r.igAccountId !== igAccountId) continue;
    const kw = _norm(r.keyword);
    if (kw && !t.includes(kw)) continue; // keyword vazia = casa tudo
    return r;
  }
  return null;
}

/** Trata um evento de comentário do webhook. `igAccountId` = entry.id (conta da loja). */
export async function handleInstagramComment(value: any, igAccountId?: string): Promise<void> {
  const commentId = String(value?.id || "");
  if (!commentId) return;

  const fromUserId = String(value?.from?.id || "");
  const fromUsername = String(value?.from?.username || "");
  const text = typeof value?.text === "string" ? value.text : "";

  // Ignora comentários feitos pela PRÓPRIA conta da loja (inclui nossas respostas).
  try {
    const { getInstagramAccountIds } = await import("./instagramFacebook");
    const own = await getInstagramAccountIds().catch(() => [] as string[]);
    if (fromUserId && (own.includes(fromUserId) || fromUserId === igAccountId)) return;
  } catch { /* noop */ }

  const db = await getDb();
  if (!db) return;

  // Dedupe por commentId (o webhook pode repetir).
  const existing = await db.select({ id: instagramComments.id }).from(instagramComments)
    .where(eq(instagramComments.commentId, commentId)).limit(1);
  if (existing.length) return;

  await db.insert(instagramComments).values({
    commentId,
    igAccountId: igAccountId || null,
    mediaId: value?.media?.id ? String(value.media.id) : null,
    parentId: value?.parent_id ? String(value.parent_id) : null,
    fromUserId: fromUserId || null,
    fromUsername: fromUsername || null,
    text: text || null,
    status: "new",
  }).onConflictDoNothing();

  console.log(`[instagram] comentário de @${fromUsername || fromUserId}: ${text.slice(0, 80)}`);

  // Automação: se bater uma regra, responde no comentário e/ou manda DM.
  try {
    const rules = await getCommentRules();
    const rule = matchRule(rules, text, igAccountId);
    if (!rule || !igAccountId) return;

    const { replyToInstagramComment, sendInstagramDMForComment } = await import("./instagramFacebook");
    let newStatus = "replied";

    if (rule.publicReply?.trim()) {
      await replyToInstagramComment(igAccountId, commentId, rule.publicReply.trim()).catch((e) => console.error("[instagram] reply:", e));
    }
    // DM: IA gera conforme o comentário (se useAi) ou usa o texto fixo.
    let dm = rule.dmText?.trim() || "";
    if (rule.useAi) {
      const ai = await aiReplyForComment(text, rule.aiInstruction);
      if (ai) dm = ai;
    }
    if (dm) {
      const r = await sendInstagramDMForComment(igAccountId, commentId, dm).catch(() => null);
      if (r?.success) {
        newStatus = "dm_sent";
        // Espelha a origem do comentário + DM na conversa do Instagram para a IA e o vendedor
        // terem contexto quando o seguidor responder no Direct.
        if (fromUserId) {
          try {
            const { getConversationByPlatformUserId, createConversation, createMessage, getConnectionAiAuto } = await import("./db");
            const { emitNewMessage } = await import("./socket");
            let conv = await getConversationByPlatformUserId(fromUserId, "instagram");
            if (!conv) {
              conv = await createConversation({
                phone: `instagram_${fromUserId}`,
                contactName: fromUsername ? `@${fromUsername}` : "Seguidor Instagram",
                channel: "instagram",
                instanceName: igAccountId,
                platformUserId: fromUserId,
                status: "open",
                aiActive: await getConnectionAiAuto("meta:instagram"),
                lastMessageAt: Date.now(),
                metadata: { originCommentId: commentId, originCommentText: text.slice(0, 300) },
              });
            }
            if (conv) {
              await createMessage({
                conversationId: conv.id,
                content: `💬 Comentou no post: "${text.slice(0, 300)}"`,
                senderType: "internal",
                senderName: "Instagram",
                messageType: "system",
              } as any);
              const dmMsg = await createMessage({
                conversationId: conv.id,
                content: dm,
                senderType: "bot",
                senderName: "Auto Inova - Instagram IA",
                messageType: "text",
                externalId: r.messageId || undefined,
                metadata: { fromCommentId: commentId },
              });
              emitNewMessage(conv.id, dmMsg);
            }
          } catch { /* non-critical */ }
        }
      }
    }
    await db.update(instagramComments).set({ status: newStatus }).where(eq(instagramComments.commentId, commentId));
    console.log(`[instagram] automação aplicada no comentário ${commentId} → ${newStatus}`);
  } catch (e) {
    console.error("[instagram] automação de comentário falhou:", e);
  }
}

/** Lista comentários (pro feed do CRM). */
export async function listInstagramComments(opts?: { status?: string; igAccountId?: string; limit?: number }) {
  const db = await getDb();
  if (!db) return [];
  const conds: any[] = [];
  if (opts?.status) conds.push(eq(instagramComments.status, opts.status));
  if (opts?.igAccountId) conds.push(eq(instagramComments.igAccountId, opts.igAccountId));
  const q = conds.length ? db.select().from(instagramComments).where(and(...conds)) : db.select().from(instagramComments);
  return q.orderBy(desc(instagramComments.createdAt)).limit(opts?.limit ?? 100);
}

/** Atualiza o status de um comentário (replied / dm_sent / hidden / ignored). */
export async function setInstagramCommentStatus(id: number, status: string): Promise<void> {
  const db = await getDb();
  if (!db) return;
  await db.update(instagramComments).set({ status }).where(eq(instagramComments.id, id));
}

/** Busca um comentário pelo id interno (pra ações manuais: responder/DM/esconder). */
export async function getInstagramCommentById(id: number) {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(instagramComments).where(eq(instagramComments.id, id)).limit(1);
  return rows[0] || null;
}
