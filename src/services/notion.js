const { Client } = require('@notionhq/client');
const config = require('../config');
const { logger } = require('../utils/logger');

const notion = new Client({ auth: config.notion.token });

// ─────────────────────────────────────────────
// Pages
// ─────────────────────────────────────────────

/**
 * Retrieve a single Notion page by ID.
 * @param {string} pageId
 */
async function getPage(pageId) {
  return notion.pages.retrieve({ page_id: pageId });
}

/**
 * Fetch all pages in the configured database that have a Date property set.
 * Optionally filter by last_edited_time (used for initial full sync).
 *
 * @param {{ editedAfter?: string }} [options]
 */
async function getPagesWithDate(options = {}) {
  const dateFilter = {
    property: config.notion.properties.date,
    date: { is_not_empty: true },
  };

  const filter = options.editedAfter
    ? {
        and: [
          dateFilter,
          {
            timestamp: 'last_edited_time',
            last_edited_time: { after: options.editedAfter },
          },
        ],
      }
    : dateFilter;

  const pages = [];
  let cursor;

  do {
    const response = await notion.databases.query({
      database_id: config.notion.databaseId,
      filter,
      start_cursor: cursor,
    });
    pages.push(...response.results);
    cursor = response.has_more ? response.next_cursor : undefined;
  } while (cursor);

  return pages;
}

/**
 * Create a new page in the configured Notion database.
 * @param {object} properties - Notion properties object
 */
async function createPage(properties) {
  return notion.pages.create({
    parent: { database_id: config.notion.databaseId },
    properties,
  });
}

/**
 * Update properties on an existing Notion page.
 * @param {string} pageId
 * @param {object} properties
 */
async function updatePage(pageId, properties) {
  return notion.pages.update({ page_id: pageId, properties });
}

/**
 * Archive (soft-delete) a Notion page.
 * @param {string} pageId
 */
async function archivePage(pageId) {
  return notion.pages.update({ page_id: pageId, archived: true });
}

/**
 * Retrieve the database schema so callers can inspect property names/types.
 */
async function getDatabaseSchema() {
  return notion.databases.retrieve({ database_id: config.notion.databaseId });
}

module.exports = {
  getPage,
  getPagesWithDate,
  createPage,
  updatePage,
  archivePage,
  getDatabaseSchema,
};
