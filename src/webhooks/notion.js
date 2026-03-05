/**
 * Notion webhook handler.
 *
 * Notion sends HMAC-SHA256-signed POST requests to this endpoint whenever a
 * page in your integration's workspace is created, updated, or deleted.
 *
 * Signature header: x-notion-signature  (format: "sha256=<hex>")
 * First delivery:   body contains a `verification_token` — log it for confirmation.
 *
 * See: https://developers.notion.com/reference/webhooks
 */

const express = require('express');
const crypto  = require('crypto');
const config  = require('../config');
const { syncNotionToGcal } = require('../services/sync');
const { logger } = require('../utils/logger');

const router = express.Router();

// ─────────────────────────────────────────────
// HMAC signature verification
// ─────────────────────────────────────────────

function verifyNotionSignature(req) {
  if (!config.notion.webhookSecret) {
    logger.warn('NOTION_WEBHOOK_SECRET not set — skipping signature verification');
    return true;
  }

  const signature = req.headers['x-notion-signature'];
  if (!signature) {
    logger.warn('Notion webhook received with no signature header');
    return false;
  }

  // Notion signs the raw JSON body
  const hmac     = crypto.createHmac('sha256', config.notion.webhookSecret);
  const body     = JSON.stringify(req.body);
  hmac.update(body);
  const expected = `sha256=${hmac.digest('hex')}`;

  // Constant-time comparison to prevent timing attacks
  try {
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch {
    return false;
  }
}

// ─────────────────────────────────────────────
// Route
// ─────────────────────────────────────────────

router.post('/', express.json(), async (req, res) => {
  // Respond immediately — Notion will retry if we're slow
  res.status(200).json({ received: true });

  const body = req.body;

  // ── Verification handshake (first delivery) ──────────────────────
  if (body.verification_token) {
    logger.info('==========================================================');
    logger.info('Notion webhook verification token received!');
    logger.info(`Token: ${body.verification_token}`);
    logger.info('This is a one-time event — no action needed from your side.');
    logger.info('==========================================================');
    return;
  }

  // ── Signature check ───────────────────────────────────────────────
  if (!verifyNotionSignature(req)) {
    logger.warn('Notion webhook: invalid signature — ignoring request');
    return;
  }

  const { type, entity } = body;

  if (!type || !entity?.id) {
    logger.debug('Notion webhook: unexpected payload shape', { body });
    return;
  }

  logger.info(`Notion webhook: ${type} | page ${entity.id}`);

  // ── Dispatch to sync service ──────────────────────────────────────
  try {
    switch (type) {
      case 'page.created':
        await syncNotionToGcal(entity.id, 'create');
        break;

      case 'page.updated':
        await syncNotionToGcal(entity.id, 'update');
        break;

      case 'page.deleted':
        await syncNotionToGcal(entity.id, 'delete');
        break;

      case 'page.unarchived':
        // Page was restored — treat as a create/update
        await syncNotionToGcal(entity.id, 'update');
        break;

      default:
        logger.debug(`Notion webhook: unhandled event type "${type}"`);
    }
  } catch (err) {
    logger.error('Notion webhook: unhandled error during sync', {
      err: err.message,
      type,
      pageId: entity.id,
    });
  }
});

module.exports = router;
