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

## Set up real recovery emails with Gmail

Chatty sends mail from a sending account that you control. The address entered by a user can be on any domain; `EMAIL_USER` is only the address Chatty sends from.

1. Use a dedicated email account for Chatty rather than your everyday personal account.
2. Enable 2-Step Verification on that sending account, if the account and its administrator allow it.
3. Create an App Password for the mail program, if Google offers that option for the account.
4. Put the sending address in `EMAIL_USER`, and the App Password in `EMAIL_APP_PASSWORD` in `.env`.
5. Optionally set `EMAIL_FROM` to a display name using the same sending address. If you leave it blank, Chatty uses `EMAIL_USER`. Restart `npm start`.
6. Test account recovery with an email address you control.

Google-managed school accounts may restrict App Passwords or SMTP access. Do not try to work around a school administrator's restrictions. Ask a parent/guardian or the school's IT team to help choose an approved sending account or mail provider. Never use your normal Google password here. A production email service using verified-domain SMTP or OAuth 2.0 is usually a better long-term option than a personal Gmail account.

Until the mail settings are correctly configured, recovery requests show an email-configuration error. Chatty does not display the real recovery code in the website as a fallback.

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

Set `CHATTY_ADMIN_EMAIL` in `.env` locally or in the hosting provider's private environment settings. Configure `EMAIL_USER` and `EMAIL_APP_PASSWORD` or an approved SMTP provider, then restart the server. Feedback is rate-limited and includes the account's Chatty ID and reply-to email address so the administrator can respond. Do not include passwords, verification codes or other secrets in feedback messages.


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


## Deploy the full app with Render

The repository root includes a `render.yaml` Blueprint. It defines a Node.js web service that uses this folder as its root, starts with `npm start`, checks `/health`, binds to Render's public interface, and stores SQLite data and uploads under `/var/data`.

1. In Render, choose **New → Blueprint** and connect the `jhyang32-dotcom/chatty` GitHub repository.
2. Review the Blueprint preview before creating resources. It selects the **Starter** web-service plan and a **1 GB persistent disk**. Persistent disks require a paid service; check the current total and billing terms in Render before approving anything.
3. In the service environment settings, provide `EMAIL_USER` and `EMAIL_APP_PASSWORD` for an approved sending account. Set `CHATTY_ADMIN_EMAIL` to the admin inbox.
4. Create a Cloudflare Turnstile widget for the deployed hostname and set both `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`. Production login and sign-up deliberately fail closed until both are configured.
5. Review the generated `SESSION_SECRET` value. Render generates it through the Blueprint; keep it private.
6. Deploy and confirm that `https://YOUR-SERVICE.onrender.com/health` returns JSON with `ok: true`.

The service is intentionally configured for one instance because the current app uses SQLite on a single attached disk. It is suitable for an early small pilot, not a highly scaled school-wide service. Render persistent disks are available only on paid services, and files outside the disk mount are ephemeral. Do not remove or rename the disk after real users have created accounts.

**Existing local data is not migrated automatically.** A fresh hosted service starts with a new database. Do not upload your local `.env`, passwords, or private credentials to GitHub. If existing users/messages must be migrated, plan a secure database and upload migration separately before inviting people.
