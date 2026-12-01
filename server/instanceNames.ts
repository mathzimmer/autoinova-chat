/**
 * Resolução centralizada de nomes salvos das instâncias/conexões
 * (WhatsApp Oficial / Coexistência, Evolution, Zernio, Instagram, Matriz).
 *
 * Regra de ouro: a UI e os relatórios devem SEMPRE exibir o nome salvo
 * (`displayName`) da instância — nunca o `phoneNumberId` numérico da Meta.
 */
import { isMatrizActive } from "./matrizConfig";

export interface ResolvedInstance {
  key: string;          // chave canônica: "official:<pnid>" | "zernio:<acc>" | "<evoName>" | "instagram" | "facebook" | "matriz"
  label: string;        // nome salvo (displayName)
  channelType: string;  // "Recepção IA" | "Oficial" | "Evolution" | "Zernio" | "Instagram" | "Facebook" | "Matriz"
  phoneDisplay?: string | null;
  isActive?: boolean;
}

export interface InstanceCatalog {
  officialByPnid: Map<string, any>;
  evoByName: Map<string, any>;
  zernioByAcc: Map<string, any>;
  matrizActive: boolean;
}

export async function loadInstanceCatalog(db: any): Promise<InstanceCatalog> {
  const { whatsappNumbers, evolutionInstances, zernioInstances } = await import("../drizzle/schema");
  const [officialNums, evoNums, zernioNums, matrizActive] = await Promise.all([
    db.select().from(whatsappNumbers).catch(() => [] as any[]),
    db.select().from(evolutionInstances).catch(() => [] as any[]),
    db.select().from(zernioInstances).catch(() => [] as any[]),
    isMatrizActive().catch(() => false),
  ]);

  return {
    officialByPnid: new Map<string, any>(officialNums.map((n: any) => [String(n.phoneNumberId), n])),
    evoByName: new Map<string, any>(evoNums.map((e: any) => [String(e.instanceName), e])),
    zernioByAcc: new Map<string, any>(zernioNums.map((z: any) => [String(z.accountId), z])),
    matrizActive,
  };
}

/** Chave canônica para gravar em `contacts.createdByInstance` e usar em filtros. */
export function canonicalInstanceKey(channel?: string | null, instanceName?: string | null): string | null {
  const ch = (channel || "whatsapp").toLowerCase();
  const inst = instanceName ? String(instanceName).trim() : "";

  if (ch === "whatsapp") {
    return inst ? `official:${inst}` : null; // null = Matriz .env
  }
  if (ch === "evolution") {
    return inst || null;
  }
  if (ch === "zernio") {
    return inst ? `zernio:${inst}` : "zernio";
  }
  if (ch === "instagram") {
    return inst ? `ig:${inst}` : "instagram";
  }
  if (ch === "facebook") {
    return "facebook";
  }
  return inst || null;
}

/** Resolve nome salvo e tipo de canal a partir de `(channel, instanceName)` de uma conversa. */
export function resolveConversationInstance(
  catalog: InstanceCatalog,
  channel?: string | null,
  instanceName?: string | null,
): ResolvedInstance {
  const ch = (channel || "whatsapp").toLowerCase();
  const inst = instanceName ? String(instanceName).trim() : "";

  if (ch === "whatsapp" && inst) {
    const rec = catalog.officialByPnid.get(inst);
    return {
      key: `official:${inst}`,
      label: rec?.displayName || rec?.phoneDisplay || "WhatsApp Oficial",
      channelType: rec?.mode === "agent_v2" ? "Recepção IA" : "Oficial",
      phoneDisplay: rec?.phoneDisplay || null,
      isActive: rec ? !!rec.isActive : undefined,
    };
  }
  if (ch === "evolution" && inst) {
    const rec = catalog.evoByName.get(inst);
    return {
      key: inst,
      label: rec?.displayName || inst,
      channelType: "Evolution",
      phoneDisplay: rec?.phone || null,
      isActive: rec ? rec.status === "connected" : undefined,
    };
  }
  if (ch === "zernio") {
    const rec = inst ? catalog.zernioByAcc.get(inst) : Array.from(catalog.zernioByAcc.values())[0];
    return {
      key: inst ? `zernio:${inst}` : "zernio",
      label: rec?.displayName || rec?.phone || "Zernio",
      channelType: "Zernio",
      phoneDisplay: rec?.phone || null,
      isActive: rec ? !!rec.isActive : undefined,
    };
  }
  if (ch === "instagram") {
    return {
      key: inst ? `ig:${inst}` : "instagram",
      label: "Instagram",
      channelType: "Instagram",
    };
  }
  if (ch === "facebook") {
    return {
      key: "facebook",
      label: "Facebook",
      channelType: "Facebook",
    };
  }
  return {
    key: "matriz",
    label: "WhatsApp Matriz",
    channelType: "Matriz",
    isActive: catalog.matrizActive,
  };
}

/**
 * Resolve um valor armazenado em `contacts.createdByInstance` (tanto formato canônico
 * `official:<pnid>` quanto legado `<pnid>` numérico puro, `zernio`, `<evoName>` ou `null`).
 */
export function resolveStoredInstanceKey(
  catalog: InstanceCatalog,
  storedKey?: string | null,
  fallbackSource?: string | null,
): ResolvedInstance | null {
  const raw = storedKey ? String(storedKey).trim() : "";
  if (!raw) {
    if (fallbackSource === "excel") return { key: "excel", label: "Planilha Excel", channelType: "Importação" };
    if (fallbackSource === "manual") return { key: "manual", label: "Cadastro Manual", channelType: "Manual" };
    return { key: "matriz", label: "WhatsApp Matriz", channelType: "Matriz", isActive: catalog.matrizActive };
  }

  if (raw === "matriz") {
    return { key: "matriz", label: "WhatsApp Matriz", channelType: "Matriz", isActive: catalog.matrizActive };
  }
  if (raw.startsWith("official:")) {
    return resolveConversationInstance(catalog, "whatsapp", raw.slice("official:".length));
  }
  if (raw.startsWith("zernio:")) {
    return resolveConversationInstance(catalog, "zernio", raw.slice("zernio:".length));
  }
  if (raw === "zernio") {
    return resolveConversationInstance(catalog, "zernio", null);
  }
  if (raw === "instagram" || raw.startsWith("ig:")) {
    return resolveConversationInstance(catalog, "instagram", raw.startsWith("ig:") ? raw.slice(3) : null);
  }
  if (raw === "facebook") {
    return resolveConversationInstance(catalog, "facebook", null);
  }

  // Legado: phoneNumberId salvo puro (sem prefixo "official:")
  if (catalog.officialByPnid.has(raw)) {
    return resolveConversationInstance(catalog, "whatsapp", raw);
  }
  // Legado: accountId Zernio salvo puro
  if (catalog.zernioByAcc.has(raw)) {
    return resolveConversationInstance(catalog, "zernio", raw);
  }
  // Evolution (ou nome literal salvo)
  if (catalog.evoByName.has(raw)) {
    return resolveConversationInstance(catalog, "evolution", raw);
  }

  // Se for um ID puramente numérico desconhecido (phoneNumberId antigo removido), evita expor número cru
  if (/^\d{10,}$/.test(raw)) {
    return { key: `official:${raw}`, label: "WhatsApp Oficial (antigo)", channelType: "Oficial" };
  }

  return { key: raw, label: raw, channelType: "Instância" };
}

/** Lista todas as instâncias cadastradas para dropdowns e seletor de "Iniciar conversa". */
export function listAllInstanceOptions(catalog: InstanceCatalog): ResolvedInstance[] {
  const out: ResolvedInstance[] = [];

  for (const rec of Array.from(catalog.officialByPnid.values())) {
    out.push({
      key: `official:${rec.phoneNumberId}`,
      label: rec.displayName || rec.phoneDisplay || "WhatsApp Oficial",
      channelType: rec.mode === "agent_v2" ? "Recepção IA" : "Oficial",
      phoneDisplay: rec.phoneDisplay || null,
      isActive: !!rec.isActive,
    });
  }

  for (const rec of Array.from(catalog.evoByName.values())) {
    out.push({
      key: String(rec.instanceName),
      label: rec.displayName || String(rec.instanceName),
      channelType: "Evolution",
      phoneDisplay: rec.phone || null,
      isActive: rec.status === "connected",
    });
  }

  for (const rec of Array.from(catalog.zernioByAcc.values())) {
    out.push({
      key: `zernio:${rec.accountId}`,
      label: rec.displayName || rec.phone || "Zernio",
      channelType: "Zernio",
      phoneDisplay: rec.phone || null,
      isActive: !!rec.isActive,
    });
  }

  if (catalog.matrizActive) {
    out.push({
      key: "matriz",
      label: "WhatsApp Matriz",
      channelType: "Matriz",
      isActive: true,
    });
  }

  // Ativas primeiro, depois ordem alfabética por nome salvo
  return out.sort((a, b) => Number(!!b.isActive) - Number(!!a.isActive) || a.label.localeCompare(b.label, "pt-BR"));
}
