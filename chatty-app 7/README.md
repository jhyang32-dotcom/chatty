# Chatty

A multi-user chat app with account login, account recovery by real email, friend requests, private chats, public servers, server roles, moderation, files, custom emoji, and live updates.

## Important: this is now a small web application, not a standalone HTML file

A single HTML file cannot securely send email, keep accounts shared between different computers, or deliver messages between people in real time. Chatty therefore uses:

- `public/index.html` for the browser interface.
- `server.js` for login, email delivery, data storage, and chat permissions.
- SQLite for persistent accounts, friends, servers, and messages.
- Socket.IO for real-time messages.

Passwords are hashed on the server. The browser does not save a readable password in local storage. The login form uses browser password-manager autocomplete fields.

## What is included

- Sign up with any valid email domain (Gmail, Outlook, iCloud, `@nlcsjeju.kr`, and other domains). There is no Gmail-only restriction.
- Chatty ID and password login. Every Chatty ID is globally unique (case-insensitive), including across different servers. For example, `Justin`, `justin` and `JUSTIN` are the same ID and cannot be registered by separate accounts. Display nicknames and server nicknames may be shared; passwords are case-sensitive.
- Recovery by email with a six-digit code, five-minute expiry, and limited attempts.
- Friend search by Chatty ID or nickname, friend requests, and 1-to-1 private messages.
- Create private servers, join with an invite code, and set a nickname that is shown only in that server.
- Live messages and a member list for the selected server.
- Unread message panel. Opening a conversation marks it read; a recently-read entry remains for up to ten minutes before disappearing.
- Automatic light/dark appearance using the browser's `prefers-color-scheme` setting.
- Profile status messages shown in friends and server member lists.
- Server roles: the server creator is Admin; trusted members can be assigned Editor; everyone else is a Member.
- Editor/Admin controls for promoting members to Editor, temporary timeouts, kicks, bans, server backgrounds, and custom server emoji. Editors can promote Members; only the Admin can remove another Editor role or unban an account.
- Moderation audit history and an Admin-only banned-account list with unban controls.
- Slash command autocomplete (`/`) and Chatty emoji autocomplete (`:`), including `/help`, `/me`, `/shrug`, `/nick`, `/status`, `/invite`, `/clear`, `/timeout`, `/unmute`, `/kick`, `/ban`, `/editor`, `/member`, and `/background`.
- Message attachments: PNG, JPG, GIF, WebP, PDF, TXT, CSV, ZIP, DOCX, XLSX and PPTX, up to 8 MB.
- Built-in animated Chatty emoji plus server-specific uploaded PNG/JPG/GIF/WebP emoji (up to 1 MB); GIF animation is preserved and custom emoji can be downloaded.

## Run it on your Mac

1. Install Node.js 22.13 or newer. Your existing Node 26 installation is suitable.
2. Open Terminal and move into the unzipped `chatty-app` folder. For example, if it is in Downloads:

   ```bash
   cd ~/Downloads/chatty-app
   ```

3. Install the dependencies:

   ```bash
   npm install
   ```

4. Copy the example settings file:

   ```bash
   cp .env.example .env
   ```

5. Open `.env` in a text editor. Generate a session secret by running `openssl rand -hex 32` in Terminal, then paste the result into `SESSION_SECRET`. Set your email sending settings too. Never send these credentials to anyone or place `.env` in a public repository.
6. Start Chatty:

   ```bash
   npm start
   ```

7. Run `npm run check` to check the server and browser JavaScript.
8. Open `http://localhost:3000` in Chrome. Keep the Terminal window running while you use the site.

## Set up real recovery emails

For local development, Chatty can send through a mail account you control using the SMTP settings in `.env`. Never use your normal email password; use an app password or an approved SMTP provider.

For a free Render deployment, use Brevo's transactional email HTTPS API instead. Render Free blocks outbound SMTP ports 25, 465 and 587, but Chatty can send through Brevo's HTTPS endpoint. A sender address must be registered and verified with the mail provider. Add `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, and optionally `BREVO_SENDER_NAME` to Render's private environment settings. Do not put the API key in GitHub or the browser.

A parent/guardian or the school's IT team should own and manage the email-sending account and its API key. Do not use school-managed email credentials unless the school has approved this use.

Until a mail provider is configured, account recovery, email changes and feedback email will not be available on the hosted app. The app does not display recovery codes as a workaround.

## Important limitations before sharing it with other people

- `localhost` is only reachable from your own computer. Other people cannot make accounts on your local copy. To use it with friends, it must be deployed to a server with HTTPS and persistent storage.
- Keep the `.env` file private. Never publish it or paste its contents into a chat.
- This is a working starter app, not a fully audited commercial service. Before public launch, add a privacy notice, account deletion, abuse reporting/moderation, backups, email verification at registration, stronger deployment monitoring, and a production session/security review.
- Servers are private by default and require an invite code. Only share codes with people you trust, and do not share personal information in chats.

## Theme behavior

The page uses the standard `prefers-color-scheme` browser signal. It follows the system/browser appearance preference when Chrome exposes it to websites. A Chrome toolbar theme can be separate from a website's color-scheme preference, so a theme forced only onto Chrome's browser chrome may not be detectable by a website.

## Profile, account, themes and support (added in this version)

- Hover over the profile icon at the bottom of the left navigation to open Your account, Settings, Theme, Help and feedback, Log out, and Log out of all accounts.
- Theme choices are Light, Dark, and Sync with system. The choice is saved in this browser. System mode uses the website's `prefers-color-scheme` setting; the browser's toolbar theme is not necessarily the same as the website theme.
- Settings supports nickname updates, verified email-address changes, the blocked-account list with unblock controls, and a local Enter-to-send preference.
- Blocking someone from a direct-message header removes the friendship and blocks further friend requests and direct messages between the accounts.
- Log out ends the current browser session. Log out of all accounts revokes the account's server-side sessions and disconnects that account's active chat sockets on other devices.
- Help and feedback includes an in-app usage and safety guide. Feedback is sent by the server to `CHATTY_ADMIN_EMAIL`, which defaults to `jhyang32@pupils.nlcsjeju.kr`. It uses the same SMTP settings as recovery email. If SMTP is not configured, the app reports that feedback cannot be sent; it does not pretend that an email was delivered.
- The home screen includes Discover communities. Newly created servers are private unless the owner selects the public/discoverable option.

## Bot protection

For local testing, Chatty includes an explicit human-confirmation checkbox, a hidden honeypot field, and server-side rate limits on login and registration. The checkbox alone is **not a strong CAPTCHA**. For a public deployment, create a Cloudflare Turnstile widget and set both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` in `.env`. The browser will display the Turnstile challenge and the server will verify its token with Cloudflare. Do not publish the secret key. If Turnstile keys are absent, Chatty deliberately stays in basic local-testing mode.

## Feedback email configuration

Set `CHATTY_ADMIN_EMAIL` in private hosting settings. On Render Free, also configure Brevo's HTTPS API with `BREVO_API_KEY` and a verified `BREVO_SENDER_EMAIL`. Feedback is rate-limited and includes the account's Chatty ID and reply-to email address so the administrator can respond. Do not include passwords, verification codes or other secrets in feedback messages.


## Server roles, commands, attachments and emoji

- The account that creates a server is its Admin automatically. Other members start as Members. An Admin or Editor can promote a Member to Editor. Editors can also promote Members, but only the Admin can demote another Editor or unban a user. The Admin role belongs to the server owner and is not assignable through the UI.
- Open a server and select the gear icon to manage members, choose a server background, upload custom emoji, review moderation actions, and (as Admin) unban accounts. Timed timeouts support 1 minute, 5 minutes, 10 minutes, 1 hour, and 24 hours. Kicks remove membership; bans also prevent the account from rejoining until the Admin unbans it.
- Type `/` in the message composer to see commands. Type `:` to see the Chatty emoji picker. The moderation commands accept a server nickname or Chatty ID, for example `/timeout @alex 10m` or `/editor @alex`.
- Use the paperclip to share supported files. Uploads are stored outside the public web folder and downloads require an authenticated user with access to that conversation. Images are previewed in chat; other files are downloaded as attachments.
- Custom server emoji are uploaded by Admins and Editors. PNG, JPG, GIF and WebP are supported; GIFs remain animated. Members can insert and download emoji from the emoji picker. Emoji shortcodes look like `:party_cat:`.
- Profile status messages can be set in Settings or with `/status Playing Minecraft`. They are visible to friends and members of servers you share.

## Updating an existing Chatty installation

1. Stop the current server with `Control + C` in its Terminal window.
2. Keep a backup of your existing `data` folder and `.env` file. Do not replace or delete them: they contain your accounts, chats, and private SMTP/session settings.
3. Replace the old project files with the new version, including `package.json`, `scripts/check.js`, `server.js`, and `public/index.html`.
4. Run `npm install` to add the new `multer` dependency and align the dependency list. Then run `npm run check`.
5. Run `npm start`. Chatty applies additive SQLite schema migrations at startup; it does not intentionally erase existing account or message data.

Uploads and custom emoji are stored under `data/uploads`. Include that directory in your regular private backups. Do not publish it as a static website directory.

This remains a starter application. Before allowing a wider school community to join, review file moderation and storage, add reporting workflows and retention controls, and deploy behind HTTPS with regular database/file backups.


## Deploy Chatty on the free Render + Supabase setup

The root `render.yaml` now describes a **Free** Render web service with no persistent disk. It keeps the existing SQLite app and uses Litestream to replicate the database to your private Supabase Storage bucket. Chat attachments and custom emoji also go into that bucket.

### Supabase setup

The connected Supabase project is named `chatter`. A private Storage bucket named `chatty-storage` has been created for database replicas and uploaded files.

1. Open the Supabase project and go to **Storage → Configuration → S3**.
2. Enable the S3 protocol and generate an S3 access key pair. Save the secret key immediately; Supabase only shows it once.
3. Copy the **Access Key ID** and **Secret Access Key** into Render's private environment variables. Keep them out of GitHub, this README, and chat messages.
4. The project region is `ap-northeast-1`. The endpoint is `https://bnwurvsyvgctmhtxhcle.supabase.co/storage/v1/s3`.

The bucket is private. Chatty uses the S3 credentials on the server only; the browser never receives them.

### Render setup

1. In Render, choose **New → Blueprint** and connect `jhyang32-dotcom/chatty`.
2. Review the Blueprint preview carefully. It must show **Free** and must not show a persistent disk or any paid add-on.
3. Add the S3 `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` from Supabase.
4. Add `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` from a Cloudflare Turnstile widget for the service hostname. Production login and registration intentionally remain unavailable without Turnstile.
5. Add `CHATTY_ADMIN_EMAIL`. To enable account recovery and feedback email, also add `BREVO_API_KEY` and a verified `BREVO_SENDER_EMAIL`. Keep every secret in Render's private environment settings.
6. Deploy and check `https://YOUR-SERVICE.onrender.com/health`. It should return JSON with `ok: true`.

### Free-tier limitations and data safety

- Render Free sleeps after 15 minutes without inbound traffic and can take about a minute to wake. Its filesystem is temporary, so the database is restored from Supabase Storage on startup. Do not expect a production-grade always-on service.
- Supabase Free includes 1 GB of Storage and 10 GB of bandwidth. Watch usage; large attachments and frequent restarts can use these limits.
- Supabase may pause a Free project after a week of low database activity. If the project is paused, the app's storage may be unavailable until the project is restored.
- Litestream replication is a backup mechanism, not a substitute for independent backups. A sudden restart can lose the most recent changes that have not yet replicated.
- Existing local accounts, messages and old files are **not automatically copied** to the hosted service. This deployment starts fresh unless a separate migration is performed.
- This is a hobby-project setup, not a school-approved production service. Before inviting a wider school community, get parent/guardian and school IT approval, and review privacy, reporting, moderation, retention and account-deletion requirements.
