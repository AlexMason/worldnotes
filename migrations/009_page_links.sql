-- Link index: every page's resolved outgoing internal links, written in the
-- same transaction as the page (src/server/pages/page-service.ts computes
-- them with the render engine). `target_slug` may name a page that does not
-- exist (yet). Backs backlinks ("what links here"). Existing pages are
-- indexed once by src/server/db/link-backfill.ts.
CREATE TABLE page_links (
  source_id   BIGINT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  target_slug TEXT   NOT NULL,
  PRIMARY KEY (source_id, target_slug)
);
CREATE INDEX page_links_target_idx ON page_links (target_slug);
