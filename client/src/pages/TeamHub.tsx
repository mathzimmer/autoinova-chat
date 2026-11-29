import { useSearch, useLocation } from "wouter";
import { UserCheck, UsersRound, Trophy, GraduationCap, ShieldCheck } from "lucide-react";
import Sellers from "./Sellers";
import Team from "./Team";
import Performance from "./Performance";
import Coach from "./Coach";
import Acessos from "./Acessos";

type TabKey = "sellers" | "members" | "performance" | "coach" | "acessos";

const TABS: { key: TabKey; label: string; icon: typeof UserCheck }[] = [
  { key: "sellers", label: "Rodízio de Vendedores", icon: UserCheck },
  { key: "members", label: "Usuários & Cargos", icon: UsersRound },
  { key: "performance", label: "Performance & SLA", icon: Trophy },
  { key: "coach", label: "Coach de Vendas", icon: GraduationCap },
  { key: "acessos", label: "Acessos Online", icon: ShieldCheck },
];

export default function TeamHub({ defaultTab = "sellers" }: { defaultTab?: TabKey }) {
  const search = useSearch();
  const [, setLocation] = useLocation();
  const params = new URLSearchParams(search);
  const requested = (params.get("tab") as TabKey) || defaultTab;
  const active: TabKey = TABS.some((t) => t.key === requested) ? requested : "sellers";

  const setTab = (t: TabKey) => setLocation(`/team-hub?tab=${t}`);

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
        {active === "sellers" && <Sellers />}
        {active === "members" && <Team />}
        {active === "performance" && <Performance />}
        {active === "coach" && <Coach />}
        {active === "acessos" && <Acessos />}
      </div>
    </div>
  );
}
