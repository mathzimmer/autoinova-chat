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

export interface CampaignAudienceFilter {
  funnelStatuses?: string[];
  temperatures?: string[];
  inactiveDaysMin?: number;
  vehicleQuery?: string;
  instanceKey?: string;
  excludeWon?: boolean;
  excludeRecentDispatchDays?: number;
}

/**
 * Resolve público dinâmico a partir do Funil/Histórico de Leads + travas anti-spam.
 * Se `ensureContacts=true` (na execução real), garante que todo lead elegível tenha contato na agenda.
 */
export async function resolveAudienceByFilter(
  filter: CampaignAudienceFilter,
  opts?: { filterKind?: string | null; filterTags?: string[] | null; ensureContacts?: boolean }
): Promise<Array<{ id: number; name: string; phone: string; leadId?: number; funnelStatus?: string; vehicle?: string | null }>> {
  const db = await getDb();
  if (!db) return [];

  const { leads: leadsTable, conversations: convsTable, vehicles: vehiclesTable, campaignDispatches } = await import("../drizzle/schema");
  const { isNull, gte, or, ilike } = await import("drizzle-orm");
  const { normalizePhone } = await import("./phoneNormalize");
  const { syncLeadToContact } = await import("./db");

  const hasFunnel = Array.isArray(filter.funnelStatuses) && filter.funnelStatuses.length > 0;
  const hasTemp = Array.isArray(filter.temperatures) && filter.temperatures.length > 0;
  const hasVeh = Boolean(filter.vehicleQuery && filter.vehicleQuery.trim().length >= 2);
  const hasInst = Boolean(filter.instanceKey && filter.instanceKey !== "all");
  const hasInactive = typeof filter.inactiveDaysMin === "number" && filter.inactiveDaysMin > 0;

  if (!hasFunnel && !hasTemp && !hasVeh && !hasInst && !hasInactive) {
    return [];
  }

  const leadConds: any[] = [eq(leadsTable.isLead, true)];
  if (hasFunnel) {
    leadConds.push(inArray(leadsTable.funnelStatus, filter.funnelStatuses as any));
  }
  if (hasTemp) {
    leadConds.push(inArray(leadsTable.temperature, filter.temperatures as any));
  }
  if (filter.excludeWon && !(hasFunnel && filter.funnelStatuses!.includes("fechado"))) {
    const { ne } = await import("drizzle-orm");
    leadConds.push(ne(leadsTable.funnelStatus, "fechado" as any));
  }

  // Filtro de veículo de interesse (texto no lead OU veículo vinculado)
  if (hasVeh) {
    const q = `%${filter.vehicleQuery!.trim()}%`;
    const matchedVehs = await db
      .select({ id: vehiclesTable.id })
      .from(vehiclesTable)
      .where(or(ilike(vehiclesTable.brand, q), ilike(vehiclesTable.model, q), ilike(vehiclesTable.title, q), ilike(vehiclesTable.category, q))!);
    const vIds = matchedVehs.map((v) => v.id);
    if (vIds.length > 0) {
      leadConds.push(or(ilike(leadsTable.vehicleInterest, q), inArray(leadsTable.vehicleId, vIds))!);
    } else {
      leadConds.push(ilike(leadsTable.vehicleInterest, q));
    }
  }

  // Filtro por instância
  if (hasInst) {
    const inst = filter.instanceKey!;
    const convCond = inst === "matriz"
      ? and(eq(convsTable.channel, "whatsapp" as any), isNull(convsTable.instanceName))
      : inst.startsWith("official:")
        ? and(eq(convsTable.channel, "whatsapp" as any), eq(convsTable.instanceName, inst.slice("official:".length)))
        : inst.startsWith("zernio:")
          ? and(eq(convsTable.channel, "zernio" as any), eq(convsTable.instanceName, inst.slice("zernio:".length)))
          : inst === "instagram"
            ? eq(convsTable.channel, "instagram" as any)
            : and(eq(convsTable.channel, "evolution" as any), eq(convsTable.instanceName, inst));
    const mConvs = await db.select({ id: convsTable.id, leadId: convsTable.leadId }).from(convsTable).where(convCond);
    if (mConvs.length === 0) return [];
    const mLeadIds = Array.from(new Set(mConvs.map((c) => c.leadId).filter((x): x is number => x != null)));
    const mConvIds = mConvs.map((c) => c.id);
    const ors: any[] = [];
    if (mLeadIds.length > 0) ors.push(inArray(leadsTable.id, mLeadIds));
    if (mConvIds.length > 0) ors.push(inArray(leadsTable.conversationId, mConvIds));
    if (ors.length > 0) leadConds.push(or(...ors)!);
  }

  const matchedLeads = await db.select({
    id: leadsTable.id,
    phone: leadsTable.phone,
    name: leadsTable.name,
    fullName: leadsTable.fullName,
    funnelStatus: leadsTable.funnelStatus,
    vehicleInterest: leadsTable.vehicleInterest,
    conversationId: leadsTable.conversationId,
    updatedAt: leadsTable.updatedAt,
  }).from(leadsTable)
    .where(and(...leadConds))
    .limit(2000);

  if (matchedLeads.length === 0) return [];

  // Inatividade: checa última mensagem das conversas do lead
  let eligibleLeads = matchedLeads;
  if (hasInactive) {
    const cutoffMs = Date.now() - filter.inactiveDaysMin! * 86400000;
    const leadIds = matchedLeads.map((l) => l.id);
    const convRows = await db.select({
      id: convsTable.id,
      leadId: convsTable.leadId,
      lastMessageAt: convsTable.lastMessageAt,
    }).from(convsTable).where(inArray(convsTable.leadId, leadIds));
    const lastByLead = new Map<number, number>();
    for (const c of convRows) {
      if (c.leadId == null) continue;
      const t = Number(c.lastMessageAt || 0);
      if (t > (lastByLead.get(c.leadId) || 0)) lastByLead.set(c.leadId, t);
    }
    eligibleLeads = matchedLeads.filter((l) => {
      const lastMs = lastByLead.get(l.id) || (l.updatedAt ? new Date(l.updatedAt).getTime() : 0);
      return lastMs > 0 && lastMs <= cutoffMs;
    });
  }
  if (eligibleLeads.length === 0) return [];

  // Trava anti-spam: excluir quem já recebeu disparo nos últimos X dias
  const recentlyDispatchedPhones = new Set<string>();
  if (typeof filter.excludeRecentDispatchDays === "number" && filter.excludeRecentDispatchDays > 0) {
    const since = new Date(Date.now() - filter.excludeRecentDispatchDays * 86400000);
    const recentRows = await db
      .select({ phone: campaignDispatches.phone })
      .from(campaignDispatches)
      .where(gte(campaignDispatches.createdAt, since));
    for (const r of recentRows) {
      const n = normalizePhone(r.phone) || String(r.phone || "").replace(/\D/g, "");
      if (n) recentlyDispatchedPhones.add(n);
    }
  }

  // Cruza com contatos existentes
  const allContacts = await db.select({
    id: contacts.id,
    name: contacts.name,
    phone: contacts.phone,
    kind: contacts.kind,
    tags: contacts.tags,
    leadId: contacts.leadId,
  }).from(contacts).where(eq(contacts.isActive, true));

  const contactByLeadId = new Map<number, typeof allContacts[0]>();
  const contactByNormPhone = new Map<string, typeof allContacts[0]>();
  for (const c of allContacts) {
    if (c.leadId != null) contactByLeadId.set(c.leadId, c);
    const n = normalizePhone(c.phone) || String(c.phone || "").replace(/\D/g, "");
    if (n && !contactByNormPhone.has(n)) contactByNormPhone.set(n, c);
  }

  const out: Array<{ id: number; name: string; phone: string; leadId?: number; funnelStatus?: string; vehicle?: string | null }> = [];
  const seenPhones = new Set<string>();

  for (const l of eligibleLeads) {
    const norm = normalizePhone(l.phone) || String(l.phone || "").replace(/\D/g, "");
    if (!norm || norm.length < 10 || seenPhones.has(norm)) continue;
    if (recentlyDispatchedPhones.has(norm)) continue;

    let ct = contactByLeadId.get(l.id) || contactByNormPhone.get(norm);
    if (ct) {
      if (filter.excludeWon && ct.kind === "cliente" && !(hasFunnel && filter.funnelStatuses!.includes("fechado"))) continue;
      if (opts?.filterKind && (opts.filterKind === "lead" || opts.filterKind === "cliente") && ct.kind !== opts.filterKind) continue;
      if (opts?.filterTags && opts.filterTags.length > 0) {
        const cTags = Array.isArray(ct.tags) ? ct.tags : [];
        if (!opts.filterTags.some((t) => cTags.includes(t))) continue;
      }
      seenPhones.add(norm);
      out.push({
        id: ct.id,
        name: ct.name || l.fullName || l.name || l.phone,
        phone: ct.phone,
        leadId: l.id,
        funnelStatus: l.funnelStatus || "novo",
        vehicle: l.vehicleInterest || null,
      });
    } else if (opts?.ensureContacts) {
      const createdId = await syncLeadToContact(l.id);
      if (createdId) {
        seenPhones.add(norm);
        out.push({
          id: createdId,
          name: l.fullName || l.name || l.phone,
          phone: norm,
          leadId: l.id,
          funnelStatus: l.funnelStatus || "novo",
          vehicle: l.vehicleInterest || null,
        });
      }
    } else {
      // Prévia: mostra mesmo leads antigos que ainda terão contato criado automaticamente na hora do disparo
      seenPhones.add(norm);
      out.push({
        id: -l.id,
        name: l.fullName || l.name || l.phone,
        phone: norm,
        leadId: l.id,
        funnelStatus: l.funnelStatus || "novo",
        vehicle: l.vehicleInterest || null,
      });
    }
  }
  return out;
}

async function resolveContacts(campaign: any): Promise<Array<{ id: number; name: string; phone: string }>> {
  const db = await getDb();
  if (!db) return [];

  // 0) Segmentação inteligente por Funil / Histórico de Leads (audienceFilter)
  if (campaign.audienceFilter && typeof campaign.audienceFilter === "object") {
    const af = campaign.audienceFilter as CampaignAudienceFilter;
    const hasAf =
      (af.funnelStatuses && af.funnelStatuses.length > 0) ||
      (af.temperatures && af.temperatures.length > 0) ||
      (af.inactiveDaysMin && af.inactiveDaysMin > 0) ||
      (af.vehicleQuery && af.vehicleQuery.trim().length >= 2) ||
      (af.instanceKey && af.instanceKey !== "all");
    if (hasAf) {
      const list = await resolveAudienceByFilter(af, {
        filterKind: campaign.filterKind,
        filterTags: campaign.filterTags,
        ensureContacts: true,
      });
      return list.map((c) => ({ id: c.id, name: c.name, phone: c.phone }));
    }
  }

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

  // TRAVA ANTI-ACIDENTE: sem contactIds, sem filterTags, sem filterKind e sem audienceFilter →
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
