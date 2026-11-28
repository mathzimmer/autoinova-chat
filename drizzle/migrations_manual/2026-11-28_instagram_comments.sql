-- Comentários do Instagram (base do funil comentário→DM).
CREATE TABLE IF NOT EXISTS "instagramComments" (
  "id"           serial PRIMARY KEY,
  "commentId"    varchar(64) NOT NULL UNIQUE,
  "igAccountId"  varchar(64),
  "mediaId"      varchar(64),
  "parentId"     varchar(64),
  "fromUserId"   varchar(64),
  "fromUsername" varchar(255),
  "text"         text,
  "status"       varchar(20) NOT NULL DEFAULT 'new',
  "createdAt"    timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "instagramComments_account_idx" ON "instagramComments" ("igAccountId");
CREATE INDEX IF NOT EXISTS "instagramComments_status_idx" ON "instagramComments" ("status");
