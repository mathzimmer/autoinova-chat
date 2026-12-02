-- 2026-12-02: Filtro dinâmico de público por funil/histórico de leads nas Campanhas
-- Permite segmentar disparos por etapa do funil (ex: perdidos), inatividade, veículo,
-- temperatura, instância e travas anti-spam.

ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS "audienceFilter" jsonb;
