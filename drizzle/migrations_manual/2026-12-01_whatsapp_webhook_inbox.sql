-- Caixa de entrada persistente (Write-Ahead Log) para webhooks oficiais da Meta (Coexistência).
-- Garante perda zero mesmo em restarts/deploys ou falhas temporárias: o evento é salvo ANTES do 200 OK
-- e reprocessado automaticamente caso fique pendente ou falhe.

CREATE TABLE IF NOT EXISTS "whatsappWebhookInbox" (
  id              SERIAL PRIMARY KEY,
  "phoneNumberId" VARCHAR(64),
  field           VARCHAR(64) NOT NULL DEFAULT 'unknown',
  "eventCount"    INTEGER NOT NULL DEFAULT 1,
  payload         JSONB NOT NULL,
  status          VARCHAR(20) NOT NULL DEFAULT 'pending',
  attempts        INTEGER NOT NULL DEFAULT 0,
  "lastError"     TEXT,
  "receivedAt"    TIMESTAMP NOT NULL DEFAULT NOW(),
  "processedAt"   TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_wa_webhook_inbox_status_id
  ON "whatsappWebhookInbox" (status, id);

CREATE INDEX IF NOT EXISTS idx_wa_webhook_inbox_pnid_received
  ON "whatsappWebhookInbox" ("phoneNumberId", "receivedAt" DESC);

CREATE INDEX IF NOT EXISTS idx_wa_webhook_inbox_received
  ON "whatsappWebhookInbox" ("receivedAt" DESC);
