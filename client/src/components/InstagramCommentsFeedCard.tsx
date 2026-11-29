import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MessageSquare, Send, Mail, EyeOff, RefreshCw } from "lucide-react";
import { toast } from "sonner";

const STATUS: Record<string, { label: string; cls: string }> = {
  new:     { label: "Novo",        cls: "bg-blue-500/10 text-blue-500 border-blue-500/20" },
  replied: { label: "Respondido",  cls: "bg-green-500/10 text-green-600 border-green-500/20" },
  dm_sent: { label: "DM enviada",  cls: "bg-violet-500/10 text-violet-600 border-violet-500/20" },
  hidden:  { label: "Escondido",   cls: "bg-muted text-muted-foreground border-border" },
  ignored: { label: "Ignorado",    cls: "bg-muted text-muted-foreground border-border" },
};

/** Painel ao vivo dos comentários do Instagram, com ações manuais. */
export default function InstagramCommentsFeedCard() {
  const utils = trpc.useUtils();
  const q = trpc.instagramComments.list.useQuery({ limit: 100 });
  const [draft, setDraft] = useState<Record<number, string>>({});

  const reply = trpc.instagramComments.reply.useMutation({ onSuccess: () => { utils.instagramComments.list.invalidate(); toast.success("Resposta publicada"); }, onError: (e) => toast.error(e.message) });
  const dm = trpc.instagramComments.dm.useMutation({ onSuccess: () => { utils.instagramComments.list.invalidate(); toast.success("DM enviada"); }, onError: (e) => toast.error(e.message) });
  const hide = trpc.instagramComments.hide.useMutation({ onSuccess: () => { utils.instagramComments.list.invalidate(); toast.success("Comentário escondido"); }, onError: (e) => toast.error(e.message) });

  const rows = (q.data as any[]) || [];

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <div>
          <CardTitle className="text-card-foreground text-base flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-primary" /> Comentários do Instagram
          </CardTitle>
          <CardDescription className="mt-0.5">Tudo que comentam nos seus posts. Responda ou mande DM direto daqui.</CardDescription>
        </div>
        <Button variant="outline" size="sm" className="gap-1" onClick={() => q.refetch()}>
          <RefreshCw className="h-4 w-4" /> Atualizar
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {q.isLoading ? (
          <p className="text-sm text-muted-foreground">Carregando...</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhum comentário ainda.</p>
        ) : rows.map((c) => {
          const st = STATUS[c.status] || STATUS.new;
          return (
            <div key={c.id} className="rounded-lg border border-border p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">@{c.fromUsername || c.fromUserId || "usuário"}</span>
                <Badge variant="outline" className={`text-[10px] ${st.cls}`}>{st.label}</Badge>
              </div>
              <p className="text-sm text-foreground/90">{c.text || "(sem texto)"}</p>
              <div className="text-[10px] text-muted-foreground">{new Date(c.createdAt).toLocaleString("pt-BR")}</div>

              <div className="flex items-center gap-2 pt-1">
                <Input
                  value={draft[c.id] || ""}
                  onChange={(e) => setDraft((d) => ({ ...d, [c.id]: e.target.value }))}
                  placeholder="Escreva uma resposta ou DM..."
                  className="h-8 text-sm"
                />
                <Button size="sm" variant="outline" className="h-8 gap-1" disabled={!draft[c.id] || reply.isPending}
                  onClick={() => reply.mutate({ id: c.id, text: draft[c.id] })} title="Responder no comentário">
                  <Send className="h-3.5 w-3.5" /> Responder
                </Button>
                <Button size="sm" variant="outline" className="h-8 gap-1" disabled={!draft[c.id] || dm.isPending}
                  onClick={() => dm.mutate({ id: c.id, text: draft[c.id] })} title="Mandar no direct">
                  <Mail className="h-3.5 w-3.5" /> DM
                </Button>
                <Button size="sm" variant="ghost" className="h-8 text-muted-foreground" disabled={hide.isPending}
                  onClick={() => hide.mutate({ id: c.id, hide: true })} title="Esconder comentário">
                  <EyeOff className="h-4 w-4" />
                </Button>
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
