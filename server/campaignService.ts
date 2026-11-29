/**
 * Campaign Service — Serviço de envio em massa de templates WhatsApp.
 *
 * Responsável por:
 * - Executar disparos de campanhas (enviar templates para contatos selecionados)
 * - Agendar campanhas recorrentes (a cada X dias)
 * - Rastrear status de entrega (via webhook de status do WhatsApp)
 * - Aplicar tags nas conversas criadas por disparos
 * - Acionar fluxos específicos quando clientes respondem ao disparo
 */

import {
  getCampaignById,
  updateCampaign,
  createCampaignDispatchesBatch,
  updateCampaignDispatch,
  getCampaignDispatchStats,
  getScheduledCampaigns,
  getContactById,
  getCampaignDispatchByWamid,
  updateCampaignDispatchByWamid,
  getCampaignDispatchByPhoneAndCampaign,
  getDb,
  getSetting,
  upsertSetting,
} from "./db";
import { contacts } from "../drizzle/schema";
import { eq, and, inArray } from "drizzle-orm";
import { sendWhatsAppTemplate, resolveTemplateCreds } from "./whatsappTemplates";
import { isConfigured as isWhatsAppConfigured } from "./whatsapp";

// ─── Execute a campaign run ─────────────────────────────────────────────────

const runningCampaignIds = new Set<number>();

function interpolateCampaignParam(param: string, contactName?: string | null): string {
  const full = (contactName || "").trim() || "cliente";
  const first = full.split(/\s+/)[0] || "cliente";
  return param
    .replace(/\{\{\s*nome_completo\s*\}\}|\{\s*nome_completo\s*\}/gi, full)
    .replace(/\{\{\s*nome\s*\}\}|\{\s*nome\s*\}/gi, first);
}

export async function executeCampaign(campaignId: number): Promise<{
  sent: number;
  failed: number;
  total: number;
}> {
  if (runningCampaignIds.has(campaignId)) {
    throw new Error("Esta campanha já está em execução no momento.");
  }

  const campaign = await getCampaignById(campaignId);
  if (!campaign) throw new Error("Campanha não encontrada");
  if (campaign.status === "running") {
    throw new Error("Esta campanha já está marcada como em execução.");
  }

  // Resolve credenciais pelo número escolhido (não exige mais Matriz .env quando usa número oficial)
  const senderPnid: string | null = (campaign as any).senderPhoneNumberId ?? null;
  const creds = await resolveTemplateCreds(senderPnid);
  if (!creds.phoneNumberId || !creds.token) {
    if (!isWhatsAppConfigured()) {
      throw new Error("WhatsApp não configurado para o número de envio escolhido.");
    }
  }

  // Resolve contatos ANTES de marcar como running (trava anti-acidente para base vazia)
  const contactList = await resolveContacts(campaign);
  if (contactList.length === 0) {
    throw new Error(
      "Nenhum destinatário selecionado. Adicione contatos à campanha ou selecione um filtro de público (tags/tipo) antes de disparar."
    );
  }

  runningCampaignIds.add(campaignId);
  console.log(`[Campaign] Executando campanha "${campaign.name}" (ID: ${campaignId}, ${contactList.length} contatos, origem: ${creds.source})`);

  try {
    await updateCampaign(campaignId, { status: "running", totalContacts: contactList.length });

    const db = await getDb();
    if (!db) throw new Error("DB not available");
    const { campaignDispatches } = await import("../drizzle/schema");
    const { sql } = await import("drizzle-orm");

    // Calcula runNumber real usando MAX(runNumber) no banco (evita colisão quando lista cresce)
    const maxRunRows = await db
      .select({ maxRun: sql<number>`COALESCE(MAX(${campaignDispatches.runNumber}), 0)` })
      .from(campaignDispatches)
      .where(eq(campaignDispatches.campaignId, campaignId));
    const runNumber = Number(maxRunRows[0]?.maxRun || 0) + 1;

    // Cria dispatches pendentes
    const dispatches = contactList.map(c => ({
      campaignId,
      contactId: c.id,
      phone: c.phone,
      contactName: c.name || null,
      status: "pending" as const,
      runNumber,
    }));
    await createCampaignDispatchesBatch(dispatches);

    const createdDispatches = await db.select().from(campaignDispatches)
      .where(and(
        eq(campaignDispatches.campaignId, campaignId),
        eq(campaignDispatches.runNumber, runNumber),
      ));

    let sent = 0;
    let failed = 0;
    let pausedByUser = false;

    for (let idx = 0; idx < createdDispatches.length; idx++) {
      const dispatch = createdDispatches[idx];

      // Checa a cada 10 envios se o gestor pausou a campanha
      if (idx > 0 && idx % 10 === 0) {
        const currentState = await getCampaignById(campaignId);
        if (currentState?.status === "paused") {
          pausedByUser = true;
          console.log(`[Campaign] Campanha ${campaignId} pausada manualmente após ${idx} contatos.`);
          break;
        }
      }

      try {
        const personalizedParams = (campaign.bodyParams || []).map((p: string) =>
          interpolateCampaignParam(p, dispatch.contactName)
        );
        const result = await sendWhatsAppTemplate(
          dispatch.phone,
          campaign.templateName,
          personalizedParams,
          campaign.templateLanguage || "pt_BR",
          undefined,
          { phoneNumberId: creds.phoneNumberId, token: creds.token },
        );

        if (result.success) {
          await updateCampaignDispatch(dispatch.id, {
            status: "sent",
            sentAt: new Date(),
            whatsappMessageId: result.messageId || null,
          });
          sent++;

          // Registra a mensagem do template no histórico da conversa para o vendedor ver o contexto
          try {
            const summaryText = `[Campanha: ${campaign.name}] Template "${campaign.templateName}"${
              personalizedParams.length ? ` (${personalizedParams.join(", ")})` : ""
            }`;
            if (senderPnid) {
              const { mirrorOfficialMessage } = await import("./db");
              await mirrorOfficialMessage({
                phoneNumberId: senderPnid,
                phone: dispatch.phone,
                contactName: dispatch.contactName || undefined,
                content: summaryText,
                messageType: "text",
                direction: "outbound",
                senderName: `Campanha: ${campaign.name}`,
                externalId: result.messageId || undefined,
                timestamp: Date.now(),
              });
            } else {
              const { getConversationByPhone, createMessage } = await import("./db");
              const conv = await getConversationByPhone(dispatch.phone);
              if (conv) {
                await createMessage({
                  conversationId: conv.id,
                  content: summaryText,
                  senderType: "bot",
                  senderName: `Campanha: ${campaign.name}`,
                  messageType: "text",
                  externalId: result.messageId || undefined,
                  metadata: { isTemplate: true, campaignId, templateName: campaign.templateName },
                });
              }
            }
          } catch { /* non-critical */ }
        } else {
          await updateCampaignDispatch(dispatch.id, {
            status: "failed",
            errorMessage: result.error || "Erro desconhecido",
          });
          failed++;
        }

        // Rate limit: 500ms entre envios para evitar throttling da Meta
        await new Promise(r => setTimeout(r, 500));
      } catch (err: any) {
        await updateCampaignDispatch(dispatch.id, {
          status: "failed",
          errorMessage: err.message || "Erro ao enviar",
        });
        failed++;
      }
    }

    const now = Date.now();
    const updateData: any = {
      lastRunAt: now,
      totalContacts: contactList.length,
    };

    if (pausedByUser) {
      updateData.status = "paused";
    } else if (campaign.scheduleType === "recurring" && campaign.intervalDays && campaign.intervalDays > 0) {
      updateData.nextRunAt = now + campaign.intervalDays * 24 * 60 * 60 * 1000;
      updateData.status = "scheduled";
    } else {
      updateData.status = "completed";
    }

    await updateCampaign(campaignId, updateData);
    console.log(`[Campaign] Campanha "${campaign.name}" finalizada (${updateData.status}): ${sent} enviados, ${failed} falhas, ${contactList.length} total`);
    return { sent, failed, total: contactList.length };
  } catch (err) {
    // Em erro inesperado, devolve para paused em vez de deixar travada em "running"
    await updateCampaign(campaignId, { status: "paused" }).catch(() => {});
    throw err;
  } finally {
    runningCampaignIds.delete(campaignId);
  }
}

// ─── Resolve contacts for a campaign ────────────────────────────────────────

async function resolveContacts(campaign: any): Promise<Array<{ id: number; name: string; phone: string }>> {
  const db = await getDb();
  if (!db) return [];

  // Filtro de público por tipo (lead | cliente), combinável com os demais
  const hasKindFilter = campaign.filterKind === "lead" || campaign.filterKind === "cliente";
  const kindCond = hasKindFilter ? [eq(contacts.kind, campaign.filterKind)] : [];

  // 1) Lista explícita de contactIds
  if (campaign.contactIds && campaign.contactIds.length > 0) {
    return db.select({
      id: contacts.id,
      name: contacts.name,
      phone: contacts.phone,
    }).from(contacts)
      .where(and(
        inArray(contacts.id, campaign.contactIds),
        eq(contacts.isActive, true),
        ...kindCond,
      ));
  }

  // 2) Filtro por tags
  if (campaign.filterTags && campaign.filterTags.length > 0) {
    const allContacts = await db.select({
      id: contacts.id,
      name: contacts.name,
      phone: contacts.phone,
      tags: contacts.tags,
    }).from(contacts)
      .where(and(eq(contacts.isActive, true), ...kindCond));

    return allContacts.filter(c => {
      if (!c.tags || !Array.isArray(c.tags)) return false;
      return campaign.filterTags.some((tag: string) => (c.tags as string[]).includes(tag));
    });
  }

  // 3) Filtro explícito por tipo (lead ou cliente)
  if (hasKindFilter) {
    return db.select({
      id: contacts.id,
      name: contacts.name,
      phone: contacts.phone,
    }).from(contacts)
      .where(and(eq(contacts.isActive, true), ...kindCond));
  }

  // TRAVA ANTI-ACIDENTE: sem contactIds, sem filterTags e sem filterKind →
  // nunca dispara para a base inteira por engano!
  return [];
}

// ─── Handle delivery status updates from webhook ────────────────────────────

export async function handleCampaignDeliveryStatus(wamid: string, status: string): Promise<boolean> {
  const dispatch = await getCampaignDispatchByWamid(wamid);
  if (!dispatch) return false;

  const statusMap: Record<string, string> = {
    sent: "sent",
    delivered: "delivered",
    read: "read",
    failed: "failed",
  };

  const newStatus = statusMap[status];
  if (!newStatus) return false;

  // Don't downgrade status (e.g., don't go from "read" back to "delivered")
  const statusOrder = ["pending", "sent", "delivered", "read", "responded"];
  const currentIdx = statusOrder.indexOf(dispatch.status);
  const newIdx = statusOrder.indexOf(newStatus);
  if (newStatus !== "failed" && newIdx <= currentIdx) return false;

  const updateData: any = { status: newStatus };
  if (newStatus === "delivered") updateData.deliveredAt = new Date();
  if (newStatus === "read") updateData.readAt = new Date();

  await updateCampaignDispatchByWamid(wamid, updateData);
  return true;
}

// ─── Handle response from customer (mark as responded + trigger flow) ───────

export async function handleCampaignResponse(phone: string): Promise<{
  campaignId: number;
  responseFlowId: number | null;
  conversationTag: string | null;
} | null> {
  const db = await getDb();
  if (!db) return null;

  // Find the most recent dispatch for this phone that was sent/delivered/read
  const { campaignDispatches, campaigns: campaignsTable } = await import("../drizzle/schema");
  const { desc } = await import("drizzle-orm");

  const recentDispatches = await db.select({
    dispatchId: campaignDispatches.id,
    campaignId: campaignDispatches.campaignId,
    status: campaignDispatches.status,
  }).from(campaignDispatches)
    .where(eq(campaignDispatches.phone, phone))
    .orderBy(desc(campaignDispatches.createdAt))
    .limit(5);

  // Find the most recent non-responded dispatch
  const activeDispatch = recentDispatches.find(d =>
    d.status === "sent" || d.status === "delivered" || d.status === "read"
  );

  if (!activeDispatch) return null;

  // Mark as responded
  await updateCampaignDispatch(activeDispatch.dispatchId, {
    status: "responded",
    respondedAt: new Date(),
  });

  // Get campaign details for flow and tag
  const campaign = await getCampaignById(activeDispatch.campaignId);
  if (!campaign) return null;

  return {
    campaignId: campaign.id,
    responseFlowId: campaign.responseFlowId,
    conversationTag: campaign.conversationTag,
  };
}

/**
 * Aplica etiqueta e inicia fluxo de resposta quando o cliente responde a uma campanha
 * em QUALQUER número oficial (Matriz ou instância multi-número/coexistência).
 */
export async function applyCampaignResponseToConversation(conversationId: number, phone: string): Promise<void> {
  try {
    const resp = await handleCampaignResponse(phone);
    if (!resp) return;
    const { getConversationById, updateConversation } = await import("./db");
    const conv = await getConversationById(conversationId);
    if (resp.conversationTag && conv) {
      try {
        const existingMeta = ((conv.metadata as Record<string, unknown>) || {});
        const tags = Array.isArray(existingMeta.tags) ? [...(existingMeta.tags as string[])] : [];
        if (!tags.includes(resp.conversationTag)) tags.push(resp.conversationTag);
        await updateConversation(conversationId, {
          metadata: { ...existingMeta, tags, campaignId: resp.campaignId },
        } as any);
      } catch (e) { console.error("[Campaign] etiqueta resposta falhou:", e); }
    }
    if (resp.responseFlowId) {
      try {
        const { startFlowManually } = await import("./flowEngine");
        await startFlowManually({
          conversationId,
          flowId: resp.responseFlowId,
          phone,
          contactName: conv?.contactName || undefined,
        });
      } catch (e) { console.error("[Campaign] responseFlowId falhou:", e); }
    }
  } catch { /* non-critical */ }
}

/** Destrava campanhas que ficaram presas em "running" se o container reiniciou no meio do disparo. */
async function recoverStuckRunningCampaigns(): Promise<void> {
  try {
    const db = await getDb();
    if (!db) return;
    const { campaigns } = await import("../drizzle/schema");
    const stuck = await db.update(campaigns)
      .set({ status: "paused" })
      .where(eq(campaigns.status, "running"))
      .returning({ id: campaigns.id, name: campaigns.name });
    if (stuck.length > 0) {
      console.warn(`[Campaign] Destravadas ${stuck.length} campanha(s) que ficaram em 'running' após reinício: ${stuck.map(s => s.name).join(", ")}`);
    }
  } catch { /* non-critical */ }
}

// ─── Scheduler job (runs periodically to check scheduled campaigns) ─────────

let campaignSchedulerInterval: ReturnType<typeof setInterval> | null = null;

export async function checkScheduledCampaigns(): Promise<void> {
  try {
    const scheduled = await getScheduledCampaigns();
    if (scheduled.length === 0) return;

    console.log(`[Campaign] ${scheduled.length} campanha(s) agendada(s) para execução`);

    for (const campaign of scheduled) {
      try {
        await executeCampaign(campaign.id);
      } catch (err) {
        console.error(`[Campaign] Erro ao executar campanha ${campaign.id}:`, err);
        await updateCampaign(campaign.id, { status: "scheduled" }); // Keep scheduled on error
      }
    }
  } catch (err) {
    console.error("[Campaign] Erro no scheduler:", err);
  }
}

// Lock distribuído: evita disparo duplicado com múltiplos processos/containers
async function checkScheduledCampaignsLocked(): Promise<void> {
  const { withJobLock } = await import("./jobLock");
  await withJobLock("campaign_scheduler", () => checkScheduledCampaigns());
}

export function startCampaignScheduler(): void {
  // Recupera campanhas que ficaram travadas em 'running' antes de um restart
  void recoverStuckRunningCampaigns();

  // Check every 5 minutes for scheduled campaigns
  if (campaignSchedulerInterval) clearInterval(campaignSchedulerInterval);

  campaignSchedulerInterval = setInterval(() => {
    checkScheduledCampaignsLocked().catch(err =>
      console.error("[Campaign] Erro no job periódico:", err)
    );
  }, 5 * 60 * 1000);

  // Also check on startup after 60s
  setTimeout(() => {
    checkScheduledCampaignsLocked().catch(err =>
      console.error("[Campaign] Erro na primeira verificação:", err)
    );
  }, 60_000);

  console.log("[Campaign] Scheduler iniciado: verificação a cada 5 minutos");
}

export function stopCampaignScheduler(): void {
  if (campaignSchedulerInterval) {
    clearInterval(campaignSchedulerInterval);
    campaignSchedulerInterval = null;
  }
}
