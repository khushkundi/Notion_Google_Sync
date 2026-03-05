/**
 * sync.js — Core bidirectional sync orchestration.
 *
 * Loop-prevention strategy:
 *   When this app writes to system B because of a change in system A, system B
 *   will fire a webhook back to us. We prevent infinite loops by acquiring a
 *   short-lived "sync lock" (stored in SQLite) on the destination entity ID
 *   *before* making the write. Any incoming webhook for a locked entity+direction
 *   is silently skipped until the lock expires (default: 60 seconds).
 *
 * Conflict resolution (most-recent edit wins):
 *   We compare the destination system's last-update timestamp against the
 *   last_synced_at value we recorded. If the destination hasn't changed since
 *   our last sync, we treat the source as authoritative and proceed.
 */

const notionService = require('./notion');
const gcalService   = require('./googleCalendar');
const { notionToGcal, gcalToNotion } = require('../utils/mapping');
const { queries }   = require('../db/database');
const { logger, logSync } = require('../utils/logger');
const config        = require('../config');

const LOCK_TTL = config.sync.lockTtlSeconds;

// ─────────────────────────────────────────────
// Lock helpers
// ─────────────────────────────────────────────

function isLocked(entityId, direction) {
  return !!queries.syncLocks.isLocked.get(entityId, direction);
}

function acquireLock(entityId, direction) {
  queries.syncLocks.set.run(entityId, direction, String(LOCK_TTL));
  logger.debug(`Lock acquired: [${direction}] ${entityId} (${LOCK_TTL}s)`);
}

// ─────────────────────────────────────────────
// Notion → Google Calendar
// ─────────────────────────────────────────────

/**
 * Sync a Notion page change into Google Calendar.
 *
 * @param {string} pageId     - Notion page ID
 * @param {'create'|'update'|'delete'} operation
 */
async function syncNotionToGcal(pageId, operation) {
  const direction = 'notion->google';

  // Has this entity just been written by a GCal→Notion sync? Skip if so.
  if (isLocked(pageId, direction)) {
    logSync({
      source: 'notion', direction, operation, entityId: pageId,
      status: 'skipped', details: { reason: 'echo lock active' },
    });
    return;
  }

  try {
    // ── Handle deletions ────────────────────
    if (operation === 'delete') {
      const mapping = queries.syncMap.getByNotionId.get(pageId);
      if (!mapping) {
        logSync({
          source: 'notion', direction, operation, entityId: pageId,
          status: 'skipped', details: { reason: 'no mapping found — nothing to delete in GCal' },
        });
        return;
      }

      acquireLock(mapping.gcal_event_id, 'google->notion');
      await gcalService.deleteEvent(mapping.gcal_event_id);
      queries.syncMap.delete.run(pageId);

      logSync({
        source: 'notion', direction, operation: 'delete',
        entityId: pageId, targetId: mapping.gcal_event_id, status: 'success',
      });
      return;
    }

    // ── Fetch the Notion page ────────────────
    const page = await notionService.getPage(pageId);

    // Treat an archived page as a deletion
    if (page.archived) {
      return syncNotionToGcal(pageId, 'delete');
    }

    // Map to GCal event payload
    const eventData = notionToGcal(page);
    if (!eventData) {
      logSync({
        source: 'notion', direction, operation, entityId: pageId,
        status: 'skipped', details: { reason: 'page has no Date property' },
      });
      return;
    }

    const existingMapping = queries.syncMap.getByNotionId.get(pageId);

    if (existingMapping) {
      // ── Update existing GCal event ─────────
      acquireLock(existingMapping.gcal_event_id, 'google->notion');
      const gcalEvent = await gcalService.updateEvent(existingMapping.gcal_event_id, eventData);

      queries.syncMap.upsert.run({
        notion_page_id:     pageId,
        gcal_event_id:      gcalEvent.id,
        gcal_calendar_id:   config.google.calendarId,
        last_synced_at:     new Date().toISOString(),
        notion_last_edited: page.last_edited_time,
        gcal_last_updated:  gcalEvent.updated,
      });

      logSync({
        source: 'notion', direction, operation: 'update',
        entityId: pageId, targetId: gcalEvent.id, status: 'success',
      });
    } else {
      // ── Create new GCal event ──────────────
      const gcalEvent = await gcalService.createEvent(eventData);
      acquireLock(gcalEvent.id, 'google->notion');

      queries.syncMap.upsert.run({
        notion_page_id:     pageId,
        gcal_event_id:      gcalEvent.id,
        gcal_calendar_id:   config.google.calendarId,
        last_synced_at:     new Date().toISOString(),
        notion_last_edited: page.last_edited_time,
        gcal_last_updated:  gcalEvent.updated,
      });

      logSync({
        source: 'notion', direction, operation: 'create',
        entityId: pageId, targetId: gcalEvent.id, status: 'success',
      });
    }
  } catch (err) {
    logSync({
      source: 'notion', direction, operation, entityId: pageId,
      status: 'error', errorMessage: err.message,
      details: { stack: err.stack },
    });
    logger.error(`syncNotionToGcal failed for page ${pageId}`, { err: err.message });
  }
}

// ─────────────────────────────────────────────
// Google Calendar → Notion
// ─────────────────────────────────────────────

/**
 * Sync a Google Calendar event change into Notion.
 *
 * @param {object} event - Google Calendar event resource
 */
async function syncGcalToNotion(event) {
  const direction = 'google->notion';
  const eventId   = event.id;
  const operation = event.status === 'cancelled' ? 'delete' : 'update';

  // Has this entity just been written by a Notion→GCal sync? Skip if so.
  if (isLocked(eventId, direction)) {
    logSync({
      source: 'google', direction, operation, entityId: eventId,
      status: 'skipped', details: { reason: 'echo lock active' },
    });
    return;
  }

  try {
    // ── Handle deletions ────────────────────
    if (event.status === 'cancelled') {
      const mapping = queries.syncMap.getByGcalId.get(eventId);
      if (!mapping) {
        logSync({
          source: 'google', direction, operation: 'delete', entityId: eventId,
          status: 'skipped', details: { reason: 'no mapping found — nothing to delete in Notion' },
        });
        return;
      }

      acquireLock(mapping.notion_page_id, 'notion->google');
      await notionService.archivePage(mapping.notion_page_id);
      queries.syncMap.delete.run(mapping.notion_page_id);

      logSync({
        source: 'google', direction, operation: 'delete',
        entityId: eventId, targetId: mapping.notion_page_id, status: 'success',
      });
      return;
    }

    const existingMapping = queries.syncMap.getByGcalId.get(eventId);

    // ── Conflict check (most-recent edit wins) ──
    if (existingMapping) {
      const gcalUpdatedMs  = new Date(event.updated).getTime();
      const lastSyncedMs   = new Date(existingMapping.last_synced_at).getTime();

      if (gcalUpdatedMs <= lastSyncedMs) {
        logSync({
          source: 'google', direction, operation: 'update', entityId: eventId,
          status: 'skipped', details: { reason: 'GCal event not newer than last sync' },
        });
        return;
      }
    }

    // Build Notion properties payload
    const notionProperties = gcalToNotion(event);

    if (existingMapping) {
      // ── Update existing Notion page ────────
      acquireLock(existingMapping.notion_page_id, 'notion->google');
      await notionService.updatePage(existingMapping.notion_page_id, notionProperties);

      queries.syncMap.upsert.run({
        notion_page_id:     existingMapping.notion_page_id,
        gcal_event_id:      eventId,
        gcal_calendar_id:   config.google.calendarId,
        last_synced_at:     new Date().toISOString(),
        notion_last_edited: existingMapping.notion_last_edited,
        gcal_last_updated:  event.updated,
      });

      logSync({
        source: 'google', direction, operation: 'update',
        entityId: eventId, targetId: existingMapping.notion_page_id, status: 'success',
      });
    } else {
      // ── Create new Notion page ─────────────
      const newPage = await notionService.createPage(notionProperties);
      acquireLock(newPage.id, 'notion->google');

      queries.syncMap.upsert.run({
        notion_page_id:     newPage.id,
        gcal_event_id:      eventId,
        gcal_calendar_id:   config.google.calendarId,
        last_synced_at:     new Date().toISOString(),
        notion_last_edited: newPage.last_edited_time,
        gcal_last_updated:  event.updated,
      });

      logSync({
        source: 'google', direction, operation: 'create',
        entityId: eventId, targetId: newPage.id, status: 'success',
      });
    }
  } catch (err) {
    logSync({
      source: 'google', direction, operation, entityId: eventId,
      status: 'error', errorMessage: err.message,
      details: { stack: err.stack },
    });
    logger.error(`syncGcalToNotion failed for event ${eventId}`, { err: err.message });
  }
}

// ─────────────────────────────────────────────
// Maintenance
// ─────────────────────────────────────────────

/** Remove expired sync locks (called on a cron schedule). */
function cleanupLocks() {
  const result = queries.syncLocks.cleanup.run();
  if (result.changes > 0) {
    logger.debug(`Cleaned up ${result.changes} expired sync lock(s)`);
  }
}

module.exports = { syncNotionToGcal, syncGcalToNotion, cleanupLocks };
