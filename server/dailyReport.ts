/**
 * Relatório gerencial do dia (ao vivo, por data).
 *
 * Monta, a partir dos dados JÁ gravados (leads com temperatura/score/crédito/funil
 * + timestamps das mensagens), um panorama do dia POR INSTÂNCIA:
 *   - cliente, telefone, resumo da negociação
 *   - temperatura/chance de venda (score), crédito aprovado/reprovado
 *   - tempo médio de resposta do vendedor, nº de mensagens do dia
 *   - estágio no funil (acompanhamento até ganho/perda)
 * NÃO roda IA nova — usa o que a inteligência de conversa já persistiu.
 */
import { and, gte, lt, inArray, eq } from "drizzle-orm";
import { getDb } from "./db";
import { conversations as convT, messages as msgT, leads as leadT, evolutionInstances as evoT } from "../drizzle/schema";

const TZ_OFFSET = "-03:00"; // America/Sao_Paulo

export type ReportRow = {
  cliente: string; telefone: string;
  temperatura: string; score: number;
  credito: "aprovado" | "reprovado" | "pendente";
  respostaMin: number | null; mensagens: number;
  funil: string; resumo: string;
  semRespostaHoras: number | null;
};
export type ReportInstance = { instancia: string; profile: string | null; conversas: number; tempoMedioMin: number | null; rows: ReportRow[] };
export type DailyReport = {
  date: string;
  totals: { conversas: number; novos: number; quentes: number; ganhos: number; perdidos: number; creditoAprovado: number; tempoRespostaMedioMin: number | null };
  alertas: string[];
  analise: string;
  instancias: ReportInstance[];
};

function dayBounds(dateStr: string): { start: Date; end: Date } {
  const start = new Date(`${dateStr}T00:00:00${TZ_OFFSET}`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

function creditLabel(v: string | null | undefined): "aprovado" | "reprovado" | "pendente" {
  if (v === "sim") return "aprovado";
  if (v === "nao") return "reprovado";
  return "pendente";
}

export async function buildDailyReport(dateStr: string): Promise<DailyReport> {
  const db = await getDb();
  const empty: DailyReport = { date: dateStr, totals: { conversas: 0, novos: 0, quentes: 0, ganhos: 0, perdidos: 0, creditoAprovado: 0, tempoRespostaMedioMin: null }, alertas: [], analise: "Sem dados para este dia.", instancias: [] };
  if (!db) return empty;

  const { start, end } = dayBounds(dateStr);

  // 1) Mensagens do dia → agrupa por conversa: contagem + tempos de resposta.
  const msgs = await db.select({ id: msgT.id, conversationId: msgT.conversationId, senderType: msgT.senderType, createdAt: msgT.createdAt })
    .from(msgT).where(and(gte(msgT.createdAt, start), lt(msgT.createdAt, end)));
  if (msgs.length === 0) return empty;

  const byConv = new Map<number, { count: number; responses: number[] }>();
  const ordered = [...msgs].sort((a, b) => new Date(a.createdAt as any).getTime() - new Date(b.createdAt as any).getTime());
  for (const m of ordered) {
    const cid = m.conversationId as number;
    let e = byConv.get(cid);
    if (!e) { e = { count: 0, responses: [] }; byConv.set(cid, e); }
    e.count++;
    // Tempo de resposta: cliente → próxima do vendedor/bot.
    const g: any = e as any;
    if (m.senderType === "customer") {
      if (g._lastCust == null) g._lastCust = new Date(m.createdAt as any).getTime();
    } else if (m.senderType === "agent" || m.senderType === "bot") {
      if (g._lastCust != null) {
        e.responses.push((new Date(m.createdAt as any).getTime() - g._lastCust) / 60000);
        g._lastCust = null;
      }
    }
  }
  const convIds = Array.from(byConv.keys());

  // 2) Conversas + leads + instâncias.
  const convs = await db.select().from(convT).where(inArray(convT.id, convIds));
  const convMap = new Map<number, any>(convs.map((c) => [c.id, c]));
  const leadsRows = await db.select().from(leadT).where(inArray(leadT.conversationId, convIds));
  const leadByConv = new Map<number, any>(leadsRows.map((l) => [l.conversationId, l]));
  const insts = await db.select().from(evoT);
  const instByName = new Map<string, any>(insts.map((i) => [i.instanceName, i]));

  const PROFILE_LABEL: Record<string, string> = {
    vendedor: "Vendedor", pre_venda: "Pré-venda", pos_venda: "Pós-venda", financeiro: "Financeiro",
    despachante: "Despachante", consignadora: "Consignadora", marketing: "Marketing", manutencao: "Manutenção",
  };

  const groups = new Map<string, ReportInstance>();
  let totConversas = 0, quentes = 0, ganhos = 0, perdidos = 0, creditoAprov = 0, novos = 0;
  const allResp: number[] = [];
  const now = Date.now();

  for (const cid of convIds) {
    const conv = convMap.get(cid);
    if (!conv) continue;
    const lead = leadByConv.get(cid);
    if (lead && lead.isLead === false) continue; // marcado "não é lead" → fora

    // Rótulo da instância + perfil.
    let instLabel = "Matriz"; let profile: string | null = null;
    if (conv.channel === "evolution" && conv.instanceName) {
      const i = instByName.get(conv.instanceName);
      instLabel = i?.displayName || conv.instanceName;
      profile = i?.profile ? (PROFILE_LABEL[i.profile] || i.profile) : null;
    } else if (conv.channel === "instagram") { instLabel = "Instagram"; }
    else if (conv.instanceName) { instLabel = `Oficial ${conv.instanceName}`; }

    const agg = byConv.get(cid)!;
    const respMin = agg.responses.length ? Math.round(agg.responses.reduce((a, b) => a + b, 0) / agg.responses.length) : null;
    if (respMin != null) allResp.push(respMin);

    const temp = lead?.temperature || "frio";
    const score = lead?.score ?? 0;
    const funil = lead?.funnelStatus || "novo";
    if (temp === "quente" || temp === "muito_quente") quentes++;
    if (/perd/i.test(funil)) perdidos++;
    if (/ganh|vend/i.test(funil)) ganhos++;
    if (lead?.creditApproved === "sim") creditoAprov++;
    if (lead?.createdAt && new Date(lead.createdAt).getTime() >= start.getTime()) novos++;
    totConversas++;

    // Última mensagem do cliente sem resposta → horas parado.
    let semResp: number | null = null;
    const lastMsg = ordered.filter((m) => m.conversationId === cid).slice(-1)[0];
    if (lastMsg && lastMsg.senderType === "customer") {
      semResp = Math.round((now - new Date(lastMsg.createdAt as any).getTime()) / 3600000);
    }

    const row: ReportRow = {
      cliente: conv.contactName || lead?.name || "Cliente",
      telefone: conv.phone || lead?.phone || "",
      temperatura: temp, score,
      credito: creditLabel(lead?.creditApproved),
      respostaMin: respMin, mensagens: agg.count,
      funil, resumo: (lead?.notes || "").toString().slice(0, 240),
      semRespostaHoras: semResp,
    };

    const key = `${instLabel}|${profile || ""}`;
    let g = groups.get(key);
    if (!g) { g = { instancia: instLabel, profile, conversas: 0, tempoMedioMin: null, rows: [] }; groups.set(key, g); }
    g.rows.push(row); g.conversas++;
  }

  // Tempo médio por instância + ordena linhas por score.
  const instancias = Array.from(groups.values()).map((g) => {
    const resp = g.rows.map((r) => r.respostaMin).filter((x): x is number => x != null);
    g.tempoMedioMin = resp.length ? Math.round(resp.reduce((a, b) => a + b, 0) / resp.length) : null;
    g.rows.sort((a, b) => b.score - a.score);
    return g;
  }).sort((a, b) => b.conversas - a.conversas);

  // Alertas: quentes sem resposta, crédito aprovado parado.
  const alertas: string[] = [];
  for (const g of instancias) for (const r of g.rows) {
    if ((r.temperatura === "quente" || r.temperatura === "muito_quente") && r.semRespostaHoras != null && r.semRespostaHoras >= 2)
      alertas.push(`🔥 ${r.cliente} (${g.instancia}) — quente sem resposta há ${r.semRespostaHoras}h`);
    else if (r.credito === "aprovado" && !/ganh|vend/i.test(r.funil) && r.semRespostaHoras != null && r.semRespostaHoras >= 2)
      alertas.push(`💳 ${r.cliente} (${g.instancia}) — crédito aprovado e parado há ${r.semRespostaHoras}h`);
  }

  const tempoMedio = allResp.length ? Math.round(allResp.reduce((a, b) => a + b, 0) / allResp.length) : null;
  const analise = `No dia: ${totConversas} conversas, ${novos} novos leads, ${quentes} quentes, ${ganhos} ganho(s) e ${perdidos} perdido(s). ` +
    (tempoMedio != null ? `Tempo médio de resposta ${tempoMedio} min. ` : "") +
    (alertas.length ? `${alertas.length} ponto(s) de atenção precisam de follow-up hoje.` : "Sem pendências críticas.");

  return {
    date: dateStr,
    totals: { conversas: totConversas, novos, quentes, ganhos, perdidos, creditoAprovado: creditoAprov, tempoRespostaMedioMin: tempoMedio },
    alertas: alertas.slice(0, 20),
    analise,
    instancias,
  };
}
