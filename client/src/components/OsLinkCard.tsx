/** Configurações → Integrações: ligação com o Auto Inova OS (2026-12). */
import { useEffect, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Link2, Loader2 } from "lucide-react";
import { toast } from "sonner";

export default function OsLinkCard() {
  const cfg = trpc.osLink.getConfig.useQuery(undefined, { retry: false });
  const [endereco, setEndereco] = useState("");
  useEffect(() => { if (cfg.data) setEndereco(cfg.data.endereco || ""); }, [cfg.data]);
  const salvar = trpc.osLink.setConfig.useMutation({
    onSuccess: () => { toast.success("Ligação com o OS salva."); cfg.refetch(); },
    onError: (e) => toast.error(e.message),
  });
  const testar = trpc.osLink.testar.useMutation({
    onSuccess: () => toast.success("O OS respondeu. Ligação funcionando."),
    onError: (e) => toast.error(e.message),
  });
  if (cfg.error) return null; // só administrador vê

  return (
    <Card className="bg-card border-border">
      <CardHeader className="pb-3">
        <CardTitle className="text-card-foreground text-base flex items-center gap-2">
          <Link2 className="h-4 w-4 text-primary" /> Auto Inova OS
          {cfg.data?.valido ? <Badge variant="outline" className="text-[10px]">Ligado</Badge> : <Badge variant="outline" className="text-[10px] text-muted-foreground">Não ligado</Badge>}
        </CardTitle>
        <CardDescription className="mt-0.5">
          A conversa continua aqui; o funil fica no OS. O OS lê só quem conversou e quando (nunca o texto) e mostra a etapa do lead ao lado da conversa.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <ol className="text-xs text-muted-foreground list-decimal pl-4 space-y-1">
          <li>No OS: Integrações → AutoInova Chat. Cole lá o endereço deste Chat e uma chave de API criada aqui em “Chaves de API”.</li>
          <li>Copie o endereço de retorno daquela integração no OS e cole abaixo.</li>
          <li>No OS, ligue cada número do Chat a um vendedor.</li>
        </ol>
        <div className="flex gap-2">
          <Input value={endereco} onChange={(e) => setEndereco(e.target.value)} placeholder="https://…/integracoes/receber/…" className="text-xs" />
          <Button size="sm" disabled={salvar.isPending} onClick={() => salvar.mutate({ endereco })}>
            {salvar.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Salvar"}
          </Button>
          <Button size="sm" variant="outline" disabled={!cfg.data?.valido || testar.isPending} onClick={() => testar.mutate()}>Testar</Button>
        </div>
      </CardContent>
    </Card>
  );
}
