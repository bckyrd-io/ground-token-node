/**
 * Backend Server - Ground Token Application
 *
 * Environment Variables:
 * - DATABASE_URL: full postgres:// URL; wins over the DB_* values below
 * - DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME: Database config
 * - DB_SSL: 'true' to require TLS (managed Postgres requires it)
 * - DB_CONNECT_ATTEMPTS: how hard to retry the initial connection (default 10)
 * - UPLOAD_DIR: where uploaded images are written (default ./uploads)
 * - PORT: Server port (default: 5000)
 * - NODE_ENV: Environment (development/production)
 * - SERVER_MODE: 'local' | 'online' — selects which .env file to load
 */

import bcrypt from 'bcryptjs';
import cors from 'cors';
import crypto from 'crypto';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import path from 'path';
import pg from 'pg';
import { fileURLToPath } from 'url';

const { Pool } = pg;

// ──────────────────────────────────────────────
// Environment loading — SERVER_MODE
// ──────────────────────────────────────────────
// Two files, so switching targets never means editing config:
//
//   backend/.env            offline / LAN defaults (always loaded, as the base)
//   backend/.env.production Render deployment    (loaded only when online)
//
// Pick the target with SERVER_MODE=online or the --mode=online flag. The flag
// exists because `SERVER_MODE=x npm run dev` is POSIX shell syntax and silently
// does the wrong thing in PowerShell / cmd on Windows.
//
// Precedence, highest first:
//   real environment variables  >  .env.production (online only)  >  .env
// dotenv never overwrites a variable that is already set, so load order *is*
// the precedence order.
const SERVER_MODE = (() => {
    const flag = process.argv.find((arg) => arg.startsWith('--mode='));
    const fromFlag = flag ? flag.slice('--mode='.length) : '';
    const raw = (process.env.SERVER_MODE || fromFlag || 'local').trim().toLowerCase();
    return raw === 'online' ? 'online' : 'local';
})();

if (SERVER_MODE === 'online') {
    const { error } = dotenv.config({ path: '.env.production' });
    if (error) {
        console.warn('[env] backend/.env.production not found — falling back to .env and real env vars.');
    }
}

// Base config. Anything the file above already set is left alone.
dotenv.config();

// PayChangu Configuration
const PAYCHANGU_SECRET_KEY = process.env.PAYCHANGU_SECRET_KEY || '';
const PAYCHANGU_BASE_URL = process.env.PAYCHANGU_BASE_URL || 'https://api.paychangu.com';
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || '';

// ──────────────────────────────────────────────
// Auth configuration
// ──────────────────────────────────────────────
// JWT_SECRET signs every access token. It MUST be set in production: a secret
// invented at boot would silently invalidate every token on each deploy (and
// on Render's free tier, on each cold start), and a predictable one lets
// anyone forge an admin token. Locally we fall back to a throwaway value so
// `npm run dev` still works out of the box.
const IS_PRODUCTION = (process.env.NODE_ENV || '').toLowerCase() === 'production';
const JWT_SECRET = process.env.JWT_SECRET || (IS_PRODUCTION ? '' : 'dev-only-insecure-secret');
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';

// bcrypt cost. 10 rounds ≈ 100ms/hash — comfortably fast for a login on a
// free-tier instance while staying well above the brute-force floor.
const BCRYPT_ROUNDS = (() => {
    const parsed = parseInt(process.env.BCRYPT_ROUNDS || '', 10);
    return Number.isFinite(parsed) && parsed >= 8 && parsed <= 15 ? parsed : 10;
})();

if (IS_PRODUCTION && !JWT_SECRET) {
    // Refuse to boot rather than run with a secret that changes every restart.
    throw new Error('JWT_SECRET must be set in production. Set it in the Render dashboard and redeploy.');
}

// SESSION_DURATION_MS: how long a play session lasts, from the moment a token is
// scanned. 5 minutes is a realistic slot for a kids' playground.
//
// Was hardcoded to 60s "for testing", which is fine on a laptop and useless in
// the field: a child gets kicked off a session mid-play, and it makes the whole
// app look broken. Overridable per environment so a demo can still use 60s
// without editing and rebuilding code.
const SESSION_DURATION_MS = (() => {
    const parsed = parseInt(process.env.SESSION_DURATION_MS || '', 10);
    if (!Number.isInteger(parsed) || parsed < 1) {
        return 5 * 60 * 1000;
    }
    return parsed;
})();

// HTTP_TIMEOUT_MS: Max time any outbound gateway request may take before we abort.
// Without this a stalled PayChangu call leaves the client's request hanging forever,
// which drains sockets and makes the server look dead.
const HTTP_TIMEOUT_MS = 15_000;

// fetchWithTimeout: fetch() with a hard deadline so no request can hang indefinitely
async function fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
    try {
        return await fetch(url, { ...init, signal: controller.signal });
    } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
            throw new Error(`Request to ${url} timed out after ${HTTP_TIMEOUT_MS}ms`);
        }
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

// PayChangu API helper function
async function initiatePayChanguPayment(params: {
    amount: number;
    mobile: string;
    provider: string;
    chargeId: string;
}) {
    const { amount, mobile, provider, chargeId } = params;

    let cleanMobile = mobile.replace(/\D/g, '');
    if (cleanMobile.startsWith('0')) cleanMobile = cleanMobile.substring(1);
    if (cleanMobile.startsWith('265')) cleanMobile = cleanMobile.substring(3);

    const operators = await fetchMobileMoneyOperators();
    console.log('[PayChangu] Available operators:', operators.map(o => ({ name: o.name, ref_id: o.ref_id })));

    const providerLower = provider.toLowerCase();
    const operator = operators.find(op =>
        op.name.toLowerCase().includes(providerLower) ||
        providerLower.includes(op.name.toLowerCase().replace(' ', ''))
    );

    if (!operator) {
        throw new Error(`Mobile money operator not found for provider: ${provider}. Available: ${operators.map(o => o.name).join(', ')}`);
    }

    console.log(`[PayChangu] Using operator: ${operator.name} (${operator.ref_id})`);

    const response = await fetchWithTimeout(`${PAYCHANGU_BASE_URL}/mobile-money/payments/initialize`, {
        method: 'POST',
        headers: {
            'Accept': 'application/json',
            'Authorization': `Bearer ${PAYCHANGU_SECRET_KEY}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            amount: amount.toString(),
            mobile: cleanMobile,
            mobile_money_operator_ref_id: operator.ref_id,
            charge_id: chargeId,
        }),
    });

    if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`PayChangu API error: ${response.status} - ${errorText}`);
    }

    return await response.json();
}

async function fetchMobileMoneyOperators(): Promise<Array<{ ref_id: string; name: string; country: string }>> {
    try {
        const response = await fetchWithTimeout(`${PAYCHANGU_BASE_URL}/mobile-money`, {
            method: 'GET',
            headers: {
                'Accept': 'application/json',
                'Authorization': `Bearer ${PAYCHANGU_SECRET_KEY}`,
            },
        });

        if (!response.ok) {
            console.error('[PayChangu] Failed to fetch operators:', response.status);
            return [];
        }

        const data = await response.json();
        return data.data || [];
    } catch (error) {
        console.error('[PayChangu] Error fetching operators:', error);
        return [];
    }
}

async function verifyPayChanguPayment(chargeId: string) {
    const response = await fetchWithTimeout(`${PAYCHANGU_BASE_URL}/mobile-money/payments/${chargeId}/verify`, {
        method: 'GET',
        headers: {
            'Accept': 'application/json',
            'Authorization': `Bearer ${PAYCHANGU_SECRET_KEY}`,
        },
    });

    if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`PayChangu verification error: ${response.status} - ${errorText}`);
    }

    return await response.json();
}

const app = express();
// process.env values are always strings — parse and validate instead of passing
// a raw string (or a bad value) into app.listen().
const PORT = (() => {
    const parsed = parseInt(process.env.PORT || '5000', 10);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        console.error(`Invalid PORT "${process.env.PORT}" — falling back to 5000`);
        return 5000;
    }
    return parsed;
})();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Uploaded images are written to the local filesystem, so they live for exactly
// as long as the filesystem does. On Render that means they vanish on every
// redeploy. Set UPLOAD_DIR to a mounted persistent disk when that stops being
// acceptable — nothing else has to change.
const UPLOAD_DIR = process.env.UPLOAD_DIR
    ? path.resolve(process.env.UPLOAD_DIR)
    : path.join(__dirname, 'uploads');

// Create it before the server ever accepts a request. express.static() cannot
// create the directory it serves, so on a fresh checkout every /uploads/*
// request would 404 until some admin happened to upload an image first.
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// File upload configuration
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, UPLOAD_DIR);
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
        cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
    },
});

const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const allowedTypes = /jpeg|jpg|png|gif|webp/;
        const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
        const mimetype = allowedTypes.test(file.mimetype);
        if (mimetype || extname) return cb(null, true);
        cb(new Error('Only image files are allowed'));
    },
});

// ──────────────────────────────────────────────
// PostgreSQL Pool
// ──────────────────────────────────────────────
let pool: pg.Pool;

// Managed Postgres (Supabase here) rejects plaintext connections, so TLS is
// mandatory in online mode and pointless on a local socket. Gate it instead of
// hardcoding it — the local dev Postgres has no certificate to negotiate.
const DB_SSL = process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined;

// Render's free tier spins a cold instance up from scratch, and Postgres is
// frequently not accepting connections yet when our first query lands. Retry
// generously before giving up, or the deploy fails on a race.
const DB_CONNECT_MAX_ATTEMPTS = (() => {
    const parsed = parseInt(process.env.DB_CONNECT_ATTEMPTS || '10', 10);
    if (!Number.isInteger(parsed) || parsed < 1) {
        console.warn(`Invalid DB_CONNECT_ATTEMPTS "${process.env.DB_CONNECT_ATTEMPTS}" — using 10`);
        return 10;
    }
    return parsed;
})();

async function initializeDatabase(attempt = 1, maxAttempts = DB_CONNECT_MAX_ATTEMPTS): Promise<boolean> {
    if (!pool) {
        // DATABASE_URL wins when present, because that is what Render injects
        // from the Blueprint and what managed platforms hand you in the
        // dashboard. The individual DB_* variables stay supported for local
        // work. Both paths must agree, or the app connects somewhere different
        // from the migration script and you get a mysteriously empty database.
        const connectionString = process.env.DATABASE_URL;
        const connection = connectionString
            ? { connectionString }
            : {
                  host: process.env.DB_HOST || 'localhost',
                  port: parseInt(process.env.DB_PORT || '5432'),
                  user: process.env.DB_USER || 'postgres',
                  password: process.env.DB_PASSWORD || 'postgres',
                  database: process.env.DB_NAME || 'db_ground_token',
              };

        pool = new Pool({
            ...connection,
            ssl: DB_SSL,
            max: 10,
            connectionTimeoutMillis: 5_000,
            idleTimeoutMillis: 30_000,
            allowExitOnIdle: false,
        });

        // CRITICAL: Pool is an EventEmitter. When an *idle* client hits a network
        // error Postgres emits 'error'; with no listener Node throws an uncaught
        // exception and the whole process dies with no useful log line.
        pool.on('error', (err) => {
            console.error('[DB] Idle client error (pool will recover):', err.message);
        });
    }

    try {
        await pool.query('SELECT 1');
        console.log('✓ Database connected successfully');
        return true;
    } catch (error) {
        const err = error as { message?: string; code?: string };
        console.error(
            `✗ Database connection failed (attempt ${attempt}/${maxAttempts}):`,
            err.code || err.message
        );

        if (attempt >= maxAttempts) {
            console.error(`Giving up on database after ${maxAttempts} attempts.`);
            console.error(
                process.env.DATABASE_URL
                    ? 'Check DATABASE_URL on the service (Render -> your service -> Environment).'
                    : `Check DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME in backend/.env${SERVER_MODE === 'online' ? '.production' : ''}`
            );
            return false;
        }

        // Postgres often needs a few seconds longer than the app to come up.
        // Retry with linear backoff instead of exiting on the first miss.
        const delayMs = Math.min(1000 * attempt, 5000);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        return initializeDatabase(attempt + 1, maxAttempts);
    }
}

// Convenience wrapper — returns rows array directly
async function query(sql: string, params?: any[]) {
    const result = await pool.query(sql, params);
    return result.rows;
}

// ──────────────────────────────────────────────
// M1 schema: providers, activation keys, customer identity
// ──────────────────────────────────────────────
// This runs at every boot, idempotently. That is deliberate: `schema.sql` is a
// pg_dump and `db:migrate` refuses to run over an existing database, so the only
// safe way to add columns to a live database without destroying it is to
// upgrade in place here.
let defaultProviderId: number | null = null;

/** Short, human-readable venue code customers type or scan (e.g. GROU4F2A). */
const makeProviderCode = (name: string): string => {
    const base =
        String(name || 'venue')
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, '')
            .slice(0, 4) || 'VENU';
    return `${base}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
};

async function ensureM1Schema(): Promise<void> {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS providers (
            id serial PRIMARY KEY,
            name varchar(120) NOT NULL,
            slug varchar(140) NOT NULL UNIQUE,
            description text,
            logo varchar(255),
            "coverImage" varchar(255),
            "primaryColor" varchar(20) NOT NULL DEFAULT '#00c951',
            "welcomeMessage" text,
            category varchar(80),
            email varchar(255),
            phone varchar(20),
            address text,
            "openingHours" varchar(255),
            "paymentConfig" text,
            "isActive" boolean NOT NULL DEFAULT true,
            "createdAt" timestamp NOT NULL DEFAULT now(),
            "updatedAt" timestamp NOT NULL DEFAULT now()
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS provider_keys (
            id serial PRIMARY KEY,
            key varchar(64) NOT NULL UNIQUE,
            label varchar(120),
            type varchar(20) NOT NULL DEFAULT 'live',
            "maxUses" integer,
            uses integer NOT NULL DEFAULT 0,
            "expiresAt" timestamp,
            "isActive" boolean NOT NULL DEFAULT true,
            "createdAt" timestamp NOT NULL DEFAULT now()
        )
    `);

    // Columns that older databases do not have.
    await pool.query(`ALTER TABLE providers ADD COLUMN IF NOT EXISTS "openingHours" varchar(255)`);
    await pool.query(`ALTER TABLE providers ADD COLUMN IF NOT EXISTS "paymentConfig" text`);
    // Human-friendly venue code customers type or scan to bind to this provider.
    await pool.query(`ALTER TABLE providers ADD COLUMN IF NOT EXISTS code varchar(12)`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS "providerId" integer`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS "installId" varchar(64)`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS "hasPassword" boolean NOT NULL DEFAULT true`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS preferences text`);
    await pool.query(`ALTER TABLE activities ADD COLUMN IF NOT EXISTS "providerId" integer`);

    // `installId` is not a credential, but it must be unique so two retries of
    // the same anonymous sign-up cannot create two accounts.
    await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS users_install_id_key
        ON users ("installId") WHERE "installId" IS NOT NULL
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS users_provider_id_idx ON users ("providerId")`);
    await pool.query(`CREATE INDEX IF NOT EXISTS activities_provider_id_idx ON activities ("providerId")`);

    // The app always needs at least one provider to brand itself with, and the
    // legacy install (single-venue) must keep working without a migration step.
    const existing = await query(`SELECT id FROM providers ORDER BY id LIMIT 1`);
    if (existing.length > 0) {
        defaultProviderId = Number(existing[0].id);
    } else {
        const created = await query(
            `INSERT INTO providers (name, slug, code, "primaryColor", "welcomeMessage")
             VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [
                'Ground Token',
                'ground-token',
                makeProviderCode('Ground Token'),
                '#00c951',
                'Welcome! Choose how you will use Ground Token.',
            ]
        );
        defaultProviderId = Number(created[0].id);
        console.log(`✓ Provider: created default provider #${defaultProviderId}`);
    }

    // Give older providers a venue code so customers can link to them.
    const missingCodes = await query(`SELECT id, name FROM providers WHERE code IS NULL OR code = ''`);
    for (const row of missingCodes) {
        let code = makeProviderCode(row.name);
        for (let attempt = 0; attempt < 5; attempt += 1) {
            try {
                await query(`UPDATE providers SET code = $1 WHERE id = $2`, [code, row.id]);
                break;
            } catch (error: any) {
                if (error?.code !== '23505') throw error;
                code = makeProviderCode(row.name);
            }
        }
    }
    await pool.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS providers_code_unique ON providers (code) WHERE code IS NOT NULL`
    );

    // Adopt pre-M1 rows into the default provider so existing logins, tokens and
    // activities stay visible instead of disappearing behind a tenant filter.
    const adoptedUsers = await pool.query(
        `UPDATE users SET "providerId" = $1 WHERE "providerId" IS NULL`,
        [defaultProviderId]
    );
    const adoptedActivities = await pool.query(
        `UPDATE activities SET "providerId" = $1 WHERE "providerId" IS NULL`,
        [defaultProviderId]
    );
    if ((adoptedUsers.rowCount ?? 0) > 0 || (adoptedActivities.rowCount ?? 0) > 0) {
        console.log(
            `✓ Provider: adopted ${adoptedUsers.rowCount ?? 0} user(s), ${adoptedActivities.rowCount ?? 0} activit(ies) into default provider`
        );
    }
}

const parseCoordinate = (value: unknown, type: 'latitude' | 'longitude'): number | null => {
    if (value === undefined || value === null || value === '') {
        return null;
    }

    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
        throw new Error(`Invalid ${type}.`);
    }

    if (type === 'latitude' && (parsed < -90 || parsed > 90)) {
        throw new Error('Latitude must be between -90 and 90.');
    }

    if (type === 'longitude' && (parsed < -180 || parsed > 180)) {
        throw new Error('Longitude must be between -180 and 180.');
    }

    return parsed;
};

// ──────────────────────────────────────────────
// Auth helpers
// ──────────────────────────────────────────────

type AuthPayload = {
    userId: string;
    role: string;
    providerId: string | null;
};

declare global {
    namespace Express {
        interface Request {
            /** Populated by `requireAuth`. Never trust anything from the body instead of this. */
            auth?: AuthPayload;
            /** Raw request bytes, kept for webhook signature verification. */
            rawBody?: Buffer;
        }
    }
}

/** bcrypt prefixes its own output with `$2a$` / `$2b$`; anything else is legacy plaintext. */
const isHashedPassword = (value: string): boolean => /^\$2[aby]\$/.test(value || '');

const hashPassword = async (plain: string): Promise<string> => bcrypt.hash(plain, BCRYPT_ROUNDS);

/**
 * Compare a candidate password against the stored value.
 *
 * Rows created before this release hold plaintext. We still accept those — but
 * only to upgrade them: the caller re-hashes immediately after a successful
 * legacy compare, so the plaintext disappears on first login rather than
 * lingering until someone remembers to run a migration.
 */
const verifyPassword = async (plain: string, stored: string): Promise<boolean> => {
    if (!stored) return false;
    if (isHashedPassword(stored)) return bcrypt.compare(plain, stored);
    return plain === stored;
};

const signToken = (payload: AuthPayload): string =>
    jwt.sign(
        { sub: payload.userId, userId: payload.userId, role: payload.role, providerId: payload.providerId },
        JWT_SECRET,
        { expiresIn: JWT_EXPIRES_IN } as jwt.SignOptions
    );

/**
 * Establish `req.auth` from the Authorization header.
 * Returns true when the caller is authenticated, having already sent the
 * 401 response otherwise. Safe to call more than once per request.
 */
const attachAuth = (req: express.Request, res: express.Response): boolean => {
    if (req.auth) return true;

    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
        res.status(401).json({ error: 'Authentication required' });
        return false;
    }

    try {
        const decoded = jwt.verify(header.slice(7), JWT_SECRET) as jwt.JwtPayload;
        const userId = decoded.sub ?? decoded.userId;
        if (!userId) {
            res.status(401).json({ error: 'Invalid token' });
            return false;
        }

        req.auth = {
            userId: String(userId),
            role: String(decoded.role || 'visitor'),
            providerId: decoded.providerId ? String(decoded.providerId) : null,
        };
        return true;
    } catch {
        res.status(401).json({ error: 'Invalid or expired token' });
        return false;
    }
};

/** Reject the request unless a valid Bearer token is present. */
const requireAuth: express.RequestHandler = (req, res, next) => {
    if (attachAuth(req, res)) next();
};

/** Populate `req.auth` when a valid Bearer token is present; ignore missing/invalid on public routes. */
const optionalAuth = (req: express.Request): void => {
    if (req.auth) return;
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return;
    try {
        const decoded = jwt.verify(header.slice(7), JWT_SECRET) as jwt.JwtPayload;
        const userId = decoded.sub ?? decoded.userId;
        if (!userId) return;
        req.auth = {
            userId: String(userId),
            role: String(decoded.role || 'visitor'),
            providerId: decoded.providerId ? String(decoded.providerId) : null,
        };
    } catch {
        // Public route fallback
    }
};

/** Resolve the tenant providerId from auth context, optional query param, or default provider. */
const getScopeProviderId = (req: express.Request): number | null => {
    optionalAuth(req);
    if (req.auth?.providerId) {
        const n = Number(req.auth.providerId);
        if (Number.isInteger(n) && n > 0) return n;
    }
    const q = req.query.providerId;
    if (q !== undefined) {
        const n = Number(q);
        if (Number.isInteger(n) && n > 0) return n;
    }
    return defaultProviderId;
};

/**
 * Role gate. Self-sufficient: it authenticates first, so it is correct with or
 * without a preceding `requireAuth` — which is what stops an admin route from
 * quietly returning 401 for a perfectly valid token.
 */
const requireRole =
    (...roles: string[]): express.RequestHandler =>
    (req, res, next) => {
        if (!attachAuth(req, res)) return;
        if (!roles.includes(req.auth!.role)) {
            res.status(403).json({ error: 'You do not have permission to do that' });
            return;
        }
        next();
    };

app.disable('x-powered-by');
app.set('trust proxy', true);

// CORS: the Android app is a native client and sends no Origin header, so this
// only governs browsers. Locking it down means an attacker's web page cannot
// make authenticated calls to the API from a victim's browser. Origins are
// opt-in via CORS_ORIGINS (comma-separated); with none configured, browser
// cross-origin requests simply get no CORS headers and are blocked by the
// browser, while native clients are unaffected.
const CORS_ORIGINS = (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

app.use(cors({ origin: CORS_ORIGINS }));
// `verify` keeps the exact bytes PayChangu signed. Re-serializing the parsed
// body would produce different whitespace and the HMAC would never match.
app.use(express.json({
    verify: (req, _res, buf) => {
        // Express types this callback's `req` as a bare IncomingMessage.
        (req as unknown as express.Request).rawBody = buf;
    },
}));
app.use(express.urlencoded({ extended: true }));
app.use('/uploads', express.static(UPLOAD_DIR));

// Request logging — without this a hung request is invisible from the outside,
// which is exactly why the server "looks dead".
app.use((req, res, next) => {
    const startedAt = process.hrtime.bigint();
    res.on('finish', () => {
        const ms = Number(process.hrtime.bigint() - startedAt) / 1e6;
        const flag = res.statusCode >= 500 ? '[5xx]' : res.statusCode >= 400 ? '[4xx]' : '[ok]';
        console.log(`${flag} ${res.statusCode} ${ms.toFixed(0)}ms ${req.method} ${req.originalUrl}`);
    });
    res.on('close', () => {
        if (!res.writableEnded) {
            console.log(`[abort] client disconnected before response: ${req.method} ${req.originalUrl}`);
        }
    });
    next();
});

// ──────────────────────────────────────────────
// Routes
// ──────────────────────────────────────────────

// Liveness: process is up and the event loop is turning. Never touches the DB.
app.get('/ping', (_req, res) => {
    res.json({ status: 'ok', uptime: Math.round(process.uptime()), timestamp: new Date().toISOString() });
});

// Readiness: process is up AND the database answers. Returns 503 when degraded so
// a load balancer / uptime check can actually detect a half-dead server.
app.get('/api/health', async (_req, res) => {
    let dbOk = false;
    let dbLatencyMs: number | null = null;

    if (pool) {
        const startedAt = process.hrtime.bigint();
        try {
            await pool.query('SELECT 1');
            dbOk = true;
            dbLatencyMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
        } catch (error) {
            dbLatencyMs = null;
            console.error('[Health] DB check failed:', (error as Error).message);
        }
    }

    res.status(dbOk ? 200 : 503).json({
        status: dbOk ? 'OK' : 'DEGRADED',
        uptime: Math.round(process.uptime()),
        timestamp: new Date().toISOString(),
        database: { connected: dbOk, latencyMs: dbLatencyMs === null ? null : Math.round(dbLatencyMs) },
        memory: { rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024) },
    });
});

app.get('/api/test-upload', (req, res) => {
    const uploadPath = path.join(__dirname, 'uploads');
    if (fs.existsSync(uploadPath)) {
        res.json({ uploadPath, exists: true, files: fs.readdirSync(uploadPath) });
    } else {
        res.json({ uploadPath, exists: false, message: 'Upload directory does not exist' });
    }
});

app.get('/api/time', (_req, res) => {
    res.json({ timestamp: Date.now(), iso: new Date().toISOString() });
});

// Fetch all activities (scoped to caller's or requested provider)
app.get('/api/activities', async (req, res) => {
    try {
        const providerId = getScopeProviderId(req);
        const activities = providerId
            ? await query('SELECT * FROM activities WHERE "isActive" = true AND "providerId" = $1', [providerId])
            : await query('SELECT * FROM activities WHERE "isActive" = true');

        const formattedActivities = activities.map(a => ({
            id: a.id,
            name: a.name,
            description: a.description,
            type: a.type || 'play',
            price: a.price,
            currentOccupancy: a.currentOccupancy,
            capacity: a.capacity,
            image: a.image,
            isCapacityControlOpen: a.isCapacityControlOpen,
            latitude: a.latitude !== null ? Number(a.latitude) : null,
            longitude: a.longitude !== null ? Number(a.longitude) : null,
        }));

        res.json(formattedActivities);
    } catch (error) {
        console.error('Error fetching activities:', error);
        res.status(500).json({ error: 'Failed to fetch activities' });
    }
});

// Fetch specific activity by ID
app.get('/api/activities/:id', async (req, res) => {
    try {
        const { id } = req.params;
        optionalAuth(req);
        const providerId = req.auth?.providerId ? Number(req.auth.providerId) : null;
        const activities = providerId
            ? await query('SELECT * FROM activities WHERE id = $1 AND "isActive" = true AND "providerId" = $2', [id, providerId])
            : await query('SELECT * FROM activities WHERE id = $1 AND "isActive" = true', [id]);

        if (activities.length === 0) return res.status(404).json({ error: 'Activity not found' });

        const a = activities[0];
        res.json({
            id: a.id,
            name: a.name,
            type: a.type || 'play',
            price: a.price,
            capacity: a.capacity,
            currentOccupancy: a.currentOccupancy,
            isCapacityControlOpen: a.isCapacityControlOpen,
            rating: a.rating,
            reviewCount: a.reviewCount,
            description: a.description,
            image: a.image,
            safetyRules: a.safetyRules ? JSON.parse(a.safetyRules) : [],
            latitude: a.latitude !== null ? Number(a.latitude) : null,
            longitude: a.longitude !== null ? Number(a.longitude) : null,
        });
    } catch (error) {
        console.error('Error fetching activity detail:', error);
        res.status(500).json({ error: 'Failed to fetch activity details' });
    }
});

// Admin: all activities with capacity info (scoped to provider)
app.get('/api/admin/activities', requireRole('admin', 'staff'), async (req, res) => {
    try {
        const providerId = req.auth?.providerId ? Number(req.auth.providerId) : defaultProviderId;
        const activities = providerId
            ? await query('SELECT * FROM activities WHERE "isActive" = true AND "providerId" = $1', [providerId])
            : await query('SELECT * FROM activities WHERE "isActive" = true');

        res.json(activities.map(a => ({
            id: a.id,
            name: a.name,
            type: a.type || 'play',
            capacity: `${a.currentOccupancy}/${a.capacity}`,
            percent: Number(a.capacity) > 0 ? (a.currentOccupancy / a.capacity) * 100 : 0,
            image: a.image,
            latitude: a.latitude !== null ? Number(a.latitude) : null,
            longitude: a.longitude !== null ? Number(a.longitude) : null,
        })));
    } catch (error) {
        console.error('Error fetching admin activities:', error);
        res.status(500).json({ error: 'Failed to fetch admin activities' });
    }
});

app.get('/api/locations', async (req, res) => {
    try {
        const providerId = getScopeProviderId(req);
        const activities = providerId
            ? await query('SELECT * FROM activities WHERE "isActive" = true AND "providerId" = $1', [providerId])
            : await query('SELECT * FROM activities WHERE "isActive" = true');
        const locations = activities
            .filter(a => a.latitude !== null && a.longitude !== null)
            .map(a => ({
                id: a.id,
                name: a.name,
                latitude: Number(a.latitude),
                longitude: Number(a.longitude),
                image: a.image,
                currentOccupancy: a.currentOccupancy,
                capacity: a.capacity,
                status: Number(a.currentOccupancy) >= Number(a.capacity) ? 'Occupied' : 'Available',
            }));
        res.json(locations);
    } catch (error) {
        console.error('Error fetching locations:', error);
        res.status(500).json({ error: 'Failed to fetch locations' });
    }
});

// Auto-queue processor
async function processAutoQueue() {
    try {
        const activities = await query('SELECT id, capacity FROM activities WHERE "isActive" = true');

        for (const act of activities) {
            // Expire timed-out in_use tokens
            await pool.query(
                `UPDATE tokens
                 SET status = 'completed'
                 WHERE "activityId" = $1
                   AND status = 'in_use'
                   AND "usedAt" + ($2 || ' milliseconds')::interval < NOW()`,
                [act.id, SESSION_DURATION_MS]
            );

            // Count active occupancy (in_use + ready)
            const activeRows = await query(
                `SELECT COUNT(*) AS cnt FROM tokens
                 WHERE "activityId" = $1 AND (status = 'in_use' OR status = 'ready')`,
                [act.id]
            );
            const activeCount = Number(activeRows[0].cnt);
            const availableSpots = act.capacity - activeCount;

            if (availableSpots > 0) {
                const queueRows = await query(
                    `SELECT id FROM tokens
                     WHERE "activityId" = $1 AND status = 'queue'
                     ORDER BY "createdAt" ASC
                     LIMIT $2`,
                    [act.id, availableSpots]
                );

                if (queueRows.length > 0) {
                    const ids = queueRows.map(r => r.id);
                    await pool.query(
                        `UPDATE tokens SET status = 'ready' WHERE id = ANY($1::int[])`,
                        [ids]
                    );
                }
            }

            // Refresh occupancy count
            const newActiveRows = await query(
                `SELECT COUNT(*) AS cnt FROM tokens
                 WHERE "activityId" = $1 AND (status = 'in_use' OR status = 'ready')`,
                [act.id]
            );
            await pool.query(
                `UPDATE activities SET "currentOccupancy" = $1 WHERE id = $2`,
                [Number(newActiveRows[0].cnt), act.id]
            );
        }
    } catch (err) {
        console.error('Error processing auto queue:', err);
    }
}

// Fetch tokens.
// Visitors may only ever read their own tokens — the user id comes from the
// token, not the query string, so a visitor cannot enumerate anyone else's.
// Staff and admins may pass ?userId= to inspect a specific account.
app.get('/api/tokens', requireAuth, async (req, res) => {
    try {
        await processAutoQueue();
        const auth = req.auth!;
        const isStaff = auth.role === 'admin' || auth.role === 'staff';
        const targetUserId = isStaff ? (req.query.userId as string | undefined) : auth.userId;
        const providerId = auth.providerId ? Number(auth.providerId) : defaultProviderId;

        const allTokens = providerId
            ? await query(`
                SELECT t.*, COALESCE(a.name, 'Unknown Activity') AS "activityName",
                       COALESCE(a.type, 'play') AS "activityType", u.username
                FROM tokens t
                LEFT JOIN activities a ON t."activityId" = a.id
                JOIN users u ON t."userId" = u.id
                WHERE COALESCE(a."providerId", u."providerId") = $1
                ORDER BY t."createdAt" ASC
            `, [providerId])
            : await query(`
                SELECT t.*, COALESCE(a.name, 'Unknown Activity') AS "activityName",
                       COALESCE(a.type, 'play') AS "activityType", u.username
                FROM tokens t
                LEFT JOIN activities a ON t."activityId" = a.id
                JOIN users u ON t."userId" = u.id
                ORDER BY t."createdAt" ASC
            `);

        const queuePositions: Record<string, number> = {};
        const tokensWithPositions = allTokens.map(token => {
            let qPos: string | null = null;
            if (token.status === 'queue') {
                queuePositions[token.activityId] = (queuePositions[token.activityId] || 0) + 1;
                qPos = `#${queuePositions[token.activityId]}`;
            }

            let computedExpiresAt: string | null = null;
            if (token.usedAt) {
                const baseTime = new Date(token.usedAt);
                computedExpiresAt = new Date(baseTime.getTime() + SESSION_DURATION_MS).toISOString();
            }

            return {
                id: token.id,
                activityId: token.activityId,
                name: token.activityName || 'Unknown',
                code: token.code,
                status: token.status,
                queuePosition: qPos,
                qrImage: token.qrCode,
                username: token.username,
                createdAt: token.createdAt,
                expiresAt: computedExpiresAt,
                activityType: token.activityType || 'play',
            };
        });

        if (targetUserId) {
            const userIdNum = parseInt(targetUserId, 10);
            const filtered = allTokens
                .filter(t => t.userId === userIdNum)
                .map(t => tokensWithPositions.find(tp => tp.id === t.id))
                .filter(Boolean);
            return res.json(filtered);
        }

        res.json(tokensWithPositions);
    } catch (error) {
        console.error('Error fetching tokens:', error);
        res.status(500).json({ error: 'Failed to fetch tokens' });
    }
});

// Validate token by code — a staff action, scoped to the staff/admin's provider.
app.get('/api/tokens/validate/:code', requireRole('admin', 'staff'), async (req, res) => {
    try {
        const { code } = req.params;
        const providerId = req.auth?.providerId ? Number(req.auth.providerId) : defaultProviderId;

        const tokens = await query(`
            SELECT t.*, COALESCE(a.name, 'Unknown Activity') AS "activityName",
                   COALESCE(a.type, 'play') AS "activityType", u.username,
                   COALESCE(a."providerId", u."providerId") AS "tokenProviderId"
            FROM tokens t
            LEFT JOIN activities a ON t."activityId" = a.id
            JOIN users u ON t."userId" = u.id
            WHERE t.code = $1
        `, [code]);

        if (tokens.length === 0) {
            return res.status(404).json({ valid: false, message: 'Token not found' });
        }

        const token = tokens[0];
        if (providerId && token.tokenProviderId && Number(token.tokenProviderId) !== providerId) {
            return res.status(404).json({ valid: false, message: 'Token not found for this venue' });
        }
        let isExpired = false;
        let expiresAt: Date | null = null;

        if (token.status === 'in_use' && token.usedAt) {
            expiresAt = new Date(new Date(token.usedAt).getTime() + SESSION_DURATION_MS);
            isExpired = new Date() > expiresAt;
        } else if (token.status === 'ready') {
            expiresAt = new Date(Date.now() + SESSION_DURATION_MS);
        }

        let isValid = false;
        let statusMessage = '';

        if (isExpired) {
            isValid = false;
            statusMessage = 'Token has expired';
        } else if (['completed', 'cancelled'].includes(token.status)) {
            isValid = false;
            statusMessage = `Token is ${token.status}`;
        } else if (token.status === 'queue') {
            isValid = false;
            statusMessage = 'Token is still in queue';
        } else if (token.status === 'pending') {
            isValid = false;
            statusMessage = 'Token is pending payment';
        } else if (token.status === 'in_use') {
            isValid = true;
            statusMessage = 'Token is valid and ready for use';
        } else if (token.status === 'ready') {
            isValid = true;
            statusMessage = 'Token is valid and ready for use';
            await pool.query(
                `UPDATE tokens SET status = 'in_use', "usedAt" = NOW() WHERE id = $1`,
                [token.id]
            );
        } else {
            isValid = false;
            statusMessage = 'Unknown token status';
        }

        let queuePosition = null;
        if (token.status === 'queue') {
            const qRows = await query(
                `SELECT COUNT(*) AS cnt FROM tokens
                 WHERE "activityId" = $1 AND status = 'queue' AND "createdAt" <= $2`,
                [token.activityId, token.createdAt]
            );
            queuePosition = qRows[0].cnt;
        }

        res.json({
            valid: isValid,
            message: statusMessage,
            token: {
                id: token.id,
                code: token.code,
                status: token.status,
                activityName: token.activityName,
                activityType: token.activityType || 'play',
                username: token.username,
                expiresAt: expiresAt ? expiresAt.toISOString() : null,
                isExpired,
                queuePosition,
            },
        });
    } catch (error) {
        console.error('Error validating token:', error);
        res.status(500).json({ error: 'Failed to validate token' });
    }
});

// Start token session. A visitor may only start their own token; staff and
// admins may start any (used when a session is opened at the counter).
app.post('/api/tokens/:id/start', requireAuth, async (req, res) => {
    try {
        const { id } = req.params;
        const auth = req.auth!;
        const isStaff = auth.role === 'admin' || auth.role === 'staff';

        const tokens = await query(`
            SELECT t.*, a.name AS "activityName", a.type AS "activityType",
                   COALESCE(a."providerId", u."providerId") AS "tokenProviderId"
            FROM tokens t
            LEFT JOIN activities a ON t."activityId" = a.id
            LEFT JOIN users u ON t."userId" = u.id
            WHERE t.id = $1
        `, [id]);

        if (tokens.length === 0) return res.status(404).json({ success: false, message: 'Token not found' });

        const token = tokens[0];

        if (!isStaff && String(token.userId) !== auth.userId) {
            return res.status(403).json({ success: false, message: 'That token does not belong to you' });
        }
        if (isStaff && auth.providerId && token.tokenProviderId && String(token.tokenProviderId) !== auth.providerId) {
            return res.status(403).json({ success: false, message: 'Token belongs to another provider' });
        }

        if (token.status !== 'ready') {
            return res.status(400).json({ success: false, message: `Token cannot be started. Current status: ${token.status}` });
        }

        await pool.query(
            `UPDATE tokens SET status = 'in_use', "usedAt" = NOW() WHERE id = $1`,
            [id]
        );

        const expiresAt = new Date(Date.now() + SESSION_DURATION_MS).toISOString();

        res.json({
            success: true,
            message: 'Session started successfully',
            token: {
                id: token.id,
                code: token.code,
                status: 'in_use',
                activityName: token.activityName,
                activityType: token.activityType || 'play',
                expiresAt,
            },
        });
    } catch (error) {
        console.error('Error starting token session:', error);
        res.status(500).json({ error: 'Failed to start session' });
    }
});

// Fetch all staff (scoped to caller's provider)
app.get('/api/staff', requireRole('admin', 'staff'), async (req, res) => {
    try {
        const providerId = req.auth?.providerId ? Number(req.auth.providerId) : defaultProviderId;
        const staff = providerId
            ? await query(`
                SELECT u.id, u.username, u.email, u.phone, u.role,
                       s."staffId", s.status, u."isActive",
                       a.name AS zone
                FROM users u
                JOIN staff s ON u.id = s."userId"
                LEFT JOIN "staffActivities" sa ON s.id = sa."staffId" AND sa."isActive" = true
                LEFT JOIN activities a ON sa."activityId" = a.id AND a."isActive" = true
                WHERE u."isActive" = true AND s."isActive" = true AND u."providerId" = $1
            `, [providerId])
            : await query(`
                SELECT u.id, u.username, u.email, u.phone, u.role,
                       s."staffId", s.status, u."isActive",
                       a.name AS zone
                FROM users u
                JOIN staff s ON u.id = s."userId"
                LEFT JOIN "staffActivities" sa ON s.id = sa."staffId" AND sa."isActive" = true
                LEFT JOIN activities a ON sa."activityId" = a.id AND a."isActive" = true
                WHERE u."isActive" = true AND s."isActive" = true
            `);

        res.json(staff.map(m => ({
            id: m.id,
            name: m.username,
            zone: m.zone || 'Unassigned',
            status: !m.zone ? 'Unassigned' : (m.status === 'active' ? 'Active' : m.status === 'off_duty' ? 'Off-Duty' : 'Inactive'),
            image: m.image || 'https://picsum.photos/200',
        })));
    } catch (error) {
        console.error('Error fetching staff:', error);
        res.status(500).json({ error: 'Failed to fetch staff' });
    }
});

// Fetch staff member's assigned activity
app.get('/api/staff/:staffId/activity', requireRole('admin', 'staff'), async (req, res) => {
    try {
        const { staffId } = req.params;

        const activities = await query(`
            SELECT a.*, sa."staffId" AS "assignedStaffId"
            FROM activities a
            JOIN "staffActivities" sa ON a.id = sa."activityId"
            JOIN staff s ON sa."staffId" = s.id
            WHERE s."userId" = $1 AND sa."isActive" = true AND a."isActive" = true
            LIMIT 1
        `, [staffId]);

        if (activities.length === 0) return res.status(404).json({ error: 'No activity assigned to this staff member' });

        const a = activities[0];
        res.json({
            id: a.id,
            name: a.name,
            type: a.type || 'play',
            description: a.description,
            price: a.price,
            capacity: a.capacity,
            currentOccupancy: a.currentOccupancy,
            isCapacityControlOpen: a.isCapacityControlOpen,
            image: a.image,
            safetyRules: a.safetyRules ? JSON.parse(a.safetyRules) : [],
            latitude: a.latitude !== null ? Number(a.latitude) : null,
            longitude: a.longitude !== null ? Number(a.longitude) : null,
        });
    } catch (error) {
        console.error('Error fetching staff activity:', error);
        res.status(500).json({ error: 'Failed to fetch staff activity' });
    }
});

app.post('/api/staff/:staffId/activity', requireRole('admin'), async (req, res) => {
    try {
        const { staffId } = req.params;
        const { activityId } = req.body || {};
        const providerId = req.auth?.providerId ? Number(req.auth.providerId) : defaultProviderId;

        if (!activityId) return res.status(400).json({ error: 'Activity ID is required' });

        const staffRows = providerId
            ? await query(
                `SELECT s.id FROM staff s JOIN users u ON s."userId" = u.id WHERE s."userId" = $1 AND s."isActive" = true AND u."providerId" = $2 LIMIT 1`,
                [staffId, providerId]
            )
            : await query(
                `SELECT id FROM staff WHERE "userId" = $1 AND "isActive" = true LIMIT 1`,
                [staffId]
            );

        if (staffRows.length === 0) return res.status(404).json({ error: 'Staff member not found' });

        const activityRows = providerId
            ? await query(
                `SELECT id, name FROM activities WHERE id = $1 AND "isActive" = true AND "providerId" = $2 LIMIT 1`,
                [activityId, providerId]
            )
            : await query(
                `SELECT id, name FROM activities WHERE id = $1 AND "isActive" = true LIMIT 1`,
                [activityId]
            );

        if (activityRows.length === 0) return res.status(404).json({ error: 'Activity not found' });

        const internalStaffId = staffRows[0].id;

        await pool.query(
            `UPDATE "staffActivities"
             SET "isActive" = false
             WHERE "staffId" = $1 AND "isActive" = true`,
            [internalStaffId]
        );

        await pool.query(
            `INSERT INTO "staffActivities" ("staffId", "activityId", "isActive")
             VALUES ($1, $2, true)`,
            [internalStaffId, activityId]
        );

        await pool.query(
            `UPDATE staff
             SET status = 'active', "updatedAt" = NOW()
             WHERE id = $1`,
            [internalStaffId]
        );

        res.json({
            message: 'Staff assigned successfully',
            activity: activityRows[0],
        });
    } catch (error) {
        console.error('Assign staff activity error:', error);
        res.status(500).json({ error: 'Failed to assign staff activity' });
    }
});

// Update activity capacity control
app.put('/api/activities/:id/capacity-control', requireRole('admin'), async (req, res) => {
    try {
        const { id } = req.params;
        const { isOpen } = req.body;
        const providerId = req.auth?.providerId ? Number(req.auth.providerId) : defaultProviderId;

        if (typeof isOpen !== 'boolean') return res.status(400).json({ error: 'isOpen must be a boolean' });

        const result = providerId
            ? await pool.query(
                `UPDATE activities SET "isCapacityControlOpen" = $1, "updatedAt" = NOW() WHERE id = $2 AND "providerId" = $3`,
                [isOpen, id, providerId]
            )
            : await pool.query(
                `UPDATE activities SET "isCapacityControlOpen" = $1, "updatedAt" = NOW() WHERE id = $2`,
                [isOpen, id]
            );

        if (result.rowCount === 0) return res.status(404).json({ error: 'Activity not found' });

        if (!isOpen) {
            await pool.query(
                `UPDATE tokens SET status = 'expired'
                 WHERE "activityId" = $1 AND (status = 'in_use' OR status = 'ready')`,
                [id]
            );

            const queueRows = await query(
                `SELECT id FROM tokens WHERE "activityId" = $1 AND status = 'queue' ORDER BY "createdAt" ASC LIMIT 1`,
                [id]
            );

            if (queueRows.length > 0) {
                await pool.query(`UPDATE tokens SET status = 'ready' WHERE id = $1`, [queueRows[0].id]);
            }

            const newActiveRows = await query(
                `SELECT COUNT(*) AS cnt FROM tokens
                 WHERE "activityId" = $1 AND (status = 'in_use' OR status = 'ready')`,
                [id]
            );
            await pool.query(
                `UPDATE activities SET "currentOccupancy" = $1 WHERE id = $2`,
                [Number(newActiveRows[0].cnt), id]
            );
        }

        res.json({ message: 'Capacity control status updated successfully', isOpen });
    } catch (error) {
        console.error('Error updating capacity control:', error);
        res.status(500).json({ error: 'Failed to update capacity control status' });
    }
});

// ──────────────────────────────────────────────
// Provider branding (public + registration)
// ──────────────────────────────────────────────

type ProviderRow = {
    id: number;
    name: string;
    slug: string;
    code: string | null;
    description: string | null;
    logo: string | null;
    coverImage: string | null;
    primaryColor: string;
    welcomeMessage: string | null;
    category: string | null;
    email: string | null;
    phone: string | null;
    address: string | null;
    openingHours: string | null;
    paymentConfig: string | null;
};

const safeJsonParse = (raw: string | null | undefined): unknown => {
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
};

/** Only the fields a customer may see. Never exposes keys or internal ids of other venues. */
const publicProvider = (p: ProviderRow) => ({
    id: p.id,
    name: p.name,
    slug: p.slug,
    code: p.code,
    description: p.description,
    logo: p.logo,
    coverImage: p.coverImage,
    primaryColor: p.primaryColor || '#00c951',
    welcomeMessage: p.welcomeMessage,
    category: p.category,
    email: p.email,
    phone: p.phone,
    address: p.address,
    openingHours: p.openingHours ?? null,
    paymentConfig: safeJsonParse(p.paymentConfig),
});

async function fetchProviderById(id: number): Promise<ProviderRow | null> {
    const rows = await query(`SELECT * FROM providers WHERE id = $1 AND "isActive" = true`, [id]);
    return (rows[0] as ProviderRow) || null;
}

async function fetchProviderByCode(code: string): Promise<ProviderRow | null> {
    const rows = await query(
        `SELECT * FROM providers WHERE upper(code) = upper($1) AND "isActive" = true`,
        [String(code).trim()]
    );
    return (rows[0] as ProviderRow) || null;
}

const slugify = (value: string): string =>
    value
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 120) || 'provider';

/** GET /api/providers/default — the venue the generic install is branded as. */
app.get('/api/providers/default', async (_req, res) => {
    try {
        if (!defaultProviderId) {
            return res.status(503).json({ error: 'No provider configured yet' });
        }
        const provider = await fetchProviderById(defaultProviderId);
        if (!provider) return res.status(404).json({ error: 'Provider not found' });
        res.json(publicProvider(provider));
    } catch (error) {
        console.error('Error fetching default provider:', error);
        res.status(500).json({ error: 'Failed to fetch provider' });
    }
});

/** GET /api/providers/code/:code - customers bind to a venue by typing/scanning its code. */
app.get('/api/providers/code/:code', async (req, res) => {
    try {
        const provider = await fetchProviderByCode(req.params.code);
        if (!provider) return res.status(404).json({ error: 'No venue found for that code' });
        res.json(publicProvider(provider));
    } catch (error) {
        console.error('Error fetching provider by code:', error);
        res.status(500).json({ error: 'Failed to fetch provider' });
    }
});

/** GET /api/providers/:id - used by an invitation link / QR (`token://provider/<id>`). */
app.get('/api/providers/:id', async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id < 1) {
            return res.status(400).json({ error: 'Invalid provider id' });
        }
        const provider = await fetchProviderById(id);
        if (!provider) return res.status(404).json({ error: 'Provider not found' });
        res.json(publicProvider(provider));
    } catch (error) {
        console.error('Error fetching provider:', error);
        res.status(500).json({ error: 'Failed to fetch provider' });
    }
});

/**
 * POST /api/providers/upload — upload a provider logo or cover image.
 * Accepts multipart `image` and optional `field` ('logo' | 'coverImage').
 */
app.post('/api/providers/upload', requireRole('admin'), (req, res, next) => {
    upload.single('image')(req, res, (err) => {
        if (err) return res.status(400).json({ error: err.message });
        next();
    });
}, async (req, res) => {
    try {
        const providerId = req.auth!.providerId;
        if (!providerId) return res.status(400).json({ error: 'This account is not linked to a provider' });
        if (!req.file) return res.status(400).json({ error: 'Image file is required' });

        const imagePath = `/uploads/${req.file.filename}`;
        const field = req.body?.field === 'coverImage' ? 'coverImage' : req.body?.field === 'logo' ? 'logo' : null;

        let provider: ProviderRow | null = null;
        if (field) {
            const col = field === 'coverImage' ? '"coverImage"' : 'logo';
            const updated = await query(
                `UPDATE providers SET ${col} = $1, "updatedAt" = NOW() WHERE id = $2 RETURNING *`,
                [imagePath, Number(providerId)]
            );
            if (updated.length > 0) provider = updated[0] as ProviderRow;
        }

        res.json({
            url: imagePath,
            provider: provider ? publicProvider(provider) : undefined,
        });
    } catch (error) {
        console.error('Error uploading provider image:', error);
        res.status(500).json({ error: 'Failed to upload image' });
    }
});

/** Generate a fresh customer-facing venue code for the signed-in provider. */
app.post('/api/providers/me/code', requireRole('admin'), async (req, res) => {
    try {
        const providerId = req.auth!.providerId;
        if (!providerId) return res.status(400).json({ error: 'This account is not linked to a provider' });

        for (let attempt = 0; attempt < 10; attempt += 1) {
            const code = makeProviderCode(`venue${crypto.randomBytes(2).toString('hex')}`);
            try {
                const updated = await query(
                    `UPDATE providers SET code = $1, "updatedAt" = NOW() WHERE id = $2 RETURNING *`,
                    [code, Number(providerId)]
                );
                if (updated.length === 0) return res.status(404).json({ error: 'Provider not found' });
                return res.json({ provider: publicProvider(updated[0] as ProviderRow) });
            } catch (error) {
                if ((error as any)?.code !== '23505') throw error;
            }
        }

        return res.status(503).json({ error: 'Could not generate a unique venue code. Please try again.' });
    } catch (error) {
        console.error('Error generating provider venue code:', error);
        return res.status(500).json({ error: 'Failed to generate venue code' });
    }
});

/**
 * PUT /api/providers/me — a venue admin edits their own branding.
 * Scoped to the caller's providerId from the JWT; the body can never select a
 * different venue.
 */
app.put('/api/providers/me', requireRole('admin'), async (req, res) => {
    try {
        const providerId = req.auth!.providerId;
        if (!providerId) return res.status(400).json({ error: 'This account is not linked to a provider' });

        const {
            name,
            description,
            logo,
            coverImage,
            primaryColor,
            welcomeMessage,
            category,
            email,
            phone,
            code,
            address,
            openingHours,
            paymentConfig,
        } = req.body || {};

        if (name !== undefined && !String(name).trim()) {
            return res.status(400).json({ error: 'Business name cannot be empty' });
        }
        if (primaryColor !== undefined && !/^#[0-9a-fA-F]{6}$/.test(String(primaryColor))) {
            return res.status(400).json({ error: 'Theme colour must be a hex value like #00c951' });
        }
        const normalizedCode = code === undefined ? undefined : String(code).trim().toUpperCase();
        if (normalizedCode !== undefined && !/^[A-Z0-9]{4,12}$/.test(normalizedCode)) {
            return res.status(400).json({ error: 'Venue code must be 4–12 letters or numbers' });
        }

        const serializedPaymentConfig =
            paymentConfig === undefined
                ? null
                : typeof paymentConfig === 'string'
                    ? paymentConfig
                    : JSON.stringify(paymentConfig);

        const updated = await query(
            `UPDATE providers SET
                name = COALESCE($1, name),
                description = COALESCE($2, description),
                logo = COALESCE($3, logo),
                "coverImage" = COALESCE($4, "coverImage"),
                "primaryColor" = COALESCE($5, "primaryColor"),
                "welcomeMessage" = COALESCE($6, "welcomeMessage"),
                category = COALESCE($7, category),
                email = COALESCE($8, email),
                phone = COALESCE($9, phone),
                address = COALESCE($10, address),
                "openingHours" = COALESCE($11, "openingHours"),
                "paymentConfig" = COALESCE($12, "paymentConfig"),
                     code = COALESCE($13, code),
                "updatedAt" = NOW()
                 WHERE id = $14
             RETURNING *`,
            [
                name !== undefined ? String(name).trim() : null,
                description ?? null,
                logo ?? null,
                coverImage ?? null,
                primaryColor ?? null,
                welcomeMessage ?? null,
                category ?? null,
                email ?? null,
                phone ?? null,
                address ?? null,
                openingHours ?? null,
                serializedPaymentConfig,
                normalizedCode ?? null,
                Number(providerId),
            ]
        );

        if (updated.length === 0) return res.status(404).json({ error: 'Provider not found' });
        res.json(publicProvider(updated[0] as ProviderRow));
    } catch (error) {
        console.error('Error updating provider:', error);
        if ((error as any)?.code === '23505') {
            return res.status(409).json({ error: 'That venue code is already in use' });
        }
        res.status(500).json({ error: 'Failed to update provider' });
    }
});

// Fetch user profile — always the caller's own; `userId` is never taken from
// the query string, or any user could read anyone else's record.
app.get('/api/profile', requireAuth, async (req, res) => {
    try {
        const userId = req.auth!.userId;

        const rows = await query(`SELECT * FROM users WHERE "isActive" = true AND id = $1`, [userId]);

        if (rows.length > 0) {
            const u = rows[0];
            const provider = u.providerId ? await fetchProviderById(Number(u.providerId)) : null;
            return res.json({
                id: u.id,
                username: u.username || 'Guest',
                email: u.email || 'visitor@example.com',
                phone: u.phone || '+2651234572',
                avatar: 'https://picsum.photos/200',
                role: u.role,
                providerId: u.providerId ?? null,
                hasPassword: u.hasPassword !== false,
                preferences: safeJsonParse(u.preferences),
                provider: provider ? publicProvider(provider) : null,
                createdAt: u.createdAt,
            });
        }

        res.status(404).json({ error: 'User not found' });
    } catch (error) {
        console.error('Error fetching profile:', error);
        res.status(500).json({ error: 'Failed to fetch profile' });
    }
});

app.get('/api/feedback/options', (_req, res) => {
    res.json({
        quickTags: ['Cleanliness', 'Friendly Staff', 'Safety', 'Equipment'],
        ratingLabels: ['', 'Terrible', 'Bad', 'Okay', 'Great', 'Amazing'],
    });
});

// ──────────────────────────────────────────────
// Auth
// ──────────────────────────────────────────────

app.post('/api/auth/login', async (req, res) => {
    try {
        const { username, password } = req.body;
        if (!username || !password) return res.status(400).json({ error: 'Username and password required' });

        const users = await query(`
            SELECT u.*, s."staffId", s.status AS "staffStatus"
            FROM users u
            LEFT JOIN staff s ON u.id = s."userId"
            WHERE (u.username = $1 OR u.email = $1) AND u."isActive" = true
        `, [username]);

        if (users.length === 0) return res.status(401).json({ error: 'Invalid credentials' });

        const user = users[0];

        const passwordOk = await verifyPassword(password, user.password);
        if (!passwordOk) return res.status(401).json({ error: 'Invalid credentials' });

        // Legacy rows hold plaintext. Now that the comparison has proven the
        // caller knows the password, upgrade the row in place so no plaintext
        // survives past this account's next sign-in.
        if (!isHashedPassword(user.password)) {
            try {
                await pool.query('UPDATE users SET password = $1, "updatedAt" = NOW() WHERE id = $2', [
                    await hashPassword(password),
                    user.id,
                ]);
                console.log(`[Auth] upgraded legacy plaintext password for user ${user.id}`);
            } catch (upgradeError) {
                // Non-fatal: the login itself succeeded.
                console.error('[Auth] failed to upgrade legacy password:', upgradeError);
            }
        }

        if (user.role === 'staff' && (!user.staffId || user.staffStatus !== 'active')) {
            return res.status(401).json({ error: 'Staff account not active' });
        }

        const token = signToken({
            userId: String(user.id),
            role: user.role || 'visitor',
            providerId: user.providerId ? String(user.providerId) : null,
        });

        const provider = user.providerId ? await fetchProviderById(Number(user.providerId)) : null;

        res.json({
            success: true,
            token,
            user: {
                id: user.id,
                username: user.username,
                role: user.role,
                email: user.email,
                phone: user.phone,
                providerId: user.providerId ?? null,
                hasPassword: user.hasPassword !== false,
            },
            provider: provider ? publicProvider(provider) : null,
        });
    } catch (error) {
        console.error('[Auth] Login error:', error);
        res.status(500).json({ error: 'Login failed' });
    }
});

/**
 * Provider self-registration. The activation key is proof that the venue has
 * paid (or is on a trial); it is consumed here and never becomes a credential.
 */
app.post('/api/providers/register', async (req, res) => {
    const client = await pool.connect();
    try {
        const { key, businessName } = req.body || {};

        if (!key || !businessName || !String(businessName).trim()) {
            return res.status(400).json({ error: 'Activation key and business name are required' });
        }

        await client.query('BEGIN');

        // FOR UPDATE serialises two people racing the same single-use key.
        const keyRows = await client.query(`SELECT * FROM provider_keys WHERE upper(key) = upper($1) FOR UPDATE`, [String(key).trim()]);
        const keyRow = keyRows.rows[0];
        if (!keyRow || !keyRow.isActive) {
            await client.query('ROLLBACK');
            return res.status(401).json({ error: 'Invalid or already-used activation key' });
        }
        if (keyRow.expiresAt && new Date(keyRow.expiresAt).getTime() < Date.now()) {
            await client.query('ROLLBACK');
            return res.status(401).json({ error: 'This activation key has expired' });
        }
        if (keyRow.maxUses !== null && Number(keyRow.uses) >= Number(keyRow.maxUses)) {
            await client.query('ROLLBACK');
            return res.status(401).json({ error: 'This activation key has already been used' });
        }

        // Slugs drive invitation links, so they must stay unique.
        let slug = slugify(String(businessName));
        const slugTaken = await client.query(`SELECT id FROM providers WHERE slug = $1`, [slug]);
        if (slugTaken.rows.length > 0) {
            slug = `${slug}-${Date.now().toString(36).slice(-5)}`;
        }

        // No extra details are collected at sign-up. The admin can fill these in
        // from Profile later; login is already established by the returned token.
        const suffix = crypto.randomBytes(3).toString('hex');
        const adminUsername = `admin_${slug.replace(/-/g, '').slice(0, 12)}_${suffix}`.slice(0, 100);
        const adminEmail = `venue-${suffix}@venue.local`;
        const temporaryPassword = crypto.randomBytes(32).toString('hex');
        const hashed = await hashPassword(temporaryPassword);

        // Venue codes are short, so retry on the (rare) collision before insert.
        let code = makeProviderCode(String(businessName));
        for (let attempt = 0; attempt < 6; attempt += 1) {
            const taken = await client.query(`SELECT id FROM providers WHERE code = $1`, [code]);
            if (taken.rows.length === 0) break;
            code = makeProviderCode(String(businessName));
        }

        const providerRows = await client.query(
            `INSERT INTO providers (name, slug, code, "primaryColor", "welcomeMessage")
             VALUES ($1, $2, $3, '#00c951', $4)
             RETURNING *`,
            [
                String(businessName).trim(),
                slug,
                code,
                `Welcome to ${String(businessName).trim()}!`,
            ]
        );
        const provider = providerRows.rows[0] as ProviderRow;

        const userRows = await client.query(
            `INSERT INTO users (email, username, password, role, "providerId", "hasPassword")
             VALUES ($1, $2, $3, 'admin', $4, false)
             RETURNING id, email, username, phone, role, "hasPassword"`,
            [adminEmail, adminUsername, hashed, provider.id]
        );
        const user = userRows.rows[0];

        const nextUses = Number(keyRow.uses) + 1;
        const exhausted = keyRow.maxUses !== null && nextUses >= Number(keyRow.maxUses);
        await client.query(
            `UPDATE provider_keys SET uses = $1, "isActive" = $2 WHERE id = $3`,
            [nextUses, !exhausted, keyRow.id]
        );

        await client.query('COMMIT');

        const token = signToken({ userId: String(user.id), role: 'admin', providerId: String(provider.id) });
        res.status(201).json({
            success: true,
            token,
            user: { ...user, providerId: provider.id, hasPassword: false },
            provider: publicProvider(provider),
        });
    } catch (error) {
        try {
            await client.query('ROLLBACK');
        } catch {
            // already rolled back / connection gone
        }
        console.error('[Auth] Provider registration error:', error);
        res.status(500).json({ error: 'Provider registration failed' });
    } finally {
        client.release();
    }
});

/**
 * Lightweight customer sign-up.
 *
 * Creates a real account the first time a device is used, but deliberately
 * collects only a display name (+ optional phone/email). No password is needed
 * to start; `hasPassword` records whether one has been set later in the profile
 * screen. `installId` makes the operation idempotent when the app retries.
 */
app.post('/api/auth/register-customer', async (req, res) => {
    try {
        const { installId, name, email, phone, providerId, providerCode, password, preferences } = req.body || {};

        if (!installId || typeof installId !== 'string' || installId.trim().length < 8) {
            return res.status(400).json({ error: 'A valid installation id is required' });
        }
        const trimmedInstallId = installId.trim();

        // A repeated call (network retry, app relaunch while offline) must return
        // the same account rather than creating a second one.
        const existing = await query(`SELECT * FROM users WHERE "installId" = $1`, [trimmedInstallId]);
        if (existing.length > 0) {
            const user = existing[0];
            if (user.role === 'staff') {
                return res.status(409).json({ error: 'This device is registered to a staff account' });
            }
            const provider = user.providerId ? await fetchProviderById(Number(user.providerId)) : null;
            const token = signToken({
                userId: String(user.id),
                role: user.role || 'visitor',
                providerId: user.providerId ? String(user.providerId) : null,
            });
            return res.json({
                success: true,
                token,
                user: {
                    id: user.id,
                    username: user.username,
                    role: user.role,
                    email: user.email,
                    phone: user.phone,
                    providerId: user.providerId ?? null,
                    hasPassword: user.hasPassword !== false,
                    preferences: safeJsonParse(user.preferences),
                },
                provider: provider ? publicProvider(provider) : null,
            });
        }

        let provider: ProviderRow | null = null;
        if (providerCode) {
            provider = await fetchProviderByCode(String(providerCode));
            if (!provider) {
                return res.status(404).json({ error: 'No venue found for that code' });
            }
        } else {
            const chosenProviderId = providerId ? Number(providerId) : defaultProviderId;
            if (!chosenProviderId) {
                return res.status(503).json({ error: 'No provider configured yet' });
            }
            provider = await fetchProviderById(chosenProviderId);
            if (!provider) return res.status(404).json({ error: 'Provider not found' });
        }

        const displayName = String(name || '').trim().slice(0, 80) || 'Guest';
        const cleanEmail = String(email || '').trim();
        if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
            return res.status(400).json({ error: 'Please enter a valid email address' });
        }

        if (cleanEmail) {
            const emailTaken = await query(`SELECT id FROM users WHERE lower(email) = lower($1)`, [cleanEmail]);
            if (emailTaken.length > 0) {
                return res.status(409).json({ error: 'An account with this email already exists. Please sign in instead.' });
            }
        }

        // Usernames are only needed because the legacy login accepts one; derive
        // it from the display name and add a short suffix when it is taken.
        const baseUsername = displayName.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 20) || 'guest';
        let username = baseUsername;
        for (let attempt = 0; attempt < 20; attempt += 1) {
            const taken = await query(`SELECT id FROM users WHERE lower(username) = lower($1)`, [username]);
            if (taken.length === 0) break;
            username = `${baseUsername}${Math.floor(1000 + Math.random() * 9000)}`;
        }

        // email is NOT NULL + UNIQUE in the legacy schema, so password-less
        // customers get a per-install placeholder that cannot receive mail.
        const loginEmail = cleanEmail || `guest-${trimmedInstallId.slice(0, 8)}-${Date.now()}@guest.local`;
        const hasPassword = Boolean(password && String(password).length >= 6);
        const secret = hasPassword ? String(password) : crypto.randomBytes(32).toString('hex');
        const hashed = await hashPassword(secret);
        const serializedPrefs =
            preferences === undefined
                ? null
                : typeof preferences === 'string'
                    ? preferences
                    : JSON.stringify(preferences);

        const inserted = await query(
            `INSERT INTO users (email, phone, username, password, role, "providerId", "installId", "hasPassword", preferences)
             VALUES ($1, $2, $3, $4, 'visitor', $5, $6, $7, $8)
             RETURNING id, email, username, phone, role, "providerId", "hasPassword", preferences`,
            [loginEmail, phone || null, username, hashed, provider.id, trimmedInstallId, hasPassword, serializedPrefs]
        );
        const user = inserted[0];

        const token = signToken({
            userId: String(user.id),
            role: user.role || 'visitor',
            providerId: String(provider.id),
        });

        res.status(201).json({
            success: true,
            token,
            user: {
                id: user.id,
                username: user.username,
                role: user.role,
                email: user.email,
                phone: user.phone,
                providerId: user.providerId,
                hasPassword: user.hasPassword,
                preferences: safeJsonParse(user.preferences),
            },
            provider: publicProvider(provider),
        });
    } catch (error) {
        console.error('[Auth] Customer registration error:', error);
        res.status(500).json({ error: 'Could not create your account' });
    }
});

app.post('/api/auth/register-staff', requireRole('admin'), async (req, res) => {
    try {
        const { email, username, password, role, phone } = req.body;

        const existing = await query('SELECT id FROM users WHERE username = $1', [username]);
        if (existing.length > 0) return res.status(409).json({ error: 'Username already exists' });

        const staffId = `STAFF${Date.now()}`;
        const hashed = await hashPassword(password);

        const userRows = await query(
            `INSERT INTO users (email, phone, username, password, role, "providerId", "hasPassword")
             VALUES ($1, $2, $3, $4, $5, $6, true) RETURNING id`,
            [email, phone, username, hashed, role || 'staff', req.auth?.providerId ?? defaultProviderId]
        );
        const userId = userRows[0].id;

        const staffRows = await query(
            `INSERT INTO staff ("userId", "staffId", status, "isActive")
             VALUES ($1, $2, 'active', true) RETURNING id`,
            [userId, staffId]
        );

        res.status(201).json({ message: 'Staff registered successfully', id: staffRows[0].id });
    } catch (error) {
        console.error('Registration error:', error);
        res.status(500).json({ error: 'Registration failed' });
    }
});

// ──────────────────────────────────────────────
// Activity Management
// ──────────────────────────────────────────────

app.post('/api/activities', requireRole('admin'), async (req, res) => {
    try {
        const { name, description, type = 'play', price, capacity, rating = 0, reviewCount = 0, safetyRules = [], latitude, longitude } = req.body || {};

        if (!name || !description || !price || !capacity) {
            return res.status(400).json({ error: 'Required fields missing' });
        }

        const parsedLatitude = parseCoordinate(latitude, 'latitude');
        const parsedLongitude = parseCoordinate(longitude, 'longitude');

        const rows = await query(
            `INSERT INTO activities (name, description, type, price, capacity, "currentOccupancy",
                                    image, rating, "reviewCount", "safetyRules", "isActive", latitude, longitude, "providerId")
             VALUES ($1, $2, $3, $4, $5, 0, NULL, $6, $7, $8, true, $9, $10, $11) RETURNING id`,
            [name, description, type, price, capacity, rating, reviewCount, JSON.stringify(safetyRules), parsedLatitude, parsedLongitude, req.auth?.providerId ?? defaultProviderId]
        );

        res.status(201).json({
            message: 'Activity created successfully',
            activity: {
                id: rows[0].id,
                name,
                description,
                price,
                capacity,
                image: null,
                rating,
                reviewCount,
                safetyRules,
                latitude: parsedLatitude,
                longitude: parsedLongitude,
            },
        });
    } catch (error) {
        if (error instanceof Error && (error.message.includes('Latitude') || error.message.includes('Longitude') || error.message.includes('Invalid'))) {
            return res.status(400).json({ error: error.message });
        }
        console.error('Create activity error:', error);
        res.status(500).json({ error: 'Failed to create activity' });
    }
});

app.post('/api/activities/upload', requireRole('admin'), (req, res, next) => {
    upload.single('image')(req, res, (err) => {
        if (err) return res.status(400).json({ error: err.message });
        next();
    });
}, async (req, res) => {
    try {
        const { name, description, type = 'play', price, capacity, rating = 0, reviewCount = 0, safetyRules = [], staff, latitude, longitude } = req.body || {};

        if (!name || !description || !price || !capacity) {
            return res.status(400).json({ error: 'Required fields missing' });
        }

        const parsedLatitude = parseCoordinate(latitude, 'latitude');
        const parsedLongitude = parseCoordinate(longitude, 'longitude');

        const imagePath = req.file ? `/uploads/${req.file.filename}` : null;

        const rows = await query(
            `INSERT INTO activities (name, description, type, price, capacity, "currentOccupancy",
                                    image, rating, "reviewCount", "safetyRules", "isActive", latitude, longitude, "providerId")
             VALUES ($1, $2, $3, $4, $5, 0, $6, $7, $8, $9, true, $10, $11, $12) RETURNING id`,
            [name, description, type, price, capacity, imagePath, rating, reviewCount, JSON.stringify(safetyRules), parsedLatitude, parsedLongitude, req.auth?.providerId ?? defaultProviderId]
        );

        const activityId = rows[0].id;

        if (staff) {
            try {
                const staffIds = JSON.parse(staff);
                if (Array.isArray(staffIds)) {
                    for (const userId of staffIds) {
                        const staffRecords = await query(
                            `SELECT id FROM staff WHERE "userId" = $1 AND "isActive" = true`,
                            [userId]
                        );
                        if (staffRecords.length > 0) {
                            await pool.query(
                                `INSERT INTO "staffActivities" ("staffId", "activityId", "isActive") VALUES ($1, $2, true)`,
                                [staffRecords[0].id, activityId]
                            );
                        }
                    }
                }
            } catch (staffError) {
                console.error('Error assigning staff:', staffError);
            }
        }

        res.status(201).json({
            message: 'Activity created successfully',
            activity: {
                id: activityId,
                name,
                description,
                type,
                price,
                capacity,
                image: imagePath,
                rating,
                reviewCount,
                safetyRules,
                latitude: parsedLatitude,
                longitude: parsedLongitude,
            },
        });
    } catch (error) {
        if (error instanceof Error && (error.message.includes('Latitude') || error.message.includes('Longitude') || error.message.includes('Invalid'))) {
            return res.status(400).json({ error: error.message });
        }
        console.error('Create activity error:', error);
        res.status(500).json({ error: 'Failed to create activity' });
    }
});

app.delete('/api/activities/:id', requireRole('admin'), async (req, res) => {
    try {
        const { id } = req.params;
        const providerId = req.auth?.providerId ? Number(req.auth.providerId) : defaultProviderId;
        const result = providerId
            ? await pool.query(
                `UPDATE activities
                 SET "isActive" = false, "updatedAt" = NOW()
                 WHERE id = $1 AND "isActive" = true AND "providerId" = $2`,
                [id, providerId]
            )
            : await pool.query(
                `UPDATE activities
                 SET "isActive" = false, "updatedAt" = NOW()
                 WHERE id = $1 AND "isActive" = true`,
                [id]
            );
        if (result.rowCount === 0) return res.status(404).json({ error: 'Activity not found' });
        await pool.query(
            `UPDATE "staffActivities"
             SET "isActive" = false
             WHERE "activityId" = $1 AND "isActive" = true`,
            [id]
        );
        res.json({ message: 'Activity deleted successfully' });
    } catch (error) {
        console.error('Delete activity error:', error);
        res.status(500).json({ error: 'Failed to delete activity' });
    }
});

app.delete('/api/staff/:id', requireRole('admin'), async (req, res) => {
    try {
        const { id } = req.params;
        const providerId = req.auth?.providerId ? Number(req.auth.providerId) : defaultProviderId;

        const staffRows = providerId
            ? await query(
                `SELECT s.id FROM staff s JOIN users u ON s."userId" = u.id WHERE s."userId" = $1 AND s."isActive" = true AND u."providerId" = $2 LIMIT 1`,
                [id, providerId]
            )
            : await query(
                `SELECT id FROM staff WHERE "userId" = $1 AND "isActive" = true LIMIT 1`,
                [id]
            );

        if (staffRows.length === 0) return res.status(404).json({ error: 'Staff member not found' });

        const internalStaffId = staffRows[0].id;

        await pool.query(
            `UPDATE "staffActivities"
             SET "isActive" = false
             WHERE "staffId" = $1 AND "isActive" = true`,
            [internalStaffId]
        );

        await pool.query(
            `UPDATE staff
             SET "isActive" = false, "updatedAt" = NOW()
             WHERE id = $1`,
            [internalStaffId]
        );

        await pool.query(
            `UPDATE users
             SET "isActive" = false, "updatedAt" = NOW()
             WHERE id = $1 AND role = 'staff'`,
            [id]
        );

        res.json({ message: 'Staff deleted successfully' });
    } catch (error) {
        console.error('Delete staff error:', error);
        res.status(500).json({ error: 'Failed to delete staff' });
    }
});

// Update user profile. A customer may only edit their own record; admins may
// edit users belonging to their own provider.
app.put('/api/users/:id', requireAuth, async (req, res) => {
    try {
        const { id } = req.params;
        const { username, email, phone, password, preferences } = req.body;
        const auth = req.auth!;

        if (auth.role !== 'admin' && auth.userId !== String(id)) {
            return res.status(403).json({ error: 'You can only edit your own profile' });
        }

        if (auth.role === 'admin' && auth.userId !== String(id) && auth.providerId) {
            const targetRows = await query(`SELECT "providerId" FROM users WHERE id = $1`, [id]);
            if (targetRows.length === 0) return res.status(404).json({ error: 'User not found' });
            if (String(targetRows[0].providerId) !== auth.providerId) {
                return res.status(403).json({ error: 'You cannot edit a user from another provider' });
            }
        }

        if (!username || !email) return res.status(400).json({ error: 'Username and email required' });

        const serializedPrefs =
            preferences === undefined
                ? null
                : typeof preferences === 'string'
                    ? preferences
                    : JSON.stringify(preferences);

        let result;
        if (password && String(password).trim()) {
            const hashed = await hashPassword(String(password));
            result = await pool.query(
                `UPDATE users SET username = $1, email = $2, phone = NULLIF($3, ''), password = $4, "hasPassword" = true,
                                  preferences = COALESCE($5, preferences), "updatedAt" = NOW()
                 WHERE id = $6 AND "isActive" = true`,
                [username, email, phone, hashed, serializedPrefs, id]
            );
        } else {
            result = await pool.query(
                `UPDATE users SET username = $1, email = $2, phone = NULLIF($3, ''),
                                  preferences = COALESCE($4, preferences), "updatedAt" = NOW()
                 WHERE id = $5 AND "isActive" = true`,
                [username, email, phone, serializedPrefs, id]
            );
        }

        if (result.rowCount === 0) return res.status(404).json({ error: 'User not found' });

        res.json({ message: 'User updated successfully', user: { id, username, email, phone, preferences } });
    } catch (error: any) {
        console.error('[User] Update error:', error);
        if (error?.code === '23505') {
            return res.status(409).json({ error: 'That email address is already in use' });
        }
        if (error?.code === '22001') {
            return res.status(400).json({ error: 'One of the fields exceeds the maximum allowed length' });
        }
        res.status(500).json({ error: 'Failed to update user' });
    }
});

// ──────────────────────────────────────────────
// Payments
// ──────────────────────────────────────────────

app.post('/api/payment/process', requireAuth, async (req, res) => {
    try {
        const { phoneNumber, amount, provider, activityId } = req.body;

        if (!phoneNumber || !amount || !provider) return res.status(400).json({ error: 'Missing payment details' });
        if (!PAYCHANGU_SECRET_KEY) return res.status(500).json({ error: 'Payment gateway not configured' });

        // The payer is whoever authenticated this request. Checkout no longer
        // creates throwaway GUEST-* accounts: every token belongs to a real,
        // pre-existing customer, which is what makes token history portable.
        const finalUserId = req.auth!.userId;

        const accountRows = await query(
            'SELECT id, username, email, phone, role FROM users WHERE id = $1 AND "isActive" = true',
            [finalUserId]
        );
        if (accountRows.length === 0) {
            return res.status(401).json({ error: 'Account not found' });
        }
        const account = accountRows[0];

        if (activityId) {
            const actCheck = req.auth?.providerId
                ? await query('SELECT id FROM activities WHERE id = $1 AND "isActive" = true AND "providerId" = $2', [activityId, Number(req.auth.providerId)])
                : await query('SELECT id FROM activities WHERE id = $1 AND "isActive" = true', [activityId]);
            if (actCheck.length === 0) return res.status(400).json({ error: 'Invalid activity ID' });
        }

        const transactionId = 'PC' + Date.now();

        let paychanguResponse;
        try {
            paychanguResponse = await initiatePayChanguPayment({ amount: parseInt(amount), mobile: phoneNumber, provider, chargeId: transactionId });
        } catch (apiError: any) {
            return res.status(500).json({ error: 'Payment gateway error', details: apiError.message });
        }

        const gatewayResponse = JSON.stringify(paychanguResponse);
        const chargeId = paychanguResponse.data?.charge_id || paychanguResponse.data?.ref_id || transactionId;
        const gatewayTransId = paychanguResponse.data?.trans_id || '';

        const paymentRows = await query(
            `INSERT INTO payments ("transactionId", "userId", "activityId", amount, currency, provider, "phoneNumber", status, "gatewayTransactionId", "processedAt", "gatewayResponse")
             VALUES ($1, $2, $3, $4, 'MWK', $5, $6, 'pending', $7, NOW(), $8) RETURNING id`,
            [chargeId, finalUserId, activityId || null, amount, provider, phoneNumber, gatewayTransId, gatewayResponse]
        );
        const paymentId = paymentRows[0].id;

        const tokenCode = 'GT-' + Math.random().toString(36).substr(2, 9).toUpperCase();
        const tokenRows = await query(
            `INSERT INTO tokens (code, "activityId", "userId", status, "createdAt", "paymentId")
             VALUES ($1, $2, $3, 'pending', NOW(), $4) RETURNING id`,
            [tokenCode, activityId, finalUserId, paymentId]
        );

        const response: any = {
            success: true,
            pending: true,
            message: 'Payment initiated. Please check your phone and authorize the payment.',
            chargeId,
            paymentId,
            provider: 'PayChangu',
            token: { id: tokenRows[0].id, code: tokenCode, status: 'pending' },
        };

        // Echo the authenticated account so the client can reconcile its local
        // profile with the canonical server record.
        response.user = {
            id: account.id,
            username: account.username,
            email: account.email,
            phone: account.phone,
            role: account.role,
        };

        res.json(response);
    } catch (error) {
        console.error('[Payment] Error initiating payment:', error);
        res.status(500).json({ error: 'Payment initiation failed' });
    }
});

/**
 * PayChangu webhook.
 *
 * Verified with `Signature: HMAC-SHA256(rawBody, WEBHOOK_SECRET)` before the
 * database is touched — the docs at developer.paychangu.com/docs/webhooks
 * specify the header name, the algorithm and that the raw bytes are signed.
 *
 * Every transition below is idempotent: PayChangu retries three times at
 * 30-minute intervals, and a duplicate delivery must not hand out a second
 * token or double-count occupancy.
 */
app.post('/api/payment/webhook', async (req, res) => {
    try {
        if (!WEBHOOK_SECRET) {
            // Reject rather than accept an unverifiable payment notification.
            // /api/payment/status polling is the backup path, so customers are
            // not stranded — but this must never be silent.
            console.error('[Webhook] WEBHOOK_SECRET is not set — rejecting webhook (status polling remains the fallback)');
            return res.status(500).json({ error: 'Webhook secret not configured' });
        }

        const provided = req.headers['signature'];
        if (!provided || typeof provided !== 'string' || !req.rawBody) {
            return res.status(401).json({ error: 'Missing signature' });
        }

        const expected = crypto.createHmac('sha256', WEBHOOK_SECRET).update(req.rawBody).digest('hex');
        const expectedBuf = Buffer.from(expected, 'utf8');
        const providedBuf = Buffer.from(provided, 'utf8');
        const signatureOk =
            expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf);

        if (!signatureOk) {
            console.warn('[Webhook] signature mismatch — discarding request');
            return res.status(401).json({ error: 'Invalid signature' });
        }

        const payload = req.body;
        // The documented payload is flat (`event_type`, `charge_id`, `status`);
        // other PayChangu products nest it under `data`. Accept both rather
        // than silently dropping one of them.
        const data = payload?.data ?? payload;
        const event = payload?.event ?? payload?.event_type;
        const chargeId = data?.charge_id;
        const status = data?.status || event;

        if (!chargeId) return res.status(400).json({ error: 'Invalid payload' });

        const payments = await query('SELECT * FROM payments WHERE "transactionId" = $1', [chargeId]);
        if (payments.length === 0) return res.status(404).json({ error: 'Payment not found' });

        const payment = payments[0];

        // Already settled — acknowledge and do nothing further. This is the
        // idempotency guard for PayChangu's retries.
        if (payment.status !== 'pending') {
            return res.json({ received: true, status: 'already_processed' });
        }

        // "Always Re-query": trust our own call back to PayChangu, not the
        // notification body, before releasing anything of value.
        if (['successful', 'success'].includes(String(status)) || event === 'charge.successful') {
            let confirmed = false;
            try {
                const verification = await verifyPayChanguPayment(chargeId);
                const verifiedStatus = verification.data?.status;
                confirmed = ['successful', 'success'].includes(String(verifiedStatus));
                if (!confirmed) {
                    console.warn(`[Webhook] notification said success but gateway reports "${verifiedStatus}" — not releasing token`);
                }
            } catch (verifyError) {
                // Gateway unreachable. Return 5xx so PayChangu retries in 30
                // minutes; client-side status polling will settle it sooner.
                console.error('[Webhook] re-query failed, asking for retry:', verifyError);
                return res.status(502).json({ error: 'Gateway re-query failed' });
            }

            if (!confirmed) {
                return res.json({ received: true, status: 'unconfirmed' });
            }

            // Conditional update: only the first delivery flips the row.
            const updated = await pool.query(
                `UPDATE payments SET status = 'completed', "gatewayResponse" = "gatewayResponse" || $1, "processedAt" = NOW()
                 WHERE "transactionId" = $2 AND status = 'pending'`,
                ['\nWebhook: ' + JSON.stringify(payload), chargeId]
            );

            if (updated.rowCount === 0) {
                return res.json({ received: true, status: 'already_processed' });
            }

            const pendingTokens = await query(
                `SELECT t.id, t."activityId", a.capacity, a."currentOccupancy"
                 FROM tokens t JOIN activities a ON t."activityId" = a.id
                 WHERE t."paymentId" = $1 AND t.status = 'pending'`,
                [payment.id]
            );

            if (pendingTokens.length > 0) {
                const token = pendingTokens[0];
                const availableSpots = token.capacity - token.currentOccupancy;

                if (availableSpots > 0) {
                    const promoted = await pool.query(
                        `UPDATE tokens SET status = 'ready' WHERE id = $1 AND status = 'pending'`,
                        [token.id]
                    );
                    if ((promoted.rowCount ?? 0) > 0) {
                        await pool.query(
                            `UPDATE activities SET "currentOccupancy" = "currentOccupancy" + 1 WHERE id = $1`,
                            [token.activityId]
                        );
                    }
                } else {
                    await pool.query(
                        `UPDATE tokens SET status = 'queue' WHERE id = $1 AND status = 'pending'`,
                        [token.id]
                    );
                }
            }

            return res.json({ received: true, status: 'success' });
        } else if (['failed', 'cancelled', 'declined'].includes(String(status))) {
            const failed = await pool.query(
                `UPDATE payments SET status = 'failed', "failedReason" = $1, "gatewayResponse" = "gatewayResponse" || $2, "processedAt" = NOW()
                 WHERE "transactionId" = $3 AND status = 'pending'`,
                [status, '\nWebhook: ' + JSON.stringify(payload), chargeId]
            );

            if ((failed.rowCount ?? 0) > 0) {
                await pool.query(
                    `UPDATE tokens SET status = 'cancelled' WHERE "paymentId" = $1 AND status = 'pending'`,
                    [payment.id]
                );
            }

            return res.json({ received: true, status: 'failed' });
        } else {
            await pool.query(
                `UPDATE payments SET "gatewayResponse" = "gatewayResponse" || $1 WHERE "transactionId" = $2`,
                ['\nWebhook: ' + JSON.stringify(payload), chargeId]
            );
            return res.json({ received: true, status: 'acknowledged' });
        }
    } catch (error) {
        console.error('[Webhook] Error processing webhook:', error);
        res.status(500).json({ error: 'Webhook processing failed' });
    }
});

app.get('/api/payment/status/:chargeId', requireAuth, async (req, res) => {
    try {
        // `Params` is a union that allows `string[]`, so coerce explicitly.
        const chargeId = String(req.params.chargeId ?? '');

        const payments = await query('SELECT * FROM payments WHERE "transactionId" = $1', [chargeId]);
        if (payments.length === 0) return res.status(404).json({ error: 'Payment not found' });

        const payment = payments[0];

        // Charge ids are guessable (`PC<timestamp>`), so ownership is checked:
        // a customer may only poll their own payment.
        if (req.auth!.role !== 'admin' && String(payment.userId) !== req.auth!.userId) {
            return res.status(403).json({ error: 'That payment does not belong to you' });
        }

        if (payment.status === 'pending' && PAYCHANGU_SECRET_KEY) {
            try {
                const verification = await verifyPayChanguPayment(chargeId);
                const paychanguStatus = verification.data?.status;

                if (['successful', 'success'].includes(paychanguStatus)) {
                    await pool.query(`UPDATE payments SET status = 'completed' WHERE id = $1`, [payment.id]);

                    const pendingTokens = await query(
                        `SELECT t.id, t."activityId", a.capacity, a."currentOccupancy"
                         FROM tokens t JOIN activities a ON t."activityId" = a.id
                         WHERE t."paymentId" = $1 AND t.status = 'pending'`,
                        [payment.id]
                    );

                    if (pendingTokens.length > 0) {
                        const token = pendingTokens[0];
                        if (token.capacity - token.currentOccupancy > 0) {
                            await pool.query(`UPDATE tokens SET status = 'ready' WHERE id = $1`, [token.id]);
                            await pool.query(`UPDATE activities SET "currentOccupancy" = "currentOccupancy" + 1 WHERE id = $1`, [token.activityId]);
                        } else {
                            await pool.query(`UPDATE tokens SET status = 'queue' WHERE id = $1`, [token.id]);
                        }
                    }
                    payment.status = 'completed';
                } else if (['failed', 'cancelled'].includes(paychanguStatus)) {
                    await pool.query(`UPDATE payments SET status = 'failed', "failedReason" = $1 WHERE id = $2`, [paychanguStatus, payment.id]);
                    await pool.query(`UPDATE tokens SET status = 'cancelled' WHERE "paymentId" = $1 AND status = 'pending'`, [payment.id]);
                    payment.status = 'failed';
                }
            } catch (verifyError) {
                console.error(`[Payment Status] Verification error:`, verifyError);
            }
        }

        const tokens = await query('SELECT * FROM tokens WHERE "paymentId" = $1', [payment.id]);

        res.json({
            chargeId,
            status: payment.status,
            amount: payment.amount,
            createdAt: payment.createdAt,
            token: tokens.length > 0 ? { id: tokens[0].id, code: tokens[0].code, status: tokens[0].status } : null,
        });
    } catch (error) {
        console.error('[Payment Status] Error:', error);
        res.status(500).json({ error: 'Failed to check payment status' });
    }
});

app.get('/api/payments', requireRole('admin'), async (req, res) => {
    try {
        const providerId = req.auth?.providerId ? Number(req.auth.providerId) : defaultProviderId;
        const payments = providerId
            ? await query(`
                SELECT p.*, u.username, a.name AS "activityName"
                FROM payments p
                JOIN users u ON p."userId" = u.id
                JOIN activities a ON p."activityId" = a.id
                WHERE p."isActive" = true AND COALESCE(a."providerId", u."providerId") = $1
                ORDER BY p."createdAt" DESC
            `, [providerId])
            : await query(`
                SELECT p.*, u.username, a.name AS "activityName"
                FROM payments p
                JOIN users u ON p."userId" = u.id
                JOIN activities a ON p."activityId" = a.id
                WHERE p."isActive" = true
                ORDER BY p."createdAt" DESC
            `);
        res.json(payments);
    } catch (error) {
        console.error('Error fetching payments:', error);
        res.status(500).json({ error: 'Failed to fetch payments' });
    }
});

// ──────────────────────────────────────────────
// Admin Dashboard
// ──────────────────────────────────────────────

app.get('/api/admin/dashboard', requireRole('admin'), async (req, res) => {
    try {
        const providerId = req.auth?.providerId ? Number(req.auth.providerId) : defaultProviderId;

        const revenueRows = providerId
            ? await query(`
                SELECT COUNT(*) AS "totalTokens",
                       COUNT(CASE WHEN t.status = 'completed' THEN 1 END) AS "completedTokens",
                       COALESCE(SUM(a.price), 0) AS "totalRevenue"
                FROM tokens t
                LEFT JOIN activities a ON t."activityId" = a.id
                LEFT JOIN users u ON t."userId" = u.id
                WHERE COALESCE(a."providerId", u."providerId") = $1
            `, [providerId])
            : await query(`
                SELECT COUNT(*) AS "totalTokens",
                       COUNT(CASE WHEN t.status = 'completed' THEN 1 END) AS "completedTokens",
                       COALESCE(SUM(a.price), 0) AS "totalRevenue"
                FROM tokens t
                LEFT JOIN activities a ON t."activityId" = a.id
            `);
        const revenue = revenueRows[0];

        const capacityRows = providerId
            ? await query(`
                SELECT SUM(capacity) AS "totalCapacity", SUM("currentOccupancy") AS "totalOccupancy"
                FROM activities WHERE "isActive" = true AND "providerId" = $1
            `, [providerId])
            : await query(`
                SELECT SUM(capacity) AS "totalCapacity", SUM("currentOccupancy") AS "totalOccupancy"
                FROM activities WHERE "isActive" = true
            `);
        const capacity = capacityRows[0];

        const staffRows = providerId
            ? await query(`
                SELECT COUNT(*) AS "activeStaff"
                FROM users u
                JOIN staff s ON u.id = s."userId"
                WHERE s.status = 'active' AND u."isActive" = true AND s."isActive" = true AND u."providerId" = $1
            `, [providerId])
            : await query(`
                SELECT COUNT(*) AS "activeStaff"
                FROM users u
                JOIN staff s ON u.id = s."userId"
                WHERE s.status = 'active' AND u."isActive" = true AND s."isActive" = true
            `);
        const staff = staffRows[0];

        const weeklyRows = providerId
            ? await query(`
                SELECT TO_CHAR(d.dt, 'YYYY-MM-DD') AS date,
                       COALESCE(t.cnt, 0) AS visitors
                FROM (
                    SELECT CURRENT_DATE - (seq || ' days')::interval AS dt
                    FROM generate_series(0, 6) AS seq
                ) d
                LEFT JOIN (
                    SELECT DATE(tk."createdAt") AS token_date, COUNT(*) AS cnt
                    FROM tokens tk
                    LEFT JOIN activities a ON tk."activityId" = a.id
                    LEFT JOIN users u ON tk."userId" = u.id
                    WHERE tk."createdAt" >= CURRENT_DATE - interval '6 days'
                      AND tk."createdAt" < CURRENT_DATE + interval '1 day'
                      AND COALESCE(a."providerId", u."providerId") = $1
                    GROUP BY DATE(tk."createdAt")
                ) t ON t.token_date = d.dt::date
                ORDER BY d.dt ASC
            `, [providerId])
            : await query(`
                SELECT TO_CHAR(d.dt, 'YYYY-MM-DD') AS date,
                       COALESCE(t.cnt, 0) AS visitors
                FROM (
                    SELECT CURRENT_DATE - (seq || ' days')::interval AS dt
                    FROM generate_series(0, 6) AS seq
                ) d
                LEFT JOIN (
                    SELECT DATE("createdAt") AS token_date, COUNT(*) AS cnt
                    FROM tokens
                    WHERE "createdAt" >= CURRENT_DATE - interval '6 days'
                      AND "createdAt" < CURRENT_DATE + interval '1 day'
                    GROUP BY DATE("createdAt")
                ) t ON t.token_date = d.dt::date
                ORDER BY d.dt ASC
            `);

        res.json({
            totalRevenue: Number(revenue.totalRevenue) || 0,
            totalTokens: Number(revenue.totalTokens) || 0,
            completedTokens: Number(revenue.completedTokens) || 0,
            totalCapacity: Number(capacity.totalCapacity) || 0,
            totalOccupancy: Number(capacity.totalOccupancy) || 0,
            activeStaff: Number(staff.activeStaff) || 0,
            weeklyData: weeklyRows.map(r => ({ date: r.date, visitors: Number(r.visitors) || 0 })),
        });
    } catch (error) {
        console.error('Dashboard error:', error);
        res.status(500).json({ error: 'Failed to fetch dashboard data' });
    }
});

app.post('/api/feedback', requireAuth, async (req, res) => {
    try {
        // The author is the authenticated caller, never a body field — otherwise
        // anyone could file feedback under someone else's account.
        const userId = req.auth!.userId;
        const { activityId, rating, comment } = req.body;

        if (!activityId || !rating) return res.status(400).json({ error: 'activityId and rating required' });
        if (rating < 1 || rating > 5) return res.status(400).json({ error: 'Rating must be between 1 and 5' });

        if (req.auth?.providerId) {
            const actCheck = await query('SELECT id FROM activities WHERE id = $1 AND "providerId" = $2', [activityId, Number(req.auth.providerId)]);
            if (actCheck.length === 0) return res.status(404).json({ error: 'Activity not found' });
        }

        const rows = await query(
            `INSERT INTO feedback ("userId", "activityId", rating, comment) VALUES ($1, $2, $3, $4) RETURNING id`,
            [userId, activityId, rating, comment]
        );

        await pool.query(`
            UPDATE activities
            SET rating = (SELECT AVG(rating) FROM feedback WHERE "activityId" = $1),
                "reviewCount" = (SELECT COUNT(*) FROM feedback WHERE "activityId" = $1)
            WHERE id = $1
        `, [activityId]);

        res.status(201).json({ message: 'Feedback submitted successfully', id: rows[0].id });
    } catch (error) {
        console.error('Feedback submission error:', error);
        res.status(500).json({ error: 'Failed to submit feedback' });
    }
});

app.get('/api/admin/export-report', requireRole('admin'), async (req, res) => {
    try {
        const providerId = req.auth?.providerId ? Number(req.auth.providerId) : defaultProviderId;

        const tokens = providerId
            ? await query(`
                SELECT t.code, t.status, t."createdAt", t."usedAt",
                       a.name AS activity, a.price AS amount, u.username AS "userName"
                FROM tokens t
                JOIN activities a ON t."activityId" = a.id
                LEFT JOIN users u ON t."userId" = u.id
                WHERE COALESCE(a."providerId", u."providerId") = $1
                ORDER BY t."createdAt" DESC
            `, [providerId])
            : await query(`
                SELECT t.code, t.status, t."createdAt", t."usedAt",
                       a.name AS activity, a.price AS amount, u.username AS "userName"
                FROM tokens t
                JOIN activities a ON t."activityId" = a.id
                LEFT JOIN users u ON t."userId" = u.id
                ORDER BY t."createdAt" DESC
            `);

        const activities = providerId
            ? await query(`
                SELECT name, capacity, "currentOccupancy", rating, "reviewCount"
                FROM activities WHERE "isActive" = true AND "providerId" = $1
            `, [providerId])
            : await query(`
                SELECT name, capacity, "currentOccupancy", rating, "reviewCount"
                FROM activities WHERE "isActive" = true
            `);

        const staff = providerId
            ? await query(`
                SELECT u.username AS name, u.email, u.role, s.status, a.name AS zone
                FROM users u
                JOIN staff s ON u.id = s."userId"
                LEFT JOIN "staffActivities" sa ON s.id = sa."staffId" AND sa."isActive" = true
                LEFT JOIN activities a ON sa."activityId" = a.id AND a."isActive" = true
                WHERE u."isActive" = true AND s."isActive" = true AND u."providerId" = $1
            `, [providerId])
            : await query(`
                SELECT u.username AS name, u.email, u.role, s.status, a.name AS zone
                FROM users u
                JOIN staff s ON u.id = s."userId"
                LEFT JOIN "staffActivities" sa ON s.id = sa."staffId" AND sa."isActive" = true
                LEFT JOIN activities a ON sa."activityId" = a.id AND a."isActive" = true
                WHERE u."isActive" = true AND s."isActive" = true
            `);

        const totalRevenue = tokens.reduce((sum, t) => sum + Number(t.amount || 0), 0);

        res.json({
            summary: {
                totalTokens: tokens.length,
                completedTokens: tokens.filter(t => t.status === 'completed').length,
                totalRevenue,
                totalActivities: activities.length,
                totalStaff: staff.length,
                generatedDate: new Date().toLocaleDateString(),
            },
            recentTokens: tokens.slice(0, 50),
            activities,
            staff,
        });
    } catch (error) {
        console.error('Export report error:', error);
        res.status(500).json({ error: 'Failed to export report' });
    }
});

// ──────────────────────────────────────────────
// 404 + Central Error Handling
// ──────────────────────────────────────────────

app.use((req, res) => {
    res.status(404).json({ error: `Route not found: ${req.method} ${req.path}` });
});

app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(`[Error] ${req.method} ${req.originalUrl}:`, err.stack || err.message);

    if (res.headersSent) {
        res.end();
        return;
    }

    const status = (err as { status?: number; statusCode?: number }).status
        || (err as { statusCode?: number }).statusCode
        || 500;

    res.status(status >= 400 && status < 600 ? status : 500).json({
        error: status === 500 ? 'Internal Server Error' : err.message,
    });
});

// ──────────────────────────────────────────────
// Server Startup
// ──────────────────────────────────────────────

const HOST = process.env.HOST || '0.0.0.0';
let httpServer: import('http').Server | null = null;
let shuttingDown = false;

async function startServer(): Promise<void> {
    const dbConnected = await initializeDatabase();
    if (!dbConnected) {
        console.error('Could not start server: database connection failed');
        process.exit(1);
    }

    try {
        await ensureM1Schema();
    } catch (error) {
        console.error('Could not apply M1 schema:', error);
        process.exit(1);
    }

    // Route is now registered at module level, not inside this function.
    httpServer = app.listen(PORT, HOST);

    // CRITICAL: 'error' on a net.Server is an EventEmitter error. Without a
    // listener Node treats it as an uncaught exception and the process dies —
    // this is what EADDRINUSE looks like from the outside ("server just died").
    httpServer.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE') {
            console.error(`✗ Port ${PORT} is already in use. Another copy of the server (or a zombie process) is holding it.`);
            console.error(`  Find it:  netstat -ano | findstr :${PORT}`);
            console.error(`  Kill it:  taskkill /PID <pid> /F`);
        } else if (err.code === 'EACCES') {
            console.error(`✗ Permission denied binding port ${PORT}. Try a port above 1024 or run as an elevated shell.`);
        } else if (err.code === 'EADDRNOTAVAIL') {
            console.error(`✗ Host ${HOST} is not available on this machine.`);
        } else {
            console.error('✗ HTTP server error:', err);
        }
        process.exit(1);
    });

    httpServer.on('listening', () => {
        console.log(`✓ Server running on http://${HOST}:${PORT}  (pid ${process.pid})`);
        console.log(`  Mode     : ${SERVER_MODE}${SERVER_MODE === 'online' ? ' (backend/.env.production)' : ' (backend/.env)'}`);
        console.log(`  Database : ${process.env.DATABASE_URL ? 'DATABASE_URL (host redacted)' : `${process.env.DB_HOST}:${process.env.DB_PORT || '5432'}/${process.env.DB_NAME}`}  ssl=${DB_SSL ? 'on' : 'off'}`);
        console.log(`  Uploads  : ${UPLOAD_DIR}`);
        console.log(`  Liveness : http://localhost:${PORT}/ping`);
        console.log(`  Readiness: http://localhost:${PORT}/api/health`);
    });

    // A hung request must not hold a socket forever.
    httpServer.requestTimeout = 30_000;
    httpServer.headersTimeout = 20_000;
    httpServer.keepAliveTimeout = 10_000;
    httpServer.maxRequestsPerSocket = 1000;
}

// Graceful shutdown: stop accepting, drain, close the pool, then exit.
function shutdown(signal: string): void {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n${signal} received — shutting down gracefully…`);

    const forceExit = setTimeout(() => {
        console.error('Shutdown timed out after 10s — forcing exit.');
        process.exit(1);
    }, 10_000);
    forceExit.unref();

    const done = () => {
        clearTimeout(forceExit);
        process.exit(0);
    };

    if (httpServer) httpServer.close(done);
    else done();

    // Always drain the pool so Postgres doesn't keep the process alive.
    Promise.resolve(pool?.end()).catch(() => undefined).finally(done);
}

// Never let a stray rejection or throw take the whole process down silently.
process.on('unhandledRejection', (reason) => {
    console.error('[FATAL] Unhandled promise rejection:', reason);
});

process.on('uncaughtException', (err) => {
    console.error('[FATAL] Uncaught exception:', err);
    // The process is in an undefined state; drain and restart cleanly.
    shutdown('uncaughtException');
});

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

startServer().catch((error) => {
    console.error('Fatal startup error:', error);
    process.exit(1);
});
