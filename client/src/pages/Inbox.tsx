import { useState, useEffect } from "react";
import { trpc } from "@/lib/trpc";
import ConversationList from "@/components/ConversationList";
import ChatView from "@/components/ChatView";
import ConversationPanel from "@/components/ConversationPanel";
import { MessageSquare, PanelRightOpen, PanelRightClose, Building2, Smartphone, Instagram, Bot } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSearch } from "wouter";

/**
 * Inbox unificado — Coexistência (API Oficial), Triagem IA, Instagram e conectores.
 */
export default function Inbox() {
  const [selectedConversationId, setSelectedConversationId] = useState<number | null>(null);
  // Em telas largas (xl+), já abre o painel de resumo do lead para produtividade
  const [showPanel, setShowPanel] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1280 : false,
  );
  const [source, setSource] = useState<string>("matriz");
  const searchString = useSearch();

  const { data: teamMe } = trpc.teamAuth.me.useQuery();
  const isVendedor = teamMe?.isTeamMember && teamMe?.teamMember?.cargo === "vendedor";

  const { data: officialInstances } = trpc.whatsappNumber.listInstances.useQuery(undefined, {
    refetchInterval: 60000,
  });
  const { data: zernioInstances } = trpc.zernio.listInstances.useQuery(undefined, {
    refetchInterval: 60000,
  });
  const { data: instances } = trpc.evolution.listInstances.useQuery(undefined, {
    refetchInterval: 30000,
  });
  const { data: igAccounts } = trpc.settings.getInstagramAccounts.useQuery(undefined, {
    refetchInterval: 60000,
    enabled: !isVendedor,
  });
  const { data: globalStatus } = trpc.settings.getGlobalStatus.useQuery(undefined, {
    refetchInterval: 60000,
  });
  const matrizHidden = globalStatus?.matrizHidden === true || isVendedor;

  // Se Matriz está oculta ou é vendedor, seleciona automaticamente a 1ª instância real disponível
  useEffect(() => {
    if (!matrizHidden || source !== "matriz") return;
    const first =
      ((officialInstances || [])[0] as any)?.instanceName ||
      (zernioInstances || [])[0]?.instanceName ||
      (instances || [])[0]?.instanceName;
    if (first) setSource(first);
  }, [matrizHidden, source, officialInstances, zernioInstances, instances]);

  const utils = trpc.useUtils();

  // Auto-select conversation (?conv=123) ou instância (?instance=nome) via URL
  useEffect(() => {
    const params = new URLSearchParams(searchString);
    const convId = params.get("conv");
    const srcParam = params.get("src"); // aba/fonte opcional já resolvida
    const instanceParam = params.get("instance");
    if (convId) {
      const id = parseInt(convId, 10);
      if (!isNaN(id) && id > 0) {
        setSelectedConversationId(id);
        if (srcParam) {
          setSource(srcParam);
        } else {
          // Descobre a instância correta da conversa (corrige "sempre Matriz")
          utils.conversation.sourceOf.fetch({ conversationId: id })
            .then(r => setSource(r?.source || "matriz"))
            .catch(() => setSource("matriz"));
        }
      }
    } else if (instanceParam) {
      setSource(instanceParam);
      setSelectedConversationId(null);
    }
  }, [searchString]);

  const statusDot = (status: string) => (
    <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${
      status === "connected" ? "bg-green-400" : status === "connecting" || status === "qr_code" ? "bg-yellow-400" : "bg-red-400"
    }`} />
  );

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* ── Seletor de canal/instância (Números Oficiais/Coexistência em destaque) ── */}
      <div className={`shrink-0 items-center gap-1.5 pl-12 pr-2 lg:px-3 py-2 border-b border-border bg-card overflow-x-auto [&::-webkit-scrollbar]:hidden ${selectedConversationId ? "hidden lg:flex" : "flex"}`} style={{ scrollbarWidth: "none", WebkitOverflowScrolling: "touch" }}>
        {/* 1) Números Oficiais & Coexistência (protagonistas) */}
        {(officialInstances || []).map((inst: any) => {
          const isAiTriage = inst.mode === "agent_v2";
          const isActive = source === inst.instanceName;
          return (
            <button
              key={inst.instanceName}
              onClick={() => { setSource(inst.instanceName); setSelectedConversationId(null); }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all shrink-0 border ${
                isActive
                  ? "bg-primary text-primary-foreground border-primary shadow-xs"
                  : "bg-secondary/70 text-foreground/80 border-transparent hover:bg-accent hover:text-foreground"
              }`}
              title={`${isAiTriage ? "IA Triagem (V2)" : "Coexistência Oficial"} — ${inst.phone || ""}`}
            >
              {statusDot(inst.status)}
              {isAiTriage ? <Bot className="h-3.5 w-3.5" /> : <Smartphone className="h-3.5 w-3.5" />}
              <span>{inst.displayName || inst.phone || "Oficial"}</span>
              {isAiTriage && (
                <span className={`text-[9px] uppercase font-semibold px-1.5 py-0.2 rounded ${
                  isActive ? "bg-white/20 text-white" : "bg-primary/10 text-primary"
                }`}>
                  IA
                </span>
              )}
            </button>
          );
        })}

        {/* 2) Matriz (se ativa e não for vendedor) */}
        {!matrizHidden && (
          <button
            onClick={() => { setSource("matriz"); setSelectedConversationId(null); }}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all shrink-0 border ${
              source === "matriz"
                ? "bg-primary text-primary-foreground border-primary shadow-xs"
                : "bg-secondary/70 text-foreground/80 border-transparent hover:bg-accent hover:text-foreground"
            }`}
          >
            <Building2 className="h-3.5 w-3.5" />
            Matriz
          </button>
        )}

        {/* 3) Instagram Direct (apenas para admin/gerente) */}
        {!isVendedor && (igAccounts && igAccounts.length > 0
          ? igAccounts.map((a: any) => ({ src: `ig:${a.igId}`, label: a.name || a.igId }))
          : [{ src: "instagram", label: "Instagram" }]
        ).map((tab) => (
          <button
            key={tab.src}
            onClick={() => { setSource(tab.src); setSelectedConversationId(null); }}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all shrink-0 border ${
              source === tab.src
                ? "bg-pink-600 text-white border-pink-600 shadow-xs"
                : "bg-secondary/70 text-foreground/80 border-transparent hover:bg-accent hover:text-foreground"
            }`}
          >
            <Instagram className="h-3.5 w-3.5" />
            {tab.label}
          </button>
        ))}

        {/* 4) Zernio & Evolution (se existirem) */}
        {(zernioInstances || []).map((inst: any) => (
          <button
            key={inst.instanceName}
            onClick={() => { setSource(inst.instanceName); setSelectedConversationId(null); }}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all shrink-0 border ${
              source === inst.instanceName
                ? "bg-blue-600 text-white border-blue-600 shadow-xs"
                : "bg-secondary/70 text-foreground/80 border-transparent hover:bg-accent hover:text-foreground"
            }`}
            title={`Zernio (coexistência) — ${inst.phone || ""}`}
          >
            {statusDot(inst.status)}
            <MessageSquare className="h-3.5 w-3.5" />
            {inst.displayName || inst.phone || "Zernio"}
          </button>
        ))}
        {(instances || []).map((inst: any) => (
          <button
            key={inst.id}
            onClick={() => { setSource(inst.instanceName); setSelectedConversationId(null); }}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all shrink-0 border ${
              source === inst.instanceName
                ? "bg-emerald-600 text-white border-emerald-600 shadow-xs"
                : "bg-secondary/70 text-foreground/80 border-transparent hover:bg-accent hover:text-foreground"
            }`}
            title={inst.status === "connected" ? "Conectada" : "Desconectada"}
          >
            {statusDot(inst.status)}
            <Smartphone className="h-3.5 w-3.5" />
            {inst.displayName || inst.instanceName}
          </button>
        ))}
      </div>

      {/* ── Conteúdo da fonte selecionada (mesmo formato para matriz e Evolution) ── */}
      {(
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left: Conversation List */}
          <div className={`w-80 shrink-0 ${selectedConversationId ? "hidden lg:flex lg:flex-col" : "flex flex-col w-full lg:w-80"}`}>
            <ConversationList
              selectedId={selectedConversationId}
              onSelect={(id) => setSelectedConversationId(id)}
              instance={source}
            />
          </div>

          {/* Center: Chat */}
          <div className={`flex-1 min-w-0 ${!selectedConversationId ? "hidden lg:flex" : "flex"} flex-col h-full`}>
            {selectedConversationId ? (
              <div className="flex flex-col h-full">
                <ChatView
                  conversationId={selectedConversationId}
                  onBack={() => setSelectedConversationId(null)}
                  panelToggle={
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => setShowPanel(!showPanel)}
                      className={`h-8 w-8 shrink-0 ${showPanel ? "text-primary" : "text-muted-foreground hover:text-foreground"}`}
                      title={showPanel ? "Fechar painel" : "Abrir painel de controle"}
                    >
                      {showPanel ? (
                        <PanelRightClose className="h-4 w-4" />
                      ) : (
                        <PanelRightOpen className="h-4 w-4" />
                      )}
                    </Button>
                  }
                />
              </div>
            ) : (
              <div className="flex-1 flex items-center justify-center bg-background">
                <div className="text-center">
                  <div className="h-20 w-20 rounded-2xl bg-primary/10 flex items-center justify-center mx-auto mb-4">
                    <MessageSquare className="h-10 w-10 text-primary" />
                  </div>
                  <h2 className="text-lg font-semibold text-foreground mb-2">Auto Inova - Matriz Chat</h2>
                  <p className="text-sm text-muted-foreground max-w-xs">
                    Selecione uma conversa para visualizar as mensagens e gerenciar o atendimento.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Right: Control Panel - Collapsible */}
          {selectedConversationId && showPanel && (
            <div className="w-80 shrink-0 border-l border-border animate-in slide-in-from-right duration-200">
              <ConversationPanel conversationId={selectedConversationId} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
