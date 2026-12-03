-- Crédito aprovado/reprovado espelhado no contato (além do lead).
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS "creditApproved" varchar(10);
-- Desfecho (motivo da perda / tipo de negócio) espelhado no contato.
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS "lastLossReason" varchar(30);
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS "lastDealType" varchar(20);
