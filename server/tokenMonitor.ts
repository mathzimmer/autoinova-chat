/**
 * Token Health Monitor — Auto Inova - Matriz Chat
 *
 * Periodically checks the health of all external API tokens (WhatsApp, Meta Ads)
 * and notifies the owner when any token fails or becomes invalid.
 *
 * Checks:
 * 1. WhatsApp System User Token — GET /{phoneNumberId} (should return phone info)
 * 2. Meta Ads Access Token — GET /me (should return user info)
 *
 * Runs every 30 minutes. On failure, sends notification via notifyOwner().
 */

import axios from "axios";
import { notifyOwner } from "./_core/notification";

const WHATSAPP_API_URL = "https://graph.facebook.com/v21.0";
const CHECK_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes

export type TokenStatus = {
  name: string;
  envVar: string;
  phoneNumberId?: string;
  status: "ok" | "failed" | "not_configured";
  message: string;
  lastCheckedAt: number;
};

// In-memory store of last check results
let lastCheckResults: TokenStatus[] = [];
let checkTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Check WhatsApp System User Token health
 */
async function checkWhatsAppToken(): Promise<TokenStatus> {
  // Se a Matriz (.env) estiver desativada, não gera falso alarme de token antigo
  try {
    const { isMatrizActive } = await import("./matrizConfig");
    if (!(await isMatrizActive())) {
      return {
        name: "WhatsApp Matriz (.env)",
        envVar: "WHATSAPP_PHONE_NUMBER_ID",
        status: "not_configured",
        message: "Matriz desativada (usando Números Oficiais em Coexistência)",
        lastCheckedAt: Date.now(),
      };
    }
  } catch { /* fallback */ }

  const token = process.env.WHATSAPP_SYSTEM_USER_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const envVar = process.env.WHATSAPP_SYSTEM_USER_TOKEN
    ? "WHATSAPP_SYSTEM_USER_TOKEN"
    : "WHATSAPP_ACCESS_TOKEN";

  if (!token || !phoneNumberId) {
    return {
      name: "WhatsApp Business API",
      envVar,
      status: "not_configured",
      message: "Token ou Phone Number ID não configurado",
      lastCheckedAt: Date.now(),
    };
  }

  try {
    const response = await axios.get(`${WHATSAPP_API_URL}/${phoneNumberId}`, {
      headers: { Authorization: `Bearer ${token}` },
      timeout: 10000,
    });

    const displayPhone = response.data?.display_phone_number || "OK";
    const qualityRating = response.data?.quality_rating || "N/A";

    return {
      name: "WhatsApp Business API",
      envVar,
      status: "ok",
      message: `Telefone: ${displayPhone} | Qualidade: ${qualityRating}`,
      lastCheckedAt: Date.now(),
    };
  } catch (error: any) {
    const errCode = error?.response?.data?.error?.code;
    const errMsg = error?.response?.data?.error?.message || error.message;
    const statusCode = error?.response?.status;

    let message = `Erro ${statusCode || "desconhecido"}: ${errMsg}`;

    // Specific error messages
    if (statusCode === 401 || errCode === 190) {
      message = "Token expirado ou inválido. Gere um novo token no Meta Business Manager.";
    } else if (errCode === 4) {
      message = "Limite de requisições atingido. Tente novamente em alguns minutos.";
    }

    return {
      name: "WhatsApp Business API",
      envVar,
      status: "failed",
      message,
      lastCheckedAt: Date.now(),
    };
  }
}

/**
 * Check Meta Ads Access Token health
 */
async function checkMetaAdsToken(): Promise<TokenStatus> {
  const token = process.env.META_ADS_ACCESS_TOKEN;
  const envVar = "META_ADS_ACCESS_TOKEN";

  if (!token) {
    return {
      name: "Meta Ads (Marketing API)",
      envVar,
      status: "not_configured",
      message: "Token não configurado",
      lastCheckedAt: Date.now(),
    };
  }

  try {
    const response = await axios.get(`${WHATSAPP_API_URL}/me`, {
      headers: { Authorization: `Bearer ${token}` },
      timeout: 10000,
    });

    const name = response.data?.name || "OK";
    return {
      name: "Meta Ads (Marketing API)",
      envVar,
      status: "ok",
      message: `Conta: ${name}`,
      lastCheckedAt: Date.now(),
    };
  } catch (error: any) {
    const errCode = error?.response?.data?.error?.code;
    const errMsg = error?.response?.data?.error?.message || error.message;
    const statusCode = error?.response?.status;

    let message = `Erro ${statusCode || "desconhecido"}: ${errMsg}`;

    if (statusCode === 401 || errCode === 190) {
      message = "Token expirado ou inválido. Gere um novo token no Meta Business Manager.";
    }

    return {
      name: "Meta Ads (Marketing API)",
      envVar,
      status: "failed",
      message,
      lastCheckedAt: Date.now(),
    };
  }
}

/** Verifica a saúde do token de CADA número oficial ativo cadastrado em Coexistência. */
async function checkOfficialNumbersTokens(): Promise<TokenStatus[]> {
  try {
    const { listWhatsappNumbers } = await import("./whatsappMultiNumber");
    const nums = await listWhatsappNumbers();
    const active = (nums || []).filter((n: any) => n.isActive);
    const fallbackToken = process.env.WHATSAPP_SYSTEM_USER_TOKEN || process.env.WHATSAPP_ACCESS_TOKEN;

    const checks = await Promise.all(active.map(async (n: any): Promise<TokenStatus> => {
      const label = `Coexistência: ${n.displayName || n.phoneDisplay || n.phoneNumberId}`;
      const tok = n.accessToken || fallbackToken;
      if (!tok) {
        return {
          name: label,
          envVar: `official:${n.phoneNumberId}`,
          phoneNumberId: String(n.phoneNumberId),
          status: "failed",
          message: "Sem token configurado neste número nem no .env",
          lastCheckedAt: Date.now(),
        };
      }
      try {
        const resp = await axios.get(`${WHATSAPP_API_URL}/${n.phoneNumberId}`, {
          headers: { Authorization: `Bearer ${tok}` },
          timeout: 10000,
        });
        const displayPhone = resp.data?.display_phone_number || n.phoneDisplay || "OK";
        const quality = resp.data?.quality_rating || "N/A";
        return {
          name: label,
          envVar: `official:${n.phoneNumberId}`,
          phoneNumberId: String(n.phoneNumberId),
          status: "ok",
          message: `${displayPhone} | Qualidade: ${quality}`,
          lastCheckedAt: Date.now(),
        };
      } catch (error: any) {
        const errCode = error?.response?.data?.error?.code;
        const errMsg = error?.response?.data?.error?.message || error.message;
        const statusCode = error?.response?.status;
        const msg = (statusCode === 401 || errCode === 190)
          ? "Token expirado ou inválido — gere novo token permanente no Meta Business Manager."
          : `Erro ${statusCode || "?"}: ${errMsg}`;
        return {
          name: label,
          envVar: `official:${n.phoneNumberId}`,
          phoneNumberId: String(n.phoneNumberId),
          status: "failed",
          message: msg,
          lastCheckedAt: Date.now(),
        };
      }
    }));
    return checks;
  } catch {
    return [];
  }
}

/**
 * Run all token health checks and notify owner + admins on failures
 */
export async function runTokenHealthCheck(): Promise<TokenStatus[]> {
  console.log("[TokenMonitor] Running health check...");

  const [matrizRes, metaAdsRes, officialRes] = await Promise.all([
    checkWhatsAppToken(),
    checkMetaAdsToken(),
    checkOfficialNumbersTokens(),
  ]);
  const results = [matrizRes, ...officialRes, metaAdsRes];

  // Check for failures and notify admins no Sino do CRM + owner
  const failures = results.filter(r => r.status === "failed");

  if (failures.length > 0) {
    const failureDetails = failures
      .map(f => `- ${f.name}: ${f.message}`)
      .join("\n");

    const title = `⚠️ ${failures.length} token(s) WhatsApp/Meta com problema`;
    const content = `Os seguintes tokens precisam de atenção:\n\n${failureDetails}\n\nVerificação em: ${new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}`;

    // Alerta no Sino dos Admins do CRM
    try {
      const { createTeamNotification, getActiveTeamMembers, getUserByOpenId } = await import("./db");
      const admins = (await getActiveTeamMembers()).filter((m: any) => m.cargo === "admin" || m.cargo === "gerente");
      for (const adm of admins.slice(0, 3)) {
        const usr = await getUserByOpenId(`team_member_${adm.id}`).catch(() => null);
        await createTeamNotification({
          userId: usr?.id || adm.id,
          type: "token_error",
          title,
          message: failureDetails.slice(0, 300),
        });
      }
    } catch { /* best-effort */ }

    try {
      await notifyOwner({ title, content });
    } catch { /* opcional */ }
  }

  // Log results
  for (const r of results) {
    const icon = r.status === "ok" ? "✅" : r.status === "failed" ? "❌" : "⚪";
    console.log(`[TokenMonitor] ${icon} ${r.name}: ${r.status} — ${r.message}`);
  }

  lastCheckResults = results;
  return results;
}

/**
 * Get the last health check results (for API endpoint)
 */
export function getLastCheckResults(): TokenStatus[] {
  return lastCheckResults;
}

/**
 * Start periodic token health monitoring
 */
export function startTokenMonitor() {
  // Limpa timer anterior para evitar duplicação (hot-reload)
  if (checkTimer) {
    clearInterval(checkTimer);
    checkTimer = null;
  }

  // Run first check after 10 seconds (let server start)
  setTimeout(() => {
    runTokenHealthCheck().catch(err => {
      console.error("[TokenMonitor] Initial check failed:", err);
    });
  }, 10000);

  // Then run every 30 minutes
  checkTimer = setInterval(() => {
    runTokenHealthCheck().catch(err => {
      console.error("[TokenMonitor] Periodic check failed:", err);
    });
  }, CHECK_INTERVAL_MS);

  console.log("[TokenMonitor] Started. Checking every 30 minutes.");
}

/**
 * Stop the token monitor
 */
export function stopTokenMonitor() {
  if (checkTimer) {
    clearInterval(checkTimer);
    checkTimer = null;
    console.log("[TokenMonitor] Stopped.");
  }
}
