import { z } from "zod";
import { adminProcedure, router } from "../_core/trpc";
import { listInstagramComments, setInstagramCommentStatus } from "../instagramComments";

export const instagramCommentsRouter = router({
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
