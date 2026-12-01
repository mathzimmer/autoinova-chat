/**
 * Canal do AGENTE v2 no WhatsApp (número com mode = "agent_v2").
 *
 * Isolado do ai.ts/flowEngine. Recebe as mensagens, ESPERA um instante (debounce)
 * pra agrupar mensagens que chegam juntas (ex: várias fotos) e responde UMA vez.
 * Envia fotos sem legenda primeiro, depois o texto em bolhas. Espelha no inbox.
 *
 * Use só num NÚMERO DE TESTE — não afeta os outros números nem conversas existentes.
 */
import { mirrorOfficialMessage, listMessages, createMessage, getConversationById, getMessageByExternalId, upsertLead, assignSellerRoundRobin, updateConversation } from "./db";
import { sendTextFromNumber, sendMediaFromNumber, sendTypingIndicatorFromNumber, getWhatsappNumberByPhoneNumberId } from "./whatsappMultiNumber";
import { sendSellerNotification, getMediaUrl } from "./whatsapp";
import { processWhatsAppMedia } from "./media";
import { transcribeAudio } from "./_core/voiceTranscription";
import { runAgentV2Turn, type ChatTurn } from "./agentV2";
import { emitNewMessage, emitConversationUpdate } from "./socket";
import {
  claimExternalIdInFlight, releaseExternalIdInFlight,
  registerDebounceCanceller, isGlobalAiEnabled, isPhoneBlocklisted,
} from "./coexistence";

const BOT_NAME = "IA (v2)";
const DEBOUNCE_MS = 6000; // agrupa mensagens que chegam nesse intervalo

const timers = new Map<number, ReturnType<typeof setTimeout>>();
const pending = new Map<number, { phoneNumberId: string; phone: string }>();

export function cancelAgentV2Debounce(conversationId: number): void {
  const t = timers.get(conversationId);
  if (t) {
    clearTimeout(t);
    timers.delete(conversationId);
  }
  pending.delete(conversationId);
}
registerDebounceCanceller(cancelAgentV2Debounce);

export async function handleAgentV2Message(body: any, phoneNumberId: string): Promise<boolean> {
  const value = body?.entry?.[0]?.changes?.[0]?.value;
  const msgs: any[] = Array.isArray(value?.messages) ? value.messages : [];
  if (msgs.length === 0) return false;

  const contacts: any[] = Array.isArray(value?.contacts) ? value.contacts : [];
  let numToken: string | undefined;
  try {
    const rec = await getWhatsappNumberByPhoneNumberId(phoneNumberId);
    numToken = (rec as any)?.accessToken || undefined;
  } catch { /* fallback token */ }

  let processedAny = false;

  for (const msg of msgs) {
    const whatsappMessageId: string | undefined = msg?.id;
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
      let messageType: "text" | "image" | "audio" | "video" | "document" = "text";
      let mediaUrl: string | undefined;
      let transcript: string | undefined;

      if (msg.type === "text") {
        content = msg.text?.body || "";
      } else if (msg.type === "interactive") {
        const it = msg.interactive?.type;
        content = it === "button_reply" ? (msg.interactive?.button_reply?.title || "")
          : it === "list_reply" ? (msg.interactive?.list_reply?.title || "")
          : "[resposta interativa]";
      } else if (msg.type === "image") {
        messageType = "image";
        const mediaId = msg.image?.id;
        if (mediaId) {
          try { const s3 = await processWhatsAppMedia(mediaId, "image", msg.image?.mime_type, numToken); mediaUrl = s3?.url; } catch { /* noop */ }
        }
        content = msg.image?.caption || "[imagem enviada pelo cliente]";
      } else if (msg.type === "video") {
        messageType = "video";
        const mediaId = msg.video?.id;
        if (mediaId) {
          try { const s3 = await processWhatsAppMedia(mediaId, "video" as any, msg.video?.mime_type, numToken); mediaUrl = s3?.url; } catch { /* noop */ }
        }
        content = msg.video?.caption || "[vídeo enviado pelo cliente]";
      } else if (msg.type === "document") {
        messageType = "document";
        const mediaId = msg.document?.id;
        if (mediaId) {
          try { const s3 = await processWhatsAppMedia(mediaId, "document", msg.document?.mime_type, numToken); mediaUrl = s3?.url; } catch { /* noop */ }
        }
        content = `[Documento: ${msg.document?.filename || "arquivo"}]`;
      } else if (msg.type === "audio") {
        messageType = "audio";
        content = "[mensagem de áudio]";
        try {
          const mediaId = msg.audio?.id; const mime = msg.audio?.mime_type;
          if (mediaId) {
            const s3 = await processWhatsAppMedia(mediaId, "audio", mime, numToken);
            mediaUrl = s3?.url || (await getMediaUrl(mediaId, numToken)) || undefined;
            if (mediaUrl) {
              const t = await transcribeAudio({ audioUrl: mediaUrl, language: "pt", prompt: "Mensagem de voz de cliente sobre compra/troca/financiamento de veículos." });
              if (t && "text" in t && (t as any).text) { transcript = (t as any).text; content = (t as any).text; }
            }
          }
        } catch (e) { console.error("[AgentV2Channel] transcrição de áudio falhou:", e); }
      } else {
        content = `[${msg.type}]`;
      }

      // Reply/quote do WhatsApp: injeta texto citado como contexto
      if (msg.context?.id) {
        try {
          const quoted = await getMessageByExternalId(msg.context.id);
          if (quoted?.content) content = `[Respondendo à mensagem: "${String(quoted.content).replace(/\*/g, "").slice(0, 180)}"] ${content}`.trim();
        } catch { /* noop */ }
      }

      // Auto-leitura DESLIGADA (coexistência: aparecia lida no app + tique azul automático).
      const mirror = await mirrorOfficialMessage({
        phoneNumberId, phone, contactName: name, content, transcript,
        messageType: messageType as any, direction: "inbound",
        senderName: name || phone || "Cliente", mediaUrl,
        externalId: whatsappMessageId, timestamp: msg.timestamp ? Number(msg.timestamp) * 1000 : Date.now(),
      } as any);
      if (!mirror) continue;
      processedAny = true;
      const conversationId = mirror.conversationId;
      emitNewMessage(conversationId, mirror.message);
      emitConversationUpdate(conversationId, {});

      // Captura atribuição de anúncio CTWA (ex: cliente clicou no anúncio da Triton)
      if (msg.referral) {
        import("./agentV2Runtime").then((m) => m.captureCtwaReferral(conversationId, phone, msg.referral)).catch(() => {});
      }

      // Marca reengajamento/resgate como respondido + aplica resposta de campanha (tag/fluxo)
      import("./reengagement").then((m) => m.markReengagementResponded(conversationId)).catch(() => {});
      import("./rescueJob").then((m) => m.markRescueResponded(conversationId)).catch(() => {});
      import("./campaignService").then((m) => m.applyCampaignResponseToConversation(conversationId, phone)).catch(() => {});

      // Debounce: (re)agenda a resposta. Se chegar outra mensagem antes de disparar,
      // o timer reinicia e tudo é respondido de uma vez só.
      pending.set(conversationId, { phoneNumberId, phone });
      const existing = timers.get(conversationId);
      if (existing) clearTimeout(existing);
      timers.set(conversationId, setTimeout(() => {
        timers.delete(conversationId);
        const info = pending.get(conversationId);
        pending.delete(conversationId);
        if (info) respondAgentV2(conversationId, info.phoneNumberId, info.phone).catch((e) => console.error("[AgentV2Channel] resposta falhou:", e));
      }, DEBOUNCE_MS));
    } finally {
      releaseExternalIdInFlight(whatsappMessageId);
    }
  }

  return processedAny;
}

/** Roda o agente UMA vez, juntando as mensagens não respondidas do cliente. */
async function respondAgentV2(conversationId: number, phoneNumberId: string, phone: string): Promise<void> {
  // Freio de emergência global e blocklist
  if (!(await isGlobalAiEnabled())) return;
  if (await isPhoneBlocklisted(phone)) return;

  const conv = await getConversationById(conversationId);
  if (!conv || !conv.phone) return;

  // Respeita humano em coexistência, IA pausada ou handoff já concluído
  const meta = ((conv.metadata as Record<string, unknown>) || {});
  if (conv.routingState === "human" || conv.routingState === "handed_off") return;
  if (conv.aiActive === false) return;
  if (meta.handedOffAt) return;

  const { sliceCurrentCycleMessages, resolveRecentAdContext, syncAgentV2LeadProgress } = await import("./agentV2Runtime");
  const { resetSession } = await import("./agentV2");

  const recent = await listMessages(conversationId, 40);
  const ordered = [...recent].sort((a: any, b: any) => (a.id || 0) - (b.id || 0));
  const { cycle, startedFreshCycle } = sliceCurrentCycleMessages(ordered, meta);
  if (startedFreshCycle) {
    resetSession(String(conversationId));
    await updateConversation(conversationId, {
      metadata: { ...meta, aiSessionStartedAt: Date.now() - 60_000, agentV2State: undefined },
    } as any).catch(() => {});
  }

  // Batch = mensagens do cliente depois da última resposta do bot dentro do ciclo atual.
  let lastBotIdx = -1;
  for (let i = cycle.length - 1; i >= 0; i--) {
    if (cycle[i].senderType === "bot" || cycle[i].senderType === "agent") { lastBotIdx = i; break; }
  }
  const batch = cycle.slice(lastBotIdx + 1).filter((m: any) => m.senderType === "customer");
  if (batch.length === 0) return; // nada novo a responder

  // "Digitando…" pro cliente enquanto o agente pensa (some ao enviar a 1ª msg
  // ou após 25s). Usa o id da última mensagem recebida do cliente.
  const lastExternalId = [...batch].reverse().find((m: any) => m.externalId)?.externalId;
  if (lastExternalId) sendTypingIndicatorFromNumber(phoneNumberId, lastExternalId).catch(() => {});

  // Junta o batch numa "mensagem atual" (várias fotos viram uma coisa só).
  const imgs = batch.filter((m: any) => m.messageType === "image").length;
  const textos = batch.filter((m: any) => m.messageType !== "image").map((m: any) => m.content).filter(Boolean);
  let messageText = textos.join("\n").trim();
  if (imgs > 0) messageText = `${messageText ? messageText + "\n" : ""}[o cliente enviou ${imgs} ${imgs === 1 ? "foto" : "fotos"}]`.trim();
  if (!messageText) messageText = batch[batch.length - 1].content || "";

  // Histórico = tudo antes do batch dentro do ciclo atual.
  const history: ChatTurn[] = cycle
    .slice(0, lastBotIdx + 1)
    .filter((m: any) => m.senderType === "customer" || m.senderType === "bot")
    .map((m: any) => ({ role: m.senderType === "customer" ? "user" : "assistant", content: m.content || "" }));

  const adContext = await resolveRecentAdContext(conversationId, meta);

  let out;
  try {
    out = await runAgentV2Turn({ sessionId: String(conversationId), history: history.slice(-20), message: messageText, adContext });
  } catch (e: any) {
    console.error("[AgentV2Channel] runAgentV2Turn falhou:", e);
    // Alerta o time no Sino do CRM para o cliente não ficar no vácuo
    try {
      const { createTeamNotification, getActiveTeamMembers, getUserByOpenId } = await import("./db");
      const admins = (await getActiveTeamMembers()).filter((m: any) => m.cargo === "admin" || m.cargo === "gerente");
      for (const adm of admins.slice(0, 3)) {
        const usr = await getUserByOpenId(`team_member_${adm.id}`).catch(() => null);
        await createTeamNotification({
          userId: usr?.id || adm.id,
          type: "ai_error",
          title: `⚠️ IA falhou ao responder ${conv.contactName || phone}`,
          message: String(e?.message || "Erro na LLM — verifique créditos/chaves e atenda manualmente.").slice(0, 220),
          conversationId,
        });
      }
    } catch { /* best-effort */ }
    return;
  }

  // FOTOS primeiro (sem legenda), depois o TEXTO em bolhas (gravando externalId para evitar eco duplicado).
  for (const img of out.images || []) {
    let mediaExternalId: string | undefined;
    try {
      const res = await sendMediaFromNumber(phoneNumberId, phone, img.url, "image", img.caption || undefined);
      mediaExternalId = res?.messageId || undefined;
    } catch (e) { console.error("[AgentV2Channel] envio foto falhou:", e); }
    const im = await createMessage({
      conversationId, content: "[Imagem do veículo]", senderType: "bot", senderName: BOT_NAME, messageType: "image",
      metadata: { mediaUrl: img.url },
      externalId: mediaExternalId,
    });
    emitNewMessage(conversationId, im);
    await new Promise((r) => setTimeout(r, 300)); // pequeno intervalo entre fotos
  }
  if ((out.images || []).length) await new Promise((r) => setTimeout(r, 1500)); // deixa as fotos assentarem antes do texto

  const parts = (out.messages && out.messages.length ? out.messages : (out.reply ? [out.reply] : []));
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    let textExternalId: string | undefined;
    try {
      const res = await sendTextFromNumber(phoneNumberId, phone, part);
      textExternalId = res?.messageId || undefined;
    } catch (e) { console.error("[AgentV2Channel] envio texto falhou:", e); }
    const bm = await createMessage({
      conversationId, content: part, senderType: "bot", senderName: BOT_NAME, messageType: "text",
      externalId: textExternalId,
    });
    emitNewMessage(conversationId, bm);
    if (i < parts.length - 1) await new Promise((r) => setTimeout(r, 250));
  }

  // Atualiza "Dados do Lead" em tempo real a cada turno (mesmo antes do handoff)
  if (!out.handoff) {
    await syncAgentV2LeadProgress(conversationId, phone, out);
  }

  // HANDOFF real: grava o lead, pausa a IA, roteia pro vendedor da LOJA do carro e notifica.
  if (out.handoff) {
    try {
      const L: any = out.lead || {};
      const vehShown = out.shownVehicles?.find((x) => x.id === L.veiculoId);
      const vehTitle = vehShown
        ? `${vehShown.title}${vehShown.year ? ` ${vehShown.year}` : ""}`
        : undefined;
      await upsertLead({
        conversationId, phone,
        name: L.nome, city: L.cidade,
        cpf: L.finCpf, birthDate: L.finNascimento,
        vehicleId: L.veiculoId,
        vehicleInterest: vehTitle || L.veiculoInteresse,
        hasTrade: L.temTroca,
        tradeVehicle: L.trocaModelo, tradeYear: L.trocaAno, tradeKm: L.trocaKm,
        paymentMethod: L.pagamento, downPayment: L.finEntrada,
        notes: out.handoff.resumo,
        funnelStatus: "encaminhado_vendedor",
      } as any);

      const when = new Date();
      const prevMeta = ((conv as any).metadata as Record<string, unknown>) || {};
      await updateConversation(conversationId, {
        aiActive: false,
        routingState: "handed_off",
        metadata: { ...prevMeta, handedOffAt: when.toISOString() },
      } as any);
      emitConversationUpdate(conversationId, { aiActive: false, routingState: "handed_off" });

      const assigned = await assignSellerRoundRobin(conversationId, {
        phone,
        contactName: conv.contactName || undefined,
        preferredStore: L.lojaPreferida || undefined,
      });
      if (assigned?.seller?.phone) {
        const lojaLabel = assigned.routingMode === "global_round_robin"
          ? `${assigned.storeLocation} (rodízio geral)`
          : assigned.storeLocation;
        const notif = await sendSellerNotification(assigned.seller.phone, {
          sellerName: assigned.seller.name,
          customerName: conv.contactName || L.nome || "Cliente",
          customerPhone: phone,
          vehicleInterest: vehTitle || L.veiculoInteresse || "",
          conversationSummary: out.handoff.resumo,
          storeLocation: lojaLabel,
          tradeVehicle: L.temTroca ? [L.trocaModelo, L.trocaAno, L.trocaKm ? `${L.trocaKm} km` : ""].filter(Boolean).join(" ") : null,
          paymentMethod: L.pagamento,
          downPayment: L.finEntrada,
        });
        console.log(`[AgentV2Channel] Lead atribuído a ${assigned.seller.name} (${lojaLabel}) e notificado.`);

        try {
          const hora = when.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
          const nota = `🔁 Lead transferido para ${assigned.seller.name} (${lojaLabel}) em ${hora}.`;
          const sysMsg = await createMessage({
            conversationId, content: nota,
            senderType: "internal", senderName: "Sistema", messageType: "system",
          } as any);
          emitNewMessage(conversationId, sysMsg);

          if (notif?.message) {
            const notifMsg = await createMessage({
              conversationId,
              content: `📤 Mensagem enviada ao vendedor (${assigned.seller.name}):\n\n${notif.message}`,
              senderType: "internal", senderName: "Sistema", messageType: "system",
            } as any);
            emitNewMessage(conversationId, notifMsg);
          }
          await updateConversation(conversationId, {
            aiActive: false,
            routingState: "handed_off",
            metadata: { ...prevMeta, handedOffAt: when.toISOString(), assignedSellerId: assigned.seller.id, assignedSellerName: assigned.seller.name, assignedStore: assigned.storeLocation },
          } as any);
        } catch (e) { console.error("[AgentV2Channel] marca de transferência falhou:", e); }
      } else {
        console.warn("[AgentV2Channel] Sem vendedor ativo pra loja do veículo — lead marcado, sem notificação.");
      }
    } catch (e) {
      console.error("[AgentV2Channel] handoff/atribuição falhou:", e);
    }
  }
}
