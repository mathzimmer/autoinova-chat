import { useState, useEffect, useMemo } from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  CalendarDays, Users, AlertTriangle, Flame, Trophy, CreditCard,
  MessageSquare, Copy, Send, Settings2, Loader2, RefreshCw, Bot, Clock,
  CheckCircle2, Search, X, Smartphone,
} from "lucide-react";
import { toast } from "sonner";

function todayBR(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}

function offsetDateBR(daysAgo: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(Date.now() - daysAgo * 86400000));
}

function fmtWait(min: number | null | undefined): string {
  if (!min) return "";
  if (min < 60) return `${min}min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h${m}m` : `${h}h`;
}

const FUNNEL_LABELS: Record<string, { label: string; cls: string }> = {
  novo:                 { label: "Novo", cls: "bg-slate-500/15 text-slate-600" },
  interesse_definido:   { label: "Interesse", cls: "bg-sky-500/15 text-sky-700" },
  pagamento_definido:   { label: "Pagamento", cls: "bg-blue-500/15 text-blue-700" },
  dados_pessoais:       { label: "Dados", cls: "bg-indigo-500/15 text-indigo-700" },
  dados_troca:          { label: "Troca", cls: "bg-cyan-500/15 text-cyan-700" },
  encaminhado_vendedor: { label: "Com vendedor", cls: "bg-amber-500/15 text-amber-700" },
  negociando:           { label: "Negociando", cls: "bg-purple-500/15 text-purple-700" },
  fechado:              { label: "Fechado ✅", cls: "bg-emerald-500/15 text-emerald-700" },
  perdido:              { label: "Perdido", cls: "bg-red-500/15 text-red-700" },
};

const CHANNEL_BADGE: Record<string, string> = {
  Oficial: "border-emerald-500/40 text-emerald-700 bg-emerald-500/5",
  "Recepção IA": "border-blue-500/40 text-blue-700 bg-blue-500/10",
  Zernio: "border-sky-500/40 text-sky-700 bg-sky-500/5",
  Evolution: "border-green-500/40 text-green-700 bg-green-500/5",
  Instagram: "border-pink-500/40 text-pink-700 bg-pink-500/5",
  Matriz: "border-violet-500/40 text-violet-700 bg-violet-500/5",
};

export default function DailyDigest() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [, setLocation] = useLocation();

  const [mode, setMode] = useState<"today" | "yesterday" | "7d" | "custom">("today");
  const [customDate, setCustomDate] = useState(todayBR);
  const [showConfig, setShowConfig] = useState(false);
  const [expandedInstances, setExpandedInstances] = useState<Record<string, boolean>>({});

  // Filtros ricos
  const [instanceFilter, setInstanceFilter] = useState<string>("all");
  const [answeredFilter, setAnsweredFilter] = useState<"all" | "unanswered" | "answered">("all");
  const [funnelFilter, setFunnelFilter] = useState<string>("all");
  const [tempFilter, setTempFilter] = useState<string>("all");
  const [signalFilter, setSignalFilter] = useState<"all" | "new" | "visited" | "credit" | "ads" | "high_quality">("all");
  const [searchText, setSearchText] = useState("");

  const queryDate = mode === "today" ? todayBR() : mode === "yesterday" ? offsetDateBR(1) : mode === "7d" ? todayBR() : customDate;
  const queryDays = mode === "7d" ? 7 : 1;

  const { data: digest, isLoading, isFetching, refetch } = trpc.lead.dailyDigest.useQuery(
    { date: queryDate, days: queryDays },
    { refetchInterval: 60000 }
  );

  // Lista de todas as instâncias presentes no período (para o dropdown/chips)
  const allGroups = useMemo(() => {
    if (!digest) return [];
    const list = [...(digest.sellers || [])];
    if (digest.unassigned && digest.unassigned.totalActive > 0) list.push(digest.unassigned);
    return list;
  }, [digest]);

  const hasFilters =
    instanceFilter !== "all" ||
    answeredFilter !== "all" ||
    funnelFilter !== "all" ||
    tempFilter !== "all" ||
    signalFilter !== "all" ||
    searchText.trim().length > 0;

  const clearFilters = () => {
    setInstanceFilter("all");
    setAnsweredFilter("all");
    setFunnelFilter("all");
    setTempFilter("all");
    setSignalFilter("all");
    setSearchText("");
  };

  // Aplica filtros e recalcula KPIs por instância e no placar geral
  const { filteredGroups, filteredTotals } = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, "");

    const outGroups: any[] = [];
    const totals = {
      totalActive: 0, newCount: 0, unansweredCount: 0, hotCount: 0,
      visitedCount: 0, creditApprovedCount: 0, wonCount: 0, lostCount: 0,
    };

    for (const g of allGroups) {
      if (instanceFilter !== "all" && g.sellerKey !== instanceFilter) continue;

      const leads = (g.leads || []).filter((l: any) => {
        if (answeredFilter === "unanswered" && !l.unanswered) return false;
        if (answeredFilter === "answered" && l.unanswered) return false;
        if (funnelFilter !== "all" && l.funnelStatus !== funnelFilter) return false;
        if (tempFilter !== "all" && l.temperature !== tempFilter) return false;
        if (signalFilter === "new" && !l.isNewInPeriod) return false;
        if (signalFilter === "visited" && !l.visitedStore) return false;
        if (signalFilter === "credit" && l.creditApproved !== "sim") return false;
        if (signalFilter === "ads" && (!l.origin || l.origin === "Orgânico")) return false;
        if (signalFilter === "high_quality" && l.quality !== "alta") return false;

        if (q) {
          const hay = `${l.name || ""} ${l.vehicle || ""} ${l.summary || ""} ${l.nextAction || ""} ${l.origin || ""}`.toLowerCase();
          const phoneDigits = String(l.phone || "").replace(/\D/g, "");
          if (!hay.includes(q) && !(qDigits.length >= 3 && phoneDigits.includes(qDigits))) return false;
        }
        return true;
      });

      if (leads.length === 0) continue;

      let newCount = 0, unansweredCount = 0, hotCount = 0, negotiatingCount = 0,
        visitedCount = 0, creditApprovedCount = 0, wonCount = 0, lostCount = 0;
      let maxWaitMinutes: number | null = null;

      for (const l of leads) {
        if (l.isNewInPeriod) newCount++;
        if (l.unanswered) {
          unansweredCount++;
          if (l.waitingMinutes != null && (maxWaitMinutes == null || l.waitingMinutes > maxWaitMinutes)) {
            maxWaitMinutes = l.waitingMinutes;
          }
        }
        if (l.temperature === "quente" || l.temperature === "muito_quente") hotCount++;
        if (l.funnelStatus === "negociando") negotiatingCount++;
        if (l.visitedStore) visitedCount++;
        if (l.creditApproved === "sim") creditApprovedCount++;
        if (l.funnelStatus === "fechado") wonCount++;
        if (l.funnelStatus === "perdido") lostCount++;
      }

      totals.totalActive += leads.length;
      totals.newCount += newCount;
      totals.unansweredCount += unansweredCount;
      totals.hotCount += hotCount;
      totals.visitedCount += visitedCount;
      totals.creditApprovedCount += creditApprovedCount;
      totals.wonCount += wonCount;
      totals.lostCount += lostCount;

      outGroups.push({
        ...g,
        totalActive: leads.length,
        newCount,
        unansweredCount,
        maxWaitMinutes,
        hotCount,
        negotiatingCount,
        visitedCount,
        creditApprovedCount,
        wonCount,
        lostCount,
        leads,
      });
    }

    return { filteredGroups: outGroups, filteredTotals: totals };
  }, [allGroups, instanceFilter, answeredFilter, funnelFilter, tempFilter, signalFilter, searchText]);

  // Config do envio automático às 17h (apenas admin)
  const cfgQuery = trpc.lead.getDailyDigestConfig.useQuery(undefined, { enabled: isAdmin });
  const [cfgEnabled, setCfgEnabled] = useState(false);
  const [cfgHour, setCfgHour] = useState("17:00");
  const [cfgPhonesText, setCfgPhonesText] = useState("");
  const [cfgWeekends, setCfgWeekends] = useState(false);

  useEffect(() => {
    if (cfgQuery.data) {
      setCfgEnabled(cfgQuery.data.enabled);
      setCfgHour(cfgQuery.data.hour || "17:00");
      setCfgPhonesText((cfgQuery.data.phones || []).join(", "));
      setCfgWeekends(cfgQuery.data.includeWeekends);
    }
  }, [cfgQuery.data]);

  const saveCfg = trpc.lead.saveDailyDigestConfig.useMutation({
    onSuccess: () => {
      cfgQuery.refetch();
      toast.success("Configuração do resumo diário salva!");
    },
    onError: (e: any) => toast.error("Erro ao salvar: " + e.message),
  });

  const sendNow = trpc.lead.sendDailyDigestNow.useMutation({
    onSuccess: (res: any) => {
      if (res.sent > 0) toast.success(`Resumo enviado no WhatsApp (${res.sent} destinatário(s))!`);
      else toast.error(res.errors?.[0] || "Configure pelo menos um telefone em 'Envio 17:00' antes de enviar.");
    },
    onError: (e: any) => toast.error("Erro ao enviar: " + e.message),
  });

  const copyWhatsAppText = async () => {
    if (!digest) return;
    const lines: string[] = [];
    lines.push(`📊 *RESUMO DIÁRIO DE LEADS — AUTO INOVA*`);
    lines.push(`📅 ${digest.periodLabel}${hasFilters ? " (filtrado)" : ""}`);
    lines.push("");
    lines.push(
      `*Placar Geral:* Movimentados: ${filteredTotals.totalActive} (${filteredTotals.newCount} novos) | ` +
      `Sem resp.: ${filteredTotals.unansweredCount} | Quentes: ${filteredTotals.hotCount} | ` +
      `Visitas: ${filteredTotals.visitedCount} | Crédito: ${filteredTotals.creditApprovedCount} | Fechados: ${filteredTotals.wonCount}`
    );
    for (const s of filteredGroups) {
      lines.push("");
      lines.push(
        `📱 *${s.sellerName}* — ${s.totalActive} lead(s) | ` +
        `${s.unansweredCount > 0 ? `⚠️ ${s.unansweredCount} sem resp.` : "✅ em dia"}` +
        `${s.wonCount ? ` | 🏆 ${s.wonCount} fechado(s)` : ""}`
      );
      for (const l of s.leads.slice(0, 5)) {
        const flag = l.unanswered ? `⏳${fmtWait(l.waitingMinutes)}` : l.temperature === "muito_quente" ? "🔥🔥" : l.temperature === "quente" ? "🔥" : "•";
        const etapa = FUNNEL_LABELS[l.funnelStatus]?.label || l.funnelStatus;
        lines.push(`  ${flag} *${l.name}*${l.vehicle ? ` — ${l.vehicle}` : ""} (${etapa})`);
        if (l.nextAction) lines.push(`     ↳ ${l.nextAction}`);
        else if (l.summary) lines.push(`     ↳ ${l.summary}`);
      }
      if (s.leads.length > 5) lines.push(`  _+ ${s.leads.length - 5} outro(s) no CRM_`);
    }
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      toast.success("Resumo copiado para colar no WhatsApp!");
    } catch {
      toast.error("Não foi possível copiar");
    }
  };

  const handleSaveConfig = () => {
    const phones = cfgPhonesText
      .split(/[\n,;]+/)
      .map((s) => s.replace(/\D/g, ""))
      .filter((s) => s.length >= 10);
    if (cfgEnabled && phones.length === 0) {
      toast.error("Informe ao menos um número de WhatsApp (com DDD) para ativar o envio automático.");
      return;
    }
    saveCfg.mutate({
      enabled: cfgEnabled,
      hour: cfgHour || "17:00",
      phones,
      includeWeekends: cfgWeekends,
    });
  };

  const renderGroupCard = (group: any) => {
    const expanded = !!expandedInstances[group.sellerKey];
    const visibleLeads = expanded ? group.leads : group.leads.slice(0, 6);
    const isReception = group.channelType === "Recepção IA";

    return (
      <Card key={group.sellerKey} className={isReception ? "border-blue-500/30 bg-blue-500/[0.02]" : ""}>
        <CardHeader className="py-3 px-4 border-b border-border/60">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className={`h-8 w-8 rounded-full flex items-center justify-center text-xs font-bold ${isReception ? "bg-blue-500/15 text-blue-700" : "bg-primary/10 text-primary"}`}>
                {isReception ? <Bot className="h-4 w-4" /> : <Smartphone className="h-4 w-4" />}
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <CardTitle className="text-sm font-semibold">{group.sellerName}</CardTitle>
                  {group.channelType && (
                    <Badge variant="outline" className={`text-[10px] ${CHANNEL_BADGE[group.channelType] || "border-border text-muted-foreground"}`}>
                      {group.channelType}
                    </Badge>
                  )}
                  {group.instancePhone && (
                    <span className="text-[11px] text-muted-foreground">{group.instancePhone}</span>
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {group.totalActive} lead{group.totalActive !== 1 ? "s" : ""} no período
                  {group.newCount > 0 ? ` · ${group.newCount} novo${group.newCount !== 1 ? "s" : ""}` : ""}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {group.unansweredCount > 0 ? (
                <Badge variant="outline" className="text-[11px] border-red-500/40 bg-red-500/10 text-red-600 gap-1">
                  <AlertTriangle className="h-3 w-3" />
                  {group.unansweredCount} sem resp.{group.maxWaitMinutes ? ` (máx ${fmtWait(group.maxWaitMinutes)})` : ""}
                </Badge>
              ) : (
                <Badge variant="outline" className="text-[11px] border-emerald-500/30 bg-emerald-500/10 text-emerald-700 gap-1">
                  <CheckCircle2 className="h-3 w-3" /> Em dia
                </Badge>
              )}
              {group.hotCount > 0 && (
                <Badge variant="outline" className="text-[11px] border-orange-500/30 bg-orange-500/10 text-orange-600">
                  🔥 {group.hotCount} quente{group.hotCount !== 1 ? "s" : ""}
                </Badge>
              )}
              {group.visitedCount > 0 && (
                <Badge variant="outline" className="text-[11px] border-blue-500/30 bg-blue-500/10 text-blue-600">
                  🏪 {group.visitedCount} visita{group.visitedCount !== 1 ? "s" : ""}
                </Badge>
              )}
              {group.creditApprovedCount > 0 && (
                <Badge variant="outline" className="text-[11px] border-emerald-500/30 bg-emerald-500/10 text-emerald-700">
                  💳 {group.creditApprovedCount} crédito
                </Badge>
              )}
              {group.wonCount > 0 && (
                <Badge variant="outline" className="text-[11px] border-green-600/40 bg-green-600/15 text-green-700 font-semibold">
                  🏆 {group.wonCount} fechado{group.wonCount !== 1 ? "s" : ""}
                </Badge>
              )}
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-0 divide-y divide-border/50">
          {visibleLeads.map((l: any) => {
            const funnel = FUNNEL_LABELS[l.funnelStatus] || { label: l.funnelStatus, cls: "bg-muted text-muted-foreground" };
            return (
              <div
                key={l.leadId}
                className={`px-4 py-2.5 flex flex-col sm:flex-row sm:items-center gap-2 hover:bg-muted/30 transition-colors ${l.unanswered ? "border-l-2 border-l-red-500 bg-red-500/[0.03]" : ""}`}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-semibold text-foreground">{l.name}</span>
                    {l.vehicle && <span className="text-xs text-primary font-medium">· 🚗 {l.vehicle}</span>}
                    <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${funnel.cls}`}>{funnel.label}</span>
                    {l.temperature === "muito_quente" && <span className="text-[10px] text-red-600 font-semibold">🔥🔥</span>}
                    {l.temperature === "quente" && <span className="text-[10px] text-orange-600 font-semibold">🔥</span>}
                    {l.unanswered && l.waitingMinutes && (
                      <span className="text-[10px] font-semibold text-red-600 inline-flex items-center gap-0.5">
                        <Clock className="h-3 w-3" /> {fmtWait(l.waitingMinutes)} sem resposta
                      </span>
                    )}
                    {l.origin && l.origin !== "Orgânico" && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-500/10 text-violet-700">📣 {l.origin}</span>
                    )}
                    {l.visitedStore && <span className="text-[10px] text-blue-600">🏪 Visitou</span>}
                    {l.creditApproved === "sim" && <span className="text-[10px] text-emerald-700">💳 Crédito OK</span>}
                  </div>
                  {(l.summary || l.nextAction) && (
                    <div className="text-xs text-muted-foreground leading-snug">
                      {l.summary && <span className="line-clamp-1">{l.summary}</span>}
                      {l.nextAction && (
                        <span className="block text-[11px] text-fuchsia-700 dark:text-fuchsia-400 font-medium mt-0.5">
                          ➡️ {l.nextAction}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2.5 text-xs gap-1"
                    onClick={() => setLocation(`/inbox?conv=${l.conversationId}`)}
                  >
                    <MessageSquare className="h-3 w-3" /> Chat
                  </Button>
                </div>
              </div>
            );
          })}
          {group.leads.length > 6 && (
            <div className="px-4 py-2 text-center">
              <button
                type="button"
                onClick={() => setExpandedInstances((p) => ({ ...p, [group.sellerKey]: !expanded }))}
                className="text-xs font-medium text-primary hover:underline"
              >
                {expanded ? "Mostrar menos" : `Ver todos os ${group.leads.length} leads de ${group.sellerName}`}
              </button>
            </div>
          )}
        </CardContent>
      </Card>
    );
  };

  return (
    <div className="p-5 max-w-6xl mx-auto space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
            <CalendarDays className="h-5 w-5 text-primary" /> Resumo Diário por Instância
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Cada instância representa um vendedor/canal — acompanhe sem resposta, leads quentes e próximo passo.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-border overflow-hidden text-xs">
            {([
              { id: "today", label: "Hoje" },
              { id: "yesterday", label: "Ontem" },
              { id: "7d", label: "7 dias" },
            ] as const).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setMode(opt.id)}
                className={`px-3 py-1.5 font-medium transition-colors ${mode === opt.id ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:text-foreground"}`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <Input
            type="date"
            value={customDate}
            onChange={(e) => { setCustomDate(e.target.value); setMode("custom"); }}
            className="h-8 w-36 text-xs"
          />
          <Button size="sm" variant="outline" className="h-8 text-xs gap-1" onClick={() => refetch()} disabled={isFetching}>
            <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} /> Atualizar
          </Button>
          <Button size="sm" variant="outline" className="h-8 text-xs gap-1" onClick={copyWhatsAppText} disabled={!digest}>
            <Copy className="h-3.5 w-3.5" /> Copiar
          </Button>
          {isAdmin && (
            <>
              <Button size="sm" variant="default" className="h-8 text-xs gap-1" onClick={() => sendNow.mutate({ date: queryDate })} disabled={sendNow.isPending}>
                {sendNow.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                Enviar WhatsApp
              </Button>
              <Button size="sm" variant={showConfig ? "secondary" : "outline"} className="h-8 text-xs gap-1" onClick={() => setShowConfig((v) => !v)}>
                <Settings2 className="h-3.5 w-3.5" /> Envio {cfgHour}
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Painel de configuração do envio automático às 17h */}
      {isAdmin && showConfig && (
        <Card className="border-primary/30 bg-primary/[0.02]">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between gap-3">
              <div>
                <CardTitle className="text-sm">Envio automático diário no WhatsApp</CardTitle>
                <CardDescription className="text-xs">
                  Envia automaticamente o boletim consolidado por instância no horário escolhido (horário de Brasília).
                </CardDescription>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">{cfgEnabled ? "Ativo" : "Desligado"}</span>
                <Switch checked={cfgEnabled} onCheckedChange={setCfgEnabled} />
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-[11px] font-medium text-muted-foreground block mb-1">Horário (BRT)</label>
                <Input type="time" value={cfgHour} onChange={(e) => setCfgHour(e.target.value)} className="h-8 text-sm" />
              </div>
              <div className="sm:col-span-2">
                <label className="text-[11px] font-medium text-muted-foreground block mb-1">
                  WhatsApp(s) do gestor (com DDD, separados por vírgula)
                </label>
                <Input
                  value={cfgPhonesText}
                  onChange={(e) => setCfgPhonesText(e.target.value)}
                  placeholder="Ex: 51997566259, 51999998888"
                  className="h-8 text-sm"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                <input type="checkbox" checked={cfgWeekends} onChange={(e) => setCfgWeekends(e.target.checked)} className="accent-primary" />
                Enviar também aos sábados e domingos
              </label>
              <div className="flex items-center gap-2">
                {cfgQuery.data?.lastSentDate && (
                  <span className="text-[11px] text-muted-foreground">Último envio: {cfgQuery.data.lastSentDate}</span>
                )}
                <Button size="sm" className="h-8 text-xs" disabled={saveCfg.isPending} onClick={handleSaveConfig}>
                  {saveCfg.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}
                  Salvar agendamento
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Barra de Filtros Completa */}
      <Card>
        <CardContent className="p-3 space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2">
            {/* Busca rápida */}
            <div className="relative lg:col-span-2">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <Input
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Buscar cliente, tel, carro ou resumo..."
                className="h-8 text-xs pl-8 pr-7"
              />
              {searchText && (
                <button
                  type="button"
                  onClick={() => setSearchText("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* Instância / Vendedor */}
            <select
              value={instanceFilter}
              onChange={(e) => setInstanceFilter(e.target.value)}
              className="h-8 px-2 text-xs rounded-md border border-border bg-background"
            >
              <option value="all">Todas instâncias ({allGroups.length})</option>
              {allGroups.map((g: any) => (
                <option key={g.sellerKey} value={g.sellerKey}>
                  {g.sellerName} ({g.totalActive})
                </option>
              ))}
            </select>

            {/* Resposta */}
            <select
              value={answeredFilter}
              onChange={(e) => setAnsweredFilter(e.target.value as any)}
              className="h-8 px-2 text-xs rounded-md border border-border bg-background"
            >
              <option value="all">Resposta: Todas</option>
              <option value="unanswered">⚠️ Sem resposta</option>
              <option value="answered">✅ Respondidos</option>
            </select>

            {/* Etapa do Funil */}
            <select
              value={funnelFilter}
              onChange={(e) => setFunnelFilter(e.target.value)}
              className="h-8 px-2 text-xs rounded-md border border-border bg-background"
            >
              <option value="all">Etapa: Todas</option>
              {Object.entries(FUNNEL_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v.label}</option>
              ))}
            </select>

            {/* Temperatura */}
            <select
              value={tempFilter}
              onChange={(e) => setTempFilter(e.target.value)}
              className="h-8 px-2 text-xs rounded-md border border-border bg-background"
            >
              <option value="all">Temperatura: Todas</option>
              <option value="muito_quente">🔥🔥 Muito quente</option>
              <option value="quente">🔥 Quente</option>
              <option value="morno">🌤 Morno</option>
              <option value="frio">🧊 Frio</option>
            </select>
          </div>

          {/* Linha 2: chips rápidos de sinais + atalho de instâncias + limpar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {([
                { id: "all", label: "Todos" },
                { id: "new", label: "✨ Novos no período" },
                { id: "visited", label: "🏪 Visitou loja" },
                { id: "credit", label: "💳 Crédito OK" },
                { id: "ads", label: "📣 Anúncios" },
                { id: "high_quality", label: "🟢 Qualidade Alta" },
              ] as const).map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setSignalFilter(chip.id)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors border ${
                    signalFilter === chip.id
                      ? "bg-primary text-primary-foreground border-primary"
                      : "bg-muted/40 text-muted-foreground border-border hover:text-foreground"
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            {hasFilters && (
              <Button size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground hover:text-foreground gap-1" onClick={clearFilters}>
                <X className="h-3.5 w-3.5" /> Limpar filtros
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Placar Geral (reflete os filtros ativos) */}
      {digest && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
          <Card><CardContent className="p-3">
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>Movimentados</span><Users className="h-3.5 w-3.5" />
            </div>
            <div className="text-2xl font-bold mt-0.5">{filteredTotals.totalActive}</div>
            <div className="text-[11px] text-muted-foreground">{filteredTotals.newCount} novo(s) · {digest.periodLabel}</div>
          </CardContent></Card>

          <Card className={filteredTotals.unansweredCount > 0 ? "border-red-500/40 bg-red-500/[0.03]" : ""}>
            <CardContent className="p-3">
              <div className="flex items-center justify-between text-[11px] text-red-600">
                <span>Sem resposta</span><AlertTriangle className="h-3.5 w-3.5" />
              </div>
              <div className="text-2xl font-bold mt-0.5 text-red-600">{filteredTotals.unansweredCount}</div>
              <div className="text-[11px] text-muted-foreground">aguardando retorno agora</div>
            </CardContent>
          </Card>

          <Card><CardContent className="p-3">
            <div className="flex items-center justify-between text-[11px] text-orange-600">
              <span>Quentes</span><Flame className="h-3.5 w-3.5" />
            </div>
            <div className="text-2xl font-bold mt-0.5">{filteredTotals.hotCount}</div>
            <div className="text-[11px] text-muted-foreground">alta intenção de compra</div>
          </CardContent></Card>

          <Card><CardContent className="p-3">
            <div className="flex items-center justify-between text-[11px] text-blue-600">
              <span>Visitas / Crédito</span><CreditCard className="h-3.5 w-3.5" />
            </div>
            <div className="text-2xl font-bold mt-0.5">{filteredTotals.visitedCount} / {filteredTotals.creditApprovedCount}</div>
            <div className="text-[11px] text-muted-foreground">visitas · crédito aprovado</div>
          </CardContent></Card>

          <Card className={filteredTotals.wonCount > 0 ? "border-emerald-500/40 bg-emerald-500/[0.03]" : ""}>
            <CardContent className="p-3">
              <div className="flex items-center justify-between text-[11px] text-emerald-600">
                <span>Fechados</span><Trophy className="h-3.5 w-3.5" />
              </div>
              <div className="text-2xl font-bold mt-0.5 text-emerald-600">{filteredTotals.wonCount}</div>
              <div className="text-[11px] text-muted-foreground">{filteredTotals.lostCount} perdido(s)</div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Lista por Instância */}
      {isLoading ? (
        <div className="flex items-center justify-center py-16 text-sm text-muted-foreground gap-2">
          <Loader2 className="h-4 w-4 animate-spin" /> Montando resumo por instância…
        </div>
      ) : filteredGroups.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground space-y-2">
            <p>{hasFilters ? "Nenhum lead corresponde aos filtros selecionados." : `Nenhum lead movimentado em ${digest?.periodLabel || "hoje"}.`}</p>
            {hasFilters && (
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={clearFilters}>
                Limpar filtros
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {filteredGroups.map((g) => renderGroupCard(g))}
        </div>
      )}
    </div>
  );
}
