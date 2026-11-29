import { useSearch, useLocation } from "wouter";
import { Bot, Sparkles, Sliders, GitBranch, BookOpen, Brain } from "lucide-react";
import AgentSandbox from "./AgentSandbox";
import AiChannels from "./AiChannels";
import StockAiSettings from "./StockAiSettings";
import Agents from "./Agents";
import Flows from "./Flows";
import KnowledgeBase from "./KnowledgeBase";
import AiAudit from "./AiAudit";

type TabKey = "triage" | "channels" | "stock" | "knowledge" | "flows" | "legacy_agents" | "audit";

const TABS: { key: TabKey; label: string; icon: typeof Bot }[] = [
  { key: "triage", label: "Agente de Triagem (IA)", icon: Bot },
  { key: "channels", label: "Canais com IA", icon: Sparkles },
  { key: "stock", label: "Estoque para IA", icon: Sliders },
  { key: "knowledge", label: "Base de Conhecimento", icon: BookOpen },
  { key: "flows", label: "Fluxos", icon: GitBranch },
  { key: "legacy_agents", label: "Agentes (Avançado)", icon: Bot },
  { key: "audit", label: "Auditoria", icon: Brain },
];

export default function AiStudioHub({ defaultTab = "triage" }: { defaultTab?: TabKey }) {
  const search = useSearch();
  const [, setLocation] = useLocation();
  const params = new URLSearchParams(search);
  const requested = (params.get("tab") as TabKey) || defaultTab;
  const active: TabKey = TABS.some((t) => t.key === requested) ? requested : "triage";

  const setTab = (t: TabKey) => setLocation(`/ai-studio?tab=${t}`);

  return (
    <div className="flex flex-col h-full bg-background">
      <div className="border-b border-border bg-card px-5 pt-2.5 shrink-0">
        <div className="flex items-center gap-1 overflow-x-auto" style={{ scrollbarWidth: "none" }}>
          {TABS.map((t) => {
            const isActive = active === t.key;
            const Icon = t.icon;
            return (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                className={`flex items-center gap-2 px-3.5 py-2 text-sm font-medium border-b-2 -mb-px whitespace-nowrap transition-colors ${
                  isActive
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                <Icon className="h-4 w-4" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-auto">
        {active === "triage" && <AgentSandbox />}
        {active === "channels" && <AiChannels />}
        {active === "stock" && <StockAiSettings />}
        {active === "knowledge" && <KnowledgeBase />}
        {active === "flows" && <Flows />}
        {active === "legacy_agents" && <Agents />}
        {active === "audit" && <AiAudit />}
      </div>
    </div>
  );
}
