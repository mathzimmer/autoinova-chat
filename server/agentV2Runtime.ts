/**
 * Runtime GENÉRICO do AgentV2 — roda o agente em QUALQUER canal, recebendo um
 * `sender` (text/image). Assim o mesmo agente atende número oficial, Evolution e
 * Zernio (coexistência), sem duplicar a lógica de debounce/handoff.
 *
 * O canal chama respondAgentV2Generic(conversationId, sender). O debounce fica a
 * cargo de cada canal (evolutionAI/zernioAI já agrupam mensagens antes de chamar).
 */
import {
  getConversationById, listMessages, createMessage, upsertLead,
  assignSellerRoundRobin, updateConversation, getSetting, getLeadByConversationId,
} from "./db";
import { runAgentV2Turn, resetSession, type ChatTurn, type AgentResult } from "./agentV2";
import { sendSellerNotification } from "./whatsapp";
import { emitNewMessage, emitConversationUpdate } from "./socket";

const CYCLE_GAP_MS = 24 * 60 * 60 * 1000; // 24h sem falar → trata como novo ciclo na IA (mantendo histórico visual)

/**
 * Captura atribuição de anúncio Click-to-WhatsApp (CTWA) em qualquer número oficial
 * (seja modo normal/coexistência ou modo agent_v2), salvando no lead e em
 * `conversation.metadata.lastAdReferral` para o Agente Principal já saber o carro clicado.
 */
export async function captureCtwaReferral(conversationId: number, phone: string, referral: any): Promise<void> {
  if (!referral || typeof referral !== "object") return;
  const ctwaId = referral.ctwa_clid || undefined;
  const headline = referral.headline || undefined;
  const body = referral.body || undefined;
  const sourceId = referral.source_id || undefined;
  const sourceUrl = referral.source_url || undefined;
  if (!ctwaId && !headline && !sourceId) return;

  try {
    await upsertLead({
      conversationId,
      phone,
      ...(ctwaId ? { ctwaId } : {}),
      utmSource: "meta_ctwa",
      ...(sourceId ? { utmMedium: String(sourceId) } : {}),
      ...(headline || sourceId ? { utmCampaign: String(headline || sourceId) } : {}),
      ...(sourceUrl ? { landingPage: String(sourceUrl) } : {}),
    } as any);
  } catch (e) {
    console.error("[CTWA] erro ao salvar referral no lead:", e);
  }

  try {
    const conv = await getConversationById(conversationId);
    if (conv) {
      const prevMeta = ((conv as any).metadata as Record<string, unknown>) || {};
      await updateConversation(conversationId, {
        metadata: {
          ...prevMeta,
          lastAdReferral: {
            ctwaId: ctwaId || null,
            headline: headline || null,
            body: body || null,
            sourceId: sourceId || null,
            sourceUrl: sourceUrl || null,
            at: Date.now(),
          },
        },
      } as any);
      emitConversationUpdate(conversationId, {});
    }
  } catch (e) {
    console.error("[CTWA] erro ao salvar lastAdReferral na conversa:", e);
  }
}

/**
 * Isola apenas as mensagens do CICLO ATUAL de atendimento para enviar à IA:
 *  - ignora tudo anterior a `metadata.aiSessionStartedAt` (novo ciclo / reset manual);
 *  - ignora tudo anterior a um hiato > 24h entre mensagens consecutivas (cliente que voltou dias depois).
 * O histórico visual no CRM permanece 100% intacto para o vendedor consultar.
 */
export function sliceCurrentCycleMessages(
  ordered: any[],
  meta: Record<string, unknown>,
): { cycle: any[]; startedFreshCycle: boolean } {
  if (!ordered.length) return { cycle: [], startedFreshCycle: false };
  const msgTs = (m: any) => {
    const raw = m?.createdAt;
    const t = raw instanceof Date ? raw.getTime() : raw ? new Date(raw).getTime() : 0;
    return Number.isFinite(t) ? t : 0;
  };

  let cutoffMs = 0;
  if (typeof meta.aiSessionStartedAt === "number" && meta.aiSessionStartedAt > 0) {
    cutoffMs = Math.max(cutoffMs, meta.aiSessionStartedAt);
  }

  let filtered = cutoffMs > 0 ? ordered.filter((m) => msgTs(m) >= cutoffMs) : [...ordered];
  if (!filtered.length) filtered = [ordered[ordered.length - 1]];

  // Detecta hiato > 24h dentro da janela: mantém apenas do último hiato em diante
  let cutIdx = 0;
  for (let i = 1; i < filtered.length; i++) {
    const prev = msgTs(filtered[i - 1]);
    const curr = msgTs(filtered[i]);
    if (prev > 0 && curr > 0 && curr - prev > CYCLE_GAP_MS) {
      cutIdx = i;
    }
  }
  const startedFreshCycle = cutIdx > 0;
  return { cycle: filtered.slice(cutIdx), startedFreshCycle };
}

/** Resolve o contexto do anúncio CTWA recente (< 24h) para injetar na 1ª resposta do Agente. */
export async function resolveRecentAdContext(conversationId: number, meta: Record<string, unknown>): Promise<string | undefined> {
  const ref = meta?.lastAdReferral as any;
  if (ref && typeof ref === "object") {
    const age = Date.now() - Number(ref.at || 0);
    if (age < CYCLE_GAP_MS) {
      const text = [ref.headline, ref.body].filter(Boolean).join(" — ").trim();
      if (text) return text.slice(0, 220);
    }
  }
  try {
    const lead: any = await getLeadByConversationId(conversationId);
    if (lead?.utmSource === "meta_ctwa" && lead?.utmCampaign) {
      const updated = lead.updatedAt ? new Date(lead.updatedAt).getTime() : 0;
      if (updated > 0 && Date.now() - updated < CYCLE_GAP_MS) {
        return String(lead.utmCampaign).slice(0, 220);
      }
    }
  } catch { /* noop */ }
  return undefined;
}

/**
 * Grava turno a turno os dados já coletados pelo Agente V2 no Lead do CRM,
 * mantendo o painel lateral ("Dados do Lead") sempre sincronizado em tempo real.
 */
export async function syncAgentV2LeadProgress(
  conversationId: number,
  phone: string,
  out: AgentResult,
): Promise<void> {
  const L: any = out.lead || {};
  const hasAny = Boolean(
    L.nome || L.cidade || L.veiculoId || L.veiculoInteresse ||
    L.temTroca !== undefined || L.trocaModelo || L.pagamento || L.finEntrada,
  );
  if (!hasAny) return;

  try {
    const vehShown = out.shownVehicles?.find((x) => x.id === L.veiculoId);
    const vehTitle = vehShown ? `${vehShown.title}${vehShown.year ? ` ${vehShown.year}` : ""}` : undefined;
    const existing: any = await getLeadByConversationId(conversationId).catch(() => null);

    // Só avança o funil automaticamente se ainda estiver no início (não regride negociando/fechado)
    const earlyStages = new Set(["novo", "interesse_definido", "pagamento_definido", "dados_troca"]);
    let nextFunnel: string | undefined;
    if (!existing?.funnelStatus || earlyStages.has(existing.funnelStatus)) {
      if (L.pagamento) nextFunnel = "pagamento_definido";
      else if (L.temTroca && L.trocaModelo) nextFunnel = "dados_troca";
      else if (L.veiculoId || L.veiculoInteresse) nextFunnel = "interesse_definido";
    }

    await upsertLead({
      conversationId,
      phone,
      ...(L.nome ? { name: L.nome } : {}),
      ...(L.cidade ? { city: L.cidade } : {}),
      ...(L.veiculoId ? { vehicleId: L.veiculoId } : {}),
      ...(vehTitle || L.veiculoInteresse ? { vehicleInterest: vehTitle || L.veiculoInteresse } : {}),
      ...(L.temTroca !== undefined ? { hasTrade: L.temTroca } : {}),
      ...(L.trocaModelo ? { tradeVehicle: L.trocaModelo } : {}),
      ...(L.trocaAno ? { tradeYear: L.trocaAno } : {}),
      ...(L.trocaKm ? { tradeKm: L.trocaKm } : {}),
      ...(L.pagamento ? { paymentMethod: L.pagamento } : {}),
      ...(L.finEntrada ? { downPayment: L.finEntrada } : {}),
      ...(nextFunnel ? { funnelStatus: nextFunnel } : {}),
    } as any);
    emitConversationUpdate(conversationId, {});
  } catch (e) {
    console.error("[AgentV2] syncAgentV2LeadProgress falhou:", e);
  }
}

export type AgentV2Sender = {
  text: (body: string) => Promise<any>;
  image: (url: string, caption?: string) => Promise<any>;
};

const BOT_NAME = "IA (v2)";

// ─── Config de canais onde o agentV2 está ligado (fora dos números oficiais) ──
// Guardado num setting JSON: { evolution: string[], zernio: string[] }.
type AgentV2Channels = { evolution: string[]; zernio: string[] };
export async function getAgentV2Channels(): Promise<AgentV2Channels> {
  try {
    const raw = await getSetting("agentv2_channels");
    if (raw) {
      const p = JSON.parse(raw);
      return { evolution: Array.isArray(p.evolution) ? p.evolution : [], zernio: Array.isArray(p.zernio) ? p.zernio : [] };
    }
  } catch { /* padrão */ }
  return { evolution: [], zernio: [] };
}
export async function isAgentV2On(kind: "evolution" | "zernio", id?: string | null): Promise<boolean> {
  if (!id) return false;
  const c = await getAgentV2Channels();
  return (c[kind] || []).includes(String(id));
}
export async function setAgentV2Channel(kind: "evolution" | "zernio", id: string, on: boolean, userId?: number): Promise<AgentV2Channels> {
  const { upsertSetting } = await import("./db");
  const c = await getAgentV2Channels();
  const set = new Set(c[kind] || []);
  if (on) set.add(String(id)); else set.delete(String(id));
  c[kind] = Array.from(set);
  await upsertSetting("agentv2_channels", JSON.stringify(c), userId);
  return c;
}

/** Roda um turno do agentV2 numa conversa e envia pelo `sender` do canal. */
export async function respondAgentV2Generic(conversationId: number, sender: AgentV2Sender): Promise<void> {
  const { isGlobalAiEnabled, isPhoneBlocklisted } = await import("./coexistence");
  if (!(await isGlobalAiEnabled())) return;

  const conv = await getConversationById(conversationId);
  if (!conv) return;
  if (await isPhoneBlocklisted(conv.phone)) return;

  // Respeita humano em coexistência, IA pausada ou handoff já concluído
  const meta = ((conv.metadata as Record<string, unknown>) || {});
  if (conv.routingState === "human" || conv.routingState === "handed_off") return;
  if (conv.aiActive === false) return;
  if (meta.handedOffAt) return;

  const recent = await listMessages(conversationId, 40);
  const ordered = [...recent].sort((a: any, b: any) => (a.id || 0) - (b.id || 0));
  const { cycle, startedFreshCycle } = sliceCurrentCycleMessages(ordered, meta);
  if (startedFreshCycle) {
    resetSession(String(conversationId));
    await updateConversation(conversationId, {
      metadata: { ...meta, aiSessionStartedAt: Date.now() - 60_000, agentV2State: undefined },
    } as any).catch(() => {});
  }

  // Batch = mensagens do cliente após a última resposta do bot/atendente dentro do ciclo atual.
  let lastBotIdx = -1;
  for (let i = cycle.length - 1; i >= 0; i--) {
    if (cycle[i].senderType === "bot" || cycle[i].senderType === "agent") { lastBotIdx = i; break; }
  }
  const batch = cycle.slice(lastBotIdx + 1).filter((m: any) => m.senderType === "customer");
  if (batch.length === 0) return;

  const imgs = batch.filter((m: any) => m.messageType === "image").length;
  const textos = batch.filter((m: any) => m.messageType !== "image").map((m: any) => m.content).filter(Boolean);
  let messageText = textos.join("\n").trim();
  if (imgs > 0) messageText = `${messageText ? messageText + "\n" : ""}[o cliente enviou ${imgs} ${imgs === 1 ? "foto" : "fotos"}]`.trim();
  if (!messageText) messageText = batch[batch.length - 1].content || "";

  const history: ChatTurn[] = cycle
    .slice(0, lastBotIdx + 1)
    .filter((m: any) => m.senderType === "customer" || m.senderType === "bot")
    .map((m: any) => ({ role: m.senderType === "customer" ? "user" : "assistant", content: m.content || "" }));

  const adContext = await resolveRecentAdContext(conversationId, meta);

  let out;
  try {
    out = await runAgentV2Turn({ sessionId: String(conversationId), history: history.slice(-20), message: messageText, adContext });
  } catch (e: any) {
    console.error("[AgentV2Runtime] runAgentV2Turn falhou:", e);
    try {
      const { createTeamNotification, getActiveTeamMembers, getUserByOpenId } = await import("./db");
      const admins = (await getActiveTeamMembers()).filter((m: any) => m.cargo === "admin" || m.cargo === "gerente");
      for (const adm of admins.slice(0, 3)) {
        const usr = await getUserByOpenId(`team_member_${adm.id}`).catch(() => null);
        await createTeamNotification({
          userId: usr?.id || adm.id,
          type: "ai_error",
          title: `⚠️ IA (V2) falhou ao responder ${conv.contactName || conv.phone}`,
          message: String(e?.message || "Erro na LLM — verifique chaves/créditos.").slice(0, 220),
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
      const r: any = await sender.image(img.url, undefined);
      mediaExternalId = r?.messageId || r?.key?.id || undefined;
    } catch (e) { console.error("[AgentV2Runtime] envio foto falhou:", e); }
    const im = await createMessage({
      conversationId, content: "[Imagem do veículo]", senderType: "bot", senderName: BOT_NAME, messageType: "image",
      metadata: { mediaUrl: img.url }, externalId: mediaExternalId,
    });
    emitNewMessage(conversationId, im);
    await new Promise((r) => setTimeout(r, 300));
  }
  if ((out.images || []).length) await new Promise((r) => setTimeout(r, 1200));

  const parts = (out.messages && out.messages.length ? out.messages : (out.reply ? [out.reply] : []));
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    let textExternalId: string | undefined;
    try {
      const r: any = await sender.text(part);
      textExternalId = r?.messageId || r?.key?.id || undefined;
    } catch (e) { console.error("[AgentV2Runtime] envio texto falhou:", e); }
    const bm = await createMessage({
      conversationId, content: part, senderType: "bot", senderName: BOT_NAME, messageType: "text",
      externalId: textExternalId,
    });
    emitNewMessage(conversationId, bm);
    if (i < parts.length - 1) await new Promise((r) => setTimeout(r, 250));
  }

  // Mantém o card "Dados do Lead" atualizado em tempo real a cada turno (mesmo antes do handoff)
  if (!out.handoff) {
    await syncAgentV2LeadProgress(conversationId, conv.phone || "", out);
  }

  // HANDOFF real (paridade total com agentV2Channel: pausa IA, salva CPF/nascimento e handedOffAt).
  if (out.handoff) {
    try {
      const L: any = out.lead || {};
      const vehShown = out.shownVehicles?.find((x) => x.id === L.veiculoId);
      const vehTitle = vehShown ? `${vehShown.title}${vehShown.year ? ` ${vehShown.year}` : ""}` : undefined;
      await upsertLead({
        conversationId, phone: conv.phone || "",
        name: L.nome, city: L.cidade,
        cpf: L.finCpf, birthDate: L.finNascimento,
        vehicleId: L.veiculoId, vehicleInterest: vehTitle || L.veiculoInteresse,
        hasTrade: L.temTroca, tradeVehicle: L.trocaModelo, tradeYear: L.trocaAno, tradeKm: L.trocaKm,
        paymentMethod: L.pagamento, downPayment: L.finEntrada,
        notes: out.handoff.resumo, funnelStatus: "encaminhado_vendedor",
      } as any);

      const when = new Date();
      const prevMeta = ((conv as any).metadata as Record<string, unknown>) || {};
      await updateConversation(conversationId, {
        aiActive: false,
        routingState: "handed_off",
        metadata: { ...prevMeta, handedOffAt: when.toISOString() },
      } as any);
      const { emitConversationUpdate } = await import("./socket");
      emitConversationUpdate(conversationId, { aiActive: false, routingState: "handed_off" });

      const assigned = await assignSellerRoundRobin(conversationId, {
        phone: conv.phone || undefined,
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
          customerPhone: conv.phone || "",
          vehicleInterest: vehTitle || L.veiculoInteresse || "",
          conversationSummary: out.handoff.resumo,
          storeLocation: lojaLabel,
          tradeVehicle: L.temTroca ? [L.trocaModelo, L.trocaAno, L.trocaKm ? `${L.trocaKm} km` : ""].filter(Boolean).join(" ") : null,
          paymentMethod: L.pagamento,
          downPayment: L.finEntrada,
        });
        const hora = when.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
        const nota = `🔁 Lead transferido para ${assigned.seller.name} (${lojaLabel}) em ${hora}.`;
        const sysMsg = await createMessage({ conversationId, content: nota, senderType: "internal", senderName: "Sistema", messageType: "system" } as any);
        emitNewMessage(conversationId, sysMsg);
        if (notif?.message) {
          const notifMsg = await createMessage({ conversationId, content: `📤 Mensagem enviada ao vendedor (${assigned.seller.name}):\n\n${notif.message}`, senderType: "internal", senderName: "Sistema", messageType: "system" } as any);
          emitNewMessage(conversationId, notifMsg);
        }
        await updateConversation(conversationId, {
          aiActive: false,
          routingState: "handed_off",
          metadata: { ...prevMeta, handedOffAt: when.toISOString(), assignedSellerId: assigned.seller.id, assignedSellerName: assigned.seller.name, assignedStore: assigned.storeLocation },
        } as any);
      }
    } catch (e) {
      console.error("[AgentV2Runtime] handoff falhou:", e);
    }
  }
}
