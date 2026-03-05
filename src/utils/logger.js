const winston = require('winston');
const path = require('path');
const fs = require('fs');
const { queries } = require('../db/database');

const LOG_DIR = path.join(__dirname, '../../logs');
fs.mkdirSync(LOG_DIR, { recursive: true });

// ─────────────────────────────────────────────
// Winston logger (console + rotating files)
// ─────────────────────────────────────────────
const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.printf(({ timestamp, level, message, ...meta }) => {
          const extra = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
          return `[${timestamp}] ${level}: ${message}${extra}`;
        })
      ),
    }),
    new winston.transports.File({
      filename: path.join(LOG_DIR, 'sync.log'),
      maxsize: 5 * 1024 * 1024,  // 5 MB
      maxFiles: 5,
      tailable: true,
    }),
    new winston.transports.File({
      filename: path.join(LOG_DIR, 'errors.log'),
      level: 'error',
      maxsize: 2 * 1024 * 1024,  // 2 MB
      maxFiles: 3,
    }),
  ],
});

// ─────────────────────────────────────────────
// Structured sync log → SQLite change_log table
// ─────────────────────────────────────────────

/**
 * Record a sync operation to both the Winston log and the SQLite change_log.
 *
 * @param {object} opts
 * @param {'notion'|'google'} opts.source
 * @param {'notion->google'|'google->notion'} opts.direction
 * @param {'create'|'update'|'delete'} opts.operation
 * @param {string} opts.entityId   - Source entity ID
 * @param {string} [opts.targetId] - Destination entity ID
 * @param {'success'|'error'|'skipped'} opts.status
 * @param {string} [opts.errorMessage]
 * @param {object} [opts.details]
 */
function logSync({ source, direction, operation, entityId, targetId = null, status, errorMessage = null, details = null }) {
  const meta = { source, direction, operation, entityId, targetId, status };

  if (status === 'error') {
    logger.error(`Sync ERROR  [${direction}] ${operation} | ${entityId} → ${targetId || '?'} | ${errorMessage}`, meta);
  } else if (status === 'skipped') {
    logger.debug(`Sync SKIP   [${direction}] ${operation} | ${entityId} | ${details?.reason || ''}`, meta);
  } else {
    logger.info(`Sync OK     [${direction}] ${operation} | ${entityId} → ${targetId}`, meta);
  }

  try {
    queries.changeLog.insert.run({
      source,
      direction,
      operation,
      entity_id: entityId,
      target_id: targetId,
      status,
      error_message: errorMessage,
      details: details ? JSON.stringify(details) : null,
    });
  } catch (err) {
    logger.error('Failed to write sync entry to change_log', { err: err.message });
  }
}

module.exports = { logger, logSync };
