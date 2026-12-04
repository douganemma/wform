# W-Form — setup and deployment

## Current deployment
- Cloudflare Worker API: `w-form-api`
- Worker URL: `https://w-form-api.edougan.workers.dev`
- D1 database: `wform-db` (already created and schema applied)
- Website assets are deployed by the GitHub Actions workflow after its Cloudflare credentials are added.
- The Worker currently has the API code and D1 binding. The React website is not yet published until the deployment workflow completes successfully.

## First-time deployment through GitHub Actions

1. Open the repository: https://github.com/douganemma/wform
2. Go to **Settings → Secrets and variables → Actions**.
3. Under **Repository secrets**, add:
   - `CLOUDFLARE_API_TOKEN` — create a Cloudflare API token with permission to edit Workers scripts and deploy Workers, and access the W-Form D1 database as required by Wrangler.
4. Under **Repository variables**, add:
   - `CLOUDFLARE_ACCOUNT_ID` — your Cloudflare account ID.
5. Open **Actions → Deploy W-Form to Cloudflare → Run workflow**. Wait for the job to finish successfully. Later pushes to the main branch will deploy automatically.
6. Do not add Meta or WhatsApp credentials to GitHub. Add those directly as encrypted Worker secrets in Cloudflare.

## Add WhatsApp secrets in Cloudflare

Open **Cloudflare Dashboard → Workers & Pages → w-form-api → Settings → Variables and Secrets → Add**. Choose **Secret** (not Plaintext) for each of these:

- `WA_ACCESS_TOKEN` — the permanent WhatsApp Cloud API system-user access token.
- `WA_VERIFY_TOKEN` — a random phrase you create. Use the exact same value in Meta's webhook verification field.
- `META_APP_SECRET` — the App Secret from Meta. Because the previous value was shared in a chat, regenerate/rotate it in Meta first, then paste the new value here.

Save each secret and redeploy the Worker if Cloudflare prompts you.

**Do not add these as secrets:** `WA_PHONE_NUMBER_ID`, `WA_BUSINESS_ACCOUNT_ID`, and `META_APP_ID` are identifiers already configured as non-secret Worker variables in `wrangler.jsonc`.

## Configure native W-Form administrator login

W-Form now uses its own email/password session for admin API requests. Before disabling the old Cloudflare Access application, add these **Worker secrets** in Cloudflare Dashboard → Workers & Pages → w-form-api → Settings → Variables and Secrets:

- `ADMIN_EMAIL` — the initial administrator email address.
- `ADMIN_PASSWORD` — a strong, unique initial administrator password (at least 14 characters recommended).
- `SESSION_SECRET` — a separate random secret of at least 32 bytes. Generate it locally with a password manager or a cryptographically secure generator. Never commit it to GitHub.

On the first request to `/api/auth/status` or `/api/auth/login`, W-Form creates the initial administrator in D1 using PBKDF2-HMAC-SHA-256 password hashing. The bootstrap credentials are not stored as plaintext in D1. Once an administrator exists, changing the bootstrap secrets does not overwrite the existing account.

The login endpoint issues an HttpOnly, Secure, SameSite=Strict cookie with a 12-hour expiry. Logout revokes the server-side session. Password reset and additional administrator management are not included in this first authentication release.

**Safe cutover:** deploy the new Worker and frontend, confirm that the login page appears and a valid login reaches the dashboard, then remove the old Cloudflare Access application/policy covering `whatsapp.edougan.com/api/admin/*`. Until that external Access policy is removed, it can still block the new native session before requests reach W-Form. Do not delete the Access application until the native login has been tested successfully.


## Configure Meta webhook

In Meta for Developers → your W-Form app → WhatsApp → Configuration:

- Callback URL: `https://w-form-api.edougan.workers.dev/webhooks/whatsapp`
- Verify token: the exact value you stored as `WA_VERIFY_TOKEN`.
- Subscribe to the `messages` webhook field.
- Make sure the app secret in Meta is the same newly rotated value stored as `META_APP_SECRET`.

Then send a test message to the connected WhatsApp Business phone number. The bot starts the first published form and asks for consent before collecting answers.

## Security reminders

- Never commit access tokens, app secrets, verify tokens or Cloudflare API tokens to GitHub.
- Do not paste secrets into chat. Enter them directly in Cloudflare's Secret fields.
- Restrict admin access with Cloudflare Access before using real registration data.
- Test the complete web and WhatsApp journeys before production use and review applicable privacy/data-protection requirements.

## Current product limitations

This is a working foundation, not yet a production-certified release. The following still need implementation or end-to-end testing:
- Dynamic public form rendering from the builder and per-form public routes (the current public preview is the starter form).
- WhatsApp form assignment/selection, approved template management, media/document intake, retry queueing and advanced opt-in management.
- Submission detail/edit screen, bulk deletion, role levels, audit-log viewer and retention/deletion tools.
- Full live tests of webhook events, Cloudflare Access, exports and real WhatsApp messaging.

## Data model

D1 tables: forms, form_fields, submissions, responses, conversations, wa_messages, wa_delivery_events and audit_log. Website and WhatsApp registrations share the forms and responses tables.
