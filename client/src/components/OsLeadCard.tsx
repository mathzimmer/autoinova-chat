/**
 * Painel do Auto Inova OS na conversa (2026-12).
 * Mostra o que o OS sabe deste telefone: etapa (5 passos), resumo da pré-venda, carros, próximo passo
 * e agendamento, com "Abrir no OS" e "Agendar". Número que o OS não conhece: o vendedor decide
 * "É cliente" (abre o lead no OS com ele de dono) ou "Pessoal" (esta conversa nunca vai para o OS).
 */
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ExternalLink, CalendarPlus, UserPlus, EyeOff, Loader2, AlertTriangle } from "lucide-react";
import { toast } from "sonner";

type Props = { conversationId: number };

export default function OsLeadCard({ conversationId }: Props) {
  const utils = trpc.useUtils();
  const q = trpc.osLink.lead.useQuery({ conversationId }, { refetchInterval: 60000, retry: false });
  const recarregar = () => utils.osLink.lead.invalidate({ conversationId });
  const cliente = trpc.osLink.marcarCliente.useMutation({
    onSuccess: (r: any) => {
      toast.success(r?.dono_outro ? "Este cliente já é de outro vendedor no OS — o gerente foi avisado." : "Lead aberto no OS com você de dono.");
      recarregar();
    },
    onError: (e) => toast.error(e.message),
  });
  const pessoal = trpc.osLink.marcarPessoal.useMutation({
    onSuccess: (_r, v) => { toast.success(v.desfazer ? "Voltou a ir para o OS." : "Marcado como pessoal: esta conversa não vai para o OS."); recarregar(); },
    onError: (e) => toast.error(e.message),
  });

  const d: any = q.data;
  if (!d || !d.configurado || d.suportado === false) return null;

  const box = "mx-3 mt-3 rounded-lg border border-border bg-secondary/30 p-3 space-y-2";
  const titulo = (
    <div className="flex items-center justify-between">
      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Auto Inova OS</span>
      {q.isFetching && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
    </div>
  );

  if (d.decisao === "pessoal") {
    return (
      <div className={box}>
        {titulo}
        <p className="text-xs text-muted-foreground">Marcado como pessoal: esta conversa não vai para o OS.</p>
        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={pessoal.isPending}
          onClick={() => pessoal.mutate({ conversationId, desfazer: true })}>Desfazer</Button>
      </div>
    );
  }

  if (d.erro) {
    return (
      <div className={box}>
        {titulo}
        <p className="text-xs text-amber-600 flex items-start gap-1.5"><AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />Não consegui falar com o OS: {d.erro}</p>
        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={recarregar}>Tentar de novo</Button>
      </div>
    );
  }

  const os = d.os || {};
  const at = os.atendimento;

  if (!os.conhecido || !at) {
    return (
      <div className={box}>
        {titulo}
        <p className="text-xs text-foreground">{os.conhecido ? `${os.cliente?.nome || "Este cliente"} está no OS, mas sem atendimento aberto.` : "Este número ainda não está no OS."}</p>
        <div className="grid grid-cols-2 gap-2">
          <Button size="sm" className="h-8 text-xs" disabled={cliente.isPending} onClick={() => cliente.mutate({ conversationId })}>
            {cliente.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5 mr-1" />}
            {os.conhecido ? "Abrir atendimento" : "É cliente"}
          </Button>
          {!os.conhecido && (
            <Button size="sm" variant="outline" className="h-8 text-xs" disabled={pessoal.isPending} onClick={() => pessoal.mutate({ conversationId })}>
              <EyeOff className="h-3.5 w-3.5 mr-1" /> Pessoal
            </Button>
          )}
        </div>
        <p className="text-[11px] text-muted-foreground">
          {os.conhecido ? "Abre o lead no OS com você de dono." : "É cliente: entra no CRM com você de dono. Pessoal: esta conversa nunca vai para o OS."}
        </p>
      </div>
    );
  }

  const passos: string[] = at.passos || ["Novo", "Em conversa", "Proposta", "Negociando", "Fechado"];
  const ag = at.agendamento;
  return (
    <div className={box}>
      {titulo}
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold truncate">{os.cliente?.nome} <span className="text-xs text-muted-foreground font-normal">#{at.numero}</span></span>
        <Badge variant="outline" className="text-[10px] shrink-0">{at.passo_rotulo}</Badge>
      </div>
      <div className="flex gap-1" aria-label={`Etapa: ${at.passo_rotulo}`}>
        {passos.map((p, i) => (
          <span key={p} title={p} className={`h-1.5 flex-1 rounded-full ${i < at.passo ? "bg-primary" : "bg-border"}`} />
        ))}
      </div>
      {at.dono_outro && (
        <p className="text-[11px] text-amber-600 flex items-start gap-1"><AlertTriangle className="h-3.5 w-3.5 shrink-0" />Cliente de {at.vendedor || "outro vendedor"} no OS. O gerente decide quem fica.</p>
      )}
      {!at.dono_outro && at.vendedor && <p className="text-[11px] text-muted-foreground">Vendedor no OS: {at.vendedor}</p>}
      {at.resumo && <p className="text-xs whitespace-pre-line text-foreground/90 border-l-2 border-primary/40 pl-2">{at.resumo}</p>}
      {(at.interesse?.length > 0 || at.troca?.length > 0) && (
        <p className="text-xs text-foreground/90">
          {at.interesse?.length > 0 && <>Quer: {at.interesse.join(", ")}</>}
          {at.interesse?.length > 0 && at.troca?.length > 0 && " · "}
          {at.troca?.length > 0 && <>Troca: {at.troca.join(", ")}</>}
        </p>
      )}
      {ag && <p className="text-xs"><span className="font-medium">{ag.tipo}</span> {ag.quando} · <span className="text-muted-foreground">{ag.situacao_rotulo}</span></p>}
      {at.proxima_acao && <p className="text-[11px] text-muted-foreground">Próximo passo: {at.proxima_acao}</p>}
      {at.link && (
        <div className="grid grid-cols-2 gap-2 pt-1">
          <Button asChild size="sm" variant="outline" className="h-8 text-xs">
            <a href={at.link} target="_blank" rel="noopener noreferrer"><ExternalLink className="h-3.5 w-3.5 mr-1" /> Abrir no OS</a>
          </Button>
          <Button asChild size="sm" className="h-8 text-xs">
            <a href={`${at.link}:agendar`} target="_blank" rel="noopener noreferrer"><CalendarPlus className="h-3.5 w-3.5 mr-1" /> Agendar</a>
          </Button>
        </div>
      )}
    </div>
  );
}
