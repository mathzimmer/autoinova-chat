import { useSearch, useLocation } from "wouter";
import { Instagram, Sparkles, MessageCircle, Settings2, ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import InstagramAccountsCard from "@/components/InstagramAccountsCard";
import InstagramCommentRulesCard from "@/components/InstagramCommentRulesCard";
import InstagramCommentsFeedCard from "@/components/InstagramCommentsFeedCard";

type TabKey = "rules" | "feed" | "accounts";

const TABS: { key: TabKey; label: string; icon: typeof Sparkles }[] = [
  { key: "rules", label: "Regras Comentário → DM", icon: Sparkles },
  { key: "feed", label: "Feed de Comentários", icon: MessageCircle },
  { key: "accounts", label: "Contas Conectadas", icon: Settings2 },
];

export default function InstagramHub() {
  const search = useSearch();
  const [, setLocation] = useLocation();
  const params = new URLSearchParams(search);
  const requested = (params.get("tab") as TabKey) || "rules";
  const active: TabKey = TABS.some((t) => t.key === requested) ? requested : "rules";

  const setTab = (t: TabKey) => setLocation(`/instagram?tab=${t}`);

  return (
    <div className="flex flex-col h-full bg-background">
      <div className="border-b border-border bg-card px-6 pt-4 shrink-0">
        <div className="flex items-center justify-between gap-4 pb-3">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-xl bg-gradient-to-tr from-amber-500 via-pink-500 to-violet-600 flex items-center justify-center text-white shadow-sm">
              <Instagram className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-semibold text-foreground leading-tight">Instagram</h1>
              <p className="text-xs text-muted-foreground">Automações de comentários, disparo para DM com IA e contas conectadas</p>
            </div>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="gap-1.5 text-xs"
            onClick={() => setLocation("/inbox?instance=instagram")}
          >
            Abrir Direct no Inbox <ArrowUpRight className="h-3.5 w-3.5" />
          </Button>
        </div>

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

      <div className="flex-1 min-h-0 overflow-auto p-6">
        <div className="max-w-5xl mx-auto">
          {active === "rules" && <InstagramCommentRulesCard />}
          {active === "feed" && <InstagramCommentsFeedCard />}
          {active === "accounts" && <InstagramAccountsCard />}
        </div>
      </div>
    </div>
  );
}
