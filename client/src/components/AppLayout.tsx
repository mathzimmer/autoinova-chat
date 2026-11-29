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
import { MessageSquare, LayoutDashboard, Car, Users, LogOut, Bot, Loader2, Settings, UsersRound, Brain, Megaphone, Send, Key, Sun, Moon, GitBranch, Power, BotOff, Cpu, UserCheck, LifeBuoy, BookUser, Smartphone, Inbox, TrendingUp, Trophy, Building2, GraduationCap, ShieldCheck, Bell, CheckCheck } from "lucide-react";
import { useTheme } from "@/contexts/ThemeContext";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { useState, useEffect } from "react";
import { toast } from "sonner";
import { useSocket } from "@/hooks/useSocket";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

type NavItem = {
  icon: typeof MessageSquare;
  label: string;
  path: string;
  /** Which cargos can see this item. undefined = all users */
  allowedCargos?: string[];
};

const navItems: NavItem[] = [
  { icon: MessageSquare, label: "Inbox", path: "/inbox" },
  { icon: LayoutDashboard, label: "Dashboard", path: "/dashboard", allowedCargos: ["admin", "gerente"] },
  { icon: Car, label: "Veículos", path: "/vehicles", allowedCargos: ["admin", "gerente"] },
  { icon: TrendingUp, label: "Funil", path: "/funnel" },
  { icon: Users, label: "Leads", path: "/leads" },
  { icon: UsersRound, label: "Equipe", path: "/team", allowedCargos: ["admin", "gerente"] },
  { icon: ShieldCheck, label: "Acessos", path: "/acessos", allowedCargos: ["admin", "gerente"] },
  { icon: Megaphone, label: "Meta Ads", path: "/meta-ads", allowedCargos: ["admin", "gerente"] },
  { icon: Send, label: "Campanhas", path: "/campaigns", allowedCargos: ["admin", "gerente"] },
  { icon: LifeBuoy, label: "Resgate", path: "/rescue", allowedCargos: ["admin", "gerente"] },
  { icon: BookUser, label: "Contatos", path: "/contacts", allowedCargos: ["admin", "gerente"] },
  { icon: Cpu, label: "Automação", path: "/automation", allowedCargos: ["admin", "gerente"] },
  { icon: UserCheck, label: "Vendedores", path: "/sellers", allowedCargos: ["admin", "gerente"] },
  { icon: Trophy, label: "Performance", path: "/performance", allowedCargos: ["admin", "gerente"] },
  { icon: GraduationCap, label: "Coach", path: "/coach", allowedCargos: ["admin", "gerente"] },
  { icon: Bot, label: "Simulador IA", path: "/agente-simulador", allowedCargos: ["admin", "gerente"] },
  { icon: Brain, label: "Auditoria IA", path: "/ai-audit", allowedCargos: ["admin"] },
  { icon: Smartphone, label: "Instâncias WhatsApp", path: "/evolution-instances", allowedCargos: ["admin", "gerente"] },
  { icon: Key, label: "API Keys", path: "/vendor-keys", allowedCargos: ["admin"] },
  { icon: Settings, label: "Configurações", path: "/settings", allowedCargos: ["admin"] },
];

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, loading, logout } = useAuth();
  const [location, setLocation] = useLocation();
  const { theme, toggleTheme, switchable } = useTheme();


  // Check if this is a team member
  const teamMeQuery = trpc.teamAuth.me.useQuery(undefined, {
    enabled: !!user,
  });

  // Global AI & Flows status
  const globalStatus = trpc.settings.getGlobalStatus.useQuery(undefined, {
    enabled: !!user,
  });
  const setGlobalAI = trpc.settings.setGlobalAI.useMutation({
    onSuccess: (data) => {
      globalStatus.refetch();
      toast.success(data.enabled ? "Robô IA Ativado" : "Robô IA Desativado", {
        description: data.enabled
          ? "O robô voltou a responder em todas as conversas."
          : "O robô parou de responder em todas as conversas.",
      });
    },
  });
  const setGlobalFlows = trpc.settings.setGlobalFlows.useMutation({
    onSuccess: (data) => {
      globalStatus.refetch();
      toast.success(data.enabled ? "Fluxos Ativados" : "Fluxos Desativados", {
        description: data.enabled
          ? "Os fluxos programados voltaram a funcionar."
          : "Todos os fluxos foram pausados em todas as conversas.",
      });
    },
  });
  // Esconder/mostrar aba Matriz no inbox (quem migrou para instâncias próprias)
  const setMatrizHidden = trpc.settings.setMatrizHidden.useMutation({
    onSuccess: (data) => {
      globalStatus.refetch();
      toast.success(data.hidden ? "Matriz desativada" : "Matriz ativada", {
        description: data.hidden
          ? "A Matriz saiu do inbox e não roteia mais: mensagem de número sem instância é ignorada e não se envia por ela. Cadastre cada número como instância própria."
          : "A Matriz voltou: aba no inbox e roteamento padrão pelo número do .env.",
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
  // Permissões de menu customizadas (Configurações → Personalização)
  const { data: navPermissions } = trpc.settings.getNavPermissions.useQuery(undefined, {
    enabled: isTeamMember,
    staleTime: 60000,
  });
  const isAdmin = !isTeamMember || teamMember?.cargo === "admin";

  // Heartbeat de presença: mantém a sessão "online" na auditoria de acesso.
  const heartbeat = trpc.accessAudit.heartbeat.useMutation();
  useEffect(() => {
    if (!isTeamMember) return;
    const ping = () => { if (document.visibilityState === "visible") heartbeat.mutate(); };
    ping();
    const id = setInterval(ping, 60_000); // a cada 1 min
    document.addEventListener("visibilitychange", ping);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", ping); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTeamMember]);

  // ── Central de Notificações (Lembretes, SLA Coexistência, Handoff, Falhas) ──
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
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-center max-w-sm">
          <Bot className="h-12 w-12 text-primary mx-auto mb-4" />
          <h2 className="text-xl font-semibold text-foreground mb-2">Auto Inova - Matriz Chat</h2>
          <p className="text-sm text-muted-foreground mb-6">Faça login para acessar o painel de atendimento.</p>
          <div className="space-y-3">
            <Button onClick={() => window.location.href = getLoginUrl()} size="lg" className="w-full">
              Entrar (Admin)
            </Button>
            <Button onClick={() => setLocation("/team-login")} variant="outline" size="lg" className="w-full">
              Login da Equipe
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // Filter nav items based on team member cargo
  // Permissões customizadas (Configurações → Personalização) têm prioridade;
  // sem customização, usa os cargos padrão de cada item.
  const visibleNavItems = navItems.filter((item) => {
    // Owner (non-team member) sees everything
    if (!isTeamMember) return true;
    if (!teamMember) return false;
    if (teamMember.cargo === "admin") return true;
    const customPaths = navPermissions?.[teamMember.cargo];
    if (customPaths) return customPaths.includes(item.path);
    if (!item.allowedCargos) return true;
    return item.allowedCargos.includes(teamMember.cargo);
  });

  const displayName = isTeamMember && teamMember ? teamMember.name : (user?.name || "Usuário");
  const displayEmail = isTeamMember && teamMember ? teamMember.email : (user?.email || "");
  const cargoLabel = isTeamMember && teamMember ? teamMember.cargo.charAt(0).toUpperCase() + teamMember.cargo.slice(1) : "Admin";

  return (
    <div className="flex h-screen overflow-hidden bg-background">
      {/* Compact Sidebar */}
      <nav className="w-16 shrink-0 flex flex-col items-center py-3 bg-sidebar border-r border-border h-full">
        {/* Logo */}
        <div className="h-10 w-10 shrink-0 rounded-xl bg-primary/10 flex items-center justify-center mb-4">
          <Bot className="h-5 w-5 text-primary" />
        </div>

        {/* Nav Items (scrollável para nunca cortar em notebooks 768p–1080p) */}
        <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center gap-1 w-full px-2" style={{ scrollbarWidth: "none" }}>
          {visibleNavItems.map((item) => {
            const isActive = location === item.path;
            return (
              <Tooltip key={item.path}>
                <TooltipTrigger asChild>
                  <button
                    onClick={() => setLocation(item.path)}
                    className={`h-10 w-10 shrink-0 rounded-lg flex items-center justify-center transition-all ${
                      isActive
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground hover:bg-accent"
                    }`}
                  >
                    <item.icon className="h-5 w-5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right" className="text-xs">
                  {item.label}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>

        {/* Footer controls */}
        <div className="shrink-0 flex flex-col items-center gap-1.5 pt-2 mt-2 border-t border-border/60 w-full">
          {/* Sino de Notificações (Lembretes, Handoff, SLA Coexistência) */}
          <Popover open={notifOpen} onOpenChange={setNotifOpen}>
            <PopoverTrigger asChild>
              <button
                className="h-10 w-10 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-accent transition-colors relative"
                title="Notificações e Lembretes"
              >
                <Bell className="h-5 w-5" />
                {unreadNotifCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center">
                    {unreadNotifCount > 99 ? "99+" : unreadNotifCount}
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
                    Nenhuma notificação por enquanto.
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

        {/* Global AI/Flows Power Button - Admin only */}
        {isAdmin && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                className={`h-10 w-10 rounded-lg flex items-center justify-center transition-all mb-2 relative ${
                  allActive
                    ? "text-emerald-400 hover:bg-emerald-500/10"
                    : allInactive
                      ? "text-red-400 hover:bg-red-500/10"
                      : "text-amber-400 hover:bg-amber-500/10"
                }`}
                title={allActive ? "Rob\u00f4 e Fluxos: Ativos" : allInactive ? "Rob\u00f4 e Fluxos: Inativos" : "Parcialmente ativo"}
              >
                <Power className="h-5 w-5" />
                {/* Status dot */}
                <span className={`absolute top-1 right-1 h-2 w-2 rounded-full ${
                  allActive ? "bg-emerald-400" : allInactive ? "bg-red-400" : "bg-amber-400"
                }`} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="right" align="end" className="w-56">
              <div className="px-2 py-1.5 border-b border-border mb-1">
                <p className="text-sm font-semibold text-foreground">Controle Global</p>
                <p className="text-xs text-muted-foreground">Ativar/desativar em todas as conversas</p>
              </div>

              {/* IA agora é controlada por conexão (aba "IA automática") + fluxo + seleção manual.
                  O antigo botão global de IA foi removido. */}

              {/* Flows Toggle */}
              <DropdownMenuItem
                onClick={() => setGlobalFlows.mutate({ enabled: !flowsEnabled })}
                disabled={setGlobalFlows.isPending}
                className="cursor-pointer"
              >
                <div className="flex items-center gap-2 w-full">
                  <GitBranch className={`h-4 w-4 ${flowsEnabled ? "text-emerald-400" : "text-red-400"}`} />
                  <span className="flex-1">Fluxos</span>
                  <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                    flowsEnabled
                      ? "bg-emerald-500/15 text-emerald-400"
                      : "bg-red-500/15 text-red-400"
                  }`}>
                    {flowsEnabled ? "ON" : "OFF"}
                  </span>
                </div>
              </DropdownMenuItem>

              {/* Ativar/desativar a Matriz (aba no inbox + roteamento padrão) */}
              <DropdownMenuItem
                onClick={() => setMatrizHidden.mutate({ hidden: !matrizHidden })}
                disabled={setMatrizHidden.isPending}
                className="cursor-pointer"
              >
                <div className="flex items-center gap-2 w-full">
                  <Building2 className={`h-4 w-4 ${matrizHidden ? "text-red-400" : "text-emerald-400"}`} />
                  <span className="flex-1">Matriz (número padrão)</span>
                  <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                    matrizHidden
                      ? "bg-red-500/15 text-red-400"
                      : "bg-emerald-500/15 text-emerald-400"
                  }`}>
                    {matrizHidden ? "DESATIVADA" : "ATIVA"}
                  </span>
                </div>
              </DropdownMenuItem>

              <DropdownMenuSeparator />

              {/* Quick toggle all */}
              <DropdownMenuItem
                onClick={() => {
                  if (allActive) {
                    setGlobalAI.mutate({ enabled: false });
                    setGlobalFlows.mutate({ enabled: false });
                  } else {
                    setGlobalAI.mutate({ enabled: true });
                    setGlobalFlows.mutate({ enabled: true });
                  }
                }}
                disabled={setGlobalAI.isPending || setGlobalFlows.isPending}
                className="cursor-pointer"
              >
                <div className="flex items-center gap-2 w-full">
                  {allActive ? (
                    <BotOff className="h-4 w-4 text-red-400" />
                  ) : (
                    <Power className="h-4 w-4 text-emerald-400" />
                  )}
                  <span className="flex-1 font-medium">
                    {allActive ? "Desativar Tudo" : "Ativar Tudo"}
                  </span>
                </div>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        {/* Theme Toggle */}
        {switchable && toggleTheme && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={toggleTheme}
                className="h-10 w-10 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-accent transition-colors mb-2"
              >
                {theme === "dark" ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" className="text-xs">
              {theme === "dark" ? "Tema Claro" : "Tema Escuro"}
            </TooltipContent>
          </Tooltip>
        )}

        {/* User Menu */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className="h-10 w-10 rounded-lg flex items-center justify-center hover:bg-accent transition-colors">
              <Avatar className="h-8 w-8 border border-border">
                <AvatarFallback className="text-xs font-medium bg-secondary text-secondary-foreground">
                  {displayName.charAt(0).toUpperCase()}
                </AvatarFallback>
              </Avatar>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="end" className="w-48">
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
      </nav>

      {/* Main Content */}
      <main className="flex-1 overflow-auto">
        {children}
      </main>
    </div>
  );
}
