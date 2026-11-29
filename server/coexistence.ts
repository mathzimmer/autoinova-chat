/**
 * Coexistência & Controle de Automação (WhatsApp Business App + API Oficial/Zernio/Evolution).
 *
 * Centraliza 3 garantias críticas para operação real com vendedores:
 *  1. Dedupe concorrente em voo (`claimExternalIdInFlight`): impede que retries
 *     simultâneos da Meta baixem mídia, transcrevam áudio e insiram a mesma
 *     mensagem duas vezes antes do INSERT terminar.
 *  2. Regra de ouro da Coexistência (`pauseAutomationOnHumanReply`): quando o
 *     vendedor responde pelo celular (eco) ou pelo CRM, pausa imediatamente IA,
 *     fluxos ativos e debounces pendentes, além de registrar `lastHumanReplyAt`.
 *  3. Freio de emergência real (`isGlobalAiEnabled`) e blocklist unificada
 *     (`isPhoneBlocklisted`) respeitados por TODOS os motores de IA.
 */
import {
  getConversationById,
  updateConversation,
  pauseFlowSessionByConversation,
  getSetting,
} from "./db";
import { emitConversationUpdate } from "./socket";

// ─── 1. Dedupe concorrente de externalId (wamid) em voo ─────────────────────

const IN_FLIGHT_TTL_MS = 90_000;
const inFlightExternalIds = new Map<string, number>();

function pruneInFlight(now: number) {
  if (inFlightExternalIds.size < 200) return;
  for (const [id, ts] of Array.from(inFlightExternalIds.entries())) {
    if (now - ts > IN_FLIGHT_TTL_MS) inFlightExternalIds.delete(id);
  }
}

/**
 * Tenta reservar o processamento de um externalId (wamid).
 * Retorna `false` se já há outro webhook concorrente processando o mesmo wamid.
 */
export function claimExternalIdInFlight(externalId?: string | null): boolean {
  if (!externalId) return true;
  const now = Date.now();
  pruneInFlight(now);
  const existing = inFlightExternalIds.get(externalId);
  if (existing && now - existing < IN_FLIGHT_TTL_MS) {
    return false;
  }
  inFlightExternalIds.set(externalId, now);
  return true;
}

export function releaseExternalIdInFlight(externalId?: string | null): void {
  if (!externalId) return;
  inFlightExternalIds.delete(externalId);
}

// ─── 2. Registro de canceladores de debounce (sem ciclo de import) ──────────

type DebounceCanceller = (conversationId: number) => void;
const debounceCancellers = new Set<DebounceCanceller>();

export function registerDebounceCanceller(fn: DebounceCanceller): void {
  debounceCancellers.add(fn);
}

export function cancelAllDebouncesForConversation(conversationId: number): void {
  for (const fn of Array.from(debounceCancellers)) {
    try {
      fn(conversationId);
    } catch {
      /* best-effort */
    }
  }
}

// ─── 3. Regra de ouro da Coexistência: humano respondeu → pausa automações ──

export async function pauseAutomationOnHumanReply(
  conversationId: number,
  opts?: {
    assignedTo?: number | null;
    source?: "echo_official" | "echo_zernio" | "echo_evolution" | "echo_instagram" | "crm_send" | "crm_media" | "crm_template";
  },
): Promise<void> {
  // Cancela imediatamente qualquer timer de IA/debounce pendente na RAM
  cancelAllDebouncesForConversation(conversationId);

  // Pausa qualquer sessão de fluxo ativa para não atropelar o vendedor
  await pauseFlowSessionByConversation(conversationId).catch(() => {});

  const conv = await getConversationById(conversationId);
  if (!conv) return;

  const now = Date.now();
  const prevMeta = ((conv.metadata as Record<string, unknown>) || {});
  const nextMeta = {
    ...prevMeta,
    lastHumanReplyAt: now,
    ...(opts?.source ? { lastHumanReplySource: opts.source } : {}),
  };

  const patch: Record<string, unknown> = {
    aiActive: false,
    routingState: "human",
    metadata: nextMeta,
  };
  if (opts?.assignedTo !== undefined && opts.assignedTo !== null) {
    patch.assignedTo = opts.assignedTo;
  }

  const updated = await updateConversation(conversationId, patch as any);
  emitConversationUpdate(conversationId, updated || {
    aiActive: false,
    routingState: "human",
    ...(opts?.assignedTo ? { assignedTo: opts.assignedTo } : {}),
  });
}

// ─── 4. Freio de emergência global & Blocklist unificada ────────────────────

/**
 * Retorna `false` quando o gestor acionou o "Freio de emergência" (ai_global_enabled = false).
 * Default: `true` (se nunca foi configurado).
 */
export async function isGlobalAiEnabled(): Promise<boolean> {
  try {
    const val = await getSetting("ai_global_enabled");
    if (val === "false" || val === "0") return false;
  } catch {
    /* default true */
  }
  return true;
}

/**
 * Verifica se o telefone está na lista de bloqueio da IA (`ai_blocklist_phones`).
 * Compara pelos últimos 8 dígitos (ignora DDI/9º dígito).
 */
export async function isPhoneBlocklisted(phone?: string | null): Promise<boolean> {
  if (!phone) return false;
  try {
    const raw = await getSetting("ai_blocklist_phones");
    if (!raw || !raw.trim()) return false;
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 8) return false;
    const tail = digits.slice(-8);
    const list = raw
      .split(/[\n,;]+/)
      .map((s) => s.replace(/\D/g, ""))
      .filter((s) => s.length >= 8);
    return list.some((entry) => entry.slice(-8) === tail || digits.endsWith(entry) || entry.endsWith(digits));
  } catch {
    return false;
  }
}

/**
 * Checa horário comercial (fuso America/Sao_Paulo).
 * Default: Segunda a Sábado, 08:00 às 19:00.
 */
export function isWithinBusinessHours(
  cfg?: { startHour?: number; endHour?: number; allowedDays?: number[] },
  nowDate: Date = new Date(),
): boolean {
  const startHour = cfg?.startHour ?? 8;
  const endHour = cfg?.endHour ?? 19;
  const allowedDays = cfg?.allowedDays ?? [1, 2, 3, 4, 5, 6]; // Seg..Sáb (0=Dom)
  try {
    const sp = new Date(nowDate.toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
    const day = sp.getDay();
    const hour = sp.getHours();
    return allowedDays.includes(day) && hour >= startHour && hour < endHour;
  } catch {
    const hour = nowDate.getHours();
    return hour >= startHour && hour < endHour;
  }
}
