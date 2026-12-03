import { useState, useEffect, useMemo } from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  CalendarDays, Users, AlertTriangle, Flame, Trophy, CreditCard,
  MessageSquare, Copy, Send, Settings2, Loader2, RefreshCw, Bot, Clock,
  CheckCircle2, Search, X, Smartphone, SlidersHorizontal, Eye, Sparkles, Phone,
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

function monthStartBR(): string {
  const t = todayBR();
  return `${t.slice(0, 7)}-01`;
}

function fmtWait(min: number | null | undefined): string {
  if (!min) return "";
  if (min < 60) return `${min}min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h${m}m` : `${h}h`;
}

type DigestFields = {
  phone: boolean;
  vehicle: boolean;
  funnel: boolean;
  payment: boolean;
  origin: boolean;
  signals: boolean;
  objections: boolean;
  summary: boolean;
  nextAction: boolean;
};

type DigestTemplate = {
  title: string;
  showPlacarGeral: boolean;
  leadFilterMode: "all" | "priority" | "unanswered_only";
  maxLeadsPerInstance: number;
  includedInstances: string[];
  fields: DigestFields;
  footerNote: string;
};

const DEFAULT_FIELDS: DigestFields = {
  phone: false,
  vehicle: true,
  funnel: true,
  payment: false,
  origin: false,
  signals: true,
  objections: false,
  summary: true,
  nextAction: true,
};

const DEFAULT_TEMPLATE: DigestTemplate = {
  title: "RESUMO DIÁRIO DE LEADS — AUTO INOVA",
  showPlacarGeral: true,
  leadFilterMode: "all",
  maxLeadsPerInstance: 4,
  includedInstances: [],
  fields: { ...DEFAULT_FIELDS },
  footerNote: "",
};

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

const FIELD_TOGGLES: Array<{ key: keyof DigestFields; label: string; hint: string }> = [
  { key: "vehicle", label: "Carro de interesse", hint: "Modelo/ano vinculado" },
  { key: "funnel", label: "Etapa do funil", hint: "Novo, Negociando, Fechado..." },
  { key: "phone", label: "Telefone do cliente", hint: "Número clicável no WhatsApp" },
  { key: "payment", label: "Pagamento / Entrada / Troca", hint: "Forma de pagto e carro na troca" },
  { key: "origin", label: "Origem / Anúncio", hint: "Meta Ads, Lead Ads, Orgânico" },
  { key: "signals", label: "Sinais (Visita / Crédito)", hint: "Visitou loja e Crédito OK" },
  { key: "objections", label: "Objeções detectadas", hint: "Travas identificadas pela IA" },
  { key: "summary", label: "Resumo da IA", hint: "Resumo da negociação" },
  { key: "nextAction", label: "Próximo passo", hint: "Ação sugerida ao vendedor" },
];

type DatePreset = "today" | "yesterday" | "7d" | "month" | "30d" | "custom";

function buildWhatsAppPreviewText(
  periodLabel: string,
  groups: any[],
  totals: {
    totalActive: number; newCount: number; unansweredCount: number; hotCount: number;
    visitedCount: number; creditApprovedCount: number; wonCount: number; lostCount: number;
  },
  tpl: DigestTemplate,
  opts?: { hasFilters?: boolean; applyTemplateInstances?: boolean }
): string {
  const f = tpl.fields;
  const includeSet = opts?.applyTemplateInstances && tpl.includedInstances.length > 0
    ? new Set(tpl.includedInstances)
    : null;
  const list = groups.filter((g) => !includeSet || includeSet.has(g.sellerKey));

  const filterLead = (l: any) => {
    if (tpl.leadFilterMode === "unanswered_only") return !!l.unanswered;
    if (tpl.leadFilterMode === "priority") {
      return !!l.unanswered || l.temperature === "quente" || l.temperature === "muito_quente";
    }
    return true;
  };

  const finalTotals = includeSet
    ? list.reduce(
        (acc, s) => ({
          totalActive: acc.totalActive + s.totalActive,
          newCount: acc.newCount + s.newCount,
          unansweredCount: acc.unansweredCount + s.unansweredCount,
          hotCount: acc.hotCount + s.hotCount,
          visitedCount: acc.visitedCount + s.visitedCount,
          creditApprovedCount: acc.creditApprovedCount + s.creditApprovedCount,
          wonCount: acc.wonCount + s.wonCount,
          lostCount: acc.lostCount + s.lostCount,
        }),
        { totalActive: 0, newCount: 0, unansweredCount: 0, hotCount: 0, visitedCount: 0, creditApprovedCount: 0, wonCount: 0, lostCount: 0 }
      )
    : totals;

  const lines: string[] = [];
  lines.push(`📊 *${tpl.title || DEFAULT_TEMPLATE.title}*`);
  lines.push(`📅 ${periodLabel}${opts?.hasFilters ? " (filtrado)" : ""}`);

  if (tpl.showPlacarGeral) {
    lines.push("");
    lines.push(`*Placar Geral:*`);
    lines.push(
      `• Movimentados: *${finalTotals.totalActive}* (${finalTotals.newCount} novos)\n` +
      `• Aguardando resposta: *${finalTotals.unansweredCount}*\n` +
      `• Quentes: *${finalTotals.hotCount}* · Visitas: *${finalTotals.visitedCount}* · Crédito OK: *${finalTotals.creditApprovedCount}*\n` +
      `• Fechados: *${finalTotals.wonCount}* · Perdidos: *${finalTotals.lostCount}*`
    );
  }

  for (const s of list) {
    const matchingLeads = (s.leads || []).filter(filterLead);
    if (tpl.leadFilterMode !== "all" && matchingLeads.length === 0) continue;

    lines.push("");
    const waitTxt = s.unansweredCount > 0
      ? ` | ⚠️ ${s.unansweredCount} sem resp.${s.maxWaitMinutes ? ` (máx ${fmtWait(s.maxWaitMinutes)})` : ""}`
      : " | ✅ em dia";
    lines.push(`📱 *${s.sellerName}* — ${s.totalActive} lead(s)${waitTxt}`);

    const extras: string[] = [];
    if (s.hotCount) extras.push(`🔥 ${s.hotCount} quente(s)`);
    if (s.visitedCount) extras.push(`🏪 ${s.visitedCount} visita(s)`);
    if (s.creditApprovedCount) extras.push(`💳 ${s.creditApprovedCount} crédito`);
    if (s.wonCount) extras.push(`🏆 ${s.wonCount} fechado(s)`);
    if (extras.length) lines.push(`   ${extras.join(" · ")}`);

    if (tpl.maxLeadsPerInstance > 0) {
      const cap = tpl.maxLeadsPerInstance >= 999 ? matchingLeads.length : tpl.maxLeadsPerInstance;
      for (const l of matchingLeads.slice(0, cap)) {
        const flag = l.unanswered
          ? `⏳${fmtWait(l.waitingMinutes)}`
          : l.temperature === "muito_quente"
            ? "🔥🔥"
            : l.temperature === "quente"
              ? "🔥"
              : "•";
        const carro = f.vehicle && l.vehicle ? ` — ${l.vehicle}` : "";
        const etapa = f.funnel ? ` (${FUNNEL_LABELS[l.funnelStatus]?.label || l.funnelStatus})` : "";
        const tel = f.phone && l.phone ? ` · ${l.phone}` : "";
        lines.push(`   ${flag} *${l.name}*${carro}${etapa}${tel}`);

        const tags: string[] = [];
        if (f.payment) {
          const payParts = [
            l.paymentMethod,
            l.downPayment ? `Entrada ${l.downPayment}` : null,
            l.tradeVehicle ? `Troca: ${l.tradeVehicle}` : null,
          ].filter(Boolean);
          if (payParts.length) tags.push(`💰 ${payParts.join(" · ")}`);
        }
        if (f.origin && l.origin && l.origin !== "Orgânico") tags.push(`📣 ${l.origin}`);
        if (f.signals) {
          if (l.visitedStore) tags.push("🏪 Visitou");
          if (l.creditApproved === "sim") tags.push("💳 Crédito OK");
        }
        if (tags.length) lines.push(`      ${tags.join(" | ")}`);

        if (f.objections && Array.isArray(l.objections) && l.objections.length > 0) {
          lines.push(`      🚧 Objeção: ${l.objections.slice(0, 2).join(", ").slice(0, 95)}`);
        }
        if (f.summary && l.summary) {
          lines.push(`      📝 ${String(l.summary).slice(0, 110)}`);
        }
        if (f.nextAction && l.nextAction) {
          lines.push(`      ↳ ${String(l.nextAction).slice(0, 100)}`);
        }
      }
      if (matchingLeads.length > cap) {
        lines.push(`   _+ ${matchingLeads.length - cap} outro(s) lead(s) no CRM_`);
      }
    }
  }

  if (tpl.footerNote?.trim()) {
    lines.push("");
    lines.push(`_${tpl.footerNote.trim()}_`);
  }

  return lines.join("\n").trim();
}

export default function DailyDigest() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [, setLocation] = useLocation();

  // Período: início e fim (com atalhos rápidos)
  const [preset, setPreset] = useState<DatePreset>("today");
  const [startDate, setStartDate] = useState<string>(todayBR);
  const [endDate, setEndDate] = useState<string>(todayBR);

  const applyPreset = (p: DatePreset) => {
    setPreset(p);
    const today = todayBR();
    if (p === "today") {
      setStartDate(today);
      setEndDate(today);
    } else if (p === "yesterday") {
      const y = offsetDateBR(1);
      setStartDate(y);
      setEndDate(y);
    } else if (p === "7d") {
      setStartDate(offsetDateBR(6));
      setEndDate(today);
    } else if (p === "month") {
      setStartDate(monthStartBR());
      setEndDate(today);
    } else if (p === "30d") {
      setStartDate(offsetDateBR(29));
      setEndDate(today);
    }
  };

  const [showConfig, setShowConfig] = useState(false);
  const [configTab, setConfigTab] = useState<"personalize" | "schedule">("personalize");
  const [expandedInstances, setExpandedInstances] = useState<Record<string, boolean>>({});

  // Filtros ricos na tela
  const [instanceFilter, setInstanceFilter] = useState<string>("all");
  const [answeredFilter, setAnsweredFilter] = useState<"all" | "unanswered" | "answered">("all");
  const [funnelFilter, setFunnelFilter] = useState<string>("all");
  const [tempFilter, setTempFilter] = useState<string>("all");
  const [signalFilter, setSignalFilter] = useState<"all" | "new" | "visited" | "credit" | "ads" | "high_quality">("all");
  const [searchText, setSearchText] = useState("");
  // Balão da conversa (ver sem sair do Meu Dia)
  const [balaoConv, setBalaoConv] = useState<{ id: number; name: string } | null>(null);
  const balaoMsgs = trpc.message.list.useQuery(
    { conversationId: balaoConv?.id as number },
    { enabled: !!balaoConv }
  );

  const { data: digest, isLoading, isFetching, refetch } = trpc.lead.dailyDigest.useQuery(
    { startDate, endDate },
    { refetchInterval: 60000 }
  );

  // Config de agendamento + personalização (salva no banco)
  const cfgQuery = trpc.lead.getDailyDigestConfig.useQuery(undefined, { enabled: isAdmin });
  const iaStyleQuery = trpc.settings.getIaCommentStyle.useQuery(undefined, { enabled: isAdmin });

  const [cfgEnabled, setCfgEnabled] = useState(false);
  const [cfgHour, setCfgHour] = useState("17:00");
  const [cfgPhonesText, setCfgPhonesText] = useState("");
  const [cfgWeekends, setCfgWeekends] = useState(false);
  const [tpl, setTpl] = useState<DigestTemplate>(DEFAULT_TEMPLATE);
  const [iaStyle, setIaStyle] = useState<"objetivo" | "equilibrado" | "detalhado">("objetivo");

  useEffect(() => {
    if (cfgQuery.data) {
      setCfgEnabled(cfgQuery.data.enabled);
      setCfgHour(cfgQuery.data.hour || "17:00");
      setCfgPhonesText((cfgQuery.data.phones || []).join(", "));
      setCfgWeekends(cfgQuery.data.includeWeekends);
      if (cfgQuery.data.template) {
        setTpl({
          ...DEFAULT_TEMPLATE,
          ...cfgQuery.data.template,
          fields: { ...DEFAULT_FIELDS, ...(cfgQuery.data.template.fields || {}) },
        });
      }
    }
  }, [cfgQuery.data]);

  // Para vendedores (não-admin), carrega o template configurado pelo gestor vindo no próprio digest
  useEffect(() => {
    if (!isAdmin && digest?.template) {
      setTpl({
        ...DEFAULT_TEMPLATE,
        ...digest.template,
        fields: { ...DEFAULT_FIELDS, ...(digest.template.fields || {}) },
      });
    }
  }, [isAdmin, digest?.template]);

  useEffect(() => {
    if (iaStyleQuery.data?.style) {
      const s = iaStyleQuery.data.style;
      if (s === "objetivo" || s === "equilibrado" || s === "detalhado") setIaStyle(s);
    }
  }, [iaStyleQuery.data]);

  const saveCfg = trpc.lead.saveDailyDigestConfig.useMutation({
    onSuccess: () => {
      cfgQuery.refetch();
      refetch();
      toast.success("Personalização e agendamento salvos!");
    },
    onError: (e: any) => toast.error("Erro ao salvar: " + e.message),
  });

  const saveIaStyle = trpc.settings.saveIaCommentStyle.useMutation({
    onSuccess: () => {
      iaStyleQuery.refetch();
    },
    onError: (e: any) => toast.error("Erro ao salvar estilo da IA: " + e.message),
  });

  const sendNow = trpc.lead.sendDailyDigestNow.useMutation({
    onSuccess: (res: any) => {
      if (res.sent > 0) toast.success(`Resumo enviado no WhatsApp (${res.sent} destinatário(s))!`);
      else toast.error(res.errors?.[0] || "Configure pelo menos um telefone em 'Personalizar & Envio' antes de enviar.");
    },
    onError: (e: any) => toast.error("Erro ao enviar: " + e.message),
  });

  // Confirmar / descartar venda detectada pela IA (1 clique)
  const confirmWin = trpc.lead.confirmWin.useMutation({
    onSuccess: () => { refetch(); toast.success("Venda confirmada! 🎉"); },
    onError: (e: any) => toast.error(e.message),
  });
  const dismissWin = trpc.lead.dismissWin.useMutation({
    onSuccess: () => { refetch(); toast.success("Ok, não era venda."); },
    onError: (e: any) => toast.error(e.message),
  });
  const LOSS_LABELS: Record<string, string> = {
    credito_reprovado: "Crédito reprovado", troca_avaliacao_baixa: "Avaliação da troca baixa",
    comprou_concorrente: "Comprou em outra loja", vai_pensar: "Vai pensar / indeciso",
    preco_alto: "Achou o preço alto", nao_tinha_o_carro: "Não tínhamos o carro", sumiu: "Parou de responder", outro: "Outro",
  };
  const DEAL_LABELS: Record<string, string> = { venda: "Venda", compra: "Compra", consignacao: "Consignação" };

  // Lista de todas as instâncias presentes no período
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
        if (signalFilter === "high_quality" && l.quality !== "bom" && l.quality !== "alta") return false;

        if (q) {
          const hay = `${l.name || ""} ${l.vehicle || ""} ${l.summary || ""} ${l.nextAction || ""} ${l.origin || ""} ${l.tradeVehicle || ""} ${l.paymentMethod || ""}`.toLowerCase();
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

  const livePreviewText = useMemo(() => {
    if (!digest) return "";
    return buildWhatsAppPreviewText(
      digest.periodLabel,
      allGroups,
      digest.totals,
      tpl,
      { applyTemplateInstances: true }
    );
  }, [digest, allGroups, tpl]);

  const copyWhatsAppText = async () => {
    if (!digest) return;
    const text = buildWhatsAppPreviewText(
      digest.periodLabel,
      filteredGroups,
      filteredTotals,
      tpl,
      { hasFilters, applyTemplateInstances: !hasFilters }
    );
    try {
      await navigator.clipboard.writeText(text);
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
      template: tpl,
    });
    if (iaStyleQuery.data?.style !== iaStyle) {
      saveIaStyle.mutate({ style: iaStyle });
    }
  };

  const toggleField = (key: keyof DigestFields) => {
    setTpl((prev) => ({
      ...prev,
      fields: { ...prev.fields, [key]: !prev.fields[key] },
    }));
  };

  const toggleIncludedInstance = (sellerKey: string) => {
    setTpl((prev) => {
      const exists = prev.includedInstances.includes(sellerKey);
      const next = exists
        ? prev.includedInstances.filter((k) => k !== sellerKey)
        : [...prev.includedInstances, sellerKey];
      return { ...prev, includedInstances: next };
    });
  };

  const renderGroupCard = (group: any) => {
    const expanded = !!expandedInstances[group.sellerKey];
    const visibleLeads = expanded ? group.leads : group.leads.slice(0, 6);
    const isReception = group.channelType === "Recepção IA";
    const f = tpl.fields;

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
            const payParts = f.payment
              ? [
                  l.paymentMethod,
                  l.downPayment ? `Entrada ${l.downPayment}` : null,
                  l.tradeVehicle ? `Troca: ${l.tradeVehicle}` : null,
                ].filter(Boolean)
              : [];

            return (
              <div
                key={l.leadId}
                className={`px-4 py-2.5 flex flex-col sm:flex-row sm:items-center gap-2 hover:bg-muted/30 transition-colors ${l.unanswered ? "border-l-2 border-l-red-500 bg-red-500/[0.03]" : ""}`}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-semibold text-foreground">{l.name}</span>
                    {f.phone && l.phone && (
                      <span className="text-[11px] text-muted-foreground inline-flex items-center gap-0.5">
                        <Phone className="h-3 w-3" /> {l.phone}
                      </span>
                    )}
                    {f.vehicle && l.vehicle && <span className="text-xs text-primary font-medium">· 🚗 {l.vehicle}</span>}
                    {f.funnel && <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${funnel.cls}`}>{funnel.label}</span>}
                    {l.temperature === "muito_quente" && <span className="text-[10px] text-red-600 font-semibold">🔥🔥</span>}
                    {l.temperature === "quente" && <span className="text-[10px] text-orange-600 font-semibold">🔥</span>}
                    {l.unanswered && l.waitingMinutes && (
                      <span className="text-[10px] font-semibold text-red-600 inline-flex items-center gap-0.5">
                        <Clock className="h-3 w-3" /> {fmtWait(l.waitingMinutes)} sem resposta
                      </span>
                    )}
                    {f.origin && l.origin && l.origin !== "Orgânico" && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-500/10 text-violet-700">📣 {l.origin}</span>
                    )}
                    {f.signals && l.visitedStore && <span className="text-[10px] text-blue-600">🏪 Visitou</span>}
                    {f.signals && l.creditApproved === "sim" && <span className="text-[10px] text-emerald-700">💳 Crédito OK</span>}
                    {f.signals && l.creditApproved === "nao" && <span className="text-[10px] text-red-600">💳 Crédito reprovado</span>}
                    {typeof l.score === "number" && <span className="text-[10px] text-sky-700" title="Chance de venda">🎯 {l.score}%</span>}
                    {l.mensagens != null && <span className="text-[10px] text-muted-foreground" title="Mensagens no período">💬 {l.mensagens}</span>}
                    {l.respostaMediaMin != null && <span className="text-[10px] text-muted-foreground" title="Tempo médio de resposta do vendedor">⏱️ {l.respostaMediaMin}min</span>}
                    {l.funnelStatus === "perdido" && l.lossReason && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-500/10 text-red-600">💔 {LOSS_LABELS[l.lossReason] || l.lossReason}</span>
                    )}
                    {l.funnelStatus === "fechado" && l.dealType && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700">✅ {DEAL_LABELS[l.dealType] || l.dealType}</span>
                    )}
                  </div>

                  {l.winPending && (
                    <div className="flex items-center gap-1.5 mt-1 rounded-md bg-emerald-500/10 border border-emerald-500/20 px-2 py-1">
                      <span className="text-[11px] text-emerald-700 font-medium">✅ Venda detectada{l.dealType ? ` (${DEAL_LABELS[l.dealType]})` : ""} — confirmar?</span>
                      <select
                        className="h-6 text-[11px] rounded border border-emerald-500/30 bg-background px-1 ml-auto"
                        defaultValue={l.dealType || "venda"}
                        onChange={(e) => confirmWin.mutate({ leadId: l.leadId, dealType: e.target.value as any })}
                        disabled={confirmWin.isPending}
                        title="Confirmar o tipo de negócio"
                      >
                        <option value="venda">Confirmar: Venda</option>
                        <option value="compra">Confirmar: Compra</option>
                        <option value="consignacao">Confirmar: Consignação</option>
                      </select>
                      <button type="button" className="text-[11px] text-muted-foreground hover:text-red-600" onClick={() => dismissWin.mutate({ leadId: l.leadId })} disabled={dismissWin.isPending} title="Não foi venda">✕</button>
                    </div>
                  )}

                  {payParts.length > 0 && (
                    <div className="text-[11px] text-muted-foreground">
                      💰 {payParts.join(" · ")}
                    </div>
                  )}

                  {f.objections && Array.isArray(l.objections) && l.objections.length > 0 && (
                    <div className="text-[11px] text-amber-700 dark:text-amber-400">
                      🚧 Objeções: {l.objections.join(" · ")}
                    </div>
                  )}

                  {((f.summary && l.summary) || (f.nextAction && l.nextAction)) && (
                    <div className="text-xs text-muted-foreground leading-snug">
                      {f.summary && l.summary && <span className="line-clamp-2">{l.summary}</span>}
                      {f.nextAction && l.nextAction && (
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
                    onClick={() => setBalaoConv({ id: l.conversationId, name: l.name })}
                    title="Ver a conversa sem sair da tela"
                  >
                    <MessageSquare className="h-3 w-3" /> Ver conversa
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => setLocation(`/inbox?conv=${l.conversationId}`)}
                    title="Abrir no inbox completo"
                  >↗</Button>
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
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
              <CalendarDays className="h-5 w-5 text-primary" /> Resumo Diário por Instância
            </h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              Cada instância representa um vendedor/canal — filtre por período (início e fim) e personalize as informações exibidas e enviadas.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="outline" className="h-8 text-xs gap-1" onClick={() => refetch()} disabled={isFetching}>
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} /> Atualizar
            </Button>
            <Button size="sm" variant="outline" className="h-8 text-xs gap-1" onClick={copyWhatsAppText} disabled={!digest}>
              <Copy className="h-3.5 w-3.5" /> Copiar
            </Button>
            {isAdmin && (
              <>
                <Button
                  size="sm"
                  variant="default"
                  className="h-8 text-xs gap-1"
                  onClick={() => sendNow.mutate({ startDate, endDate })}
                  disabled={sendNow.isPending}
                >
                  {sendNow.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                  Enviar WhatsApp
                </Button>
                <Button
                  size="sm"
                  variant={showConfig ? "secondary" : "outline"}
                  className="h-8 text-xs gap-1"
                  onClick={() => setShowConfig((v) => !v)}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" /> Personalizar · {cfgHour}
                </Button>
              </>
            )}
          </div>
        </div>

        {/* Barra de Período: Presets + Data Início e Data Fim */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-border overflow-hidden text-xs">
            {([
              { id: "today", label: "Hoje" },
              { id: "yesterday", label: "Ontem" },
              { id: "7d", label: "7 dias" },
              { id: "month", label: "Este mês" },
              { id: "30d", label: "30 dias" },
            ] as const).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => applyPreset(opt.id)}
                className={`px-3 py-1.5 font-medium transition-colors ${preset === opt.id ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:text-foreground"}`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-muted-foreground font-medium">De</span>
            <Input
              type="date"
              value={startDate}
              max={endDate}
              onChange={(e) => {
                const v = e.target.value;
                if (!v) return;
                setStartDate(v);
                if (v > endDate) setEndDate(v);
                setPreset("custom");
              }}
              className="h-8 w-36 text-xs"
            />
            <span className="text-muted-foreground font-medium">até</span>
            <Input
              type="date"
              value={endDate}
              min={startDate}
              onChange={(e) => {
                const v = e.target.value;
                if (!v) return;
                setEndDate(v);
                if (v < startDate) setStartDate(v);
                setPreset("custom");
              }}
              className="h-8 w-36 text-xs"
            />
          </div>

          {digest?.periodLabel && (
            <Badge variant="outline" className="text-[11px] font-normal text-muted-foreground">
              {digest.periodLabel}
            </Badge>
          )}
        </div>
      </div>

      {/* Painel: Personalizar Resumo & Agendamento WhatsApp */}
      {isAdmin && showConfig && (
        <Card className="border-primary/30 bg-primary/[0.02]">
          <CardHeader className="pb-3 border-b border-border/60">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <CardTitle className="text-sm flex items-center gap-1.5">
                  <SlidersHorizontal className="h-4 w-4 text-primary" /> Personalizar Resumo e Envio Automático
                </CardTitle>
                <CardDescription className="text-xs">
                  Escolha quais informações aparecem nos cards da tela e no boletim enviado no WhatsApp.
                </CardDescription>
              </div>
              <div className="flex rounded-lg border border-border overflow-hidden text-xs">
                <button
                  type="button"
                  onClick={() => setConfigTab("personalize")}
                  className={`px-3 py-1.5 font-medium flex items-center gap-1.5 ${configTab === "personalize" ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:text-foreground"}`}
                >
                  <Sparkles className="h-3.5 w-3.5" /> Conteúdo e Campos
                </button>
                <button
                  type="button"
                  onClick={() => setConfigTab("schedule")}
                  className={`px-3 py-1.5 font-medium flex items-center gap-1.5 ${configTab === "schedule" ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:text-foreground"}`}
                >
                  <Settings2 className="h-3.5 w-3.5" /> Envio {cfgHour} ({cfgEnabled ? "Ativo" : "Off"})
                </button>
              </div>
            </div>
          </CardHeader>

          <CardContent className="pt-4 space-y-4">
            {configTab === "personalize" ? (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                {/* Coluna esquerda: controles */}
                <div className="lg:col-span-7 space-y-4">
                  {/* Título & Rodapé */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-medium text-muted-foreground block mb-1">
                        Título do resumo (WhatsApp)
                      </label>
                      <Input
                        value={tpl.title}
                        onChange={(e) => setTpl((p) => ({ ...p, title: e.target.value }))}
                        placeholder="RESUMO DIÁRIO DE LEADS — AUTO INOVA"
                        className="h-8 text-xs"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-muted-foreground block mb-1">
                        Recado de rodapé (opcional)
                      </label>
                      <Input
                        value={tpl.footerNote}
                        onChange={(e) => setTpl((p) => ({ ...p, footerNote: e.target.value }))}
                        placeholder="Ex: Priorizar sem resposta antes das 18h"
                        className="h-8 text-xs"
                      />
                    </div>
                  </div>

                  {/* Filtros do envio + limite + estilo da IA */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="text-[11px] font-medium text-muted-foreground block mb-1">
                        Quais leads listar no WhatsApp
                      </label>
                      <select
                        value={tpl.leadFilterMode}
                        onChange={(e) => setTpl((p) => ({ ...p, leadFilterMode: e.target.value as any }))}
                        className="h-8 w-full px-2 text-xs rounded-md border border-border bg-background"
                      >
                        <option value="all">Todos movimentados</option>
                        <option value="priority">Só sem resposta + quentes</option>
                        <option value="unanswered_only">Somente sem resposta</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-muted-foreground block mb-1">
                        Leads por instância (WhatsApp)
                      </label>
                      <select
                        value={String(tpl.maxLeadsPerInstance)}
                        onChange={(e) => setTpl((p) => ({ ...p, maxLeadsPerInstance: Number(e.target.value) }))}
                        className="h-8 w-full px-2 text-xs rounded-md border border-border bg-background"
                      >
                        <option value="0">0 — Só placar executivo</option>
                        <option value="3">Top 3 leads</option>
                        <option value="4">Top 4 leads (padrão)</option>
                        <option value="8">Top 8 leads</option>
                        <option value="999">Todos os leads</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-muted-foreground block mb-1">
                        Estilo do texto da IA
                      </label>
                      <select
                        value={iaStyle}
                        onChange={(e) => setIaStyle(e.target.value as any)}
                        className="h-8 w-full px-2 text-xs rounded-md border border-border bg-background"
                      >
                        <option value="objetivo">Objetivo (tópicos curtos)</option>
                        <option value="equilibrado">Equilibrado (2 frases)</option>
                        <option value="detalhado">Detalhado (3 a 5 frases)</option>
                      </select>
                    </div>
                  </div>

                  {/* Campos exibidos */}
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-[11px] font-semibold text-foreground">
                        Informações exibidas em cada lead (tela + WhatsApp)
                      </label>
                      <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground cursor-pointer">
                        <input
                          type="checkbox"
                          checked={tpl.showPlacarGeral}
                          onChange={(e) => setTpl((p) => ({ ...p, showPlacarGeral: e.target.checked }))}
                          className="accent-primary"
                        />
                        Incluir Placar Geral no WhatsApp
                      </label>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                      {FIELD_TOGGLES.map((item) => (
                        <label
                          key={item.key}
                          className={`flex items-start gap-2 p-2 rounded-md border text-xs cursor-pointer transition-colors ${
                            tpl.fields[item.key]
                              ? "border-primary/40 bg-primary/5 text-foreground"
                              : "border-border bg-background text-muted-foreground"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={tpl.fields[item.key]}
                            onChange={() => toggleField(item.key)}
                            className="accent-primary mt-0.5"
                          />
                          <div className="leading-tight">
                            <div className="font-medium text-[11px]">{item.label}</div>
                            <div className="text-[10px] text-muted-foreground">{item.hint}</div>
                          </div>
                        </label>
                      ))}
                    </div>
                  </div>

                  {/* Instâncias incluídas no envio automático */}
                  {allGroups.length > 0 && (
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[11px] font-semibold text-foreground">
                          Instâncias incluídas no envio WhatsApp
                        </label>
                        {tpl.includedInstances.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setTpl((p) => ({ ...p, includedInstances: [] }))}
                            className="text-[11px] text-primary hover:underline"
                          >
                            Incluir todas
                          </button>
                        )}
                      </div>
                      <p className="text-[10px] text-muted-foreground mb-1.5">
                        {tpl.includedInstances.length === 0
                          ? "Todas as instâncias com movimento serão enviadas. Clique para escolher apenas algumas:"
                          : `${tpl.includedInstances.length} instância(s) selecionada(s) para o envio automático:`}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {allGroups.map((g: any) => {
                          const selected = tpl.includedInstances.includes(g.sellerKey);
                          return (
                            <button
                              key={g.sellerKey}
                              type="button"
                              onClick={() => toggleIncludedInstance(g.sellerKey)}
                              className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors ${
                                selected
                                  ? "bg-primary text-primary-foreground border-primary"
                                  : "bg-background text-muted-foreground border-border hover:text-foreground"
                              }`}
                            >
                              {selected ? "✓ " : ""}{g.sellerName}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Coluna direita: Prévia ao vivo do WhatsApp */}
                <div className="lg:col-span-5 flex flex-col">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[11px] font-semibold text-foreground flex items-center gap-1">
                      <Eye className="h-3.5 w-3.5 text-primary" /> Prévia ao vivo (WhatsApp)
                    </span>
                    <span className="text-[10px] text-muted-foreground">
                      {livePreviewText.length} / 3900 caracteres
                    </span>
                  </div>
                  <pre className="flex-1 min-h-[220px] max-h-[340px] overflow-y-auto rounded-lg border border-border bg-emerald-950/[0.04] dark:bg-emerald-950/30 p-3 text-[11px] leading-relaxed whitespace-pre-wrap font-sans text-foreground">
                    {livePreviewText || "Sem leads no período selecionado para gerar prévia."}
                  </pre>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3 pb-1">
                  <div>
                    <div className="text-xs font-semibold">Disparo automático diário</div>
                    <div className="text-[11px] text-muted-foreground">
                      Envia o resumo do dia (com a personalização salva) automaticamente no horário configurado.
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">{cfgEnabled ? "Ativo" : "Desligado"}</span>
                    <Switch checked={cfgEnabled} onCheckedChange={setCfgEnabled} />
                  </div>
                </div>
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
                <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                  <input type="checkbox" checked={cfgWeekends} onChange={(e) => setCfgWeekends(e.target.checked)} className="accent-primary" />
                  Enviar também aos sábados e domingos
                </label>
              </div>
            )}

            {/* Rodapé de ação do painel */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/60">
              <div className="text-[11px] text-muted-foreground">
                {cfgQuery.data?.lastSentDate
                  ? `Último envio automático: ${cfgQuery.data.lastSentDate}`
                  : "As alterações de campos refletem na hora na tela; clique em Salvar para fixar no envio das " + cfgHour + "."}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 text-xs"
                  onClick={() => setTpl(DEFAULT_TEMPLATE)}
                >
                  Restaurar padrão
                </Button>
                <Button size="sm" className="h-8 text-xs" disabled={saveCfg.isPending} onClick={handleSaveConfig}>
                  {saveCfg.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}
                  Salvar personalização e agendamento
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
                placeholder="Buscar cliente, tel, carro, troca ou resumo..."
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

          {/* Linha 2: chips rápidos de sinais + limpar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {([
                { id: "all", label: "Todos" },
                { id: "new", label: "✨ Novos no período" },
                { id: "visited", label: "🏪 Visitou loja" },
                { id: "credit", label: "💳 Crédito OK" },
                { id: "ads", label: "📣 Anúncios" },
                { id: "high_quality", label: "🟢 Lead Bom" },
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

      {/* Balão da conversa — ver sem sair do Meu Dia */}
      {balaoConv && (
        <Dialog open onOpenChange={(o) => { if (!o) setBalaoConv(null); }}>
          <DialogContent className="max-w-lg max-h-[80vh] overflow-hidden flex flex-col">
            <DialogHeader><DialogTitle className="text-base">Conversa — {balaoConv.name}</DialogTitle></DialogHeader>
            <div className="flex-1 overflow-y-auto space-y-2 pr-1 py-1">
              {balaoMsgs.isLoading ? (
                <p className="text-sm text-muted-foreground">Carregando...</p>
              ) : !((balaoMsgs.data as any[])?.length) ? (
                <p className="text-sm text-muted-foreground">Sem mensagens.</p>
              ) : (balaoMsgs.data as any[]).map((m: any) => {
                const mine = m.senderType === "agent" || m.senderType === "bot";
                return (
                  <div key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                    <div className={`max-w-[80%] rounded-lg px-3 py-1.5 text-sm ${mine ? "bg-primary text-primary-foreground" : "bg-muted"}`}>
                      {m.content || `[${m.messageType}]`}
                      <div className={`text-[10px] mt-0.5 ${mine ? "text-primary-foreground/70" : "text-muted-foreground"}`}>
                        {new Date(m.createdAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            <Button size="sm" variant="outline" className="mt-2 self-end" onClick={() => { setLocation(`/inbox?conv=${balaoConv.id}`); setBalaoConv(null); }}>
              Abrir no inbox completo
            </Button>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
