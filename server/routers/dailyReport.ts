import { z } from "zod";
import { protectedProcedure, router } from "../_core/trpc";
import { buildDailyReport } from "../dailyReport";

export const dailyReportRouter = router({
  // Relatório gerencial de um dia (YYYY-MM-DD). Padrão: hoje.
  get: protectedProcedure
    .input(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).optional())
    .query(async ({ input }) => {
      const date = input?.date || new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
      return buildDailyReport(date);
    }),
});
