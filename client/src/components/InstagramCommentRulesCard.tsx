import { useEffect, useState } from "react";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MessageCircle, Trash2, Plus, Bot } from "lucide-react";
import { toast } from "sonner";

type Rule = {
  enabled: boolean;
  keyword?: string;
  publicReply?: string;
  dmText?: string;
  useAi?: boolean;
  aiInstruction?: string;
};

/** Regras de automação de COMENTÁRIOS do Instagram (comentário → resposta/DM). */
export default function InstagramCommentRulesCard() {
  const q = trpc.instagramComments.getRules.useQuery();
  const [rules, setRules] = useState<Rule[]>([]);
  useEffect(() => { if (q.data) setRules(q.data as Rule[]); }, [q.data]);

  const save = trpc.instagramComments.saveRules.useMutation({
    onSuccess: () => { q.refetch(); toast.success("Regras salvas!"); },
    onError: (e) => toast.error(e.message),
  });

  const upd = (i: number, patch: Partial<Rule>) =>
    setRules((r) => r.map((x, idx) => (idx === i ? { ...x, ...patch } : x)));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-card-foreground text-base flex items-center gap-2">
          <MessageCircle className="h-4 w-4 text-primary" /> Automação de comentários
        </CardTitle>
        <CardDescription className="mt-0.5">
          Quando alguém comenta num post, o sistema pode responder e mandar DM. Deixe a palavra-chave vazia para valer para qualquer comentário.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {rules.length === 0 && (
          <p className="text-sm text-muted-foreground">Nenhuma regra ainda. Adicione uma abaixo.</p>
        )}

        {rules.map((rule, i) => (
          <div key={i} className="rounded-lg border border-border p-3 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Switch checked={rule.enabled} onCheckedChange={(v) => upd(i, { enabled: v })} />
                <span className="text-sm font-medium">{rule.enabled ? "Ativa" : "Desativada"}</span>
              </div>
              <Button variant="ghost" size="sm" className="text-destructive" onClick={() => setRules((r) => r.filter((_, idx) => idx !== i))}>
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">Palavra-chave no comentário (vazio = qualquer)</Label>
              <Input value={rule.keyword || ""} onChange={(e) => upd(i, { keyword: e.target.value })} placeholder="Ex: preço, quero, valor" />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">Resposta pública no comentário (opcional)</Label>
              <Input value={rule.publicReply || ""} onChange={(e) => upd(i, { publicReply: e.target.value })} placeholder="Ex: Te chamei no direct! 📩" />
            </div>

            <div className="flex items-center gap-2">
              <Switch checked={!!rule.useAi} onCheckedChange={(v) => upd(i, { useAi: v })} />
              <span className="text-sm flex items-center gap-1"><Bot className="h-3.5 w-3.5 text-primary" /> IA responde conforme o comentário</span>
            </div>

            {!rule.useAi && (
              <div className="space-y-1.5">
                <Label className="text-xs">DM com texto fixo</Label>
                <Textarea value={rule.dmText || ""} onChange={(e) => upd(i, { dmText: e.target.value })} rows={2} placeholder="Ex: Oi! Vi seu comentário 😊 Qual carro você procura?" />
              </div>
            )}
            {rule.useAi && (
              <div className="space-y-1.5">
                <Label className="text-xs">Como a IA deve conduzir a conversa (opcional)</Label>
                <Textarea value={rule.aiInstruction || ""} onChange={(e) => upd(i, { aiInstruction: e.target.value })} rows={2}
                  placeholder="Ex: Seja breve e simpático, pergunte o modelo de interesse e se tem carro na troca, e convide pra visitar a loja." />
                <p className="text-[11px] text-muted-foreground">A IA lê o comentário e escreve a DM sozinha (usando o estoque), seguindo esta orientação. O texto fixo é ignorado.</p>
              </div>
            )}
          </div>
        ))}

        <div className="flex items-center gap-2 pt-1">
          <Button variant="outline" size="sm" className="gap-1"
            onClick={() => setRules((r) => [...r, { enabled: true, useAi: true }])}>
            <Plus className="h-4 w-4" /> Adicionar regra
          </Button>
          <Button size="sm" disabled={save.isPending} onClick={() => save.mutate({ rules })}>
            {save.isPending ? "Salvando..." : "Salvar regras"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
