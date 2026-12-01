import { useSearch, useLocation } from "wouter";
import { TrendingUp, Users, BookUser, Car, CalendarDays } from "lucide-react";
import { trpc } from "@/lib/trpc";
import Funnel from "./Funnel";
import Leads from "./Leads";
import Contacts from "./Contacts";
import Vehicles from "./Vehicles";
import DailyDigest from "./DailyDigest";

type TabKey = "funnel" | "leads" | "digest" | "contacts" | "vehicles";

const ALL_TABS: { key: TabKey; label: string; icon: typeof TrendingUp; adminOnly?: boolean }[] = [
  { key: "funnel", label: "Funil Kanban", icon: TrendingUp },
  { key: "leads", label: "Leads", icon: Users },
  { key: "digest", label: "Resumo do Dia", icon: CalendarDays },
  { key: "contacts", label: "Contatos", icon: BookUser, adminOnly: true },
  { key: "vehicles", label: "Estoque", icon: Car, adminOnly: true },
];

export default function CrmHub({ defaultTab = "funnel" }: { defaultTab?: TabKey }) {
  const search = useSearch();
  const [, setLocation] = useLocation();
  const params = new URLSearchParams(search);
  const { data: teamMe } = trpc.teamAuth.me.useQuery();
  const isVendedor = teamMe?.isTeamMember && teamMe?.teamMember?.cargo === "vendedor";

  const tabs = isVendedor ? ALL_TABS.filter((t) => !t.adminOnly) : ALL_TABS;
  const requested = (params.get("tab") as TabKey) || defaultTab;
  const active: TabKey = tabs.some((t) => t.key === requested) ? requested : "funnel";

  const setTab = (t: TabKey) => setLocation(`/crm?tab=${t}`);

  return (
    <div className="flex flex-col h-full bg-background">
      <div className="border-b border-border bg-card px-5 pt-2.5 shrink-0 flex items-center justify-between gap-4">
        <div className="flex items-center gap-1 overflow-x-auto" style={{ scrollbarWidth: "none" }}>
          {tabs.map((t) => {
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
        {active === "funnel" && <Funnel />}
        {active === "leads" && <Leads />}
        {active === "digest" && <DailyDigest />}
        {active === "contacts" && <Contacts />}
        {active === "vehicles" && <Vehicles />}
      </div>
    </div>
  );
}
