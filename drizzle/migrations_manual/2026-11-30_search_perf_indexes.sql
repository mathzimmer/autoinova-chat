-- Índices de busca (pg_trgm) e paginação rápida para mensagens, conversas, leads e contatos.
-- Idempotente e seguro para rodar dentro de --single-transaction no deploy.sh.

-- 1) Índices B-tree para paginação por cursor e ordenação de listas
CREATE INDEX IF NOT EXISTS idx_messages_conv_id_desc
  ON messages ("conversationId", id DESC);

CREATE INDEX IF NOT EXISTS idx_leads_islead_updated_desc
  ON leads ("isLead", "updatedAt" DESC);

CREATE INDEX IF NOT EXISTS idx_contacts_active_created_desc
  ON contacts ("isActive", "createdAt" DESC);

-- 2) Índices GIN trigram para acelerar ILIKE '%termo%' (com fallback seguro se pg_trgm não puder ser criada)
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  CREATE INDEX IF NOT EXISTS idx_messages_content_trgm
    ON messages USING gin (content gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS idx_conversations_name_trgm
    ON conversations USING gin ("contactName" gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS idx_conversations_phone_trgm
    ON conversations USING gin (phone gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS idx_contacts_name_trgm
    ON contacts USING gin (name gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS idx_contacts_phone_trgm
    ON contacts USING gin (phone gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS idx_leads_name_trgm
    ON leads USING gin (name gin_trgm_ops);
  CREATE INDEX IF NOT EXISTS idx_leads_vehicle_trgm
    ON leads USING gin ("vehicleInterest" gin_trgm_ops);
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_trgm indisponível (ignorado sem erro): %', SQLERRM;
END $$;
