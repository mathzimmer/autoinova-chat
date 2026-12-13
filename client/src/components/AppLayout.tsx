import { useAuth } from "@/_core/hooks/useAuth";
import { getLoginUrl } from "@/const";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  MessageSquare, LayoutDashboard, TrendingUp, Send, Bot, Instagram,
  Smartphone, UsersRound, Settings, LogOut, Loader2, Sun, Moon,
  GitBranch, Power, BotOff, Building2, Bell, CheckCheck, Search,
  PanelLeftClose, PanelLeftOpen, Car, Users, BookUser, LifeBuoy,
  Sparkles, Trophy, GraduationCap, ShieldCheck, Brain, Menu,
} from "lucide-react";
import { useTheme } from "@/contexts/ThemeContext";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { useState, useEffect, Fragment } from "react";
import { toast } from "sonner";
import { useSocket } from "@/hooks/useSocket";

type NavItem = {
  icon: typeof MessageSquare;
  label: string;
  path: string;
  group: "operacao" | "automacao" | "gestao";
  matchPaths?: string[];
  allowedCargos?: string[];
};

const NAV_GROUPS: { key: NavItem["group"]; label: string }[] = [
  { key: "operacao", label: "Operação" },
  { key: "automacao", label: "Automação" },
  { key: "gestao", label: "Gestão" },
];

const navItems: NavItem[] = [
  // Operação
  { icon: Smartphone, label: "Meu Painel", path: "/vendedor", group: "operacao", matchPaths: ["/vendedor"] },
  { icon: MessageSquare, label: "Inbox", path: "/inbox", group: "operacao", matchPaths: ["/inbox"] },
  { icon: TrendingUp, label: "Vendas & Funil", path: "/crm", group: "operacao", matchPaths: ["/crm", "/funnel", "/leads", "/contacts", "/vehicles"] },
  { icon: LayoutDashboard, label: "Dashboard", path: "/dashboard", group: "operacao", matchPaths: ["/dashboard"], allowedCargos: ["admin", "gerente"] },
  // Automação & Crescimento
  { icon: Send, label: "Campanhas", path: "/campaigns-hub", group: "automacao", matchPaths: ["/campaigns-hub", "/campaigns", "/rescue", "/meta-ads"], allowedCargos: ["admin", "gerente"] },
  { icon: Bot, label: "Agente IA", path: "/ai-studio", group: "automacao", matchPaths: ["/ai-studio", "/agente-simulador", "/automation", "/flows", "/agents", "/ai-audit"], allowedCargos: ["admin", "gerente"] },
  { icon: Instagram, label: "Instagram", path: "/instagram", group: "automacao", matchPaths: ["/instagram"], allowedCargos: ["admin", "gerente"] },
  // Gestão & Sistema
  { icon: Smartphone, label: "Canais & Coexistência", path: "/channels", group: "gestao", matchPaths: ["/channels", "/evolution-instances"], allowedCargos: ["admin", "gerente"] },
  { icon: UsersRound, label: "Equipe", path: "/team-hub", group: "gestao", matchPaths: ["/team-hub", "/sellers", "/team", "/performance", "/coach", "/acessos"], allowedCargos: ["admin", "gerente"] },
  { icon: Settings, label: "Configurações", path: "/settings", group: "gestao", matchPaths: ["/settings", "/vendor-keys"], allowedCargos: ["admin"] },
];

const QUICK_JUMP_ITEMS = [
  { label: "Inbox — Conversas ao vivo", path: "/inbox", icon: MessageSquare, group: "Operação" },
  { label: "Funil Kanban de Vendas", path: "/crm?tab=funnel", icon: TrendingUp, group: "Operação" },
  { label: "Lista de Leads", path: "/crm?tab=leads", icon: Users, group: "Operação" },
  { label: "Agenda de Contatos", path: "/crm?tab=contacts", icon: BookUser, group: "Operação", adminOnly: true },
  { label: "Estoque de Veículos", path: "/crm?tab=vehicles", icon: Car, group: "Operação", adminOnly: true },
  { label: "Dashboard Geral", path: "/dashboard", icon: LayoutDashboard, group: "Operação", adminOnly: true },
  { label: "Campanhas em Massa", path: "/campaigns-hub?tab=campaigns", icon: Send, group: "Automação", adminOnly: true },
  { label: "Reengajamento & SLA Coexistência", path: "/campaigns-hub?tab=reengagement", icon: LifeBuoy, group: "Automação", adminOnly: true },
  { label: "Agente de Triagem IA (V2) & Simulador", path: "/ai-studio?tab=triage", icon: Bot, group: "Automação", adminOnly: true },
  { label: "Canais com IA Automática", path: "/ai-studio?tab=channels", icon: Sparkles, group: "Automação", adminOnly: true },
  { label: "Estoque para IA", path: "/ai-studio?tab=stock", icon: Car, group: "Automação", adminOnly: true },
  { label: "Auditoria de Decisões IA", path: "/ai-studio?tab=audit", icon: Brain, group: "Automação", adminOnly: true },
  { label: "Instagram — Regras Comentário → DM", path: "/instagram?tab=rules", icon: Instagram, group: "Automação", adminOnly: true },
  { label: "Instagram — Feed de Comentários", path: "/instagram?tab=feed", icon: Instagram, group: "Automação", adminOnly: true },
  { label: "Canais & Números em Coexistência", path: "/channels", icon: Smartphone, group: "Gestão", adminOnly: true },
  { label: "Rodízio de Vendedores", path: "/team-hub?tab=sellers", icon: UsersRound, group: "Gestão", adminOnly: true },
  { label: "Performance & SLA da Equipe", path: "/team-hub?tab=performance", icon: Trophy, group: "Gestão", adminOnly: true },
  { label: "Coach de Vendas", path: "/team-hub?tab=coach", icon: GraduationCap, group: "Gestão", adminOnly: true },
  { label: "Acessos Online", path: "/team-hub?tab=acessos", icon: ShieldCheck, group: "Gestão", adminOnly: true },
  { label: "Configurações do Sistema", path: "/settings", icon: Settings, group: "Gestão", adminOnly: true },
];

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, logout } = useAuth();
  const [location, setLocation] = useLocation();
  const { theme, toggleTheme, switchable } = useTheme();

  // Sidebar expandida/compacta (persistida no localStorage)
  const [rawExpanded, setExpanded] = useState<boolean>(() => {
    try { return localStorage.getItem("sidebar_expanded") === "true"; } catch { return false; }
  });
  const toggleSidebar = () => {
    setExpanded((prev) => {
      const next = !prev;
      try { localStorage.setItem("sidebar_expanded", String(next)); } catch { /* noop */ }
      return next;
    });
  };

  // No celular o menu vira uma GAVETA (off-canvas): fica fora da tela e a conversa
  // ocupa tudo. Um botão abre por cima. No desktop continua como barra lateral fixa.
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth < 1024 : false,
  );
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 1024);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  // Quando aberto no celular, mostra o menu completo (com rótulos)
  const expanded = isMobile ? true : rawExpanded;
  // Fecha a gaveta ao trocar de tela
  useEffect(() => { setMobileNavOpen(false); }, [location]);

  // Paleta de comandos ⌘K / Ctrl+K
  const [cmdOpen, setCmdOpen] = useState(false);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const teamMeQuery = trpc.teamAuth.me.useQuery(undefined, { enabled: !!user });
  const globalStatus = trpc.settings.getGlobalStatus.useQuery(undefined, { enabled: !!user });

  const setGlobalAI = trpc.settings.setGlobalAI.useMutation({
    onSuccess: (data) => {
      globalStatus.refetch();
      toast.success(data.enabled ? "Robô IA Ativado" : "Robô IA Desativado (Freio Global)", {
        description: data.enabled
          ? "A IA voltou a responder nos canais habilitados."
          : "A IA parou imediatamente em todos os canais (Oficial, V2, Zernio, Evolution e IG).",
      });
    },
  });
  const setGlobalFlows = trpc.settings.setGlobalFlows.useMutation({
    onSuccess: (data) => {
      globalStatus.refetch();
      toast.success(data.enabled ? "Fluxos Ativados" : "Fluxos Desativados", {
        description: data.enabled
          ? "Os fluxos programados voltaram a funcionar."
          : "Todos os fluxos foram pausados.",
      });
    },
  });
  const setMatrizHidden = trpc.settings.setMatrizHidden.useMutation({
    onSuccess: (data) => {
      globalStatus.refetch();
      toast.success(data.hidden ? "Matriz desativada" : "Matriz ativada", {
        description: data.hidden
          ? "A Matriz saiu do inbox e não roteia mais mensagens."
          : "A Matriz voltou como aba e roteamento padrão.",
      });
    },
  });

  const aiEnabled = globalStatus.data?.aiEnabled ?? true;
  const flowsEnabled = globalStatus.data?.flowsEnabled ?? true;
  const matrizHidden = globalStatus.data?.matrizHidden ?? false;
  const allActive = aiEnabled && flowsEnabled;
  const allInactive = !aiEnabled && !flowsEnabled;

  const teamMember = teamMeQuery.data?.teamMember;
  const isTeamMember = teamMeQuery.data?.isTeamMember ?? false;
  const { data: navPermissions } = trpc.settings.getNavPermissions.useQuery(undefined, {
    enabled: isTeamMember,
    staleTime: 60000,
  });
  const isAdmin = !isTeamMember || teamMember?.cargo === "admin";
  const isVendedor = isTeamMember && teamMember?.cargo === "vendedor";

  // Heartbeat de presença
  const heartbeat = trpc.accessAudit.heartbeat.useMutation();
  useEffect(() => {
    if (!isTeamMember) return;
    const ping = () => { if (document.visibilityState === "visible") heartbeat.mutate(); };
    ping();
    const id = setInterval(ping, 60_000);
    document.addEventListener("visibilitychange", ping);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", ping); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTeamMember]);

  // Central de Notificações (Lembretes, SLA Coexistência, Handoff, Falhas)
  const [notifOpen, setNotifOpen] = useState(false);
  const unreadNotifQuery = trpc.notification.unreadCount.useQuery(undefined, {
    enabled: !!user,
    refetchInterval: 30_000,
  });
  const notifListQuery = trpc.notification.list.useQuery(
    { unreadOnly: false },
    { enabled: !!user && notifOpen },
  );
  const markNotifRead = trpc.notification.markRead.useMutation({
    onSuccess: () => {
      unreadNotifQuery.refetch();
      notifListQuery.refetch();
    },
  });
  const markAllNotifRead = trpc.notification.markAllRead.useMutation({
    onSuccess: () => {
      unreadNotifQuery.refetch();
      notifListQuery.refetch();
    },
  });
  const { socket: appSocket } = useSocket();
  useEffect(() => {
    if (!appSocket || !user) return;
    const onNewNotif = (notif: any) => {
      unreadNotifQuery.refetch();
      if (notifOpen) notifListQuery.refetch();
      if (notif?.title) {
        toast.info(notif.title, {
          description: notif.message || undefined,
          action: notif.conversationId
            ? { label: "Abrir", onClick: () => setLocation(`/inbox?conv=${notif.conversationId}`) }
            : undefined,
        });
      }
    };
    appSocket.on("new_notification", onNewNotif);
    return () => { appSocket.off("new_notification", onNewNotif); };
  }, [appSocket, user, notifOpen]);
  const unreadNotifCount = Number(unreadNotifQuery.data || 0);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-background p-6">
        <div className="w-full max-w-sm text-center space-y-6">
          <div className="mx-auto h-14 w-14 rounded-2xl bg-primary/10 flex items-center justify-center">
            <Bot className="h-7 w-7 text-primary" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-foreground">Auto Inova CRM</h1>
            <p className="text-sm text-muted-foreground mt-1">Central de Atendimento, Coexistência e IA</p>
          </div>
          <div className="space-y-3">
            <Button onClick={() => setLocation("/team-login")} className="w-full" size="lg">
              Entrar na Equipe
            </Button>
            <Button
              onClick={() => { window.location.href = getLoginUrl(); }}
              variant="outline"
              className="w-full"
              size="lg"
            >
              Entrar como Administrador
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const visibleNavItems = navItems.filter((item) => {
    if (!isTeamMember || !teamMember) return true;
    if (teamMember.cargo === "admin") return true;
    const customPaths = navPermissions?.[teamMember.cargo];
    if (Array.isArray(customPaths)) {
      return customPaths.includes(item.path) || (item.matchPaths || []).some((p) => customPaths.includes(p));
    }
    if (!item.allowedCargos) return true;
    return item.allowedCargos.includes(teamMember.cargo);
  });

  const displayName = isTeamMember && teamMember ? teamMember.name : (user?.name || "Usuário");
  const displayEmail = isTeamMember && teamMember ? teamMember.email : (user?.email || "");
  const cargoLabel = isTeamMember && teamMember ? teamMember.cargo.charAt(0).toUpperCase() + teamMember.cargo.slice(1) : "Admin";

  const isItemActive = (item: NavItem) => {
    if (location === item.path) return true;
    return (item.matchPaths || []).includes(location);
  };

  return (
    <div className="flex h-screen overflow-hidden bg-background">
      {/* Backdrop da gaveta (só no celular, quando aberta) */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/40 lg:hidden"
          onClick={() => setMobileNavOpen(false)}
          aria-hidden
        />
      )}

      {/* Botão de menu flutuante (só no celular) */}
      {!mobileNavOpen && (
        <button
          onClick={() => setMobileNavOpen(true)}
          className="lg:hidden fixed top-2 left-2 z-30 h-9 w-9 rounded-full bg-card/90 backdrop-blur border border-border shadow-md flex items-center justify-center text-foreground active:scale-95"
          title="Menu"
          aria-label="Abrir menu"
        >
          <Menu className="h-5 w-5" />
        </button>
      )}

      {/* Sidebar Limpa e Produtiva (expansível) — gaveta no celular, fixa no desktop */}
      <nav
        className={`${
          isMobile ? "w-64" : expanded ? "w-56" : "w-16"
        } shrink-0 flex flex-col py-3 bg-sidebar border-r border-border h-full transition-transform duration-200
        fixed inset-y-0 left-0 z-50 lg:static lg:z-auto lg:translate-x-0 ${
          mobileNavOpen ? "translate-x-0 shadow-2xl" : "-translate-x-full"
        }`}
      >
        {/* Header / Brand */}
        <div className={`flex items-center shrink-0 mb-3 ${expanded ? "px-3 justify-between" : "justify-center"}`}>
          <button
            onClick={() => setLocation("/inbox")}
            className="flex items-center gap-2.5 text-left min-w-0"
            title="Auto Inova OS"
          >
            <div className="h-9 w-9 shrink-0 rounded-xl bg-primary text-primary-foreground flex items-center justify-center shadow-sm">
              <Bot className="h-5 w-5" />
            </div>
            {expanded && (
              <div className="min-w-0">
                <p className="text-sm font-bold text-foreground leading-none truncate">Auto Inova</p>
                <p className="text-[10px] text-muted-foreground mt-0.5 truncate">CRM & Coexistência</p>
              </div>
            )}
          </button>
          {expanded && (
            <button
              onClick={() => { if (isMobile) setMobileNavOpen(false); else toggleSidebar(); }}
              className="h-7 w-7 rounded-md flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-accent"
              title={isMobile ? "Fechar menu" : "Recolher menu"}
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Busca rápida ⌘K */}
        <div className={`shrink-0 mb-3 ${expanded ? "px-3" : "px-2 flex justify-center"}`}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={() => setCmdOpen(true)}
                className={`${
                  expanded ? "w-full px-2.5 justify-between" : "w-10 justify-center"
                } h-9 rounded-lg border border-border/80 bg-secondary/60 hover:bg-accent text-muted-foreground hover:text-foreground flex items-center gap-2 text-xs transition-colors`}
              >
                <span className="flex items-center gap-2">
                  <Search className="h-3.5 w-3.5 shrink-0" />
                  {expanded && <span>Ir para...</span>}
                </span>
                {expanded && (
                  <kbd className="text-[10px] font-mono bg-background px-1.5 py-0.5 rounded border border-border text-muted-foreground">
                    ⌘K
                  </kbd>
                )}
              </button>
            </TooltipTrigger>
            {!expanded && <TooltipContent side="right" className="text-xs">Busca rápida (⌘K)</TooltipContent>}
          </Tooltip>
        </div>

        {/* Grupos de Navegação */}
        <div
          className={`flex-1 min-h-0 overflow-y-auto flex flex-col gap-3 ${expanded ? "px-2.5" : "px-2 items-center"}`}
          style={{ scrollbarWidth: "none" }}
        >
          {NAV_GROUPS.map((grp, gIdx) => {
            const items = visibleNavItems.filter((i) => i.group === grp.key);
            if (items.length === 0) return null;
            return (
              <Fragment key={grp.key}>
                {!expanded && gIdx > 0 && <div className="w-6 h-px bg-border/80 my-0.5 shrink-0" />}
                <div className={`flex flex-col gap-0.5 ${expanded ? "w-full" : "items-center"}`}>
                  {expanded && (
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/70 px-2 pb-1">
                      {grp.label}
                    </span>
                  )}
                  {items.map((item) => {
                    const active = isItemActive(item);
                    const btn = (
                      <button
                        key={item.path}
                        onClick={() => setLocation(item.path)}
                        className={`${
                          expanded ? "w-full px-2.5 justify-start gap-2.5" : "w-10 justify-center"
                        } h-9 shrink-0 rounded-lg flex items-center text-[13px] font-medium transition-all ${
                          active
                            ? "bg-primary text-primary-foreground shadow-sm"
                            : "text-muted-foreground hover:text-foreground hover:bg-accent"
                        }`}
                      >
                        <item.icon className="h-[18px] w-[18px] shrink-0" />
                        {expanded && <span className="truncate">{item.label}</span>}
                      </button>
                    );
                    if (expanded) return btn;
                    return (
                      <Tooltip key={item.path}>
                        <TooltipTrigger asChild>{btn}</TooltipTrigger>
                        <TooltipContent side="right" className="text-xs">{item.label}</TooltipContent>
                      </Tooltip>
                    );
                  })}
                </div>
              </Fragment>
            );
          })}
        </div>

        {/* Rodapé: Expandir + Notificações + Freio IA + Tema + Perfil */}
        <div className={`shrink-0 flex flex-col gap-1 pt-2 mt-2 border-t border-border/70 ${expanded ? "px-2.5" : "px-2 items-center"}`}>
          {!expanded && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  onClick={toggleSidebar}
                  className="h-9 w-10 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
                >
                  <PanelLeftOpen className="h-4 w-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right" className="text-xs">Expandir menu</TooltipContent>
            </Tooltip>
          )}

          {/* Sino de Notificações */}
          <Popover open={notifOpen} onOpenChange={setNotifOpen}>
            <PopoverTrigger asChild>
              <button
                className={`${
                  expanded ? "w-full px-2.5 justify-start gap-2.5" : "w-10 justify-center"
                } h-9 rounded-lg flex items-center text-muted-foreground hover:text-foreground hover:bg-accent transition-colors relative text-[13px] font-medium`}
                title="Notificações e Lembretes"
              >
                <div className="relative">
                  <Bell className="h-[18px] w-[18px]" />
                  {unreadNotifCount > 0 && (
                    <span className="absolute -top-1.5 -right-1.5 min-w-[16px] h-[16px] px-1 rounded-full bg-red-500 text-white text-[9px] font-bold flex items-center justify-center">
                      {unreadNotifCount > 99 ? "99+" : unreadNotifCount}
                    </span>
                  )}
                </div>
                {expanded && <span className="flex-1 text-left">Notificações</span>}
                {expanded && unreadNotifCount > 0 && (
                  <span className="text-[10px] font-bold bg-red-500/15 text-red-600 px-1.5 py-0.5 rounded-full">
                    {unreadNotifCount}
                  </span>
                )}
              </button>
            </PopoverTrigger>
            <PopoverContent side="right" align="end" className="w-80 p-0">
              <div className="flex items-center justify-between px-3 py-2.5 border-b border-border">
                <p className="text-sm font-semibold">Notificações</p>
                {unreadNotifCount > 0 && (
                  <button
                    onClick={() => markAllNotifRead.mutate()}
                    className="text-xs text-primary hover:underline flex items-center gap-1"
                  >
                    <CheckCheck className="h-3.5 w-3.5" /> Marcar lidas
                  </button>
                )}
              </div>
              <div className="max-h-80 overflow-y-auto divide-y divide-border/60">
                {(notifListQuery.data || []).length === 0 ? (
                  <p className="text-xs text-muted-foreground text-center py-8">
                    Tudo tranquilo por aqui.
                  </p>
                ) : (
                  (notifListQuery.data || []).map((n: any) => (
                    <button
                      key={n.id}
                      onClick={() => {
                        if (!n.read) markNotifRead.mutate({ id: n.id });
                        setNotifOpen(false);
                        if (n.conversationId) setLocation(`/inbox?conv=${n.conversationId}`);
                      }}
                      className={`w-full text-left px-3 py-2.5 hover:bg-accent/60 transition-colors ${!n.read ? "bg-primary/5" : ""}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-semibold text-foreground leading-snug">{n.title}</p>
                        {!n.read && <span className="h-2 w-2 rounded-full bg-primary shrink-0 mt-1" />}
                      </div>
                      {n.message && (
                        <p className="text-[11px] text-muted-foreground mt-0.5 line-clamp-2">{n.message}</p>
                      )}
                      {n.createdAt && (
                        <p className="text-[10px] text-muted-foreground/70 mt-1">
                          {new Date(n.createdAt).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                        </p>
                      )}
                    </button>
                  ))
                )}
              </div>
            </PopoverContent>
          </Popover>

          {/* Controle Global / Freio de Emergência (Admin) */}
          {isAdmin && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className={`${
                    expanded ? "w-full px-2.5 justify-start gap-2.5" : "w-10 justify-center"
                  } h-9 rounded-lg flex items-center transition-all relative text-[13px] font-medium ${
                    allActive
                      ? "text-emerald-600 hover:bg-emerald-500/10"
                      : allInactive
                        ? "text-red-500 hover:bg-red-500/10"
                        : "text-amber-500 hover:bg-amber-500/10"
                  }`}
                  title={allActive ? "IA e Fluxos: Ativos" : allInactive ? "IA e Fluxos: Pausados" : "Parcialmente ativo"}
                >
                  <div className="relative">
                    <Power className="h-[18px] w-[18px]" />
                    <span className={`absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full ${
                      allActive ? "bg-emerald-500" : allInactive ? "bg-red-500" : "bg-amber-500"
                    }`} />
                  </div>
                  {expanded && (
                    <span className="flex-1 text-left truncate">
                      {allActive ? "Automações ON" : allInactive ? "Tudo Pausado" : "Parcial"}
                    </span>
                  )}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="right" align="end" className="w-60">
                <div className="px-2 py-1.5 border-b border-border mb-1">
                  <p className="text-sm font-semibold text-foreground">Freio de Emergência</p>
                  <p className="text-xs text-muted-foreground">Controle global de IA e fluxos</p>
                </div>

                <DropdownMenuItem
                  onClick={() => setGlobalAI.mutate({ enabled: !aiEnabled })}
                  disabled={setGlobalAI.isPending}
                  className="cursor-pointer"
                >
                  <div className="flex items-center gap-2 w-full">
                    <Bot className={`h-4 w-4 ${aiEnabled ? "text-emerald-500" : "text-red-500"}`} />
                    <span className="flex-1">IA (todos canais)</span>
                    <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                      aiEnabled ? "bg-emerald-500/15 text-emerald-600" : "bg-red-500/15 text-red-500"
                    }`}>
                      {aiEnabled ? "ON" : "OFF"}
                    </span>
                  </div>
                </DropdownMenuItem>

                <DropdownMenuItem
                  onClick={() => setGlobalFlows.mutate({ enabled: !flowsEnabled })}
                  disabled={setGlobalFlows.isPending}
                  className="cursor-pointer"
                >
                  <div className="flex items-center gap-2 w-full">
                    <GitBranch className={`h-4 w-4 ${flowsEnabled ? "text-emerald-500" : "text-red-500"}`} />
                    <span className="flex-1">Fluxos</span>
                    <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                      flowsEnabled ? "bg-emerald-500/15 text-emerald-600" : "bg-red-500/15 text-red-500"
                    }`}>
                      {flowsEnabled ? "ON" : "OFF"}
                    </span>
                  </div>
                </DropdownMenuItem>

                <DropdownMenuItem
                  onClick={() => setMatrizHidden.mutate({ hidden: !matrizHidden })}
                  disabled={setMatrizHidden.isPending}
                  className="cursor-pointer"
                >
                  <div className="flex items-center gap-2 w-full">
                    <Building2 className={`h-4 w-4 ${matrizHidden ? "text-red-500" : "text-emerald-500"}`} />
                    <span className="flex-1">Matriz (.env)</span>
                    <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                      matrizHidden ? "bg-red-500/15 text-red-500" : "bg-emerald-500/15 text-emerald-600"
                    }`}>
                      {matrizHidden ? "OFF" : "ON"}
                    </span>
                  </div>
                </DropdownMenuItem>

                <DropdownMenuSeparator />

                <DropdownMenuItem
                  onClick={() => {
                    const next = !allActive;
                    setGlobalAI.mutate({ enabled: next });
                    setGlobalFlows.mutate({ enabled: next });
                  }}
                  disabled={setGlobalAI.isPending || setGlobalFlows.isPending}
                  className="cursor-pointer"
                >
                  <div className="flex items-center gap-2 w-full">
                    {allActive ? <BotOff className="h-4 w-4 text-red-500" /> : <Power className="h-4 w-4 text-emerald-500" />}
                    <span className="flex-1 font-medium">
                      {allActive ? "Pausar Tudo Agora" : "Reativar Tudo"}
                    </span>
                  </div>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {/* Tema + Usuário */}
          <div className={`flex items-center ${expanded ? "justify-between gap-1 pt-1" : "flex-col gap-1"}`}>
            {switchable && toggleTheme && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    onClick={toggleTheme}
                    className="h-9 w-9 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
                  >
                    {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right" className="text-xs">
                  {theme === "dark" ? "Tema Claro" : "Tema Escuro"}
                </TooltipContent>
              </Tooltip>
            )}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className={`${expanded ? "flex-1 px-2 justify-start gap-2" : "w-10 justify-center"} h-9 rounded-lg flex items-center hover:bg-accent transition-colors min-w-0`}>
                  <Avatar className="h-7 w-7 border border-border shrink-0">
                    <AvatarFallback className="text-xs font-semibold bg-primary/10 text-primary">
                      {displayName.charAt(0).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  {expanded && (
                    <div className="min-w-0 text-left">
                      <p className="text-xs font-medium text-foreground truncate leading-tight">{displayName}</p>
                      <p className="text-[10px] text-muted-foreground truncate leading-tight">{cargoLabel}</p>
                    </div>
                  )}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="right" align="end" className="w-52">
                <div className="px-2 py-1.5 border-b border-border mb-1">
                  <p className="text-sm font-medium text-foreground truncate">{displayName}</p>
                  <p className="text-xs text-muted-foreground truncate">{displayEmail}</p>
                  <p className="text-xs text-primary mt-0.5">{cargoLabel}</p>
                </div>
                <DropdownMenuItem onClick={logout} className="text-destructive focus:text-destructive cursor-pointer">
                  <LogOut className="mr-2 h-4 w-4" />
                  Sair
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </nav>

      {/* Main Content */}
      <main className="flex-1 min-w-0 overflow-auto">
        {children}
      </main>

      {/* Paleta de Comandos Rápidos (⌘K) */}
      <CommandDialog open={cmdOpen} onOpenChange={setCmdOpen}>
        <CommandInput placeholder="Ir para tela ou ferramenta..." />
        <CommandList>
          <CommandEmpty>Nenhuma tela encontrada.</CommandEmpty>
          {["Operação", "Automação", "Gestão"].map((groupName) => {
            const items = QUICK_JUMP_ITEMS.filter(
              (it) => it.group === groupName && (!it.adminOnly || !isVendedor),
            );
            if (items.length === 0) return null;
            return (
              <CommandGroup key={groupName} heading={groupName}>
                {items.map((it) => (
                  <CommandItem
                    key={it.path}
                    value={`${it.label} ${it.group}`}
                    onSelect={() => {
                      setCmdOpen(false);
                      setLocation(it.path);
                    }}
                  >
                    <it.icon className="mr-2 h-4 w-4 text-muted-foreground" />
                    <span>{it.label}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            );
          })}
        </CommandList>
      </CommandDialog>
    </div>
  );
}
