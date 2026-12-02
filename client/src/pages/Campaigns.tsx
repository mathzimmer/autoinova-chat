import { useState, useMemo } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import {
  Send,
  Plus,
  Play,
  Pause,
  Clock,
  Trash2,
  Eye,
  Search,
  CheckCircle2,
  XCircle,
  MessageSquare,
  Users,
  CalendarClock,
  Repeat,
  GitBranch,
  Tag,
  Loader2,
  ChevronDown,
  ChevronUp,
  BarChart3,
  RefreshCw,
  Settings,
} from "lucide-react";

type CampaignAudienceFilter = {
  funnelStatuses?: string[];
  temperatures?: string[];
  inactiveDaysMin?: number;
  vehicleQuery?: string;
  instanceKey?: string;
  excludeWon?: boolean;
  excludeRecentDispatchDays?: number;
};

type Campaign = {
  id: number;
  name: string;
  description: string | null;
  templateName: string;
  templateLanguage: string;
  bodyParams: string[] | null;
  contactIds: number[] | null;
  filterTags: string[] | null;
  filterKind?: string | null;
  audienceFilter?: CampaignAudienceFilter | null;
  scheduleType: string;
  scheduledAt: number | null;
  intervalDays: number | null;
  lastRunAt: number | null;
  nextRunAt: number | null;
  responseFlowId: number | null;
  conversationTag: string | null;
  status: string;
  totalContacts: number;
  createdBy: number | null;
  createdAt: string | Date;
  updatedAt: string | Date;
};

const CAMPAIGN_FUNNEL_OPTIONS = [
  { value: "perdido", label: "❌ Perdidos" },
  { value: "novo", label: "Novo" },
  { value: "interesse_definido", label: "Interesse" },
  { value: "pagamento_definido", label: "Pagamento" },
  { value: "encaminhado_vendedor", label: "Com vendedor" },
  { value: "negociando", label: "Negociando" },
  { value: "fechado", label: "✅ Fechados (Pós-venda)" },
];

// ── Campaign Status Badge ──────────────────────────────────────────────────

function StatusBadge({ status }: { status: string }) {
  const config: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
    draft: { label: "Rascunho", variant: "secondary" },
    scheduled: { label: "Agendada", variant: "default" },
    running: { label: "Enviando...", variant: "default" },
    paused: { label: "Pausada", variant: "outline" },
    completed: { label: "Concluída", variant: "secondary" },
  };
  const c = config[status] || { label: status, variant: "outline" as const };
  return <Badge variant={c.variant}>{c.label}</Badge>;
}

// ── Campaign Stats Mini ────────────────────────────────────────────────────

function CampaignStats({ campaignId }: { campaignId: number }) {
  const stats = trpc.campaign.stats.useQuery({ campaignId });
  if (!stats.data || stats.data.total === 0) return null;
  const s = stats.data;
  return (
    <div className="flex gap-3 text-xs mt-2">
      <span className="text-muted-foreground">Total: <strong className="text-foreground">{s.total}</strong></span>
      <span className="text-emerald-500">Entregues: <strong>{s.delivered}</strong></span>
      <span className="text-blue-500">Lidos: <strong>{s.read}</strong></span>
      <span className="text-amber-500">Respondidos: <strong>{s.responded}</strong></span>
      <span className="text-red-500">Falhas: <strong>{s.failed}</strong></span>
    </div>
  );
}

// ── Dispatch History Dialog ────────────────────────────────────────────────

function DispatchHistoryDialog({ campaignId, campaignName, open, onClose }: {
  campaignId: number;
  campaignName: string;
  open: boolean;
  onClose: () => void;
}) {
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const dispatches = trpc.campaign.dispatches.useQuery(
    { campaignId, status: statusFilter === "all" ? undefined : statusFilter, limit: 200 },
    { enabled: open }
  );
  const stats = trpc.campaign.stats.useQuery({ campaignId }, { enabled: open });

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-3xl max-h-[80vh] overflow-hidden flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BarChart3 className="h-5 w-5" />
            Histórico de Disparos — {campaignName}
          </DialogTitle>
          <DialogDescription>Detalhes de entrega de cada contato</DialogDescription>
        </DialogHeader>

        {/* Stats Summary */}
        {stats.data && stats.data.total > 0 && (
          <div className="grid grid-cols-6 gap-2 text-center">
            <div className="bg-muted rounded-lg p-2">
              <div className="text-lg font-bold">{stats.data.total}</div>
              <div className="text-[10px] text-muted-foreground">Total</div>
            </div>
            <div className="bg-emerald-500/10 rounded-lg p-2">
              <div className="text-lg font-bold text-emerald-500">{stats.data.sent}</div>
              <div className="text-[10px] text-muted-foreground">Enviados</div>
            </div>
            <div className="bg-blue-500/10 rounded-lg p-2">
              <div className="text-lg font-bold text-blue-500">{stats.data.delivered}</div>
              <div className="text-[10px] text-muted-foreground">Entregues</div>
            </div>
            <div className="bg-purple-500/10 rounded-lg p-2">
              <div className="text-lg font-bold text-purple-500">{stats.data.read}</div>
              <div className="text-[10px] text-muted-foreground">Lidos</div>
            </div>
            <div className="bg-amber-500/10 rounded-lg p-2">
              <div className="text-lg font-bold text-amber-500">{stats.data.responded}</div>
              <div className="text-[10px] text-muted-foreground">Respondidos</div>
            </div>
            <div className="bg-red-500/10 rounded-lg p-2">
              <div className="text-lg font-bold text-red-500">{stats.data.failed}</div>
              <div className="text-[10px] text-muted-foreground">Falhas</div>
            </div>
          </div>
        )}

        {/* Filter */}
        <div className="flex items-center gap-2">
          <Label className="text-xs">Filtrar:</Label>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-40 h-8 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos</SelectItem>
              <SelectItem value="pending">Pendentes</SelectItem>
              <SelectItem value="sent">Enviados</SelectItem>
              <SelectItem value="delivered">Entregues</SelectItem>
              <SelectItem value="read">Lidos</SelectItem>
              <SelectItem value="responded">Respondidos</SelectItem>
              <SelectItem value="failed">Falhas</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="ghost" size="sm" onClick={() => dispatches.refetch()}>
            <RefreshCw className="h-3 w-3" />
          </Button>
        </div>

        {/* Dispatch List */}
        <div className="flex-1 overflow-auto">
          {dispatches.isLoading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : !dispatches.data?.dispatches?.length ? (
            <div className="text-center py-8 text-muted-foreground text-sm">
              Nenhum disparo encontrado
            </div>
          ) : (
            <div className="space-y-1">
              {dispatches.data.dispatches.map((d: any) => (
                <div key={d.id} className="flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-muted/50 text-sm">
                  <div className="flex-1 min-w-0">
                    <span className="font-medium truncate block">{d.contactName || "Sem nome"}</span>
                    <span className="text-xs text-muted-foreground">{d.phone}</span>
                  </div>
                  <DispatchStatusBadge status={d.status} />
                  <span className="text-xs text-muted-foreground whitespace-nowrap">
                    {d.sentAt ? new Date(d.sentAt).toLocaleString("pt-BR") : "—"}
                  </span>
                  {d.errorMessage && (
                    <span className="text-xs text-red-400 max-w-[150px] truncate" title={d.errorMessage}>
                      {d.errorMessage}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function DispatchStatusBadge({ status }: { status: string }) {
  const config: Record<string, { label: string; color: string }> = {
    pending: { label: "Pendente", color: "text-muted-foreground bg-muted" },
    sent: { label: "Enviado", color: "text-blue-500 bg-blue-500/10" },
    delivered: { label: "Entregue", color: "text-emerald-500 bg-emerald-500/10" },
    read: { label: "Lido", color: "text-purple-500 bg-purple-500/10" },
    responded: { label: "Respondido", color: "text-amber-500 bg-amber-500/10" },
    failed: { label: "Falhou", color: "text-red-500 bg-red-500/10" },
  };
  const c = config[status] || { label: status, color: "text-muted-foreground bg-muted" };
  return <span className={`text-[10px] font-medium px-2 py-0.5 rounded-full ${c.color}`}>{c.label}</span>;
}

// ── Create/Edit Campaign Dialog ────────────────────────────────────────────

function CampaignFormDialog({ open, onClose, campaign }: {
  open: boolean;
  onClose: () => void;
  campaign?: Campaign | null;
}) {
  const utils = trpc.useUtils();
  // Número OFICIAL de envio (phone_number_id). "" = número padrão (.env).
  const [senderPhoneNumberId, setSenderPhoneNumberId] = useState<string>(
    (campaign as any)?.senderPhoneNumberId || ""
  );
  const senderNumbersQuery = trpc.campaign.senderNumbers.useQuery(undefined, { enabled: open });
  // Templates vêm da WABA do número escolhido (cada número tem seus aprovados).
  const templates = trpc.whatsappTemplate.list.useQuery(
    { phoneNumberId: senderPhoneNumberId || undefined },
    { enabled: open }
  );
  const contactsQuery = trpc.contact.list.useQuery({ limit: 200 }, { enabled: open });
  const tagsQuery = trpc.contact.tags.useQuery(undefined, { enabled: open });
  const instancesQuery = trpc.contact.instances.useQuery(undefined, { enabled: open });
  const flowsQuery = trpc.campaign.availableFlows.useQuery(undefined, { enabled: open });

  const [name, setName] = useState(campaign?.name || "");
  const [description, setDescription] = useState(campaign?.description || "");
  const [templateName, setTemplateName] = useState(campaign?.templateName || "");
  const [templateLanguage, setTemplateLanguage] = useState(campaign?.templateLanguage || "pt_BR");
  const [bodyParamsStr, setBodyParamsStr] = useState(campaign?.bodyParams?.join(", ") || "");
  const [selectionMode, setSelectionMode] = useState<"funnel" | "tags" | "individual">(
    campaign?.audienceFilter ? "funnel" : campaign?.filterTags?.length || campaign?.filterKind ? "tags" : campaign?.contactIds?.length ? "individual" : "funnel"
  );
  const [selectedContactIds, setSelectedContactIds] = useState<number[]>(campaign?.contactIds || []);
  const [selectedTags, setSelectedTags] = useState<string[]>(campaign?.filterTags || []);
  const [filterKind, setFilterKind] = useState<"all" | "lead" | "cliente">((campaign?.filterKind as any) || "all");
  const [afFunnel, setAfFunnel] = useState<string[]>(campaign?.audienceFilter?.funnelStatuses || ["perdido"]);
  const [afInactiveDays, setAfInactiveDays] = useState<string>(
    campaign?.audienceFilter?.inactiveDaysMin ? String(campaign.audienceFilter.inactiveDaysMin) : "0"
  );
  const [afVehicle, setAfVehicle] = useState<string>(campaign?.audienceFilter?.vehicleQuery || "");
  const [afInstance, setAfInstance] = useState<string>(campaign?.audienceFilter?.instanceKey || "all");
  const [afExcludeWon, setAfExcludeWon] = useState<boolean>(campaign?.audienceFilter?.excludeWon ?? true);
  const [afExcludeRecentDays, setAfExcludeRecentDays] = useState<string>(
    campaign?.audienceFilter?.excludeRecentDispatchDays ? String(campaign.audienceFilter.excludeRecentDispatchDays) : "15"
  );

  const builtAudienceFilter: CampaignAudienceFilter | null = useMemo(() => {
    if (selectionMode !== "funnel") return null;
    const f: CampaignAudienceFilter = {
      funnelStatuses: afFunnel.length > 0 ? afFunnel : undefined,
      inactiveDaysMin: Number(afInactiveDays) > 0 ? Number(afInactiveDays) : undefined,
      vehicleQuery: afVehicle.trim().length >= 2 ? afVehicle.trim() : undefined,
      instanceKey: afInstance !== "all" ? afInstance : undefined,
      excludeWon: afExcludeWon,
      excludeRecentDispatchDays: Number(afExcludeRecentDays) > 0 ? Number(afExcludeRecentDays) : undefined,
    };
    return f;
  }, [selectionMode, afFunnel, afInactiveDays, afVehicle, afInstance, afExcludeWon, afExcludeRecentDays]);

  const audiencePreviewQuery = trpc.campaign.previewAudience.useQuery(
    {
      audienceFilter: builtAudienceFilter,
      filterKind: filterKind === "all" ? null : filterKind,
      filterTags: selectedTags.length > 0 ? selectedTags : null,
    },
    { enabled: open && selectionMode === "funnel" && !!builtAudienceFilter }
  );
  const [scheduleType, setScheduleType] = useState<"once" | "recurring">(
    (campaign?.scheduleType as any) || "once"
  );
  const [scheduledDate, setScheduledDate] = useState(
    campaign?.scheduledAt ? new Date(campaign.scheduledAt).toISOString().slice(0, 16) : ""
  );
  const [intervalDays, setIntervalDays] = useState(campaign?.intervalDays?.toString() || "7");
  const [responseFlowId, setResponseFlowId] = useState<string>(
    campaign?.responseFlowId?.toString() || "none"
  );
  const [conversationTag, setConversationTag] = useState(campaign?.conversationTag || "");
  const [contactSearch, setContactSearch] = useState("");

  const createMutation = trpc.campaign.create.useMutation({
    onSuccess: () => {
      utils.campaign.list.invalidate();
      toast.success("Campanha criada com sucesso!");
      onClose();
    },
    onError: (err) => toast.error(err.message),
  });

  const updateMutation = trpc.campaign.update.useMutation({
    onSuccess: () => {
      utils.campaign.list.invalidate();
      toast.success("Campanha atualizada!");
      onClose();
    },
    onError: (err) => toast.error(err.message),
  });

  const filteredContacts = useMemo(() => {
    if (!contactsQuery.data?.contacts) return [];
    if (!contactSearch) return contactsQuery.data.contacts;
    const q = contactSearch.toLowerCase();
    return contactsQuery.data.contacts.filter((c: any) =>
      c.name?.toLowerCase().includes(q) || c.phone?.includes(q)
    );
  }, [contactsQuery.data, contactSearch]);

  const handleSubmit = () => {
    if (!name.trim()) return toast.error("Nome da campanha é obrigatório");
    if (!templateName) return toast.error("Selecione um template");

    const bodyParams = bodyParamsStr.trim() ? bodyParamsStr.split(",").map((s: string) => s.trim()) : undefined;
    const scheduledAt = scheduledDate ? new Date(scheduledDate).getTime() : undefined;

    const payload: any = {
      name: name.trim(),
      description: description.trim() || undefined,
      templateName,
      templateLanguage,
      senderPhoneNumberId: senderPhoneNumberId || null,
      bodyParams,
      scheduleType,
      scheduledAt,
      intervalDays: scheduleType === "recurring" ? parseInt(intervalDays) || 7 : undefined,
      responseFlowId: responseFlowId !== "none" ? parseInt(responseFlowId) : undefined,
      conversationTag: conversationTag.trim() || undefined,
    };

    if (selectionMode === "funnel") {
      payload.audienceFilter = builtAudienceFilter;
      payload.filterKind = filterKind === "all" ? null : filterKind;
      payload.filterTags = selectedTags.length > 0 ? selectedTags : undefined;
      payload.contactIds = undefined;
    } else if (selectionMode === "tags") {
      payload.audienceFilter = null;
      payload.filterTags = selectedTags;
      payload.filterKind = filterKind === "all" ? null : filterKind;
      payload.contactIds = undefined;
    } else {
      payload.audienceFilter = null;
      payload.contactIds = selectedContactIds;
      payload.filterTags = undefined;
      payload.filterKind = null;
    }

    if (campaign) {
      updateMutation.mutate({ id: campaign.id, ...payload });
    } else {
      createMutation.mutate(payload);
    }
  };

  const isPending = createMutation.isPending || updateMutation.isPending;

  const approvedTemplates = useMemo(() => {
    if (!templates.data) return [];
    return templates.data.filter((t: any) => t.status === "APPROVED");
  }, [templates.data]);

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{campaign ? "Editar Campanha" : "Nova Campanha"}</DialogTitle>
          <DialogDescription>
            Configure o envio em massa de templates aprovados pelo Meta
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          {/* Basic Info */}
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Nome da Campanha *</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex: Promoção Semana do Consumidor" />
            </div>
            <div className="space-y-2">
              <Label>Tag da Conversa</Label>
              <div className="flex items-center gap-2">
                <Tag className="h-4 w-4 text-muted-foreground" />
                <Input value={conversationTag} onChange={(e) => setConversationTag(e.target.value)} placeholder="Ex: campanha-marco-2026" />
              </div>
              <p className="text-[10px] text-muted-foreground">Tag aplicada às conversas criadas pelo disparo</p>
            </div>
          </div>

          <div className="space-y-2">
            <Label>Descrição</Label>
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Descrição opcional..." rows={2} />
          </div>

          {/* Sender number (coexistência / API oficial) */}
          <div className="space-y-2">
            <Label>Número de envio</Label>
            <Select
              value={senderPhoneNumberId || "__default__"}
              onValueChange={(v) => {
                setSenderPhoneNumberId(v === "__default__" ? "" : v);
                setTemplateName(""); // templates mudam por número; limpa a seleção
                setTemplateLanguage("pt_BR");
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="Número padrão" />
              </SelectTrigger>
              <SelectContent>
                {(senderNumbersQuery.data || []).map((n: any) => (
                  <SelectItem key={n.phoneNumberId || "__default__"} value={n.phoneNumberId || "__default__"}>
                    {n.displayName}{n.phoneDisplay ? ` · ${n.phoneDisplay}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-[10px] text-muted-foreground">O disparo sai deste número oficial. Os templates abaixo são os aprovados dele.</p>
          </div>

          {/* Template Selection */}
          <div className="space-y-2">
            <Label className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4" />
              Template WhatsApp *
            </Label>
            {templates.isLoading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Carregando templates...
              </div>
            ) : approvedTemplates.length === 0 ? (
              <p className="text-sm text-amber-500">Nenhum template aprovado encontrado. Crie templates no Meta Business Suite.</p>
            ) : (
              <Select
                value={templateName}
                onValueChange={(v) => {
                  setTemplateName(v);
                  // Usa o idioma REAL do template escolhido (evita erro 132001).
                  const t = approvedTemplates.find((x: any) => x.name === v);
                  if (t?.language) setTemplateLanguage(t.language);
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Selecione um template aprovado" />
                </SelectTrigger>
                <SelectContent>
                  {approvedTemplates.map((t: any) => (
                    <SelectItem key={t.name} value={t.name}>
                      <div className="flex items-center gap-2">
                        <span>{t.name}</span>
                        <Badge variant="outline" className="text-[10px]">{t.category}</Badge>
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          <div className="space-y-2">
            <Label>Parâmetros do Body (separados por vírgula)</Label>
            <Input value={bodyParamsStr} onChange={(e) => setBodyParamsStr(e.target.value)} placeholder="Ex: {{1}} nome, {{2}} veículo" />
            <p className="text-[10px] text-muted-foreground">Deixe vazio se o template não tem variáveis</p>
          </div>

          {/* Público / Segmentação integrada ao Funil de Leads e Contatos */}
          <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label className="flex items-center gap-1.5 text-sm font-semibold">
                <Users className="h-4 w-4 text-primary" /> Público da Campanha
              </Label>
              <div className="flex rounded-md border border-border overflow-hidden text-xs">
                {([
                  { id: "funnel", label: "🎯 Funil / Repescagem" },
                  { id: "tags", label: "🏷️ Tags / Tipo" },
                  { id: "individual", label: `👥 Manual (${selectedContactIds.length})` },
                ] as const).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSelectionMode(m.id)}
                    className={`px-2.5 py-1 font-medium transition-colors ${
                      selectionMode === m.id ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {selectionMode === "funnel" && (
              <div className="space-y-3">
                <div>
                  <label className="text-[11px] font-medium text-muted-foreground block mb-1.5">
                    Etapas do funil (selecione uma ou mais)
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {CAMPAIGN_FUNNEL_OPTIONS.map((opt) => {
                      const active = afFunnel.includes(opt.value);
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setAfFunnel((prev) => active ? prev.filter((x) => x !== opt.value) : [...prev, opt.value])}
                          className={`px-2.5 py-1 rounded-full text-xs font-medium border transition-colors ${
                            active
                              ? "bg-primary text-primary-foreground border-primary"
                              : "bg-background text-muted-foreground border-border hover:text-foreground"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="text-[11px] font-medium text-muted-foreground block mb-1">Inatividade mínima</label>
                    <select
                      value={afInactiveDays}
                      onChange={(e) => setAfInactiveDays(e.target.value)}
                      className="h-8 w-full px-2 text-xs rounded-md border border-border bg-background"
                    >
                      <option value="0">Qualquer data</option>
                      <option value="7">Sem falar há +7 dias</option>
                      <option value="15">Sem falar há +15 dias</option>
                      <option value="30">Sem falar há +30 dias</option>
                      <option value="60">Sem falar há +60 dias</option>
                      <option value="90">Sem falar há +90 dias</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[11px] font-medium text-muted-foreground block mb-1">Veículo de interesse</label>
                    <Input
                      value={afVehicle}
                      onChange={(e) => setAfVehicle(e.target.value)}
                      placeholder="Ex: Corolla, SUV, Onix..."
                      className="h-8 text-xs"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-medium text-muted-foreground block mb-1">Instância</label>
                    <select
                      value={afInstance}
                      onChange={(e) => setAfInstance(e.target.value)}
                      className="h-8 w-full px-2 text-xs rounded-md border border-border bg-background"
                    >
                      <option value="all">Todas instâncias</option>
                      {(instancesQuery.data || []).map((i: any) => (
                        <option key={i.key} value={i.key}>{i.label}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Travas anti-spam */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                  <label className="flex items-center gap-1.5 cursor-pointer text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={afExcludeWon}
                      onChange={(e) => setAfExcludeWon(e.target.checked)}
                      className="accent-primary"
                    />
                    Não enviar para quem já fechou compra
                  </label>
                  <div className="flex items-center gap-1.5 text-muted-foreground">
                    <span>Evitar reenvio nos últimos</span>
                    <select
                      value={afExcludeRecentDays}
                      onChange={(e) => setAfExcludeRecentDays(e.target.value)}
                      className="h-7 px-1.5 text-xs rounded border border-border bg-background text-foreground"
                    >
                      <option value="0">sem trava</option>
                      <option value="7">7 dias</option>
                      <option value="15">15 dias</option>
                      <option value="30">30 dias</option>
                    </select>
                  </div>
                </div>

                {/* Prévia ao vivo */}
                <div className="rounded-md border border-primary/25 bg-primary/5 p-2.5 text-xs flex items-center justify-between gap-2">
                  <div>
                    {audiencePreviewQuery.isFetching ? (
                      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Calculando público elegível…
                      </span>
                    ) : (
                      <span>
                        <strong className="text-primary text-sm">{audiencePreviewQuery.data?.total ?? 0}</strong> destinatário(s) elegível(is) no histórico
                        {audiencePreviewQuery.data?.sample?.length ? (
                          <span className="text-muted-foreground ml-1.5">
                            ({audiencePreviewQuery.data.sample.slice(0, 3).map((s: any) => s.name).join(", ")}
                            {(audiencePreviewQuery.data?.total || 0) > 3 ? "…" : ""})
                          </span>
                        ) : null}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )}

            {selectionMode === "tags" && (
              <div className="space-y-2.5">
                <div className="flex items-center gap-2">
                  <Label className="text-xs">Tipo:</Label>
                  {(["all", "lead", "cliente"] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setFilterKind(k)}
                      className={`px-2.5 py-1 rounded text-xs border ${filterKind === k ? "bg-primary text-primary-foreground border-primary" : "bg-background text-muted-foreground border-border"}`}
                    >
                      {k === "all" ? "Todos" : k === "lead" ? "Só Leads" : "⭐ Só Clientes"}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(tagsQuery.data || []).map((tag: string) => {
                    const active = selectedTags.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => setSelectedTags((prev) => active ? prev.filter((t) => t !== tag) : [...prev, tag])}
                        className={`px-2 py-0.5 rounded-full text-xs border ${active ? "bg-primary text-primary-foreground border-primary" : "bg-background text-muted-foreground border-border"}`}
                      >
                        {tag}
                      </button>
                    );
                  })}
                  {(!tagsQuery.data || tagsQuery.data.length === 0) && (
                    <span className="text-xs text-muted-foreground">Nenhuma tag cadastrada ainda.</span>
                  )}
                </div>
              </div>
            )}

            {selectionMode === "individual" && (
              <div className="space-y-2">
                <Input
                  value={contactSearch}
                  onChange={(e) => setContactSearch(e.target.value)}
                  placeholder="Buscar contato por nome ou telefone..."
                  className="h-8 text-xs"
                />
                <div className="max-h-40 overflow-y-auto border border-border rounded-md divide-y divide-border/50 bg-background">
                  {filteredContacts.slice(0, 60).map((c: any) => {
                    const checked = selectedContactIds.includes(c.id);
                    return (
                      <label key={c.id} className="flex items-center gap-2 px-2.5 py-1.5 text-xs hover:bg-muted/40 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => setSelectedContactIds((prev) => checked ? prev.filter((id) => id !== c.id) : [...prev, c.id])}
                          className="accent-primary"
                        />
                        <span className="font-medium truncate">{c.name}</span>
                        <span className="text-muted-foreground ml-auto font-mono text-[11px]">{c.phone}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Schedule */}
          <div className="space-y-3">
            <Label className="flex items-center gap-2">
              <CalendarClock className="h-4 w-4" />
              Agendamento
            </Label>
            <div className="flex gap-2">
              <Button
                variant={scheduleType === "once" ? "default" : "outline"}
                size="sm"
                onClick={() => setScheduleType("once")}
              >
                <Clock className="h-3 w-3 mr-1" /> Envio Único
              </Button>
              <Button
                variant={scheduleType === "recurring" ? "default" : "outline"}
                size="sm"
                onClick={() => setScheduleType("recurring")}
              >
                <Repeat className="h-3 w-3 mr-1" /> Recorrente
              </Button>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1">
                <Label className="text-xs">Data/Hora do Envio</Label>
                <Input
                  type="datetime-local"
                  value={scheduledDate}
                  onChange={(e) => setScheduledDate(e.target.value)}
                />
                <p className="text-[10px] text-muted-foreground">Deixe vazio para enviar manualmente</p>
              </div>
              {scheduleType === "recurring" && (
                <div className="space-y-1">
                  <Label className="text-xs">Repetir a cada (dias)</Label>
                  <Input
                    type="number"
                    min="1"
                    max="365"
                    value={intervalDays}
                    onChange={(e) => setIntervalDays(e.target.value)}
                  />
                  <p className="text-[10px] text-muted-foreground">Ex: 7 = semanal, 30 = mensal</p>
                </div>
              )}
            </div>
          </div>

          {/* Response Flow */}
          <div className="space-y-2">
            <Label className="flex items-center gap-2">
              <GitBranch className="h-4 w-4" />
              Fluxo de Resposta (opcional)
            </Label>
            <Select value={responseFlowId} onValueChange={setResponseFlowId}>
              <SelectTrigger>
                <SelectValue placeholder="Nenhum fluxo" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Nenhum (resposta normal)</SelectItem>
                {flowsQuery.data?.map((flow: any) => (
                  <SelectItem key={flow.id} value={flow.id.toString()}>
                    {flow.name} {flow.active ? "" : "(inativo)"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-[10px] text-muted-foreground">
              Fluxo acionado automaticamente quando o cliente responde ao disparo
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={isPending}>
            Cancelar
          </Button>
          <Button onClick={handleSubmit} disabled={isPending}>
            {isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            {campaign ? "Salvar" : "Criar Campanha"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Main Campaigns Page ────────────────────────────────────────────────────

export default function CampaignsPage() {
  const [showForm, setShowForm] = useState(false);
  const [editCampaign, setEditCampaign] = useState<Campaign | null>(null);
  const [historyDialog, setHistoryDialog] = useState<{ id: number; name: string } | null>(null);

  const campaignsQuery = trpc.campaign.list.useQuery({});
  const utils = trpc.useUtils();

  const executeMutation = trpc.campaign.execute.useMutation({
    onSuccess: (result) => {
      utils.campaign.list.invalidate();
      toast.success(`Campanha executada: ${result.sent} enviados, ${result.failed} falhas`);
    },
    onError: (err) => toast.error(err.message),
  });

  const pauseMutation = trpc.campaign.pause.useMutation({
    onSuccess: () => {
      utils.campaign.list.invalidate();
      toast.success("Campanha pausada");
    },
  });

  const deleteMutation = trpc.campaign.delete.useMutation({
    onSuccess: () => {
      utils.campaign.list.invalidate();
      toast.success("Campanha excluída");
    },
  });

  const scheduleMutation = trpc.campaign.schedule.useMutation({
    onSuccess: () => {
      utils.campaign.list.invalidate();
      toast.success("Campanha agendada!");
    },
    onError: (err) => toast.error(err.message),
  });

  const campaigns = campaignsQuery.data?.campaigns || [];

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="shrink-0 border-b border-border px-6 py-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold text-foreground flex items-center gap-2">
              <Send className="h-5 w-5 text-primary" />
              Campanhas de Envio em Massa
            </h1>
            <p className="text-sm text-muted-foreground mt-0.5">
              Envie templates aprovados pelo Meta para contatos selecionados
            </p>
          </div>
          <Button onClick={() => { setEditCampaign(null); setShowForm(true); }}>
            <Plus className="h-4 w-4 mr-2" />
            Nova Campanha
          </Button>
        </div>
      </div>

      {/* Campaign List */}
      <div className="flex-1 overflow-auto p-6">
        {campaignsQuery.isLoading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
          </div>
        ) : campaigns.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <Send className="h-12 w-12 text-muted-foreground/30 mb-4" />
            <h3 className="text-lg font-medium text-foreground mb-1">Nenhuma campanha criada</h3>
            <p className="text-sm text-muted-foreground mb-4">
              Crie sua primeira campanha para enviar templates em massa
            </p>
            <Button onClick={() => { setEditCampaign(null); setShowForm(true); }}>
              <Plus className="h-4 w-4 mr-2" />
              Criar Campanha
            </Button>
          </div>
        ) : (
          <div className="grid gap-4">
            {campaigns.map((campaign: Campaign) => (
              <Card key={campaign.id} className="hover:border-primary/30 transition-colors">
                <CardContent className="p-4">
                  <div className="flex items-start justify-between">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <h3 className="font-semibold text-foreground truncate">{campaign.name}</h3>
                        <StatusBadge status={campaign.status} />
                        {campaign.scheduleType === "recurring" && (
                          <Badge variant="outline" className="text-[10px]">
                            <Repeat className="h-3 w-3 mr-1" />
                            A cada {campaign.intervalDays}d
                          </Badge>
                        )}
                      </div>
                      {campaign.description && (
                        <p className="text-sm text-muted-foreground mb-2">{campaign.description}</p>
                      )}
                      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1">
                          <MessageSquare className="h-3 w-3" />
                          {campaign.templateName}
                        </span>
                        <span className="flex items-center gap-1">
                          <Users className="h-3 w-3" />
                          {campaign.totalContacts || campaign.contactIds?.length || 0} contatos
                        </span>
                        {campaign.conversationTag && (
                          <span className="flex items-center gap-1">
                            <Tag className="h-3 w-3" />
                            {campaign.conversationTag}
                          </span>
                        )}
                        {campaign.responseFlowId && (
                          <span className="flex items-center gap-1">
                            <GitBranch className="h-3 w-3" />
                            Fluxo vinculado
                          </span>
                        )}
                        {campaign.nextRunAt && (
                          <span className="flex items-center gap-1">
                            <CalendarClock className="h-3 w-3" />
                            Próximo: {new Date(campaign.nextRunAt).toLocaleString("pt-BR")}
                          </span>
                        )}
                        {campaign.lastRunAt && (
                          <span>
                            Último envio: {new Date(campaign.lastRunAt).toLocaleString("pt-BR")}
                          </span>
                        )}
                      </div>
                      <CampaignStats campaignId={campaign.id} />
                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-1 ml-4">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setHistoryDialog({ id: campaign.id, name: campaign.name })}
                        title="Ver histórico"
                      >
                        <Eye className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => { setEditCampaign(campaign); setShowForm(true); }}
                        title="Editar"
                        disabled={campaign.status === "running"}
                      >
                        <Settings className="h-4 w-4" />
                      </Button>
                      {(campaign.status === "draft" || campaign.status === "scheduled" || campaign.status === "completed") && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            if (confirm("Executar campanha agora? Os templates serão enviados imediatamente.")) {
                              executeMutation.mutate({ id: campaign.id });
                            }
                          }}
                          disabled={executeMutation.isPending}
                          title="Executar agora"
                          className="text-emerald-500 hover:text-emerald-400"
                        >
                          {executeMutation.isPending ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <Play className="h-4 w-4" />
                          )}
                        </Button>
                      )}
                      {campaign.status === "scheduled" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => pauseMutation.mutate({ id: campaign.id })}
                          title="Pausar"
                          className="text-amber-500 hover:text-amber-400"
                        >
                          <Pause className="h-4 w-4" />
                        </Button>
                      )}
                      {campaign.status === "paused" && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            if (campaign.nextRunAt) {
                              scheduleMutation.mutate({
                                id: campaign.id,
                                scheduledAt: campaign.nextRunAt,
                                intervalDays: campaign.intervalDays || undefined,
                              });
                            } else {
                              toast.error("Defina uma data de agendamento primeiro");
                            }
                          }}
                          title="Retomar"
                          className="text-emerald-500 hover:text-emerald-400"
                        >
                          <Play className="h-4 w-4" />
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          if (confirm("Excluir campanha e todo o histórico de disparos?")) {
                            deleteMutation.mutate({ id: campaign.id });
                          }
                        }}
                        disabled={campaign.status === "running"}
                        title="Excluir"
                        className="text-red-500 hover:text-red-400"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>

      {/* Dialogs */}
      {showForm && (
        <CampaignFormDialog
          open={showForm}
          onClose={() => { setShowForm(false); setEditCampaign(null); }}
          campaign={editCampaign}
        />
      )}

      {historyDialog && (
        <DispatchHistoryDialog
          campaignId={historyDialog.id}
          campaignName={historyDialog.name}
          open={!!historyDialog}
          onClose={() => setHistoryDialog(null)}
        />
      )}
    </div>
  );
}
