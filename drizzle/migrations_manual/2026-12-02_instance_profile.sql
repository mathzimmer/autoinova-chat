-- Perfil/função da instância (vendedor, pos_venda, financeiro, etc.).
ALTER TABLE "evolutionInstances" ADD COLUMN IF NOT EXISTS "profile" varchar(20);
ALTER TABLE "whatsappNumbers" ADD COLUMN IF NOT EXISTS "profile" varchar(20);
