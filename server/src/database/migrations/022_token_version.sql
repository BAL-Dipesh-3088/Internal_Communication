-- Session revocation: every access/refresh token carries the user's token_version.
-- Bumping it (disable, password reset/change, role change) invalidates all of
-- that user's existing sessions immediately. Existing tokens (no version) are
-- treated as version 0, so this migration logs nobody out.
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;
