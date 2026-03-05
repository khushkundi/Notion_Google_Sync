/**
 * google-auth.js — One-time script to obtain a Google OAuth2 refresh token.
 *
 * Run with:  npm run auth
 *
 * What it does:
 *   1. Prints an authorisation URL — open it in your browser
 *   2. Starts a temporary local server on port 3001 to catch the callback
 *   3. Exchanges the auth code for tokens
 *   4. Prints the GOOGLE_REFRESH_TOKEN value for you to paste into .env
 */

require('dotenv').config();
const { google } = require('googleapis');
const http = require('http');
const url  = require('url');

const CLIENT_ID     = process.env.GOOGLE_CLIENT_ID;
const CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const REDIRECT_URI  = 'http://localhost:3001/auth/callback';

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error('\n❌  GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set in .env before running this script.\n');
  process.exit(1);
}

const oauth2Client = new google.auth.OAuth2(CLIENT_ID, CLIENT_SECRET, REDIRECT_URI);

const SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/calendar.events',
];

const authUrl = oauth2Client.generateAuthUrl({
  access_type: 'offline',
  scope: SCOPES,
  prompt: 'consent',   // Always prompt so Google issues a refresh_token
});

console.log('\n════════════════════════════════════════');
console.log('  Google Calendar OAuth Setup');
console.log('════════════════════════════════════════');
console.log('\n1. Open this URL in your browser:\n');
console.log('  ' + authUrl);
console.log('\n2. Sign in and grant calendar access.');
console.log('3. You will be redirected — the refresh token will appear here.\n');

const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);

  if (parsed.pathname !== '/auth/callback') {
    res.end('Not found');
    return;
  }

  if (parsed.query.error) {
    res.end(`<h2>OAuth error: ${parsed.query.error}</h2>`);
    console.error('\n❌  OAuth error:', parsed.query.error);
    server.close();
    return;
  }

  if (!parsed.query.code) {
    res.end('<h2>No authorisation code received.</h2>');
    server.close();
    return;
  }

  try {
    const { tokens } = await oauth2Client.getToken(parsed.query.code);

    res.end(`
      <html>
        <body style="font-family: sans-serif; padding: 2rem;">
          <h2>✅ Authorisation successful!</h2>
          <p>You can close this tab and return to your terminal.</p>
        </body>
      </html>
    `);

    console.log('\n════════════════════════════════════════');
    console.log('  ✅  Success! Add this to your .env file:');
    console.log('════════════════════════════════════════\n');
    console.log(`  GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}\n`);

    if (!tokens.refresh_token) {
      console.warn('⚠️  No refresh_token in response. This can happen if you have already');
      console.warn('   authorised this app. Visit https://myaccount.google.com/permissions,');
      console.warn('   revoke access for your app, then run `npm run auth` again.\n');
    }

    server.close();
  } catch (err) {
    res.end(`<h2>Error: ${err.message}</h2>`);
    console.error('\n❌  Failed to exchange code for tokens:', err.message);
    server.close();
  }
});

server.listen(3001, () => {
  console.log('Waiting for OAuth callback on http://localhost:3001 ...\n');
});
