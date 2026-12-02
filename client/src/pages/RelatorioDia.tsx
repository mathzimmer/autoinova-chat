import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { CalendarDays, Flame, Clock, MessageSquare, CreditCard, TrendingUp, AlertTriangle, RefreshCw } from "lucide-react";

const TEMP: Record<string, { label: string; cls: string }> = {
  muito_quente: { label: "🔥🔥 Muito quente", cls: "bg-red-500/10 text-red-500 border-red-500/20" },
  quente:       { label: "🔥 Quente", cls: "bg-orange-500/10 text-orange-500 border-orange-500/20" },
  morno:        { label: "🟡 Morno", cls: "bg-amber-500/10 text-amber-600 border-amber-500/20" },
  frio:         { label: "⚪ Frio", cls: "bg-muted text-muted-foreground border-border" },
};
const CRED: Record<string, { label: string; cls: string }> = {
  aprovado:  { label: "Crédito aprovado", cls: "bg-green-500/10 text-green-600 border-green-500/20" },
  reprovado: { label: "Crédito reprovado", cls: "bg-red-500/10 text-red-500 border-red-500/20" },
  pendente:  { label: "Crédito pendente", cls: "bg-muted text-muted-foreground border-border" },
};

function todayBR() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

export default function RelatorioDia() {
  const [date, setDate] = useState(todayBR());
  const q = trpc.dailyReport.get.useQuery({ date });
  const r = q.data;

  const Kpi = ({ icon, label, value }: { icon: React.ReactNode; label: string; value: React.ReactNode }) => (
    <Card><CardContent className="p-4">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">{icon}{label}</div>
      <div className="text-2xl font-semibold mt-1">{value}</div>
    </CardContent></Card>
  );

  return (
    <div className="h-full overflow-auto">
      <div className="px-6 py-4 border-b border-border flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-lg font-semibold flex items-center gap-2"><CalendarDays className="h-5 w-5 text-primary" /> Relatório do dia</h1>
          <p className="text-xs text-muted-foreground">Panorama gerencial por instância — negociações, chance de venda, crédito e follow-up.</p>
        </div>
        <div className="flex items-center gap-2">
          <Input type="date" value={date} max={todayBR()} onChange={(e) => setDate(e.target.value)} className="h-9 w-44" />
          <Button variant="outline" size="sm" className="gap-1" onClick={() => q.refetch()}><RefreshCw className="h-4 w-4" /> Atualizar</Button>
        </div>
      </div>

      <div className="p-6 space-y-6">
        {q.isLoading ? (
          <p className="text-sm text-muted-foreground">Carregando...</p>
        ) : !r ? (
          <p className="text-sm text-muted-foreground">Sem dados.</p>
        ) : (
          <>
            {/* KPIs */}
            <div className="grid gap-3 grid-cols-2 md:grid-cols-4 lg:grid-cols-7">
              <Kpi icon={<MessageSquare className="h-3.5 w-3.5" />} label="Conversas" value={r.totals.conversas} />
              <Kpi icon={<TrendingUp className="h-3.5 w-3.5" />} label="Novos leads" value={r.totals.novos} />
              <Kpi icon={<Flame className="h-3.5 w-3.5" />} label="Quentes" value={r.totals.quentes} />
              <Kpi icon={<CreditCard className="h-3.5 w-3.5" />} label="Crédito aprov." value={r.totals.creditoAprovado} />
              <Kpi icon={<TrendingUp className="h-3.5 w-3.5" />} label="Ganhos" value={r.totals.ganhos} />
              <Kpi icon={<TrendingUp className="h-3.5 w-3.5" />} label="Perdidos" value={r.totals.perdidos} />
              <Kpi icon={<Clock className="h-3.5 w-3.5" />} label="Resp. média" value={r.totals.tempoRespostaMedioMin != null ? `${r.totals.tempoRespostaMedioMin} min` : "—"} />
            </div>

            {/* Análise + alertas */}
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">Análise do dia</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                <p className="text-sm">{r.analise}</p>
                {r.alertas.length > 0 && (
                  <div className="space-y-1">
                    {r.alertas.map((a, i) => (
                      <div key={i} className="flex items-start gap-2 text-sm text-amber-600">
                        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" /> {a}
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Por instância */}
            {r.instancias.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhuma conversa de lead neste dia.</p>
            ) : r.instancias.map((g, gi) => (
              <Card key={gi}>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base flex items-center gap-2">
                    {g.instancia}
                    {g.profile && <Badge variant="outline" className="text-[10px]">{g.profile}</Badge>}
                    <span className="text-xs font-normal text-muted-foreground ml-auto">
                      {g.conversas} conversa(s){g.tempoMedioMin != null ? ` · resp. média ${g.tempoMedioMin} min` : ""}
                    </span>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {g.rows.map((row, ri) => {
                    const t = TEMP[row.temperatura] || TEMP.frio;
                    const c = CRED[row.credito] || CRED.pendente;
                    return (
                      <div key={ri} className="rounded-lg border border-border p-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="text-sm font-medium">{row.cliente} <span className="text-muted-foreground font-normal">· {row.telefone}</span></span>
                          <div className="flex items-center gap-1.5">
                            <Badge variant="outline" className={`text-[10px] ${t.cls}`}>{t.label} · {row.score}%</Badge>
                            <Badge variant="outline" className={`text-[10px] ${c.cls}`}>{c.label}</Badge>
                          </div>
                        </div>
                        {row.resumo && <p className="text-sm text-foreground/80">{row.resumo}</p>}
                        <div className="flex items-center gap-3 text-[11px] text-muted-foreground flex-wrap">
                          <span><Clock className="h-3 w-3 inline" /> {row.respostaMin != null ? `${row.respostaMin} min` : "—"}</span>
                          <span><MessageSquare className="h-3 w-3 inline" /> {row.mensagens} msgs</span>
                          <span>Funil: {row.funil}</span>
                          {row.semRespostaHoras != null && row.semRespostaHoras >= 2 && (
                            <span className="text-amber-600">⚠️ sem resposta há {row.semRespostaHoras}h</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
