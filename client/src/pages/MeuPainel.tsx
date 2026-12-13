import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import {
  Loader2, RefreshCw, Clock, Flame, Sparkles, Trophy, ChevronRight,
  CreditCard, Car, MessageSquare, Search, X, Hand, Zap,
} from "lucide-react";

/**
 * Meu Painel — app simples do VENDEDOR, pensado para o celular.
 * Mostra só os leads atribuídos a ele (o dailyDigest já faz esse escopo no servidor),
 * com destaque para quem está aguardando resposta. Tocar abre a conversa no inbox.
 */

const FUNNEL_LABELS: Record<string, string> = {
  novo: "Novo",
  interesse_definido: "Interesse",
  pagamento_definido: "Pagamento",
  dados_pessoais: "Dados",
  dados_troca: "Troca",
  encaminhado_vendedor: "Comigo",
  negociando: "Negociando",
  fechado: "Fechado",
  perdido: "Perdido",
};

const TEMP_META: Record<string, { label: string; cls: string }> = {
  quente: { label: "Quente", cls: "bg-red-500/15 text-red-600 border-red-500/30" },
  morno: { label: "Morno", cls: "bg-amber-500/15 text-amber-600 border-amber-500/30" },
  frio: { label: "Frio", cls: "bg-sky-500/15 text-sky-600 border-sky-500/30" },
};

type Filtro = "aguardando" | "quentes" | "novos" | "todos";

function tempoEspera(min?: number | null): string {
  if (!min || min <= 0) return "";
  if (min < 60) return `${Math.round(min)}min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h${Math.round(min % 60) > 0 ? ` ${Math.round(min % 60)}min` : ""}`;
  return `${Math.floor(h / 24)}d`;
}

function iniciais(nome?: string): string {
  if (!nome) return "?";
  const p = nome.trim().split(/\s+/);
  return ((p[0]?.[0] || "") + (p[1]?.[0] || "")).toUpperCase() || "?";
}

function cronometro(segundos: number): string {
  const s = Math.max(0, Math.round(segundos));
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m >= 60) { const h = Math.floor(m / 60); return `${h}h ${m % 60}min`; }
  return `${m}:${String(r).padStart(2, "0")}`;
}

export default function MeuPainel() {
  const [, setLocation] = useLocation();
  const [filtro, setFiltro] = useState<Filtro>("aguardando");
  const [busca, setBusca] = useState("");

  const { data: me } = trpc.teamAuth.me.useQuery();
  const digestQuery = trpc.lead.dailyDigest.useQuery(
    {},
    { refetchInterval: 30000, refetchOnWindowFocus: true },
  );

  // Fila "para atender" (leads que caíram e aguardam o aceite do vendedor)
  const queueQuery = trpc.seller.myQueue.useQuery(undefined, { refetchInterval: 10000, refetchOnWindowFocus: true });
  const acceptMut = trpc.seller.accept.useMutation({
    onSuccess: (r: any, vars) => {
      queueQuery.refetch();
      digestQuery.refetch();
      const seg = r?.slaSeconds;
      toast.success(seg != null ? `Lead atendido em ${cronometro(seg)} ⏱️` : "Lead atendido!");
      // Abre o WhatsApp do vendedor já com a saudação pronta (ele só toca enviar)
      if (r?.waLink) {
        window.open(r.waLink, "_blank");
      } else {
        setLocation(`/inbox?conv=${vars.conversationId}`);
      }
    },
    onError: (e) => toast.error(e.message || "Não consegui registrar o atendimento."),
  });

  // Relógio que avança 1x por segundo (cronômetros vivos da fila)
  const [agora, setAgora] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setAgora(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const fila = (queueQuery.data as any[]) || [];

  const primeiroNome = ((me as any)?.teamMember?.name || "").trim().split(/\s+/)[0] || "";

  // Junta todos os leads que o vendedor enxerga (o servidor já filtrou por ele)
  const leads = useMemo(() => {
    const d: any = digestQuery.data;
    if (!d) return [] as any[];
    const grupos: any[] = [...(d.sellers || [])];
    if (d.unassigned) grupos.push(d.unassigned);
    const todos = grupos.flatMap((g: any) => g.leads || []);
    // dedup por leadId
    const vistos = new Set<number>();
    return todos.filter((l: any) => {
      if (vistos.has(l.leadId)) return false;
      vistos.add(l.leadId);
      return true;
    });
  }, [digestQuery.data]);

  const contadores = useMemo(() => {
    let aguardando = 0, quentes = 0, novos = 0, ganhos = 0;
    for (const l of leads) {
      if (l.unanswered) aguardando++;
      if (l.temperature === "quente") quentes++;
      if (l.isNewInPeriod) novos++;
      if (l.funnelStatus === "fechado") ganhos++;
    }
    return { aguardando, quentes, novos, ganhos, total: leads.length };
  }, [leads]);

  const lista = useMemo(() => {
    let arr = [...leads];
    if (filtro === "aguardando") arr = arr.filter((l) => l.unanswered);
    else if (filtro === "quentes") arr = arr.filter((l) => l.temperature === "quente");
    else if (filtro === "novos") arr = arr.filter((l) => l.isNewInPeriod);

    const q = busca.trim().toLowerCase();
    if (q) {
      const digits = q.replace(/\D/g, "");
      arr = arr.filter((l) =>
        (l.name || "").toLowerCase().includes(q) ||
        (l.vehicle || "").toLowerCase().includes(q) ||
        (digits.length >= 3 && String(l.phone || "").replace(/\D/g, "").includes(digits)),
      );
    }

    // Prioridade: aguardando (mais tempo primeiro) → quente → resto (mensagem mais recente)
    return arr.sort((a, b) => {
      if (!!b.unanswered !== !!a.unanswered) return b.unanswered ? 1 : -1;
      if (a.unanswered && b.unanswered) return (b.waitingMinutes || 0) - (a.waitingMinutes || 0);
      const t = (x: string) => (x === "quente" ? 2 : x === "morno" ? 1 : 0);
      if (t(b.temperature) !== t(a.temperature)) return t(b.temperature) - t(a.temperature);
      return (b.lastMessageAt || 0) - (a.lastMessageAt || 0);
    });
  }, [leads, filtro, busca]);

  const abrir = (l: any) => {
    if (l.conversationId) setLocation(`/inbox?conv=${l.conversationId}`);
    else setLocation(`/leads?lead=${l.leadId}`);
  };

  const chips: { key: Filtro; label: string; n: number; icon: any; cls: string }[] = [
    { key: "aguardando", label: "Aguardando", n: contadores.aguardando, icon: Clock, cls: "text-red-600" },
    { key: "quentes", label: "Quentes", n: contadores.quentes, icon: Flame, cls: "text-orange-600" },
    { key: "novos", label: "Novos hoje", n: contadores.novos, icon: Sparkles, cls: "text-violet-600" },
    { key: "todos", label: "Todos", n: contadores.total, icon: MessageSquare, cls: "text-foreground" },
  ];

  return (
    <div className="flex flex-col h-full bg-background overflow-hidden">
      {/* Cabeçalho */}
      <div className="shrink-0 pl-14 pr-4 lg:px-4 pt-4 pb-3 border-b border-border bg-card">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold text-foreground truncate">
              Olá{primeiroNome ? `, ${primeiroNome}` : ""} 👋
            </h1>
            <p className="text-xs text-muted-foreground">
              {contadores.aguardando > 0
                ? `${contadores.aguardando} cliente(s) esperando você responder`
                : "Tudo em dia por aqui 🎉"}
            </p>
          </div>
          <button
            onClick={() => digestQuery.refetch()}
            disabled={digestQuery.isFetching}
            className="shrink-0 h-9 w-9 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-accent disabled:opacity-50"
            title="Atualizar"
          >
            <RefreshCw className={`h-4 w-4 ${digestQuery.isFetching ? "animate-spin" : ""}`} />
          </button>
        </div>

        {/* Busca */}
        <div className="relative mt-3">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            placeholder="Buscar nome, carro ou telefone..."
            className="w-full h-10 pl-9 pr-9 rounded-xl bg-secondary/70 border border-border text-sm outline-none focus:ring-1 focus:ring-ring"
          />
          {busca && (
            <button onClick={() => setBusca("")} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* ⚡ Para atender agora (fila de aceite com cronômetro) */}
      {fila.length > 0 && (
        <div className="shrink-0 px-3 pt-3 space-y-2">
          <div className="flex items-center gap-1.5 px-1">
            <Zap className="h-4 w-4 text-amber-500" />
            <span className="text-xs font-semibold text-foreground">Para atender agora</span>
            <span className="text-[11px] font-bold px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-600">{fila.length}</span>
          </div>
          {fila.map((q: any) => {
            const seg = Math.max(0, Math.round((agora - Number(q.assignedAt)) / 1000));
            const urgente = seg >= 180; // 3min+
            return (
              <div
                key={q.conversationId}
                className={`rounded-2xl border p-3 ${urgente ? "border-red-500/50 bg-red-500/[0.04]" : "border-amber-500/40 bg-amber-500/[0.04]"}`}
              >
                <div className="flex items-center gap-3">
                  <div className="h-11 w-11 shrink-0 rounded-full bg-primary/10 flex items-center justify-center text-sm font-semibold text-primary">
                    {iniciais(q.name)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-sm text-foreground truncate">{q.name}</p>
                    <p className="flex items-center gap-1 text-xs text-muted-foreground truncate mt-0.5">
                      {q.vehicle ? <><Car className="h-3 w-3 shrink-0" /> <span className="truncate">{q.vehicle}</span></> : "Novo lead"}
                    </p>
                  </div>
                  <div className={`shrink-0 flex items-center gap-1 text-sm font-bold tabular-nums ${urgente ? "text-red-600" : "text-amber-600"}`}>
                    <Clock className="h-3.5 w-3.5" /> {cronometro(seg)}
                  </div>
                </div>
                <button
                  onClick={() => acceptMut.mutate({ conversationId: q.conversationId })}
                  disabled={acceptMut.isPending}
                  className="mt-2.5 w-full h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white font-semibold text-sm flex items-center justify-center gap-2 transition-all disabled:opacity-60"
                >
                  {acceptMut.isPending && acceptMut.variables?.conversationId === q.conversationId
                    ? <Loader2 className="h-4 w-4 animate-spin" />
                    : <><Hand className="h-4 w-4" /> Atender</>}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Chips de filtro / contadores */}
      <div className="shrink-0 flex items-center gap-2 px-4 py-3 overflow-x-auto [&::-webkit-scrollbar]:hidden" style={{ scrollbarWidth: "none" }}>
        {chips.map((c) => {
          const Icon = c.icon;
          const active = filtro === c.key;
          return (
            <button
              key={c.key}
              onClick={() => setFiltro(c.key)}
              className={`shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium transition-colors ${
                active ? "bg-primary text-primary-foreground border-primary" : "bg-card border-border hover:bg-accent"
              }`}
            >
              <Icon className={`h-4 w-4 ${active ? "" : c.cls}`} />
              {c.label}
              <span className={`ml-0.5 text-[11px] font-bold px-1.5 py-0.5 rounded-full ${active ? "bg-white/20" : "bg-muted"}`}>{c.n}</span>
            </button>
          );
        })}
      </div>

      {/* Lista */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-4 space-y-2">
        {digestQuery.isLoading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : lista.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center px-6">
            <div className="h-16 w-16 rounded-2xl bg-primary/10 flex items-center justify-center mb-3">
              <Trophy className="h-8 w-8 text-primary" />
            </div>
            <p className="text-sm font-medium text-foreground">
              {filtro === "aguardando" ? "Nenhum cliente esperando" : "Nenhum lead aqui"}
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              {filtro === "aguardando" ? "Você respondeu todo mundo. Mandou bem!" : "Troque o filtro acima para ver outros leads."}
            </p>
          </div>
        ) : (
          lista.map((l) => {
            const temp = TEMP_META[l.temperature] || TEMP_META.frio;
            const espera = tempoEspera(l.waitingMinutes);
            return (
              <button
                key={l.leadId}
                onClick={() => abrir(l)}
                className={`w-full text-left rounded-2xl border bg-card p-3 flex items-center gap-3 active:scale-[0.99] transition-transform ${
                  l.unanswered ? "border-red-500/40 ring-1 ring-red-500/10" : "border-border"
                }`}
              >
                {/* Avatar */}
                <div className="relative shrink-0">
                  <div className="h-11 w-11 rounded-full bg-primary/10 flex items-center justify-center text-sm font-semibold text-primary">
                    {iniciais(l.name)}
                  </div>
                  {l.temperature === "quente" && (
                    <span className="absolute -top-1 -right-1 h-4 w-4 rounded-full bg-red-500 flex items-center justify-center">
                      <Flame className="h-2.5 w-2.5 text-white" />
                    </span>
                  )}
                </div>

                {/* Conteúdo */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-sm text-foreground truncate">{l.name}</span>
                    {l.isNewInPeriod && (
                      <span className="shrink-0 text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-violet-500/15 text-violet-600 border border-violet-500/30">NOVO</span>
                    )}
                  </div>
                  <div className="flex items-center gap-1 text-xs text-muted-foreground truncate mt-0.5">
                    {l.vehicle ? <><Car className="h-3 w-3 shrink-0" /> <span className="truncate">{l.vehicle}</span></> : <span className="text-muted-foreground/50">Sem veículo definido</span>}
                  </div>
                  <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                    <span className={`text-[10px] px-1.5 py-0.5 rounded-full border ${temp.cls}`}>{temp.label}</span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full border border-border text-muted-foreground">{FUNNEL_LABELS[l.funnelStatus] || l.funnelStatus}</span>
                    {typeof l.score === "number" && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-600">🎯 {l.score}</span>
                    )}
                    {l.creditApproved === "sim" && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 flex items-center gap-0.5"><CreditCard className="h-2.5 w-2.5" /> OK</span>
                    )}
                  </div>
                </div>

                {/* Direita: espera + seta */}
                <div className="shrink-0 flex flex-col items-end gap-1">
                  {l.unanswered && espera ? (
                    <span className="text-[11px] font-semibold text-red-600 flex items-center gap-1 whitespace-nowrap">
                      <Clock className="h-3 w-3" /> {espera}
                    </span>
                  ) : (
                    <span className="text-[10px] text-muted-foreground">{l.mensagens ? `${l.mensagens} msg` : ""}</span>
                  )}
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
