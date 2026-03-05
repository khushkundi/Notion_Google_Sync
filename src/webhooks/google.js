/**
 * Google Calendar push notification handler.
 *
 * Google sends a lightweight POST with no body — just headers — whenever the
 * calendar changes. We then call events.list(syncToken) to fetch what changed,
 * update the stored syncToken, and forward each changed event to the sync service.
 *
 * Key headers:
 *   X-Goog-Resource-State : 'sync' (initial confirmation) | 'exists' (change occurred)
 *   X-Goog-Channel-Id     : the UUID we assigned when registering the channel
 *   X-Goog-Channel-Token  : echoes back the token we set at registration (calendarId)
 *
 * See: https://developers.google.com/workspace/calendar/api/guides/push
 */

const express = require('express');
const config  = require('../config');
const { syncGcalToNotion } = require('../services/sync');
const gcalService = require('../services/googleCalendar');
const { queries } = require('../db/database');
const { logger }  = require('../utils/logger');

const router = express.Router();

router.post('/', express.json(), async (req, res) => {
  // Always respond 200 immediately — Google retries on non-200
  res.status(200).send('OK');

  const state     = req.headers['x-goog-resource-state'];
  const channelId = req.headers['x-goog-channel-id'];
  const token     = req.headers['x-goog-channel-token'];

  logger.debug('Google Calendar push notification', { state, channelId, token });

  // ── Initial sync confirmation (no events to process) ─────────────
  if (state === 'sync') {
    logger.info(`Google Calendar push channel confirmed | channelId: ${channelId}`);
    return;
  }

  // ── We only care about 'exists' notifications ─────────────────────
  if (state !== 'exists') {
    logger.debug(`Google Calendar push: ignoring state "${state}"`);
    return;
  }

  // ── Optional: verify the token matches our calendarId ────────────
  if (token && token !== config.google.calendarId) {
    logger.warn('Google Calendar push: token mismatch — ignoring', { token });
    return;
  }

  try {
    // Look up the stored syncToken for this calendar
    const channel = queries.gcalChannels.getByCalendarId.get(config.google.calendarId);

    if (!channel) {
      logger.warn('Google Calendar push received but no channel record found in DB');
      return;
    }

    // Fetch only the events that changed since our last check
    const { events, syncToken: newSyncToken } = await gcalService.listChangedEvents(
      channel.sync_token
    );

    // Persist the new syncToken so the next call only retrieves further changes
    if (newSyncToken && newSyncToken !== channel.sync_token) {
      queries.gcalChannels.updateSyncToken.run(newSyncToken, channel.channel_id);
      logger.debug(`GCal syncToken updated for channel ${channel.channel_id}`);
    }

    if (events.length === 0) {
      logger.debug('Google Calendar push: no changed events returned');
      return;
    }

    logger.info(`Google Calendar push: processing ${events.length} changed event(s)`);

    for (const event of events) {
      await syncGcalToNotion(event);
    }
  } catch (err) {
    logger.error('Google Calendar push: unhandled error', { err: err.message });
  }
});

module.exports = router;
