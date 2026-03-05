/**
 * index.js — Main entry point.
 *
 * Start-up sequence:
 *   1. Launch Express server
 *   2. Obtain a public HTTPS URL (ngrok in dev, PUBLIC_URL in prod)
 *   3. Register a Google Calendar push-notification channel
 *   4. Print the Notion webhook URL for manual registration
 *   5. Schedule periodic maintenance (lock cleanup, channel renewal)
 */

require('dotenv').config();
const express = require('express');
const cron    = require('node-cron');

const config         = require('./config');
const { queries }    = require('./db/database');
const { logger }     = require('./utils/logger');
const { cleanupLocks } = require('./services/sync');
const gcalService    = require('./services/googleCalendar');

const notionWebhook = require('./webhooks/notion');
const googleWebhook = require('./webhooks/google');

const app = express();
app.use(express.json());

// ─────────────────────────────────────────────
// API routes — logs, health, sync map
// ─────────────────────────────────────────────

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

/** Last N sync operations (default 50). */
app.get('/logs', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit || '50', 10), 500);
  res.json(queries.changeLog.recent.all(limit));
});

/** Last N errors only. */
app.get('/logs/errors', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit || '20', 10), 200);
  res.json(queries.changeLog.errors.all(limit));
});

/** All known entity mappings. */
app.get('/sync-map', (_req, res) => {
  res.json(queries.syncMap.all.all());
});

/** Logs for a specific entity ID (Notion page ID or GCal event ID). */
app.get('/logs/entity/:id', (req, res) => {
  res.json(queries.changeLog.byEntityId.all(req.params.id, req.params.id));
});

// ─────────────────────────────────────────────
// Webhook routes
// ─────────────────────────────────────────────

app.use('/webhooks/notion', notionWebhook);
app.use('/webhooks/google', googleWebhook);

// ─────────────────────────────────────────────
// Periodic maintenance jobs
// ─────────────────────────────────────────────

// Clean up expired sync locks every minute
cron.schedule('* * * * *', () => cleanupLocks());

// Renew Google Calendar push channels before they expire (check every 12 hours)
cron.schedule('0 */12 * * *', async () => {
  if (currentPublicUrl) await renewExpiringChannels(currentPublicUrl);
});

// ─────────────────────────────────────────────
// Channel management
// ─────────────────────────────────────────────

let currentPublicUrl = null;

/**
 * Register a fresh Google Calendar push channel and store its details.
 * Also performs an initial listChangedEvents() to obtain a syncToken.
 *
 * @param {string} publicUrl
 */
async function setupGcalChannel(publicUrl) {
  const webhookUrl = `${publicUrl}/webhooks/google`;
  logger.info(`Registering Google Calendar push channel → ${webhookUrl}`);

  try {
    const channel = await gcalService.watchCalendar(webhookUrl);

    // Obtain the initial syncToken (so the first real notification only returns deltas)
    const { syncToken } = await gcalService.listChangedEvents(null);

    queries.gcalChannels.upsert.run({
      channel_id:    channel.channelId,
      resource_id:   channel.resourceId,
      calendar_id:   config.google.calendarId,
      expiration_ts: parseInt(channel.expiration, 10),
      sync_token:    syncToken,
    });

    const expiresAt = new Date(parseInt(channel.expiration, 10)).toISOString();
    logger.info(`Google Calendar push channel registered | ID: ${channel.channelId} | expires: ${expiresAt}`);
    return channel;
  } catch (err) {
    logger.error('Failed to register Google Calendar push channel', { err: err.message });
    throw err;
  }
}

/**
 * Stop and re-register any channels that will expire within the next 24 hours.
 * @param {string} publicUrl
 */
async function renewExpiringChannels(publicUrl) {
  const oneDayFromNow = Date.now() + 24 * 60 * 60 * 1000;
  const expiring = queries.gcalChannels.getExpiring.all(oneDayFromNow);

  for (const ch of expiring) {
    logger.info(`Renewing expiring GCal channel ${ch.channel_id}`);
    try {
      if (ch.resource_id) {
        await gcalService.stopChannel(ch.channel_id, ch.resource_id);
      }
      queries.gcalChannels.delete.run(ch.channel_id);
      await setupGcalChannel(publicUrl);
    } catch (err) {
      logger.error(`Failed to renew GCal channel ${ch.channel_id}`, { err: err.message });
    }
  }
}

// ─────────────────────────────────────────────
// Start
// ─────────────────────────────────────────────

async function start() {
  await new Promise((resolve) => app.listen(config.port, resolve));
  logger.info(`Server listening on port ${config.port}`);

  // ── Resolve public URL ─────────────────────────────────────────────
  if (config.useNgrok) {
    if (!config.ngrokAuthtoken) {
      logger.error('USE_NGROK=true but NGROK_AUTHTOKEN is not set. Add it to your .env file.');
      process.exit(1);
    }
    try {
      const ngrok = require('@ngrok/ngrok');
      const listener = await ngrok.forward({
        addr:     config.port,
        authtoken: config.ngrokAuthtoken,
      });
      currentPublicUrl = listener.url();
      logger.info(`ngrok tunnel active: ${currentPublicUrl}`);
    } catch (err) {
      logger.error('Failed to start ngrok tunnel', { err: err.message });
      process.exit(1);
    }
  } else {
    if (!config.publicUrl) {
      logger.error('PUBLIC_URL is not set in .env (required when USE_NGROK=false)');
      process.exit(1);
    }
    currentPublicUrl = config.publicUrl;
    logger.info(`Using public URL: ${currentPublicUrl}`);
  }

  // ── Register Google Calendar push channel ──────────────────────────
  await setupGcalChannel(currentPublicUrl);

  // ── Print Notion webhook registration instructions ─────────────────
  const notionWebhookUrl = `${currentPublicUrl}/webhooks/notion`;
  logger.info('');
  logger.info('══════════════════════════════════════════════════');
  logger.info('  ACTION REQUIRED — Register your Notion webhook  ');
  logger.info('══════════════════════════════════════════════════');
  logger.info(`  URL to register: ${notionWebhookUrl}`);
  logger.info('  Steps:');
  logger.info('    1. Open https://www.notion.so/my-integrations');
  logger.info('    2. Select your integration');
  logger.info('    3. Go to "Webhooks" → "Add webhook"');
  logger.info('    4. Paste the URL above');
  logger.info('    5. Subscribe to: page.created, page.updated, page.deleted, page.unarchived');
  logger.info('    6. Copy the webhook secret into NOTION_WEBHOOK_SECRET in .env');
  logger.info('══════════════════════════════════════════════════');
  logger.info('');
  logger.info('API endpoints:');
  logger.info(`  GET ${currentPublicUrl}/health`);
  logger.info(`  GET ${currentPublicUrl}/logs`);
  logger.info(`  GET ${currentPublicUrl}/logs/errors`);
  logger.info(`  GET ${currentPublicUrl}/sync-map`);
  logger.info(`  GET ${currentPublicUrl}/logs/entity/:id`);
  logger.info('══════════════════════════════════════════════════');
}

start().catch((err) => {
  logger.error('Fatal startup error', { err: err.message, stack: err.stack });
  process.exit(1);
});
