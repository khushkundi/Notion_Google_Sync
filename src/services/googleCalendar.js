const { google } = require('googleapis');
const { v4: uuidv4 } = require('uuid');
const config = require('../config');
const { logger } = require('../utils/logger');

// ─────────────────────────────────────────────
// Auth
// ─────────────────────────────────────────────

function getAuth() {
  const auth = new google.auth.OAuth2(
    config.google.clientId,
    config.google.clientSecret,
    config.google.redirectUri
  );
  auth.setCredentials({ refresh_token: config.google.refreshToken });
  return auth;
}

function getCalendar() {
  return google.calendar({ version: 'v3', auth: getAuth() });
}

// ─────────────────────────────────────────────
// Events
// ─────────────────────────────────────────────

/**
 * Retrieve a single event by ID.
 * @param {string} eventId
 */
async function getEvent(eventId) {
  const cal = getCalendar();
  const res = await cal.events.get({
    calendarId: config.google.calendarId,
    eventId,
  });
  return res.data;
}

/**
 * List events changed since the last sync, using a syncToken.
 * If syncToken is null, performs a full sync (events from the past year onward).
 * Returns the updated events array and the new syncToken to store.
 *
 * Note: a 410 Gone error means the token is stale — we fall back to a full sync automatically.
 *
 * @param {string|null} syncToken
 * @returns {{ events: object[], syncToken: string }}
 */
async function listChangedEvents(syncToken = null) {
  const cal = getCalendar();

  const params = {
    calendarId: config.google.calendarId,
    showDeleted: true,    // Includes cancelled events so we can handle deletions
    singleEvents: true,
    maxResults: 250,
  };

  if (syncToken) {
    params.syncToken = syncToken;
  } else {
    const oneYearAgo = new Date();
    oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
    params.timeMin = oneYearAgo.toISOString();
  }

  const events = [];
  let pageToken;
  let newSyncToken;

  try {
    do {
      if (pageToken) params.pageToken = pageToken;
      const res = await cal.events.list(params);
      events.push(...(res.data.items || []));
      pageToken = res.data.nextPageToken;
      newSyncToken = res.data.nextSyncToken;
    } while (pageToken);
  } catch (err) {
    if (err.code === 410) {
      // syncToken expired — full resync
      logger.warn('Google Calendar syncToken expired, performing full resync');
      delete params.syncToken;
      const oneYearAgo = new Date();
      oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
      params.timeMin = oneYearAgo.toISOString();

      const res = await cal.events.list(params);
      events.push(...(res.data.items || []));
      newSyncToken = res.data.nextSyncToken;
    } else {
      throw err;
    }
  }

  return { events, syncToken: newSyncToken };
}

/**
 * Create a new Google Calendar event.
 * @param {object} eventData - GCal event resource
 */
async function createEvent(eventData) {
  const cal = getCalendar();
  const res = await cal.events.insert({
    calendarId: config.google.calendarId,
    resource: eventData,
  });
  return res.data;
}

/**
 * Partially update an existing Google Calendar event.
 * @param {string} eventId
 * @param {object} eventData
 */
async function updateEvent(eventId, eventData) {
  const cal = getCalendar();
  const res = await cal.events.patch({
    calendarId: config.google.calendarId,
    eventId,
    resource: eventData,
  });
  return res.data;
}

/**
 * Delete a Google Calendar event.
 * @param {string} eventId
 */
async function deleteEvent(eventId) {
  const cal = getCalendar();
  await cal.events.delete({
    calendarId: config.google.calendarId,
    eventId,
  });
}

// ─────────────────────────────────────────────
// Push notification channels
// ─────────────────────────────────────────────

/**
 * Register a push notification channel for the configured calendar.
 * Google will POST to webhookUrl whenever an event changes.
 *
 * @param {string} webhookUrl - Public HTTPS URL (e.g. https://your-host/webhooks/google)
 * @returns {{ channelId: string, resourceId: string, expiration: string }}
 */
async function watchCalendar(webhookUrl) {
  const cal = getCalendar();
  const channelId = uuidv4();

  const res = await cal.events.watch({
    calendarId: config.google.calendarId,
    resource: {
      id: channelId,
      type: 'web_hook',
      address: webhookUrl,
      // token is echoed back in X-Goog-Channel-Token header so we can verify the source
      token: config.google.calendarId,
    },
  });

  return { channelId, ...res.data };
}

/**
 * Stop (deregister) a push notification channel.
 * @param {string} channelId
 * @param {string} resourceId
 */
async function stopChannel(channelId, resourceId) {
  const cal = getCalendar();
  await cal.channels.stop({
    resource: { id: channelId, resourceId },
  });
}

module.exports = {
  getEvent,
  listChangedEvents,
  createEvent,
  updateEvent,
  deleteEvent,
  watchCalendar,
  stopChannel,
};
