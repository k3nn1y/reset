import { createHash, randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
const env = process.env
export const config = {
  mongo: env.MONGO_URI || 'mongodb://127.0.0.1:27017/reset?replicaSet=rs0',
  port: Number(env.PORT || 3000),
  origin: env.WEB_ORIGIN || 'http://localhost:5173',
  secure: env.NODE_ENV === 'production',
  jwt: env.JWT_SECRET || randomBytes(32).toString('hex'),
  encryption: createHash('sha256').update(env.ENCRYPTION_KEY || 'reset-local-mock-only').digest(),
  paystack: env.PAYSTACK_TEST_SECRET,
  resend: env.RESEND_API_KEY,
  sender: env.EMAIL_FROM || 'onboarding@resend.dev',
  googleId: env.GOOGLE_CLIENT_ID,
  googleSecret: env.GOOGLE_CLIENT_SECRET,
  googleCallback: env.GOOGLE_CALLBACK,
  adminWrites: env.ADMIN_WRITES === 'true',
  capture: env.MOCK_MAIL_FILE || fileURLToPath(new URL('../../../.reset/mail.jsonl',import.meta.url))
}
if (config.paystack && !config.paystack.startsWith('sk_test_')) throw new Error('Paystack test keys only')
if (config.secure && (Buffer.byteLength(env.JWT_SECRET || '')<32 || Buffer.byteLength(env.ENCRYPTION_KEY || '')<32 || env.JWT_SECRET===env.ENCRYPTION_KEY)) {
  throw new Error('Production requires separate JWT_SECRET and ENCRYPTION_KEY values of at least 32 bytes each')
}
if (config.secure && !config.origin.startsWith('https://')) throw new Error('Production WEB_ORIGIN must use HTTPS')
if (config.googleId && (!config.googleSecret || !config.googleCallback || Buffer.byteLength(env.ENCRYPTION_KEY || '')<32)) {
  throw new Error('Google Calendar requires a client secret, callback URL and encryption key of at least 32 bytes')
}
