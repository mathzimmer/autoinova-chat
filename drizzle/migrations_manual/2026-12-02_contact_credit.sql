-- Crédito aprovado/reprovado espelhado no contato (além do lead).
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS "creditApproved" varchar(10);
