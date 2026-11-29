import { z } from "zod";
import { adminProcedure, router } from "../_core/trpc";
import { listInstagramComments, setInstagramCommentStatus, getCommentRules, saveCommentRules } from "../instagramComments";

const ruleSchema = z.object({
  id: z.string().optional(),
  enabled: z.boolean(),
  keyword: z.string().optional(),
  igAccountId: z.string().optional(),
  publicReply: z.string().optional(),
  dmText: z.string().optional(),
  useAi: z.boolean().optional(),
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
});
