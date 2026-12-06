-- Fuzzy, ranked search (src/server/db/pages-pg.ts `search`): full-text
-- search with the title weighted above the content, plus pg_trgm word
-- similarity on title, slug and content for typo tolerance. pg_trgm is a
-- trusted extension (PG13+): any role with CREATE on the database may install
-- it.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE pages ADD COLUMN search tsvector GENERATED ALWAYS AS (
  setweight(to_tsvector('english', title), 'A') ||
  setweight(to_tsvector('english', content), 'B')
) STORED;

CREATE INDEX pages_search_idx       ON pages USING gin (search);
CREATE INDEX pages_title_trgm_idx   ON pages USING gin (title gin_trgm_ops);
CREATE INDEX pages_slug_trgm_idx    ON pages USING gin (slug gin_trgm_ops);
CREATE INDEX pages_content_trgm_idx ON pages USING gin (content gin_trgm_ops);
