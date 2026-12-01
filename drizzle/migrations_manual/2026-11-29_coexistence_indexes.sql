-- Fase 1 (Coexistência Blindada): índices críticos de performance e dedupe
-- 100% idempotente (IF NOT EXISTS) e seguro mesmo com dados legados no banco.

-- 1. Dedupe de webhooks e rastreio de status (sent/delivered/read/failed)
CREATE INDEX IF NOT EXISTS idx_messages_external_id
  ON messages ("externalId")
  WHERE "externalId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_messages_conv_created
  ON messages ("conversationId", "createdAt" DESC);

-- 2. Queries quentes do Inbox por canal/instância/vendedor
CREATE INDEX IF NOT EXISTS idx_conversations_channel_inst_lastmsg
  ON conversations ("channel", "instanceName", "archived", "lastMessageAt" DESC);

CREATE INDEX IF NOT EXISTS idx_conversations_assigned_lastmsg
  ON conversations ("assignedTo", "lastMessageAt" DESC)
  WHERE "assignedTo" IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_conversations_platform_user
  ON conversations ("channel", "platformUserId")
  WHERE "platformUserId" IS NOT NULL;

-- 3. Fluxos, Notificações, Campanhas e Auditoria
CREATE INDEX IF NOT EXISTS idx_chat_flow_sessions_conv_status
  ON "chatFlowSessions" ("conversationId", "sessionStatus");

CREATE INDEX IF NOT EXISTS idx_team_notifications_user_read
  ON "teamNotifications" ("userId", "read", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS idx_campaign_dispatches_campaign
  ON "campaignDispatches" ("campaignId");

CREATE INDEX IF NOT EXISTS idx_campaign_dispatches_wamid
  ON "campaignDispatches" ("whatsappMessageId")
  WHERE "whatsappMessageId" IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ai_decisions_conv_created
  ON "aiDecisions" ("conversationId", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS idx_activity_logs_lead_created
  ON "activityLogs" ("leadId", "createdAt" DESC);
