# Integration setup

Local defaults are mock deposit payment, file-captured email, and mock calendar status. Provider credentials enable each adapter independently. The credentialed paths require separate test verification.

## Paystack test mode

1. Create or sign in to a [Paystack account](https://dashboard.paystack.com/). Open **Settings → API Keys & Webhooks** and select the test credentials.
2. In the repository-root `.env`, populate `PAYSTACK_TEST_SECRET` with the test secret key beginning with `sk_test_`. Reset uses hosted checkout and needs only the secret key on the backend. Keep the test public key for any future client integration.
3. Leave `PAYSTACK_WEBHOOK_SECRET` blank for local return-and-verify testing. Set it only if you have created a **test** webhook signing secret and have an approved externally reachable HTTPS endpoint at `/api/v1/webhooks/paystack`.
4. Restart the API and worker. Book as a fictional customer and use [Paystack’s official test payment details](https://paystack.com/docs/payments/test-payments/) for success and decline. Check that checkout shows Test Mode, the currency is NGN, and the amount is 25% of the service total. Try leaving checkout and using **Cancel checkout** in Reset. An abandoned hold is released. A later successful charge is still checked and either safely confirmed or queued for a refund.
5. In an isolated writable admin session, cancel a paid test appointment then select **Refund test deposit**. Check that the status remains pending until the provider confirms the refund. Compare the reference, amount and final state with the Paystack test dashboard. Never retry an ambiguous refund dispatch manually until you have checked the provider record.

Reset verifies the status, test domain, reference, amount and currency server-side. Checkout creation reuses the reference and cached checkout URL and serializes initialization. The webhook accepts the timestamped raw-body signature when a signing secret is configured. Otherwise it uses the legacy raw-body signature with the test key. Local callbacks and status checks work without a publicly reachable webhook. Signed fixture tests cover the signature logic. A live webhook delivery still needs an approved endpoint.

[Paystack API keys](https://paystack.com/docs/developer-tools/api-keys/) · [Test pay details](https://paystack.com/docs/payments/test-payments/) · [Webhook signatures](https://paystack.com/docs/payments/webhooks/) · [Refund API](https://paystack.com/docs/api/refund/)

## Google Calendar

1. Create or choose a [Google Cloud project](https://console.cloud.google.com/) and enable **Google Calendar API**. Configure the Google Auth Platform consent screen in **Testing** and add your Google account as a test user.
2. Create an OAuth client with application type **Web application**. Add `http://localhost:5173/admin/integrations` as an authorized redirect URI. Keep the local UI on that exact origin while testing.
3. In the repository-root `.env` set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK=http://localhost:5173/admin/integrations` and a persistent random `ENCRYPTION_KEY` of at least 32 bytes. Generate a key value locally with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` and keep it private.
4. In Google Calendar, create a dedicated secondary calendar you own. Restart Reset, sign in as a writable administrator, open **Integrations**, connect, select the test calendar, and save. Only owned calendars are selectable. The requested scopes are `calendar.events.owned` and `calendar.calendarlist.readonly`.
5. Confirm a fictional booking, reschedule it, then cancel it. Verify the same event is updated, then removed. Queue sync again to check for duplicates. Revoke access from the test account to exercise reconnect handling. Booking remains available while calendar changes retry.

Selecting a calendar queues reconciliation for up to 500 upcoming records. Google edits do not block availability. Use the original dedicated test calendar to clean up leftover events before disconnecting or changing Google accounts. Disconnect queues token revocation. A previously synced event can be moved only while the connected account can still edit the original calendar. Google test-mode refresh tokens can expire, in which case reconnect from Admin.

[OAuth web-server flow](https://developers.google.com/identity/protocols/oauth2/web-server) · [Calendar scopes](https://developers.google.com/workspace/calendar/api/auth) · [Calendar event IDs](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert)

## Email

The worker supports local capture and Resend simulator mode. With no `RESEND_API_KEY`, local development writes messages to the ignored `.reset/mail.jsonl`. Set `MOCK_MAIL_FILE` to override that path. Captured test messages include private links for verification, password reset, and guest management. Keep the file local and use fictional records. Without a key in production, the worker suppresses email instead of writing local files.

### Set up Resend for testing

1. Create a [free Resend account](https://resend.com/pricing) and open [API Keys](https://resend.com/api-keys).
2. Create a key with **Sending access** and store it in the project-root `.env` as `RESEND_API_KEY`. Set `EMAIL_FROM=onboarding@resend.dev`. Keep the key out of chat, frontend configuration, and source control.
3. Run `npm run test:resend` to send three synthetic messages to Resend's delivered, bounced, and complained simulators. The command reports API acceptance and a message ID. Use that ID in the Resend Emails dashboard to inspect the simulated event.
4. Restart the worker to test application jobs. Use a simulator address as the account or appointment email. Use local capture when you need to open the generated links and complete account flows yourself.

The adapter allows only `delivered@resend.dev`, `bounced@resend.dev`, and `complained@resend.dev`. Other recipients are suppressed before any network request. Resend's test sender restricts sending to ordinary addresses without a verified domain. The worker records `accepted` when the provider returns an ID. The Resend dashboard shows subsequent event outcomes, and Reset does not currently ingest delivery webhooks. Webhook verification requires a separately approved public HTTPS endpoint.

Resend mode submits over HTTPS and records job status and the provider ID in MongoDB. It does not read or write the mock email file, so it works on an ephemeral application filesystem. MongoDB remains the durable dependency. For real email delivery, verify a studio-controlled domain and review the simulator-only policy before changing it.

[Resend test addresses](https://resend.com/docs/dashboard/emails/send-test-emails) · [API key permissions](https://resend.com/docs/dashboard/api-keys/introduction) · [Sending restrictions](https://resend.com/docs/api-reference/errors) · [Webhook setup](https://resend.com/features/webhooks)

The Contact form uses the same worker. Enter a fictional .test address and message on /contact. In Resend mode, look up the subject "Reset demo contact message" in the Resend dashboard. The worker sends to the delivered simulator, and the form confirms queueing. In local capture mode, inspect the captured message instead. The submitted address is never a recipient or reply-to address.

### Reminders and deployment

The API and worker use REMINDER_HOURS from the backend environment, defaulting to 24,2. Each appointment version and offset produces separate email and in-app reminder jobs. The worker skips reminders after the appointment or once they are too late to be useful. The catch-up grace period is 30 minutes for offsets up to two hours and two hours for longer offsets. Updated or cancelled appointments invalidate their old jobs. If Resend fails, in-app notifications are processed by independent jobs.

Production API command npm run start -w @reset/api. Worker command npm run worker -w @reset/api. Set NODE_ENV=production, supply independent JWT_SECRET and ENCRYPTION_KEY, configure HTTPS WEB_ORIGIN, and use an Atlas or other MongoDB replica-set URI. The API defaults to binding 0.0.0.0 in production and reads the assigned PORT. Use a same-origin frontend proxy and verify Secure, HttpOnly, SameSite Strict refresh cookies. Separate cross-site origins require a cookie and CSRF review before rollout.

Render free web services can suspend after inactivity and have an ephemeral filesystem. API wakeups are not a reliable reminder scheduler. A worker or approved scheduler must run and monitor due jobs independently before promising reminders. MongoDB stores bookings, payment state, jobs and in-app notifications. Production email never writes mock files. Recurring and overdue jobs remain subject to the worker and its configured grace period.
