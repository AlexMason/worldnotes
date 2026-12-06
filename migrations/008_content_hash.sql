-- Content hash: SHA-256 hex of the page's UTF-8 content. The repository
-- computes it on every write (src/server/pages/content-hash.ts); token API
-- and MCP writes must name it as their precondition. Not a generated column:
-- convert_to() is not IMMUTABLE.
ALTER TABLE pages ADD COLUMN content_hash TEXT;
UPDATE pages SET content_hash = encode(sha256(convert_to(content, 'UTF8')), 'hex');
ALTER TABLE pages ALTER COLUMN content_hash SET NOT NULL;
