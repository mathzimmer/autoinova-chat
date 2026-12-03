-- Desfecho detectado pela IA: motivo da perda + tipo do negócio ganho + venda pendente de confirmação.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS "lossReason" varchar(30);
ALTER TABLE leads ADD COLUMN IF NOT EXISTS "dealType" varchar(20);
ALTER TABLE leads ADD COLUMN IF NOT EXISTS "winPending" boolean NOT NULL DEFAULT false;
