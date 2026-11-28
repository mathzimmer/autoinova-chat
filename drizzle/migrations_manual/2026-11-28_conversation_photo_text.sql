-- URLs de foto de perfil do Instagram passam de 512 caracteres e estouravam o
-- insert de conversa (erro 22001 value too long). Troca pra text (sem limite).
ALTER TABLE conversations ALTER COLUMN "contactPhoto" TYPE text;
