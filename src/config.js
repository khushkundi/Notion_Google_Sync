require('dotenv').config();

module.exports = {
  port: parseInt(process.env.PORT || '3000', 10),
  publicUrl: process.env.PUBLIC_URL,
  useNgrok: process.env.USE_NGROK === 'true',
  ngrokAuthtoken: process.env.NGROK_AUTHTOKEN,

  notion: {
    token: process.env.NOTION_TOKEN,
    webhookSecret: process.env.NOTION_WEBHOOK_SECRET,
    databaseId: process.env.NOTION_DATABASE_ID,
    properties: {
      title: process.env.NOTION_TITLE_PROPERTY || 'Name',
      date: process.env.NOTION_DATE_PROPERTY || 'Date',
      description: process.env.NOTION_DESCRIPTION_PROPERTY || 'Description',
      status: process.env.NOTION_STATUS_PROPERTY || 'Status',
      tags: process.env.NOTION_TAGS_PROPERTY || 'Tags',
    },
  },

  google: {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    redirectUri: 'http://localhost:3001/auth/callback',
    refreshToken: process.env.GOOGLE_REFRESH_TOKEN,
    calendarId: process.env.GOOGLE_CALENDAR_ID || 'primary',
  },

  sync: {
    // How long (seconds) to hold a lock to prevent echo-back loops
    lockTtlSeconds: 60,
  },
};
