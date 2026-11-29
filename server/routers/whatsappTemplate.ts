// ── WhatsApp Templates Router (extraído de routers.ts no PR #10 — só move) ──
import { z } from "zod";
import { protectedProcedure, router } from "../_core/trpc";
import { createMessage, getConversationByPhone, getConversationById, updateMessageExternalId } from "../db";
import { emitNewMessage } from "../socket";
import {
  listTemplates, sendWhatsAppTemplate, isTemplateApproved, isTemplatesConfigured, resolveTemplateCreds,
} from "../whatsappTemplates";
import { assertCanAccessConversation, currentAssigneeId } from "./_helpers";
import { pauseAutomationOnHumanReply } from "../coexistence";

export const whatsappTemplateRouter = router({
  // Check if templates are configured
  isConfigured: protectedProcedure.query(() => {
    return isTemplatesConfigured();
  }),

  // List available templates — por INSTÂNCIA (WABA própria) ou padrão do .env.
  // `phoneNumberId` é o instanceName da conversa (ou "official:<id>"); vazio = padrão.
  list: protectedProcedure
    .input(z.object({ phoneNumberId: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const creds = await resolveTemplateCreds(input?.phoneNumberId);
      return listTemplates({ wabaId: creds.wabaId, token: creds.token });
    }),

  // Check if a template is approved
  checkApproval: protectedProcedure
    .input(z.object({ templateName: z.string() }))
    .query(async ({ input }) => {
      const approved = await isTemplateApproved(input.templateName);
      return { approved };
    }),

  // Send a template message manually and save it in the conversation (liberado para vendedores/gerentes)
  send: protectedProcedure
    .input(z.object({
      phone: z.string(),
      templateName: z.string(),
      bodyParams: z.array(z.string()).default([]),
      language: z.string().default("pt_BR"),
      conversationId: z.number().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      let conv = input.conversationId
        ? await assertCanAccessConversation(ctx, input.conversationId)
        : await getConversationByPhone(input.phone);
      if (conv && !input.conversationId) {
        conv = await assertCanAccessConversation(ctx, conv.id);
      }
      const creds = await resolveTemplateCreds(conv?.instanceName ?? null);

      const result = await sendWhatsAppTemplate(
        input.phone,
        input.templateName,
        input.bodyParams,
        input.language,
        undefined,
        { phoneNumberId: creds.phoneNumberId, token: creds.token },
      );
      if (!result.success) throw new Error(result.error ?? "Falha ao enviar template");

      const conversationId = conv?.id ?? input.conversationId;

      if (conversationId) {
        const assigneeId = await currentAssigneeId(ctx);
        await pauseAutomationOnHumanReply(conversationId, {
          assignedTo: assigneeId,
          source: "crm_template",
        });

        let templateContent = `[Template: ${input.templateName}]`;
        if (input.bodyParams.length > 0) {
          templateContent += `\nPar\u00e2metros: ${input.bodyParams.join(", ")}`;
        }

        const msg = await createMessage({
          conversationId,
          content: templateContent,
          senderType: "agent",
          senderName: ctx.user.name || "Atendente",
          messageType: "text",
          externalId: result.messageId || undefined,
          metadata: {
            isTemplate: true,
            templateName: input.templateName,
            templateParams: input.bodyParams,
            templateLanguage: input.language,
          },
        });

        if (result.messageId && msg) {
          await updateMessageExternalId(msg.id, result.messageId).catch(() => {});
        }

        // NOTA: Na Meta Cloud API, enviar template NÃO reabre a janela de 24h —
        // a janela só reabre quando o cliente responder. Mantemos windowExpired como está.
        emitNewMessage(conversationId, msg);
      }

      return result;
    }),
});
