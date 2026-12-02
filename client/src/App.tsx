import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Route, Switch } from "wouter";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import Home from "./pages/Home";
import Inbox from "./pages/Inbox";
import Dashboard from "./pages/Dashboard";
import Settings from "./pages/Settings";
import TeamLogin from "./pages/TeamLogin";
import AppLayout from "./components/AppLayout";
import VendorApiKeys from "./pages/VendorApiKeys";
import EvolutionInstances from "./pages/EvolutionInstances";
import CrmHub from "./pages/CrmHub";
import CampaignsHub from "./pages/CampaignsHub";
import TeamHub from "./pages/TeamHub";
import AiStudioHub from "./pages/AiStudioHub";
import InstagramHub from "./pages/InstagramHub";
import RelatorioDia from "./pages/RelatorioDia";
import { useEffect } from "react";
import { useLocation, useSearch } from "wouter";

/** Redireciona a tela antiga do inbox Evolution para o inbox unificado */
function RedirectToInbox() {
  const [, setLocation] = useLocation();
  const searchString = useSearch();
  useEffect(() => {
    const params = new URLSearchParams(searchString);
    const instance = params.get("instance");
    setLocation(instance ? `/inbox?instance=${encodeURIComponent(instance)}` : "/inbox");
  }, [searchString, setLocation]);
  return null;
}

function Router() {
  return (
    <Switch>
      <Route path={"/"} component={Home} />
      <Route path={"/inbox"}>
        <AppLayout>
          <Inbox />
        </AppLayout>
      </Route>
      <Route path={"/dashboard"}>
        <AppLayout>
          <Dashboard />
        </AppLayout>
      </Route>

      {/* Hub CRM (Funil, Leads, Contatos, Estoque) + rotas legadas preservadas */}
      <Route path={"/crm"}>
        <AppLayout><CrmHub /></AppLayout>
      </Route>
      <Route path={"/funnel"}>
        <AppLayout><CrmHub defaultTab="funnel" /></AppLayout>
      </Route>
      <Route path={"/leads"}>
        <AppLayout><CrmHub defaultTab="leads" /></AppLayout>
      </Route>
      <Route path={"/contacts"}>
        <AppLayout><CrmHub defaultTab="contacts" /></AppLayout>
      </Route>
      <Route path={"/vehicles"}>
        <AppLayout><CrmHub defaultTab="vehicles" /></AppLayout>
      </Route>

      {/* Hub Campanhas & Retenção + rotas legadas */}
      <Route path={"/campaigns-hub"}>
        <AppLayout><CampaignsHub /></AppLayout>
      </Route>
      <Route path={"/campaigns"}>
        <AppLayout><CampaignsHub defaultTab="campaigns" /></AppLayout>
      </Route>
      <Route path={"/rescue"}>
        <AppLayout><CampaignsHub defaultTab="reengagement" /></AppLayout>
      </Route>
      <Route path={"/meta-ads"}>
        <AppLayout><CampaignsHub defaultTab="meta_ads" /></AppLayout>
      </Route>

      {/* Hub Agente IA & Automação + rotas legadas */}
      <Route path={"/ai-studio"}>
        <AppLayout><AiStudioHub /></AppLayout>
      </Route>
      <Route path={"/agente-simulador"}>
        <AppLayout><AiStudioHub defaultTab="triage" /></AppLayout>
      </Route>
      <Route path={"/automation"}>
        <AppLayout><AiStudioHub defaultTab="channels" /></AppLayout>
      </Route>
      <Route path={"/flows"}>
        <AppLayout><AiStudioHub defaultTab="flows" /></AppLayout>
      </Route>
      <Route path={"/agents"}>
        <AppLayout><AiStudioHub defaultTab="triage" /></AppLayout>
      </Route>
      <Route path={"/ai-audit"}>
        <AppLayout><AiStudioHub defaultTab="audit" /></AppLayout>
      </Route>

      {/* Relatório gerencial do dia */}
      <Route path={"/relatorio-dia"}>
        <AppLayout><RelatorioDia /></AppLayout>
      </Route>

      {/* Hub Instagram dedicado */}
      <Route path={"/instagram"}>
        <AppLayout><InstagramHub /></AppLayout>
      </Route>

      {/* Canais & Coexistência */}
      <Route path={"/channels"}>
        <AppLayout><EvolutionInstances /></AppLayout>
      </Route>
      <Route path={"/evolution-instances"}>
        <AppLayout><EvolutionInstances /></AppLayout>
      </Route>

      {/* Hub Equipe & Performance + rotas legadas */}
      <Route path={"/team-hub"}>
        <AppLayout><TeamHub /></AppLayout>
      </Route>
      <Route path={"/sellers"}>
        <AppLayout><TeamHub defaultTab="sellers" /></AppLayout>
      </Route>
      <Route path={"/team"}>
        <AppLayout><TeamHub defaultTab="members" /></AppLayout>
      </Route>
      <Route path={"/performance"}>
        <AppLayout><TeamHub defaultTab="performance" /></AppLayout>
      </Route>
      <Route path={"/coach"}>
        <AppLayout><TeamHub defaultTab="coach" /></AppLayout>
      </Route>
      <Route path={"/acessos"}>
        <AppLayout><TeamHub defaultTab="acessos" /></AppLayout>
      </Route>

      {/* Configurações & API Keys */}
      <Route path={"/settings"}>
        <AppLayout><Settings /></AppLayout>
      </Route>
      <Route path={"/vendor-keys"}>
        <AppLayout><VendorApiKeys /></AppLayout>
      </Route>
      {/* Tela antiga desativada — redireciona para o inbox unificado */}
      <Route path="/evolution-inbox">
        <RedirectToInbox />
      </Route>
      <Route path="/team-login" component={TeamLogin} />
      <Route path={"/404"} component={NotFound} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="light" switchable>
        <TooltipProvider>
          <Toaster />
          <Router />
        </TooltipProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
