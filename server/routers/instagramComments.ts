import { z } from "zod";
import { adminProcedure, router } from "../_core/trpc";
import { listInstagramComments, setInstagramCommentStatus, getCommentRules, saveCommentRules, getInstagramCommentById } from "../instagramComments";
import { replyToInstagramComment, sendInstagramDMForComment, hideInstagramComment } from "../instagramFacebook";

const ruleSchema = z.object({
  id: z.string().optional(),
  enabled: z.boolean(),
  keyword: z.string().optional(),
  igAccountId: z.string().optional(),
  publicReply: z.string().optional(),
  dmText: z.string().optional(),
  useAi: z.boolean().optional(),
  aiInstruction: z.string().optional(),
});

export const instagramCommentsRouter = router({
  // Regras de automação (comentário → resposta/DM).
  getRules: adminProcedure.query(async () => {
    return getCommentRules();
  }),
  saveRules: adminProcedure
    .input(z.object({ rules: z.array(ruleSchema) }))
    .mutation(async ({ input, ctx }) => {
      await saveCommentRules(input.rules, ctx.user.id);
      return { ok: true, count: input.rules.length };
    }),

  list: adminProcedure
    .input(z.object({
      status: z.string().optional(),
      igAccountId: z.string().optional(),
      limit: z.number().min(1).max(500).optional(),
    }).optional())
    .query(async ({ input }) => {
      return listInstagramComments(input || {});
    }),

  setStatus: adminProcedure
    .input(z.object({ id: z.number(), status: z.enum(["new", "replied", "dm_sent", "hidden", "ignored"]) }))
    .mutation(async ({ input }) => {
      await setInstagramCommentStatus(input.id, input.status);
      return { ok: true };
    }),

  // Responder PUBLICAMENTE um comentário (manual).
  reply: adminProcedure
    .input(z.object({ id: z.number(), text: z.string().min(1) }))
    .mutation(async ({ input }) => {
      const c = await getInstagramCommentById(input.id);
      if (!c?.igAccountId) throw new Error("Comentário sem conta de origem.");
      const r = await replyToInstagramComment(c.igAccountId, c.commentId, input.text);
      if (!r.success) throw new Error(r.error || "Falha ao responder");
      await setInstagramCommentStatus(input.id, "replied");
      return { ok: true };
    }),

  // Mandar DM a quem comentou (manual).
  dm: adminProcedure
    .input(z.object({ id: z.number(), text: z.string().min(1) }))
    .mutation(async ({ input }) => {
      const c = await getInstagramCommentById(input.id);
      if (!c?.igAccountId) throw new Error("Comentário sem conta de origem.");
      const r = await sendInstagramDMForComment(c.igAccountId, c.commentId, input.text);
      if (!r.success) throw new Error(r.error || "Falha ao enviar DM");
      await setInstagramCommentStatus(input.id, "dm_sent");
      return { ok: true };
    }),

  // Esconder / reexibir comentário no post.
  hide: adminProcedure
    .input(z.object({ id: z.number(), hide: z.boolean() }))
    .mutation(async ({ input }) => {
      const c = await getInstagramCommentById(input.id);
      if (!c?.igAccountId) throw new Error("Comentário sem conta de origem.");
      const r = await hideInstagramComment(c.igAccountId, c.commentId, input.hide);
      if (!r.success) throw new Error(r.error || "Falha ao esconder");
      await setInstagramCommentStatus(input.id, input.hide ? "hidden" : "new");
      return { ok: true };
    }),
});
