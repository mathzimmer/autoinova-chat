// ─── Números de API Oficial adicionais (multi-número unificado no inbox) ──────
// Cada número registrado em whatsappNumbers vira uma "instância" com aba própria.
// As mensagens entram na tabela principal (channel whatsapp + instanceName =
// phoneNumberId) e a IA/fluxos respondem enviando pelo token daquele número.

import {
  mirrorOfficialMessage, getConversationById, listMessages, createMessage, getSetting,
  getMessageByExternalId, updateMessageExternalId,
} from "./db";
import { processWhatsAppMedia } from "./media";
import { getMediaUrl } from "./whatsapp";
import { processFlowMessage } from "./flowEngine";
import { processAIMessage } from "./ai";
import { sendTextFromNumber, sendMediaFromNumber, sendButtonsFromNumber, sendListFromNumber, getWhatsappNumberByPhoneNumberId } from "./whatsappMultiNumber";
import { transcribeAudio } from "./_core/voiceTranscription";
import { emitNewMessage, emitConversationUpdate, emitTypingIndicator } from "./socket";
import {
  claimExternalIdInFlight, releaseExternalIdInFlight,
  pauseAutomationOnHumanReply, registerDebounceCanceller,
  isGlobalAiEnabled, isPhoneBlocklisted,
} from "./coexistence";

const BOT_NAME = "Auto Inova - IA";

// Debounce por conversa para números oficiais (evita respostas duplicadas em rajadas)
const officialTimers = new Map<number, ReturnType<typeof setTimeout>>();
const officialPending = new Map<number, { parts: string[]; phoneNumberId: string }>();

export function cancelOfficialDebounce(conversationId: number): void {
  const t = officialTimers.get(conversationId);
  if (t) {
    clearTimeout(t);
    officialTimers.delete(conversationId);
  }
  officialPending.delete(conversationId);
}
registerDebounceCanceller(cancelOfficialDebounce);

async function enqueueOfficialAI(conversationId: number, text: string, phoneNumberId: string): Promise<void> {
  const cur = officialPending.get(conversationId);
  if (cur) {
    if (text) cur.parts.push(text);
    cur.phoneNumberId = phoneNumberId;
  } else {
    officialPending.set(conversationId, { parts: text ? [text] : [], phoneNumberId });
  }
  const existing = officialTimers.get(conversationId);
  if (existing) clearTimeout(existing);

  let delayMs = 4500;
  try {
    const raw = await getSetting("debounce_delay_ms");
    const parsed = raw ? parseInt(raw, 10) : NaN;
    if (!Number.isNaN(parsed) && parsed >= 1000 && parsed <= 20000) delayMs = parsed;
  } catch { /* default */ }

  officialTimers.set(conversationId, setTimeout(() => {
    officialTimers.delete(conversationId);
    const entry = officialPending.get(conversationId);
    officialPending.delete(conversationId);
    if (!entry) return;
    const combined = entry.parts.join("\n").trim();
    runOfficialAI(conversationId, combined, entry.phoneNumberId).catch((e) =>
      console.error("[Official] runOfficialAI falhou:", e)
    );
  }, delayMs));
}

/** Processa um webhook da Meta destinado a um número oficial registrado (itera TODAS as mensagens do payload). */
export async function handleOfficialMessage(body: any, phoneNumberId: string): Promise<boolean> {
  const value = body?.entry?.[0]?.changes?.[0]?.value;
  const msgs: any[] = Array.isArray(value?.messages) ? value.messages : [];
  if (msgs.length === 0) return false;

  // Busca token do próprio número uma única vez (coexistência costuma ser app separado)
  let numToken: string | undefined;
  try {
    const rec = await getWhatsappNumberByPhoneNumberId(phoneNumberId);
    numToken = (rec as any)?.accessToken || undefined;
  } catch { /* usa token padrão */ }

  const contacts: any[] = Array.isArray(value?.contacts) ? value.contacts : [];
  let processedAny = false;

  for (const msg of msgs) {
    const whatsappMessageId: string | undefined = msg?.id;
    // Dedupe em voo + banco ANTES de baixar mídia/transcrever áudio
    if (whatsappMessageId) {
      if (!claimExternalIdInFlight(whatsappMessageId)) continue;
      const already = await getMessageByExternalId(whatsappMessageId).catch(() => null);
      if (already) {
        releaseExternalIdInFlight(whatsappMessageId);
        continue;
      }
    }

    try {
      const contact = contacts.find((c: any) => c?.wa_id === msg.from) || contacts[0];
      const phone = msg.from;
      if (!phone) continue;
      const name = contact?.profile?.name || "Cliente";

      let content = "";
      let messageType: "text" | "audio" | "image" | "document" | "video" = "text";
      let mediaUrl: string | undefined;
      let transcript: string | undefined;

      try {
        if (msg.type === "text") {
          content = msg.text?.body || "";
        } else if (msg.type === "audio") {
          messageType = "audio";
          const mediaId = msg.audio?.id;
          const mime = msg.audio?.mime_type;
          if (mediaId) {
            const s3 = await processWhatsAppMedia(mediaId, "audio", mime, numToken);
            mediaUrl = s3?.url || (await getMediaUrl(mediaId, numToken)) || undefined;
          }
          content = "[Mensagem de áudio]";
          if (mediaUrl) {
            try {
              const t = await transcribeAudio({ audioUrl: mediaUrl, language: "pt", prompt: "Transcrever mensagem de voz do cliente sobre veículos e automóveis" });
              if (t && "text" in t && t.text) { transcript = t.text; content = t.text; }
            } catch (e) { console.error("[Official] transcrição falhou:", e); }
          }
        } else if (msg.type === "image") {
          messageType = "image";
          const mediaId = msg.image?.id;
          const mime = msg.image?.mime_type;
          if (mediaId) { const s3 = await processWhatsAppMedia(mediaId, "image", mime, numToken); mediaUrl = s3?.url; }
          content = msg.image?.caption || "[Imagem recebida]";
        } else if (msg.type === "video") {
          messageType = "video";
          const mediaId = msg.video?.id;
          const mime = msg.video?.mime_type;
          if (mediaId) { const s3 = await processWhatsAppMedia(mediaId, "video" as any, mime, numToken); mediaUrl = s3?.url; }
          content = msg.video?.caption || "[Vídeo recebido]";
        } else if (msg.type === "document") {
          messageType = "document";
          const mediaId = msg.document?.id;
          const mime = msg.document?.mime_type;
          if (mediaId) { const s3 = await processWhatsAppMedia(mediaId, "document", mime, numToken); mediaUrl = s3?.url; }
          content = `[Documento: ${msg.document?.filename || "arquivo"}]`;
        } else if (msg.type === "sticker") {
          messageType = "image";
          const mediaId = msg.sticker?.id;
          if (mediaId) { const s3 = await processWhatsAppMedia(mediaId, "image", msg.sticker?.mime_type, numToken); mediaUrl = s3?.url; }
          content = "[Figurinha]";
        } else if (msg.type === "interactive") {
          const it = msg.interactive?.type;
          content = it === "button_reply" ? (msg.interactive?.button_reply?.title || "")
            : it === "list_reply" ? (msg.interactive?.list_reply?.title || "")
            : `[Resposta interativa]`;
        } else {
          content = `[${msg.type}]`;
        }
      } catch (err) {
        console.error("[Official] erro ao parsear mensagem:", err);
      }

      // Contexto de citação/reply do WhatsApp
      if (msg.context?.id) {
        try {
          const quoted = await getMessageByExternalId(msg.context.id);
          if (quoted?.content) {
            content = `[Respondendo à mensagem: "${String(quoted.content).replace(/\*/g, "").slice(0, 180)}"] ${content}`.trim();
          }
        } catch { /* noop */ }
      }

      // Auto-leitura DESLIGADA (coexistência: aparecia lida no app + tique azul automático).
      const result = await mirrorOfficialMessage({
        phoneNumberId, phone, contactName: name, content, transcript,
        messageType, direction: "inbound", senderName: name || phone || "Cliente",
        mediaUrl, externalId: whatsappMessageId, timestamp: msg.timestamp ? Number(msg.timestamp) * 1000 : Date.now(),
      });

      if (result) {
        processedAny = true;
        console.log(`[Official] IN pnid=${phoneNumberId} from=${phone} conv=${result.conversationId} type=${messageType}`);
        emitNewMessage(result.conversationId, result.message);
        emitConversationUpdate(result.conversationId, {});
        // Captura atribuição de anúncio CTWA (ex: cliente clicou no anúncio do veículo)
        if (msg.referral) {
          import("./agentV2Runtime").then((m) => m.captureCtwaReferral(result.conversationId, phone, msg.referral)).catch(() => {});
        }
        // Marca reengajamento/resgate como respondido + aplica resposta de campanha (tag/fluxo)
        import("./reengagement").then((m) => m.markReengagementResponded(result.conversationId)).catch(() => {});
        import("./rescueJob").then((m) => m.markRescueResponded(result.conversationId)).catch(() => {});
        import("./campaignService").then((m) => m.applyCampaignResponseToConversation(result.conversationId, phone)).catch(() => {});
        // Detecta origem do lead (portal/anúncio) e etiqueta
        try { const { applyLeadOrigin } = await import("./db"); applyLeadOrigin(result.conversationId, content).catch(() => {}); } catch { /* noop */ }
        // Enfileira com debounce (agrupa rajadas e pode ser cancelado se o vendedor responder pelo celular)
        await enqueueOfficialAI(result.conversationId, transcript || content, phoneNumberId);
      }
    } finally {
      releaseExternalIdInFlight(whatsappMessageId);
    }
  }
  return processedAny;
}

/**
 * COEXISTÊNCIA (cadastro incorporado): mensagens que o DONO envia pelo app
 * WhatsApp Business chegam no webhook num campo separado — `smb_message_echoes`
 * (value.message_echoes[]), NÃO em value.messages. Aqui espelhamos esses "ecos"
 * como mensagens de SAÍDA (senderType agent) na conversa com o cliente, para
 * aparecerem no inbox. NÃO dispara IA (é humano falando) e faz dedupe pelo wamid.
 */
export async function handleOfficialEcho(body: any, phoneNumberId: string): Promise<boolean> {
  const value = body?.entry?.[0]?.changes?.[0]?.value;
  const echoes: any[] = value?.message_echoes || [];
  if (!Array.isArray(echoes) || echoes.length === 0) return false;

  // Token e responsável do próprio número (coexistência costuma ser app separado).
  let numToken: string | undefined;
  let ownerAssigneeId: number | null = null;
  let ownerDisplayName: string | undefined;
  try {
    const rec = await getWhatsappNumberByPhoneNumberId(phoneNumberId);
    numToken = (rec as any)?.accessToken || undefined;
    ownerAssigneeId = (rec as any)?.assignedUserId || null;
    ownerDisplayName = (rec as any)?.displayName || undefined;
  } catch { /* usa token padrão */ }

  for (const echo of echoes) {
    const whatsappMessageId: string | undefined = echo?.id;
    if (whatsappMessageId) {
      if (!claimExternalIdInFlight(whatsappMessageId)) continue;
      const already = await getMessageByExternalId(whatsappMessageId).catch(() => null);
      if (already) {
        releaseExternalIdInFlight(whatsappMessageId);
        continue;
      }
    }
    try {
      // `to` = cliente (a conversa é com ele). Ignora edições/revogações por ora.
      const customer = echo?.to;
      if (!customer) continue;

      let content = "";
      let messageType: "text" | "audio" | "image" | "document" | "video" = "text";
      let mediaUrl: string | undefined;

      if (echo.type === "text") {
        content = echo.text?.body || "";
      } else if (echo.type === "image") {
        messageType = "image";
        const mediaId = echo.image?.id;
        if (mediaId) { const s3 = await processWhatsAppMedia(mediaId, "image", echo.image?.mime_type, numToken); mediaUrl = s3?.url; }
        content = echo.image?.caption || "[Imagem enviada pelo app]";
      } else if (echo.type === "video") {
        messageType = "video";
        const mediaId = echo.video?.id;
        if (mediaId) { const s3 = await processWhatsAppMedia(mediaId, "video" as any, echo.video?.mime_type, numToken); mediaUrl = s3?.url; }
        content = echo.video?.caption || "[Vídeo enviado pelo app]";
      } else if (echo.type === "audio") {
        messageType = "audio";
        const mediaId = echo.audio?.id;
        if (mediaId) { const s3 = await processWhatsAppMedia(mediaId, "audio", echo.audio?.mime_type, numToken); mediaUrl = s3?.url || (await getMediaUrl(mediaId, numToken)) || undefined; }
        content = "[Áudio enviado pelo app]";
      } else if (echo.type === "document") {
        messageType = "document";
        const mediaId = echo.document?.id;
        if (mediaId) { const s3 = await processWhatsAppMedia(mediaId, "document", echo.document?.mime_type, numToken); mediaUrl = s3?.url; }
        content = `[Documento: ${echo.document?.filename || "arquivo"}]`;
      } else if (echo.type === "sticker") {
        messageType = "image";
        const mediaId = echo.sticker?.id;
        if (mediaId) { const s3 = await processWhatsAppMedia(mediaId, "image", echo.sticker?.mime_type, numToken); mediaUrl = s3?.url; }
        content = "[Figurinha]";
      } else {
        content = `[${echo.type || "mensagem"} enviado pelo app]`;
      }

      const ts = echo?.timestamp ? Number(echo.timestamp) * 1000 : Date.now();
      const result = await mirrorOfficialMessage({
        phoneNumberId, phone: customer, contactName: undefined,
        content, messageType, direction: "outbound",
        senderName: ownerDisplayName ? `${ownerDisplayName} (App)` : "Vendedor (WhatsApp Business)",
        mediaUrl, externalId: whatsappMessageId, timestamp: ts,
      } as any);

      if (result && !result.isDuplicate) {
        console.log(`[Official] ECHO pnid=${phoneNumberId} to=${customer} conv=${result.conversationId} type=${messageType}`);
        emitNewMessage(result.conversationId, result.message);
        // REGRA DE OURO DA COEXISTÊNCIA: vendedor respondeu pelo celular → pausa IA, fluxo e debounce!
        await pauseAutomationOnHumanReply(result.conversationId, {
          assignedTo: ownerAssigneeId,
          source: "echo_official",
        });

        // Transcreve áudio enviado pelo vendedor no celular (assíncrono via Groq/Whisper)
        // para que Inteligência Silenciosa e Performance enxerguem o atendimento completo.
        if (messageType === "audio" && mediaUrl && result.message?.id) {
          const msgId = result.message.id;
          const convId = result.conversationId;
          void (async () => {
            try {
              const t = await transcribeAudio({
                audioUrl: mediaUrl,
                language: "pt",
                prompt: "Transcrever mensagem de voz do vendedor sobre veículos, valores, troca e financiamento",
              });
              if (t && "text" in t && t.text) {
                const { updateMessageMetadata } = await import("./db");
                await updateMessageMetadata(msgId, { transcribedText: t.text });
                emitConversationUpdate(convId, {});
              }
            } catch (e) {
              console.error("[Official] transcrição de áudio echo falhou:", e);
            }
          })();
        }
      }
    } catch (err) {
      console.error("[Official] erro ao espelhar echo de coexistência:", err);
    } finally {
      releaseExternalIdInFlight(whatsappMessageId);
    }
  }
  return true;
}

/** IA + fluxos para uma conversa de número oficial, respondendo pelo token do número. */
export async function runOfficialAI(conversationId: number, customerMessage: string, phoneNumberId: string): Promise<void> {
  const conv = await getConversationById(conversationId);
  if (!conv || !conv.phone) return;

  // Fluxos rodam independente do aiActive (freio de emergência flows_global_enabled).
  // A IA "livre" é liberada mais abaixo, só se a conversa estiver com aiActive.
  const flowsEnabled = (await getSetting("flows_global_enabled")) !== "false";

  emitTypingIndicator(conversationId, true, BOT_NAME);
  try {
    // Remetente pelo token deste número (evita disparar a Matriz)
    const oSender = {
      text: (b: string) => sendTextFromNumber(phoneNumberId, conv.phone!, b),
      image: (url: string, caption?: string) => sendMediaFromNumber(phoneNumberId, conv.phone!, url, "image", caption),
      buttons: (b: string, buttons: Array<{ id: string; title: string }>) => sendButtonsFromNumber(phoneNumberId, conv.phone!, b, buttons),
      list: (b: string, buttonText: string, sections: any) => sendListFromNumber(phoneNumberId, conv.phone!, b, buttonText, sections),
    };

    if (flowsEnabled) {
      try {
        const flowResult = await processFlowMessage({ conversationId, phone: conv.phone, customerMessage, contactName: conv.contactName || undefined, sender: oSender });
        if (flowResult.handled) {
          for (const response of flowResult.responses) {
            const botMsg = await createMessage({ conversationId, content: response, senderType: "bot", senderName: BOT_NAME, messageType: "text" });
            emitNewMessage(conversationId, botMsg);
          }
          for (const img of flowResult.imageMessages) {
            const imgMsg = await createMessage({ conversationId, content: img.caption || "[Imagem]", senderType: "bot", senderName: BOT_NAME, messageType: "image", metadata: { mediaUrl: img.imageUrl, caption: img.caption } });
            emitNewMessage(conversationId, imgMsg);
          }
          for (const im of flowResult.interactiveMessages) {
            const body = (im as any).data?.body || "";
            const imMsg = await createMessage({ conversationId, content: body || "[Mensagem interativa]", senderType: "bot", senderName: BOT_NAME, messageType: "text", metadata: { interactiveType: im.type, interactiveData: (im as any).data } });
            emitNewMessage(conversationId, imMsg);
          }
          return;
        }
      } catch (flowErr) { console.error(`[Official] erro no fluxo, fallback IA:`, flowErr); }
    }

    // Freio de emergência global + blocklist de telefones
    if (!(await isGlobalAiEnabled())) return;
    if (await isPhoneBlocklisted(conv.phone)) return;

    // IA "livre" só entra se: aiActive E a conexão permitir (IA automática ligada) OU
    // a IA foi escolhida explicitamente (fluxo/atendente). Nunca mais "globalmente".
    const freshConv = await getConversationById(conversationId);
    const { isConnectionAiAllowed } = await import("./db");
    if (!freshConv?.aiActive || freshConv.routingState === "human" || freshConv.routingState === "handed_off" || !(await isConnectionAiAllowed(freshConv))) return;

    let flowAiOptions: { agentId?: number | null; flowInstruction?: string; onlyTools?: string[]; flowPrompt?: string } | undefined;
    let sessionCtx: any = {};
    try {
      const { getActiveFlowSession } = await import("./db");
      const fs = await getActiveFlowSession(conversationId);
      if (fs) sessionCtx = (fs.context as any) || {};
    } catch { /* noop */ }

    // ── AGENTE PRINCIPAL UNIFICADO (V2) ──
    // Se não estamos dentro de um nó especial de fluxo (collectMode/discoveryMode),
    // usa SEMPRE o Agente Principal único (agentV2) — elimina a duplicidade com ai.ts legado.
    const isSpecialFlowNode = !!(sessionCtx.collectMode || (sessionCtx.discoveryMode && sessionCtx.discoveryPrompt));
    if (!isSpecialFlowNode) {
      const { respondAgentV2Generic } = await import("./agentV2Runtime");
      await respondAgentV2Generic(conversationId, {
        text: (body) => sendTextFromNumber(phoneNumberId, freshConv.phone, body),
        image: (url, caption) => sendMediaFromNumber(phoneNumberId, freshConv.phone, url, "image", caption || undefined),
      });
      return;
    }

    if (sessionCtx.nodeAgentId) {
      flowAiOptions = { agentId: sessionCtx.nodeAgentId, flowInstruction: sessionCtx.aiInstruction || undefined };
    }
    if (sessionCtx.collectMode) {
      const only = Array.isArray(sessionCtx.collectTools) && sessionCtx.collectTools.length > 0 ? sessionCtx.collectTools : ["atualizar_lead"];
      flowAiOptions = { ...flowAiOptions, onlyTools: only };
    } else if (sessionCtx.discoveryMode && sessionCtx.discoveryPrompt) {
      const only = Array.isArray(sessionCtx.nodeOnlyTools) && sessionCtx.nodeOnlyTools.length > 0 ? sessionCtx.nodeOnlyTools : undefined;
      flowAiOptions = { flowPrompt: sessionCtx.discoveryPrompt, onlyTools: only };
    }

    const recent = await listMessages(conversationId, 30);
    const aiResult = await processAIMessage(conv as any, recent, customerMessage, flowAiOptions);
    if (aiResult.response) {
      const sendRes = await sendTextFromNumber(phoneNumberId, conv.phone, aiResult.response);
      const botMsg = await createMessage({
        conversationId, content: aiResult.response, senderType: "bot", senderName: BOT_NAME, messageType: "text",
        externalId: sendRes?.messageId || undefined,
      });
      if (sendRes?.messageId && botMsg) {
        await updateMessageExternalId(botMsg.id, sendRes.messageId).catch(() => {});
      }
      emitNewMessage(conversationId, botMsg);

      if (aiResult.interactiveMessages && aiResult.interactiveMessages.length > 0) {
        for (const im of aiResult.interactiveMessages) {
          if (im.type === "image" && (im as any).imageUrl) {
            const url = (im as any).imageUrl as string;
            const caption = (im as any).caption || (im as any).body || "";
            const mediaRes = await sendMediaFromNumber(phoneNumberId, conv.phone, url, "image", caption);
            const imgMsg = await createMessage({
              conversationId, content: caption || "[Imagem do veículo]", senderType: "bot", senderName: BOT_NAME, messageType: "image",
              metadata: { mediaUrl: url, caption },
              externalId: mediaRes?.messageId || undefined,
            });
            emitNewMessage(conversationId, imgMsg);
          }
        }
      }
    }
  } finally {
    emitTypingIndicator(conversationId, false, BOT_NAME);
  }
}
