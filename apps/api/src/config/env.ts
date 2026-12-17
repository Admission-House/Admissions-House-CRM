import { z } from 'zod';
import { parseFieldMap } from '../masters/college-api-rules.js';

const bool = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  /** Connection used by the API. It must be the restricted role (ah_app), never the owner. */
  DATABASE_URL: z.string().url(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(200).default(20),
  /** How long to wait for a database connection, in milliseconds. A database far away (another region) needs longer than one next door. */
  DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(15_000),
  /** Longest a single statement may run, in milliseconds. */
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).default(15_000),

  /** Browser origins allowed to call the API, comma separated. */
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:3000')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  /**
   * How many reverse proxies sit in front of the API. The real client IP, which the office
   * check depends on, is only trusted from that many hops. "0" means no proxy: use the socket IP.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  /** Largest request body in bytes. */
  BODY_LIMIT_BYTES: z.coerce.number().int().min(1024).default(1_048_576),

  /** Signs access tokens. At least 32 characters; keep it out of the repository. */
  JWT_ACCESS_SECRET: z.string().min(32, 'must be at least 32 characters'),
  /** Encrypts secrets kept in the database, such as telephony credentials. 64 hex characters; keep it out of the repository and back it up: without it those secrets cannot be read. */
  DATA_ENCRYPTION_KEY: z.string().regex(/^[0-9a-f]{64}$/, 'must be 64 hex characters (32 bytes)'),
  ACCESS_TOKEN_TTL_SEC: z.coerce.number().int().min(60).max(3600).default(900),
  /** A session ends this long after sign-in, whatever the activity. */
  SESSION_MAX_HOURS: z.coerce.number().int().min(1).max(72).default(12),

  /** Wrong passwords in a row before an account is locked, and for how long. */
  LOGIN_MAX_FAILURES: z.coerce.number().int().min(3).max(20).default(5),
  LOGIN_LOCK_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
  /** Sign-in attempts allowed from one address in ten minutes. */
  LOGIN_IP_MAX_ATTEMPTS: z.coerce.number().int().min(5).max(500).default(100),
  /**
   * What one signed-in user may do per minute: all requests together, and the expensive ones
   * (exports, imports, uploads, file downloads) among them. Counted in this process.
   */
  USER_RATE_PER_MIN: z.coerce.number().int().min(30).max(100_000).default(600),
  /** How long Admin and Super Admin queue counts may be reused, in seconds. 0 turns it off. Counsellors always get fresh counts. */
  QUEUE_COUNT_CACHE_SEC: z.coerce.number().int().min(0).max(60).default(5),
  HEAVY_RATE_PER_MIN: z.coerce.number().int().min(2).max(10_000).default(30),
  /** A GPS reading less precise than this (in metres) is not accepted for the office check. */
  GPS_MAX_ACCURACY_M: z.coerce.number().int().min(10).max(1000).default(150),

  /** How often the background sweep ends idle sessions, in seconds. 0 turns it off. */
  SWEEP_INTERVAL_SEC: z.coerce.number().int().min(0).max(3600).default(60),

  /** How often events that failed to become leads are tried again, in seconds. 0 turns it off. */
  INTAKE_RETRY_INTERVAL_SEC: z.coerce.number().int().min(0).max(3600).default(60),

  /** How often follow-up reminders are sent, in seconds. 0 turns it off. */
  FOLLOWUP_REMINDER_INTERVAL_SEC: z.coerce.number().int().min(0).max(3600).default(60),
  /** How often old technical records are cleared, in hours. 0 turns it off. */
  RETENTION_INTERVAL_HOURS: z.coerce.number().int().min(0).max(168).default(24),
  /** How many days sign-in attempts, finished website events and ended sessions are kept. */
  RETENTION_KEEP_DAYS: z.coerce.number().int().min(7).max(3650).default(90),
  IMPORT_INTERVAL_SEC: z.coerce.number().int().min(0).max(3600).default(30),

  /**
   * Refuse mobile sign-in by an Admin or Counsellor on a rooted (Android) or jailbroken (iOS) phone.
   * The phone's own check is not fully reliable and can wrongly flag a normal phone, so a company can
   * switch this off with BLOCK_ROOTED_DEVICES=false if that happens.
   */
  BLOCK_ROOTED_DEVICES: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),

  /** Live updates over a WebSocket (/api/v1/ws). Without them screens still refresh by themselves, a little later. */
  REALTIME_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  /** How often connections of sessions that have ended are closed, in seconds. */
  REALTIME_RECHECK_SEC: z.coerce.number().int().min(1).max(600).default(60),

  /** How often new notifications are sent to phones as alerts, in seconds. 0 turns phone alerts off. */
  PUSH_INTERVAL_SEC: z.coerce.number().int().min(0).max(3600).default(10),
  /** Who delivers the alerts. "expo" uses Expo's push service; "off" sends nothing. */
  PUSH_PROVIDER: z.enum(['expo', 'off']).default('expo'),
  /** How background work runs: on timers inside a server (interval), or when a scheduler calls /internal/jobs/<group> (cron, for Vercel). */
  JOBS_MODE: z.enum(['interval', 'cron']).default('interval'),
  /** The secret the scheduler sends. Vercel Cron sends the CRON_SECRET variable as a Bearer token. Needed when JOBS_MODE=cron. */
  CRON_SECRET: z.string().min(32).optional(),
  /** Only if "enhanced push security" is switched on for the project in the Expo dashboard. */
  EXPO_ACCESS_TOKEN: z.string().optional(),

  /** Where uploaded files are kept. "local" is a folder on the server; a cloud store is added behind the same interface. */
  STORAGE_DRIVER: z.enum(['local', 's3', 'blob']).default('local'),
  /** For STORAGE_DRIVER=blob: the read-write token of a private Vercel Blob store (the SDK also reads it from the environment by itself). */
  BLOB_READ_WRITE_TOKEN: z.string().min(1).optional(),
  /** The store a Vercel project is connected to; with it the SDK signs in by itself (OIDC), so no token is needed. */
  BLOB_STORE_ID: z.string().min(1).optional(),
  /** For STORAGE_DRIVER=s3: any S3-compatible store (AWS, MinIO, Cloudflare R2, DigitalOcean Spaces). */
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().default('auto'),
  /** Leave empty for AWS; set for other providers, for example https://<account>.r2.cloudflarestorage.com */
  S3_ENDPOINT: z.string().url().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool,
  STORAGE_DIR: z.string().min(1).default('./storage'),
  /** Address of a ClamAV daemon (clamd). When set, every uploaded document is scanned before it is kept. */
  CLAMAV_HOST: z.string().min(1).optional(),
  CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
  CLAMAV_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(15_000),
  /** Largest upload, in bytes. 2 MB, as agreed for documents. */
  MAX_UPLOAD_BYTES: z.coerce.number().int().min(1024).max(26_214_400).default(2_097_152),
  /** The biggest lead sheet one request may carry. The hosted version cannot take more than 4.5 MB in one request. */
  MAX_IMPORT_BYTES: z.coerce.number().int().min(1024).max(26_214_400).default(4_194_304),
  /** Largest call recording that will be downloaded from the provider, in bytes. */
  RECORDING_MAX_BYTES: z.coerce.number().int().min(1024).max(209_715_200).default(52_428_800),
  /** How often waiting recordings are downloaded, in seconds. 0 turns it off. */
  RECORDING_INTERVAL_SEC: z.coerce.number().int().min(0).max(3600).default(30),
  /** Allow plain http, other ports and private addresses for recordings. For tests and local development only. */
  RECORDING_ALLOW_INSECURE: bool,
  /** "log" keeps mail in memory and writes nothing out (development and tests); "smtp" sends it. Production must use smtp. */
  MAIL_DRIVER: z.enum(['log', 'smtp']).default('log'),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  /** true for port 465 (TLS from the start); false for STARTTLS on 587. */
  SMTP_SECURE: bool,
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  /** The From address of every email, for example "Admissions House <no-reply@admissionshouse.com>". */
  MAIL_FROM: z.string().default('Admissions House CRM <no-reply@localhost>'),
  /** Where the web CRM lives, used to build links in emails. */
  WEB_URL: z.string().url().default('http://localhost:3000'),
  /** How long a password reset link works, in minutes. */
  RESET_LINK_TTL_MIN: z.coerce.number().int().min(5).max(1440).default(30),
  /** How long a download link stays valid, in seconds. */
  FILE_LINK_TTL_SEC: z.coerce.number().int().min(30).max(3600).default(300),

  /** The college data provider's list endpoint. Leave out until the provider is chosen. */
  /**
   * Sending a lead to Universal AI University through its own API (a NoPaperForms data-porting address). The secret key is the college's, given to
   * this company; it lives only here, never in the code. The address can be left out: the one in the college's document is built in.
   */
  PARTNER_UAU_SECRET_KEY: z.string().min(8).optional(),
  PARTNER_UAU_URL: z.string().url().optional(),
  /** The same for CGC University, Mohali and for the Indian Institute of Forest Management (each college gave its own key). */
  PARTNER_CGC_SECRET_KEY: z.string().min(8).optional(),
  PARTNER_CGC_URL: z.string().url().optional(),
  PARTNER_IIFM_SECRET_KEY: z.string().min(8).optional(),
  PARTNER_IIFM_URL: z.string().url().optional(),
  /** Chandigarh University (LeadSquared): the token from its API document. The address is built in; the token is only here, never in the code. */
  PARTNER_CU_TOKEN: z.string().min(8).optional(),
  PARTNER_CU_URL: z.string().url().optional(),
  PARTNER_TIMEOUT_SEC: z.coerce.number().int().min(3).max(60).default(15),
  COLLEGE_API_URL: z.string().url().optional(),
  /** Agora project credentials for video counselling (console.agora.io). Leave empty to switch the feature off. */
  AGORA_APP_ID: z.string().trim().optional(),
  /** The project's App Certificate. Never sent to a browser; it only signs the short-lived join tokens. */
  AGORA_APP_CERTIFICATE: z.string().trim().optional(),
  /**
   * The most Agora "Standard minutes" to use in a calendar month. Agora's free package is 10,000; a video
   * call costs 8 of them for each minute (two people, 4 each), so the default of 9,000 is about 1,125
   * minutes of calls. When Agora's free minutes run out it stops the service rather than charging.
   * 0 means no limit.
   */
  // ------------------------------------------------------------------ recording (Agora Cloud Recording)
  /** From Agora Console > account menu > RESTful API Keys. Used by the server only, to start and stop recordings. */
  AGORA_CUSTOMER_ID: z.string().trim().optional(),
  AGORA_CUSTOMER_SECRET: z.string().trim().optional(),
  /** The Signing Secret of the Cloud Recording webhook made in the Agora Console. Notices without a matching signature are refused. */
  AGORA_WEBHOOK_SECRET: z.string().trim().optional(),
  /** The private bucket recordings are written to. Never public. */
  RECORDING_S3_BUCKET: z.string().trim().optional(),
  /** The bucket's AWS region name, such as ap-south-1. */
  RECORDING_S3_REGION: z.string().trim().optional(),
  /**
   * Agora's own number for that region (Agora docs, "region-vendor": for Amazon S3, AP_SOUTH_1 is 14). Left empty,
   * it is worked out from the region name for the regions Agora lists; set it if your region is not found.
   */
  RECORDING_AGORA_REGION_CODE: z.coerce.number().int().min(0).max(100).optional(),
  /** The key handed to Agora so it can write into the bucket. It should be allowed to add files and nothing else. */
  RECORDING_S3_UPLOAD_ACCESS_KEY_ID: z.string().trim().optional(),
  RECORDING_S3_UPLOAD_SECRET_ACCESS_KEY: z.string().trim().optional(),
  /** The key this server uses to list, read and delete recordings. It is never given to Agora or to a browser. */
  RECORDING_S3_ACCESS_KEY_ID: z.string().trim().optional(),
  RECORDING_S3_SECRET_ACCESS_KEY: z.string().trim().optional(),
  /** The recorder leaves a channel that has been empty this long, in seconds (Agora allows 5 to 2,592,000). */
  RECORDING_MAX_IDLE_SECONDS: z.coerce.number().int().min(5).max(3600).default(60),
  /** How long a call rings for a colleague before it counts as missed, in seconds. */
  COMMUNICATION_RING_SECONDS: z.coerce.number().int().min(10).max(120).default(45),
  /** How often ringing, lost connections, finished calls and meeting reminders are looked after, in seconds. 0 turns it off. */
  COMMUNICATION_SWEEP_SEC: z.coerce.number().int().min(0).max(300).default(15),
  /**
   * The most people to let into one session. Agora's guidance is up to 32 people sending sound at once in a
   * channel and 17 of them also sending video (docs.agora.io, "How many users can Agora RTC SDK support").
   * Confirm the figures for your account with Agora before raising them.
   */
  COMMUNICATION_MAX_VOICE_PEOPLE: z.coerce.number().int().min(2).max(100).default(32),
  COMMUNICATION_MAX_VIDEO_PEOPLE: z.coerce.number().int().min(2).max(100).default(17),
  VIDEO_MONTHLY_MINUTE_LIMIT: z.coerce.number().int().min(0).max(10_000_000).default(9_000),
  COLLEGE_API_KEY: z.string().optional(),
  /** The header that carries the key, and the word before it ("Bearer"). An empty scheme sends the key alone (for "x-api-key"). */
  COLLEGE_API_AUTH_HEADER: z.string().min(1).default('Authorization'),
  COLLEGE_API_AUTH_SCHEME: z.string().default('Bearer'),
  /** Where the list sits in the response, as a dotted path such as "data.colleges". Empty when the response is the list. */
  COLLEGE_API_ITEMS_PATH: z.string().optional(),
  /** JSON saying where each of our fields is in each item, for example {"college":"name","annualFee":"fees.annual"}. */
  COLLEGE_API_FIELD_MAP: z.string().optional(),
  COLLEGE_API_TIMEOUT_SEC: z.coerce.number().int().min(1).max(120).default(30),
  COLLEGE_API_MAX_BYTES: z.coerce.number().int().min(1024).max(52_428_800).default(10_485_760),

  ENABLE_API_DOCS: bool,
  /** Lets a monitoring tool read /api/v1/metrics, with this as a bearer token. Leave it out to switch the metrics off. */
  METRICS_TOKEN: z.string().min(16).max(200).optional(),
});

export type Env = z.infer<typeof schema>;

/** Reads and checks the environment once at start-up. A bad value stops the process with a clear message. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  const env = parsed.data;
  if (env.NODE_ENV === 'production' && /\/\/(postgres|admin|root)[:@]/.test(env.DATABASE_URL)) {
    throw new Error(
      'DATABASE_URL must use the restricted application role, not an owner or admin account',
    );
  }
  if (
    env.STORAGE_DRIVER === 's3' &&
    (!env.S3_BUCKET || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY)
  )
    throw new Error(
      'S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are required when STORAGE_DRIVER=s3',
    );
  if (env.STORAGE_DRIVER === 'blob' && !env.BLOB_READ_WRITE_TOKEN && !env.BLOB_STORE_ID)
    throw new Error('BLOB_READ_WRITE_TOKEN or BLOB_STORE_ID is required when STORAGE_DRIVER=blob');
  if (env.MAIL_DRIVER === 'smtp' && !env.SMTP_HOST)
    throw new Error('SMTP_HOST is required when MAIL_DRIVER=smtp');
  if (env.COLLEGE_API_URL) {
    if (env.NODE_ENV === 'production' && !env.COLLEGE_API_URL.startsWith('https://'))
      throw new Error('COLLEGE_API_URL must use https in production');
    parseFieldMap(env.COLLEGE_API_FIELD_MAP);
  }
  if (env.NODE_ENV === 'production' && env.MAIL_DRIVER !== 'smtp')
    throw new Error(
      'MAIL_DRIVER must be smtp in production, or password reset emails are never delivered',
    );
  return env;
}
