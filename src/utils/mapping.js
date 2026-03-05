const config = require('../config');

const PROPS = config.notion.properties;

// ─────────────────────────────────────────────
// Notion page  →  Google Calendar event
// ─────────────────────────────────────────────

/**
 * Convert a Notion page object into a Google Calendar event payload.
 * Returns null if the page has no Date property set (can't create a calendar event).
 *
 * @param {object} page - Raw Notion page object from the API
 * @returns {object|null} Google Calendar event resource
 */
function notionToGcal(page) {
  const props = page.properties;

  // ── Title ─────────────────────────────────
  const titleProp = props[PROPS.title] || Object.values(props).find(p => p.type === 'title');
  const title = titleProp?.title?.map(t => t.plain_text).join('') || 'Untitled';

  // ── Date ──────────────────────────────────
  const dateProp = props[PROPS.date] || Object.values(props).find(p => p.type === 'date');
  const dateValue = dateProp?.date;
  if (!dateValue?.start) return null;   // No date → skip

  // ── Description ───────────────────────────
  const descProp = props[PROPS.description] || Object.entries(props).find(
    ([, p]) => p.type === 'rich_text'
  )?.[1];
  const description = descProp?.rich_text?.map(t => t.plain_text).join('') || '';

  // ── Status ────────────────────────────────
  const statusProp = props[PROPS.status];
  const status = statusProp?.select?.name || statusProp?.status?.name || '';

  // ── Tags ──────────────────────────────────
  const tagsProp = props[PROPS.tags] || Object.values(props).find(p => p.type === 'multi_select');
  const tags = tagsProp?.multi_select?.map(t => t.name).join(', ') || '';

  // ── Build GCal description ─────────────────
  const lines = [description];
  if (status) lines.push(`Status: ${status}`);
  if (tags)   lines.push(`Tags: ${tags}`);
  lines.push(`\n[Synced from Notion | ID: ${page.id}]`);
  const fullDescription = lines.filter(Boolean).join('\n').trim();

  // ── Date/time fields ──────────────────────
  const isAllDay = !dateValue.start.includes('T');
  let start, end;

  if (isAllDay) {
    start = { date: dateValue.start };

    // GCal all-day end is exclusive; if Notion end equals start (or is absent) add one day
    let endDate = dateValue.end || dateValue.start;
    if (endDate === dateValue.start) {
      const d = new Date(endDate);
      d.setDate(d.getDate() + 1);
      endDate = d.toISOString().split('T')[0];
    }
    end = { date: endDate };
  } else {
    start = { dateTime: dateValue.start };
    // Default duration: 1 hour if no end time supplied
    const endDateTime = dateValue.end
      || new Date(new Date(dateValue.start).getTime() + 60 * 60 * 1000).toISOString();
    end = { dateTime: endDateTime };
  }

  return {
    summary: title,
    description: fullDescription,
    start,
    end,
    extendedProperties: {
      private: {
        notionPageId: page.id,
        notionSynced: 'true',
      },
    },
  };
}

// ─────────────────────────────────────────────
// Google Calendar event  →  Notion page properties
// ─────────────────────────────────────────────

/**
 * Convert a Google Calendar event into a Notion page properties payload.
 *
 * @param {object} event - Raw Google Calendar event resource
 * @returns {object} Notion properties object
 */
function gcalToNotion(event) {
  // ── Clean description (strip our sync footer and metadata lines) ──
  const rawDesc = event.description || '';
  const cleanDescription = rawDesc
    .replace(/\n?\[Synced from Notion \| ID: [^\]]+\]/g, '')
    .replace(/\nStatus: [^\n]*/g, '')
    .replace(/\nTags: [^\n]*/g, '')
    .trim();

  // ── Date ──────────────────────────────────
  let dateValue;
  if (event.start?.date) {
    // All-day event: GCal end is exclusive, subtract one day for Notion
    const endDate = event.end?.date
      ? new Date(new Date(event.end.date).getTime() - 24 * 60 * 60 * 1000)
          .toISOString()
          .split('T')[0]
      : event.start.date;

    dateValue = { start: event.start.date, end: endDate };
  } else {
    dateValue = {
      start: event.start?.dateTime,
      end: event.end?.dateTime,
    };
  }

  return {
    [PROPS.title]: {
      title: [{ text: { content: event.summary || 'Untitled' } }],
    },
    [PROPS.date]: {
      date: dateValue,
    },
    ...(cleanDescription
      ? {
          [PROPS.description]: {
            rich_text: [{ text: { content: cleanDescription.substring(0, 2000) } }],
          },
        }
      : {}),
  };
}

module.exports = { notionToGcal, gcalToNotion };
