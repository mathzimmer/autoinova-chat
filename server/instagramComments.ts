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

/** Trata um evento de comentário do webhook. `igAccountId` = entry.id (conta da loja). */
export async function handleInstagramComment(value: any, igAccountId?: string): Promise<void> {
  const commentId = String(value?.id || "");
  if (!commentId) return;

  const fromUserId = String(value?.from?.id || "");
  const fromUsername = String(value?.from?.username || "");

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
    text: typeof value?.text === "string" ? value.text : null,
    status: "new",
  }).onConflictDoNothing();

  console.log(`[instagram] comentário recebido de @${fromUsername || fromUserId}: ${String(value?.text || "").slice(0, 80)}`);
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
