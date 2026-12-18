/* server.js — Honest Boost (PostgreSQL + Railway) */
require('dotenv').config();

const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const nodemailer = require('nodemailer');

/* Stripe is only loaded when a secret is present so local/dev boots stay
 * dependency-light and don't make network calls. Missing STRIPE_SECRET makes
 * checkouts fail closed with a clear 503 instead of a broken payment flow. */
const stripe = process.env.STRIPE_SECRET ? require('stripe')(process.env.STRIPE_SECRET) : null;

/* InfinitePay (Brazilian PSP supporting Pix with zero fee). The handle is the
 * merchant InfiniteTag (without the leading $) from the "Checkout Integrado"
 * config. Payment links + status checks use this same handle. */
const INFINITEPAY_HANDLE = (process.env.INFINITEPAY_HANDLE || '').trim() || null;

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HAS_EXTERNAL_DB = Boolean(process.env.DATABASE_URL);
/* Produção NÃO é só NODE_ENV: hosts como Railway nem sempre definem
 * NODE_ENV=production. Se há DATABASE_URL (banco real, com dados de
 * clientes), tratamos como produção para cookie Secure, trust proxy, store
 * de sessão em Postgres e — o mais importante — nunca devolver token de
 * reset/verificação na resposta. Sem DATABASE_URL e sem NODE_ENV=production
 * é o único modo "dev local". */
const IS_PRODUCTION = process.env.NODE_ENV === 'production' || HAS_EXTERNAL_DB;
const SESSION_SECRET = process.env.SESSION_SECRET || '';

/* A weak or missing session secret lets anyone forge auth cookies. A default
 * 'dev-secret' is only acceptable for pure local development without a real
 * database. Anywhere else — production, staging, or any deploy that connects
 * to a real DATABASE_URL — we refuse to boot. Relying on NODE_ENV alone is
 * fragile because some hosts (e.g. Railway) do not always set
 * NODE_ENV=production. */
if ((IS_PRODUCTION || HAS_EXTERNAL_DB) && SESSION_SECRET.length < 32) {
  throw new Error('SESSION_SECRET must be set to at least 32 characters in production.');
}

/* Database lazy load */
let db = null;
let dbReady = false;
let dbInitPromise = null;

function getDb() {
  if (!db) {
    const { initSchema, get: dbGet, all: dbAll, run: dbRun, withTransaction, hasLicenseOrderUnique } = require('./src/db');
    db = {
      initSchema,
      dbGet,
      dbAll,
      dbRun,
      withTransaction,
      /* O índice único de licenses(order_id) pode não existir quando há
       * duplicatas legadas (a migração o cria em try/catch e segue). Sem o
       * índice, um "ON CONFLICT (order_id)" no INSERT de licenças lançaria
       * erro e derrubaria o webhook — então ele só é usado se o índice existir. */
      licenseConflict: () => (hasLicenseOrderUnique() ? ' ON CONFLICT (order_id) DO NOTHING' : ''),
    };
  }
  return db;
}

function createSessionStore() {
  if (!IS_PRODUCTION || !process.env.DATABASE_URL) return undefined;
  const PgSession = require('connect-pg-simple')(session);
  const { getPool } = require('./src/db');
  return new PgSession({
    pool: getPool(),
    tableName: 'user_sessions',
    createTableIfMissing: true,
    pruneSessionInterval: 60 * 15,
    ttl: 60 * 60 * 24 * 7,
  });
}

/* Middleware */
/* Middleware */
/* Stripe webhook runs before express.json so the raw body stays available
 * for signature verification (json() would consume the stream). */
app.post('/webhook', express.raw({ type: 'application/json' }), webhookHandler);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

if (IS_PRODUCTION) app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: false,
}));

/* Session - memory store for boot, switch to PG later. If we got here with
 * an external DB, the guard above already ensured a strong SESSION_SECRET. */
app.use(session({
  name: 'hb.sid',
  secret: SESSION_SECRET || 'dev-secret',
  store: createSessionStore(),
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    secure: IS_PRODUCTION,
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 1000 * 60 * 60 * 24 * 7
  }
}));

/* Legacy pages removed in the site cleanup kept as 301s so old links and
 * search engines don't land on 404s. */
const LEGACY_REDIRECTS = {
  '/index-premium.html': '/',
  '/index.hb.html': '/',
  '/app.html': '/dashboard',
  '/changelog.html': '/',
  '/about-honest.html': '/',
  '/admin-honest.html': '/admin',
  '/contact-honest.html': '/contact.html',
  '/privacy-honest.html': '/privacy.html',
  '/terms-honest.html': '/terms.html',
  '/download-honest.html': '/download.html'
};
app.use((req, res, next) => {
  const target = LEGACY_REDIRECTS[req.path];
  if (target) return res.redirect(301, target);
  return next();
});

app.use(express.static(path.join(__dirname, 'public')));

/* Sessão manual via express-session (req.session.user). Sem Passport/Google OAuth.
 *
 * Alguns trechos (checkout Stripe) leem `req.user`, que NADA populava — o
 * vínculo de Customer e o metadata.userId eram código morto. Espelhamos a
 * sessão em req.user aqui, num único ponto. */
app.use((req, res, next) => {
  const user = (req.session && req.session.user) || null;
  if (user) req.user = { id: user.id, email: user.username, username: user.username, role: user.role };
  return next();
});

/* Invalidação de sessões antigas: cada usuário tem session_version no banco;
 * reset de senha incrementa a versão e qualquer sessão emitida antes (cookie
 * roubado, outro navegador) deixa de valer no próximo request autenticado.
 * Sessões anteriores a este deploy não têm sessionVersion — tratadas como 0,
 * que é o default da coluna, então ninguém é deslogado na subida. */
app.use(async (req, res, next) => {
  const sessUser = req.session && req.session.user;
  if (!sessUser || !dbReady) return next();
  if (!req.path.startsWith('/api') && req.path !== '/dashboard' && req.path !== '/admin') return next();
  try {
    const row = await getDb().dbGet(
      'SELECT session_version, email_verified FROM users WHERE id = $1', [sessUser.id]
    );
    const currentVersion = row ? Number(row.session_version) || 0 : null;
    if (currentVersion === null || currentVersion !== (Number(sessUser.sessionVersion) || 0)) {
      req.user = null;
      return req.session.destroy(() => next());
    }
    sessUser.emailVerified = Boolean(row.email_verified) || sessUser.role === 'admin';
  } catch (err) {
    console.warn('Session version check failed:', err && err.message ? err.message : err);
  }
  return next();
});

async function provisionConfiguredAdmin() {
  const email = normalizeEmail(process.env.ADMIN_USER);
  const password = process.env.ADMIN_PASS;
  if (!isValidEmail(email) || typeof password !== 'string' || password.length < 8) return;
  const hash = await bcrypt.hash(password, 12);
  await getDb().dbRun(
    `INSERT INTO users (username, password_hash, nickname, role, email_verified, created_at)
     VALUES ($1, $2, $3, $4, TRUE, $5)
     ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role, email_verified = TRUE`,
    [email, hash, 'Admin', 'admin', new Date().toISOString()]
  );
}

async function ensureDbReady() {
  if (dbReady) return true;
  if (!dbInitPromise) {
    dbInitPromise = getDb().initSchema()
      .then(async () => {
        await provisionConfiguredAdmin();
        dbReady = true;
        return true;
      })
      .catch((err) => {
        dbInitPromise = null;
        // Logged once per failed attempt so Railway's deploy logs show the
        // real Postgres error (auth failure, wrong host, missing SSL, etc.)
        // instead of every route silently returning database_not_ready.
        console.error('✗ Database not ready:', err && err.message ? err.message : err);
        throw err;
      });
  }
  return dbInitPromise;
}

/* Auth helpers */
function requireAuth(req, res, next) {
  if (req.session && req.session.user) return next();
  return res.status(401).json({ error: 'not_authenticated', loginUrl: '/login.html' });
}

function requireAdmin(req, res, next) {
  if (req.session && req.session.user && req.session.user.role === 'admin') return next();
  if (req.session && req.session.user) return res.status(403).json({ error: 'forbidden' });
  return res.status(401).json({ error: 'not_authenticated', loginUrl: '/login.html' });
}

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/* Rate limiters */
  const loginLimiter = rateLimit({ windowMs: 60 * 1000, max: 5 });
  // App desktop valida a chave no boot + no login manual; folga p/ retries e cold start.
  const appAuthLimiter = rateLimit({ windowMs: 60 * 1000, max: 20 });
const registerLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 10 });
const resetLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 5 });
const verifyEmailLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 30 });
const resendVerificationLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 5 });
// Download público e abundante (instalador inútil sem licença); só anti-abuso.
const downloadLimiter = rateLimit({ windowMs: 60 * 1000, max: 30 });

/* Validation */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validateCredentials(body) {
  const errors = [];
  const username = body.username;
  const password = body.password;
  if (!username || typeof username !== 'string' || !username.trim()) errors.push('username_required');
  else if (username.length > 254) errors.push('username_too_long');
  else if (!EMAIL_RE.test(username.trim())) errors.push('username_must_be_email');
  if (!password || typeof password !== 'string' || password.length < 8) errors.push('password_too_short');
  else if (password.length > 200) errors.push('password_too_long');
  return errors;
}

function newLicenseKey() {
  return 'HB-' + uuidv4().replace(/-/g, '').toUpperCase().match(/.{1,4}/g).join('-');
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function isValidEmail(value) {
  return EMAIL_RE.test(normalizeEmail(value));
}

/* Recibo do pedido: token aleatório gerado na criação do checkout, gravado
 * apenas como hash em orders.receipt_token_hash com expiração no servidor.
 * O token cru só existe na success_url/redirect do provedor e, depois da
 * troca na rota /checkout/success (que rotaciona o hash), no cookie httpOnly
 * do comprador. Antes o "token" era um HMAC determinístico do orderId que a
 * rota pública de sucesso cunhava para qualquer pedido — quem soubesse um
 * orderId recuperava a licença para sempre. Pedidos legados (sem hash) só
 * são acessíveis pelo dono logado com e-mail verificado ou pelo admin. */
const RECEIPT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RECEIPT_PENDING_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function newReceiptToken() {
  return crypto.randomBytes(32).toString('hex');
}

function hashToken(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function receiptTokenValid(order, rawToken) {
  if (!order || !order.receipt_token_hash || !rawToken) return false;
  if (!order.receipt_expires_at || Number(order.receipt_expires_at) <= Date.now()) return false;
  return timingSafeEqualStr(hashToken(rawToken), order.receipt_token_hash);
}

function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq > -1 && part.slice(0, eq).trim() === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return null;
}

function licenseIsCurrent(license) {
  if (!license || license.status !== 'active') return false;
  if (!license.expires_at) return true;
  const exp = new Date(license.expires_at).getTime();
  return Number.isFinite(exp) && exp > Date.now();
}

function publicOrder(order, license) {
  return {
    orderId: order.order_id,
    product: order.product,
    amount: order.amount,
    status: order.status,
    createdAt: order.created_at,
    license: licenseIsCurrent(license) ? license.license_key : null
  };
}

async function activeLicenseForEmail(email) {
  // Licença expirada não gera entitlement, mesmo com status='active'.
  return getDb().dbGet(
    `SELECT * FROM licenses
      WHERE email = $1 AND status = 'active'
        AND (expires_at IS NULL OR expires_at > $2)
      ORDER BY created_at DESC LIMIT 1`,
    [email, new Date().toISOString()]
  );
}

/* Entitlement exige prova de posse do e-mail. Sem verificação, qualquer
 * pessoa se cadastrava com o e-mail de um comprador convidado e herdava a
 * licença dele (keys premium, dispositivos, remoção de máquinas). Admin é
 * isento; contas anteriores à coluna foram grandfathered na migração. */
async function accountEntitlement(email, { emailVerified = false, isAdmin = false } = {}) {
  const verified = Boolean(emailVerified) || Boolean(isAdmin);
  const license = verified ? await activeLicenseForEmail(email) : null;
  const product = license ? require('./src/products').getProduct(license.product) : null;
  const isPremium = Boolean(license && product);
  // Sem período de teste: só licença ativa e vigente gera keys. Usuários sem
  // licença não têm direito a key (trial de 4h removido do produto).
  return {
    license: isPremium ? license : null,
    product: isPremium ? product : null,
    emailVerified: verified,
    tier: isPremium ? product.id : 'trial',
    keyType: isPremium ? 'premium' : null,
    maxActiveKeys: isPremium ? (product.seats || 1) : 0,
    keyTtlMs: isPremium ? 365 * 24 * 60 * 60 * 1000 : 0
  };
}

/* Emite (ou reemite) o token de verificação de e-mail e envia o link quando
 * há SMTP. O token cru nunca é gravado — só o hash, com validade de 24h.
 * Retorna true se o e-mail foi despachado. */
async function sendVerificationEmail(req, userId, email) {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const expires = Date.now() + 24 * 60 * 60 * 1000;
  await getDb().dbRun(
    'UPDATE users SET email_verify_token = $1, email_verify_expires = $2 WHERE id = $3',
    [hashToken(rawToken), expires, userId]
  );
  const { sendEmail, emailConfigured } = require('./src/email');
  if (!emailConfigured()) return false;
  const baseUrl = (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const verifyUrl = `${baseUrl}/api/verify-email?token=${encodeURIComponent(rawToken)}`;
  return sendEmail({
    to: email,
    subject: 'Confirme seu e-mail — Honest Boost',
    text: `Confirme que este e-mail é seu para liberar sua licença e o dashboard (link válido por 24 horas): ${verifyUrl}`
  });
}

async function audit(req, action, details) {
  try {
    const user = req.session && req.session.user;
    await require('./src/audit').log(null, {
      userId: user && user.id,
      action,
      details: details ? JSON.stringify(details) : null,
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    });
  } catch (err) {
    console.warn('Audit log failed:', err && err.message ? err.message : err);
  }
}

/* Provisionamento idempotente e transacional de um pedido pago (Stripe e
 * InfinitePay compartilham este caminho).
 *
 * - Advisory lock por pedido serializa entregas concorrentes do mesmo
 *   webhook, então a idempotência não depende só do índice único
 *   licenses(order_id) (que pode não existir com duplicatas legadas).
 * - Pedido e licença são gravados na mesma transação; o UPDATE do pedido é
 *   condicionado a status<>'paid' (reentrega não reescreve paid_at).
 * - A licença é inserida com ON CONFLICT DO NOTHING RETURNING quando o
 *   índice único existe; o e-mail com a chave só é enviado se a linha foi
 *   realmente criada nesta entrega (antes, um INSERT ignorado pelo
 *   ON CONFLICT ainda disparava e-mail com uma chave inexistente no banco).
 * Retorna { licenseCreated, licenseKey } — licenseKey só quando criada agora. */
async function provisionPaidOrder({ orderId, email, product, amount, provider, paidAt, paymentIntentId }) {
  return getDb().withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['order:' + orderId]);

    const existingOrder = await client.query(
      'SELECT order_id, status FROM orders WHERE order_id = $1 FOR UPDATE', [orderId]
    );
    if (!existingOrder.rows.length) {
      await client.query(
        `INSERT INTO orders (order_id, email, product, amount, status, provider, paid_at, payment_intent_id, created_at)
         VALUES ($1,$2,$3,$4,'paid',$5,$6,$7,$6)`,
        [orderId, email, product.id, amount, provider, paidAt, paymentIntentId || null]
      );
    } else if (existingOrder.rows[0].status !== 'paid') {
      await client.query(
        `UPDATE orders
            SET status = 'paid', paid_at = $2, provider = $3,
                payment_intent_id = COALESCE($4, payment_intent_id)
          WHERE order_id = $1 AND status <> 'paid'`,
        [orderId, paidAt, provider, paymentIntentId || null]
      );
    } else if (paymentIntentId) {
      await client.query(
        'UPDATE orders SET payment_intent_id = COALESCE(payment_intent_id, $2) WHERE order_id = $1',
        [orderId, paymentIntentId]
      );
    }

    const existingLicense = await client.query(
      'SELECT id FROM licenses WHERE order_id = $1 LIMIT 1', [orderId]
    );
    if (existingLicense.rows.length) return { licenseCreated: false, licenseKey: null };

    const licenseKey = newLicenseKey();
    const inserted = await client.query(
      `INSERT INTO licenses (license_key, email, product, status, order_id, activated_at, created_at)
       VALUES ($1,$2,$3,'active',$4,$5,$5)` + getDb().licenseConflict() + ' RETURNING license_key',
      [licenseKey, email, product.id, orderId, paidAt]
    );
    if (!inserted.rows.length) return { licenseCreated: false, licenseKey: null };
    return { licenseCreated: true, licenseKey: inserted.rows[0].license_key };
  });
}

/* Revoga a licença de um pedido (reembolso/disputa) e, se o comprador ficar
 * sem nenhuma outra licença vigente, revoga também as keys premium dele —
 * sem isso a key já emitida continuava valendo como Pro por até 1 ano.
 * Keys emitidas pelo admin (license_id NULL) do mesmo usuário também caem
 * nesse corte quando não resta licença; suporte pode reemitir depois. */
async function revokeOrderLicense(orderId, reason) {
  return getDb().withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['order:' + orderId]);
    const now = new Date().toISOString();
    const revoked = await client.query(
      `UPDATE licenses SET status = 'revoked', revoked_at = $2, revoke_reason = $3
        WHERE order_id = $1 AND status = 'active'
        RETURNING email`,
      [orderId, now, reason]
    );
    const emails = [...new Set(revoked.rows.map((r) => r.email).filter(Boolean))];
    for (const email of emails) {
      const remaining = await client.query(
        `SELECT 1 FROM licenses
          WHERE email = $1 AND status = 'active'
            AND (expires_at IS NULL OR expires_at > $2) LIMIT 1`,
        [email, now]
      );
      if (!remaining.rows.length) {
        await client.query(
          `UPDATE api_keys SET status = 'revoked', revoked_at = $2, revoke_reason = $3
            WHERE status = 'active' AND key_type = 'premium'
              AND user_id IN (SELECT id FROM users WHERE username = $1)`,
          [email, now, reason]
        );
      }
    }
    return { revokedLicenses: revoked.rows.length, emails };
  });
}

/* Localiza o pedido de uma cobrança Stripe pelo payment_intent gravado no
 * provisionamento. Pedidos legados (anteriores à coluna) são resolvidos
 * consultando as Checkout Sessions daquele payment_intent — o id da sessão
 * é o nosso order_id. */
async function findOrderIdByPaymentIntent(paymentIntentId) {
  if (!paymentIntentId) return null;
  const row = await getDb().dbGet(
    'SELECT order_id FROM orders WHERE payment_intent_id = $1 ORDER BY created_at DESC LIMIT 1',
    [paymentIntentId]
  );
  if (row) return row.order_id;
  if (stripe) {
    try {
      const sessions = await stripe.checkout.sessions.list({ payment_intent: paymentIntentId, limit: 1 });
      if (sessions.data && sessions.data.length) return sessions.data[0].id;
    } catch (err) {
      console.error('✗ Stripe: falha ao localizar sessão pelo payment_intent', err && err.message ? err.message : err);
    }
  }
  return null;
}

/* Stripe webhook — creates the order and activates a license for the buyer's
 * email, then (optionally) emails the key. Registered early (raw body), so it
 * is written as a hoisted function declaration instead of using asyncRoute. */
async function webhookHandler(req, res) {
  try {
    if (!stripe) return res.status(503).json({ error: 'stripe_not_configured' });
    const sig = req.headers['stripe-signature'];
    const secret = process.env.PAYMENT_WEBHOOK_SECRET;
    if (!secret) return res.status(503).json({ error: 'webhook_not_configured' });
    let event;
    try {
      event = stripe.webhooks.constructEvent(req.body, sig || '', secret);
    } catch (err) {
      return res.status(400).json({ error: 'invalid_signature' });
    }

    if (event.type === 'checkout.session.completed'
        || event.type === 'checkout.session.async_payment_succeeded') {
      const session = event.data.object;

      /* `checkout.session.completed` NÃO significa necessariamente que o
       * dinheiro entrou: em métodos com confirmação assíncrona (boleto, e
       * alguns fluxos de Pix) a sessão chega aqui com payment_status 'unpaid',
       * e o pagamento só se confirma depois via async_payment_succeeded —
       * que agora também provisiona (antes era ignorado e o cliente pagava
       * sem receber a licença). */
      const paymentStatus = session.payment_status;
      if (paymentStatus && paymentStatus !== 'paid' && paymentStatus !== 'no_payment_required') {
        console.warn('⚠ Stripe: sessão concluída sem pagamento confirmado — aguardando confirmação', {
          sessionId: session.id, paymentStatus
        });
        return res.json({ received: true, deferred: true, paymentStatus });
      }

      const email = normalizeEmail(
        (session.metadata && session.metadata.email) || session.customer_email
      );
      const { getProduct } = require('./src/products');
      const productId = session.metadata && session.metadata.product;
      const product = productId ? getProduct(productId) : null;

      /* Um pagamento concluído que não conseguimos provisionar NÃO pode
       * responder 200: o Stripe pararia de reenviar e o cliente ficaria sem a
       * licença. Responder 5xx faz o Stripe retentar o evento. */
      if (!product || !email) {
        console.error('✗ Stripe webhook: pagamento sem provisionamento', {
          sessionId: session.id,
          hasEmail: Boolean(email),
          productId: productId || null,
          metadata: session.metadata || null
        });
        return res.status(500).json({
          error: 'provisioning_failed',
          reason: !email ? 'missing_email' : 'unknown_product'
        });
      }

      await ensureDbReady();
      const paidAt = new Date(session.paid_at ? session.paid_at * 1000 : Date.now()).toISOString();
      const paidAmount = Number.isInteger(session.amount_total) ? session.amount_total : product.amount;

      /* Confere o valor pago contra o catálogo (o InfinitePay já faz isso).
       * Divergência indica preço desatualizado no Stripe — registra sem
       * bloquear a entrega, para não deixar o cliente sem licença. */
      if (Number.isInteger(session.amount_total) && session.amount_total !== product.amount) {
        console.warn('⚠ Stripe: valor pago difere do catálogo', {
          sessionId: session.id, pago: session.amount_total, catalogo: product.amount, product: product.id
        });
      }

      const { licenseCreated, licenseKey } = await provisionPaidOrder({
        orderId: session.id,
        email,
        product,
        amount: paidAmount,
        provider: 'stripe',
        paidAt,
        paymentIntentId: typeof session.payment_intent === 'string' ? session.payment_intent : null
      });
      if (licenseCreated) {
        await audit(req, 'payment.completed', {
          orderId: session.id, email, product: product.id, amount: session.amount_total
        });
        // Falha de email não pode ser silenciosa: a chave já está no banco e o
        // cliente precisa conseguir recuperá-la.
        sendLicenseEmail(email, licenseKey, product).catch((err) => {
          console.error('✗ Falha ao enviar email da licença (Stripe)', {
            orderId: session.id, email, erro: err && err.message ? err.message : String(err)
          });
        });
      }
      return res.json({ received: true });
    }

    if (event.type === 'checkout.session.async_payment_failed') {
      const session = event.data.object;
      await ensureDbReady();
      await getDb().dbRun(
        "UPDATE orders SET status = 'payment_failed' WHERE order_id = $1 AND status <> 'paid'",
        [session.id]
      );
      console.warn('⚠ Stripe: pagamento assíncrono falhou', { sessionId: session.id });
      return res.json({ received: true });
    }

    if (event.type === 'charge.refunded' || event.type === 'charge.dispute.created') {
      const obj = event.data.object;
      const isRefund = event.type === 'charge.refunded';
      /* Reembolso parcial não revoga: só o total (charge.refunded) derruba a
       * licença. Disputa aberta revoga de imediato; se for ganha depois,
       * charge.dispute.closed restaura (abaixo). */
      if (isRefund && obj.refunded !== true) {
        console.warn('⚠ Stripe: reembolso parcial — licença mantida', { chargeId: obj.id });
        return res.json({ received: true, partialRefund: true });
      }
      await ensureDbReady();
      let paymentIntentId = typeof obj.payment_intent === 'string' ? obj.payment_intent : null;
      if (!paymentIntentId && typeof obj.charge === 'string' && stripe) {
        // Disputas antigas podem não trazer payment_intent; resolve pelo charge.
        try {
          const charge = await stripe.charges.retrieve(obj.charge);
          paymentIntentId = typeof charge.payment_intent === 'string' ? charge.payment_intent : null;
        } catch (err) {
          console.error('✗ Stripe: falha ao resolver charge da disputa', err && err.message ? err.message : err);
        }
      }
      const orderId = await findOrderIdByPaymentIntent(paymentIntentId);
      if (!orderId) {
        console.error('✗ Stripe: reembolso/disputa sem pedido correspondente', {
          type: event.type, chargeId: obj.id || obj.charge || null
        });
        // 200 mesmo assim: retentar não cria o vínculo que falta; o log acima
        // é o sinal para revogação manual no admin.
        return res.json({ received: true, unmatched: true });
      }
      const reason = isRefund ? 'refund' : 'dispute';
      const { revokedLicenses } = await revokeOrderLicense(orderId, reason);
      await audit(req, isRefund ? 'payment.refunded' : 'payment.dispute', { orderId, revokedLicenses });
      return res.json({ received: true, revokedLicenses });
    }

    if (event.type === 'charge.dispute.closed') {
      const dispute = event.data.object;
      if (dispute.status === 'won') {
        await ensureDbReady();
        const paymentIntentId = typeof dispute.payment_intent === 'string' ? dispute.payment_intent : null;
        const orderId = await findOrderIdByPaymentIntent(paymentIntentId);
        if (orderId) {
          // Só restaura o que foi revogado por esta disputa; keys premium
          // revogadas não voltam (o cliente gera novas no dashboard).
          await getDb().dbRun(
            `UPDATE licenses SET status = 'active', revoked_at = NULL, revoke_reason = NULL
              WHERE order_id = $1 AND status = 'revoked' AND revoke_reason = 'dispute'`,
            [orderId]
          );
          await audit(req, 'payment.dispute_won', { orderId });
        }
      }
      return res.json({ received: true });
    }

    return res.json({ received: true });
  } catch (err) {
    console.error('Webhook error:', err);
    return res.status(500).json({ error: 'webhook_error' });
  }
}

/* Sends the license to the buyer when SMTP is configured; failures are silent
 * because the key is also available on the success page / dashboard. */
async function sendLicenseEmail(to, licenseKey, product) {
  const { sendEmail } = require('./src/email');
  await sendEmail({
    to,
    subject: 'Sua licença Honest Boost chegou!',
    text: `Olá!\n\nSua licença do plano ${product.name} está ativa.\n\nChave de licença: ${licenseKey}\n\nPara ativar: baixe o app, abra a tela Autenticação e cole essa chave — pronto, sem criar conta.\n\nGerencie seus dispositivos (limite do plano) em ${process.env.PUBLIC_BASE_URL || 'https://honest-boost.onrender.com'}/dashboard.\n\nHonest Boost`
  });
}

/* Routes */
app.get('/health', async (req, res) => {
  // Touches the database on purpose: with Neon's scale-to-zero, a periodic
  // health ping (e.g. a cron keepalive) keeps the compute warm, and the db
  // flag lets us see connection health without failing Render's check.
  // Orçamento curto (3s): o health check interno do Render tem timeout por
  // tentativa — esperar o Neon acordar (até 20s) aqui já derrubou deploys
  // com "Timed out waiting for internal health check".
  let db = false;
  try {
    const { getPool } = require('./src/db');
    await Promise.race([
      getPool().query('SELECT 1').then(() => { db = true; }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('health-db-slow')), 3000)),
    ]);
  } catch (err) {
    /* temporary — Neon may be waking up; still report ok to keep the check green */
  }
  res.json({ ok: true, db });
});

app.get('/api/me', asyncRoute(async (req, res) => {
  if (req.session && req.session.user) {
    return res.json({ authenticated: true, user: req.session.user });
  }
  return res.json({ authenticated: false });
}));

app.get('/api/products', (req, res) => {
  const { publicCatalog } = require('./src/products');
  res.json(publicCatalog());
});

app.post('/api/register', registerLimiter, asyncRoute(async (req, res) => {
  if (!dbReady) {
    try {
      await ensureDbReady();
    } catch (err) {
      return res.status(503).json({ error: 'database_not_ready' });
    }
  }
  
  const { nickname, username, password, confirmPassword } = req.body;
  const errors = validateCredentials({ username, password });
  if (errors.length) return res.status(400).json({ error: errors[0] });

  const nick = typeof nickname === 'string' ? nickname.trim() : '';
  if (!nick) return res.status(400).json({ error: 'nickname_required' });
  if (nick.length < 2 || nick.length > 30) return res.status(400).json({ error: 'nickname_invalid_length' });

  if (typeof confirmPassword !== 'string' || confirmPassword !== password) {
    return res.status(400).json({ error: 'passwords_do_not_match' });
  }
  
  const email = username.trim().toLowerCase();
  const existing = await getDb().dbGet('SELECT id FROM users WHERE username = $1', [email]);
  if (existing) return res.status(409).json({ error: 'user_already_exists' });
  
  const hash = await bcrypt.hash(password, 12);
  const inserted = await getDb().dbRun(
    'INSERT INTO users (username, password_hash, nickname, role, email_verified, created_at) VALUES ($1, $2, $3, $4, FALSE, $5) RETURNING id',
    [email, hash, nick, 'user', new Date().toISOString()]
  );
  const userId = inserted.rows && inserted.rows[0] && inserted.rows[0].id;
  await audit(req, 'user.register', { email });

  /* Sem confirmar o e-mail, a conta não herda licença nenhuma (entitlement
   * exige verificação). O envio é best-effort aqui: se o SMTP falhar, o
   * usuário pode pedir de novo logado em /api/resend-verification. */
  let verificationEmailSent = false;
  if (userId) {
    try {
      verificationEmailSent = await sendVerificationEmail(req, userId, email);
    } catch (err) {
      console.error('✗ Falha ao enviar email de verificação', { email, erro: err && err.message ? err.message : String(err) });
    }
  }

  return res.status(201).json({ ok: true, email, nickname: nick, emailVerified: false, verificationEmailSent });
}));

app.post('/api/login', loginLimiter, asyncRoute(async (req, res) => {
  if (!dbReady) {
    try {
      await ensureDbReady();
    } catch (err) {
      return res.status(503).json({ error: 'database_not_ready' });
    }
  }
  
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'missing_fields' });
  
  const email = username.trim().toLowerCase();
  const user = await getDb().dbGet('SELECT * FROM users WHERE username = $1', [email]);
  // Accounts created via Google OAuth have no password_hash; a password login
  // against them must fail cleanly (invalid_credentials), not crash the route.
  if (!user || !user.password_hash) return res.status(401).json({ error: 'invalid_credentials' });
  
  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) return res.status(401).json({ error: 'invalid_credentials' });

  const sessionUser = {
    id: user.id,
    username: user.username,
    nickname: user.nickname || null,
    role: user.role,
    emailVerified: Boolean(user.email_verified) || user.role === 'admin',
    sessionVersion: Number(user.session_version) || 0
  };
  // Regenera o id da sessão no login (anti session-fixation): qualquer sid
  // pré-login plantado por terceiro deixa de valer.
  await new Promise((resolve, reject) => {
    req.session.regenerate((err) => (err ? reject(err) : resolve()));
  });
  req.session.user = sessionUser;
  await audit(req, 'login', { email });
  return res.json({ ok: true, user: req.session.user });
}));

app.post('/api/logout', (req, res) => {
  const done = () => {
    res.clearCookie('hb.sid', {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: IS_PRODUCTION
    });
    return res.json({ ok: true });
  };
  if (req.session) return req.session.destroy(() => done());
  return done();
});

/* Confirmação de e-mail: o link enviado no cadastro/reenvio cai aqui. Token
 * aleatório, gravado só como hash, validade de 24h, uso único. */
app.get('/api/verify-email', verifyEmailLimiter, asyncRoute(async (req, res) => {
  try {
    await ensureDbReady();
  } catch {
    return res.status(503).json({ error: 'database_not_ready' });
  }
  // Link clicado no e-mail (navegador) volta para uma página amigável;
  // chamadas de API continuam recebendo JSON.
  const wantsHtml = String(req.get('accept') || '').includes('text/html');
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  if (!token) {
    if (wantsHtml) return res.redirect('/login.html?email_verified=0');
    return res.status(400).json({ error: 'invalid_token' });
  }
  const user = await getDb().dbGet(
    'SELECT id, username FROM users WHERE email_verify_token = $1 AND email_verify_expires > $2',
    [hashToken(token), Date.now()]
  );
  if (!user) {
    if (wantsHtml) return res.redirect('/login.html?email_verified=0');
    return res.status(400).json({ error: 'invalid_token' });
  }
  await getDb().dbRun(
    'UPDATE users SET email_verified = TRUE, email_verify_token = NULL, email_verify_expires = NULL WHERE id = $1',
    [user.id]
  );
  if (req.session && req.session.user && Number(req.session.user.id) === Number(user.id)) {
    req.session.user.emailVerified = true;
  }
  await audit(req, 'user.email_verified', { userId: user.id });
  if (wantsHtml) {
    const loggedIn = req.session && req.session.user && Number(req.session.user.id) === Number(user.id);
    return res.redirect(loggedIn ? '/dashboard?email_verified=1' : '/login.html?email_verified=1');
  }
  return res.json({ ok: true, emailVerified: true, email: user.username });
}));

app.post('/api/resend-verification', requireAuth, resendVerificationLimiter, asyncRoute(async (req, res) => {
  try {
    await ensureDbReady();
  } catch {
    return res.status(503).json({ error: 'database_not_ready' });
  }
  const user = await getDb().dbGet(
    'SELECT id, username, email_verified, role FROM users WHERE id = $1',
    [req.session.user.id]
  );
  if (!user) return res.status(404).json({ error: 'user_not_found' });
  if (user.email_verified || user.role === 'admin') {
    return res.json({ ok: true, emailVerified: true, alreadyVerified: true });
  }
  if (!require('./src/email').emailConfigured()) {
    return res.status(503).json({ error: 'email_not_configured' });
  }
  const sent = await sendVerificationEmail(req, user.id, user.username);
  await audit(req, 'user.verification_resent', { userId: user.id });
  return res.json({ ok: true, emailVerified: false, verificationEmailSent: sent });
}));

/* Password recovery. Tokens are stored hashed and never returned in production. */
app.post('/api/password-reset-request', resetLimiter, asyncRoute(async (req, res) => {
  try {
    await ensureDbReady();
  } catch {
    return res.status(503).json({ error: 'database_not_ready' });
  }

  const email = normalizeEmail(req.body && req.body.username);
  // Always return the same response so this endpoint cannot enumerate accounts.
  const response = { ok: true, message: 'Se a conta existir, um email de recuperação será enviado.' };
  if (!isValidEmail(email)) return res.json(response);

  const user = await getDb().dbGet('SELECT id FROM users WHERE username = $1', [email]);
  if (!user) return res.json(response);

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const expires = Date.now() + (60 * 60 * 1000);
  await getDb().dbRun('UPDATE users SET reset_token = $1, reset_expires = $2 WHERE id = $3', [tokenHash, expires, user.id]);

  const baseUrl = (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const resetUrl = `${baseUrl}/reset.html?token=${encodeURIComponent(rawToken)}`;
  const { sendEmail, emailConfigured } = require('./src/email');
  if (emailConfigured()) {
    await sendEmail({
      to: email,
      subject: 'Redefinição de senha — Honest Boost',
      text: `Use este link para redefinir sua senha (válido por 1 hora): ${resetUrl}`
    });
  } else if (!IS_PRODUCTION) {
    response.devToken = rawToken;
  } else {
    console.warn('Password reset requested but SMTP is not configured.');
  }
  return res.json(response);
}));

app.post('/api/password-reset-confirm', resetLimiter, asyncRoute(async (req, res) => {
  try {
    await ensureDbReady();
  } catch {
    return res.status(503).json({ error: 'database_not_ready' });
  }
  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  const newPassword = req.body?.newPassword;
  if (!token || typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 200) {
    return res.status(400).json({ error: 'invalid_password' });
  }
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const user = await getDb().dbGet(
    'SELECT id FROM users WHERE reset_token = $1 AND reset_expires > $2',
    [tokenHash, Date.now()]
  );
  if (!user) return res.status(400).json({ error: 'invalid_token' });
  const hash = await bcrypt.hash(newPassword, 12);
  const nowIso = new Date().toISOString();
  /* Reset derruba tudo que a senha antiga protegia: sessões existentes
   * (session_version++ invalida cookies já emitidos, inclusive com store em
   * memória) e API keys ativas. Quem clicou no link provou posse do e-mail,
   * então a conta também nasce verificada daqui. */
  await getDb().withTransaction(async (client) => {
    await client.query(
      `UPDATE users
          SET password_hash = $1, reset_token = NULL, reset_expires = NULL,
              email_verified = TRUE, email_verify_token = NULL, email_verify_expires = NULL,
              session_version = COALESCE(session_version, 0) + 1
        WHERE id = $2`,
      [hash, user.id]
    );
    await client.query(
      `UPDATE api_keys SET status = 'revoked', revoked_at = $2, revoke_reason = 'password_reset'
        WHERE user_id = $1 AND status = 'active'`,
      [user.id, nowIso]
    );
    // Limpeza imediata das sessões persistidas, quando a tabela existe
    // (checagem antes: um DELETE numa tabela inexistente abortaria a
    // transação inteira, mesmo com catch no JS).
    const sessTable = await client.query("SELECT to_regclass('public.user_sessions') AS reg");
    if (sessTable.rows[0] && sessTable.rows[0].reg) {
      await client.query(
        "DELETE FROM user_sessions WHERE sess -> 'user' ->> 'id' = $1",
        [String(user.id)]
      );
    }
  });
  await audit(req, 'password.reset_confirm', { userId: user.id });
  return res.json({ ok: true });
}));

/* Login exclusivamente email + senha (Google OAuth removido do produto). */
/* Laudo VirusTotal exibido DENTRO do site (sem redirecionar).
 * Requer VT_API_KEY (gratuita) e INSTALLER_SHA256 da release atual.
 * Cache 24h (falhas 1h); limite free do VT é 4 req/min — o cache cobre. */
const VT_API_KEY = (process.env.VT_API_KEY || '').trim() || null;
// Aceita com ou sem prefixo "sha256:"; exige 64 hex (evita consulta lixo).
const _rawSha = (process.env.INSTALLER_SHA256 || '').trim().toLowerCase().replace(/^sha256:/, '');
const INSTALLER_SHA256 = /^[0-9a-f]{64}$/.test(_rawSha) ? _rawSha : null;
let _vtCache = { at: 0, payload: null };
async function fetchVtReport() {
  if (!VT_API_KEY || !INSTALLER_SHA256) return { available: false, reason: 'not_configured' };
  if (Date.now() - _vtCache.at < 24 * 3600 * 1000 && _vtCache.payload) return _vtCache.payload;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const resp = await fetch(`https://www.virustotal.com/api/v3/files/${INSTALLER_SHA256}`, {
      headers: { 'x-apikey': VT_API_KEY },
      signal: ctrl.signal,
    });
    if (resp.status === 404) {
      const p = { available: false, reason: 'never_scanned' };
      _vtCache = { at: Date.now() - 23 * 3600 * 1000, payload: p }; // retry em 1h
      return p;
    }
    if (!resp.ok) {
      const p = { available: false, reason: `http_${resp.status}` };
      _vtCache = { at: Date.now() - 23 * 3600 * 1000, payload: p };
      return p;
    }
    const data = await resp.json();
    const attr = (data && data.data && data.data.attributes) || {};
    const stats = attr.last_analysis_stats || {};
    const malicious = Number(stats.malicious) || 0;
    const suspicious = Number(stats.suspicious) || 0;
    const undetected = Number(stats.undetected) || 0;
    const harmless = Number(stats.harmless) || 0;
    const total = malicious + suspicious + undetected + harmless
      + (Number(stats.timeout) || 0) + (Number(stats.failure) || 0);
    const payload = {
      available: true,
      malicious, suspicious, undetected, harmless, total,
      clean: malicious === 0 && suspicious === 0,
      scannedAt: attr.last_analysis_date ? new Date(attr.last_analysis_date * 1000).toISOString() : null,
      permalink: `https://www.virustotal.com/gui/file/${INSTALLER_SHA256}/detection`,
    };
    _vtCache = { at: Date.now(), payload };
    return payload;
  } catch (e) {
    const p = { available: false, reason: 'fetch_failed' };
    _vtCache = { at: Date.now() - 23 * 3600 * 1000, payload: p };
    return p;
  } finally {
    clearTimeout(timer);
  }
}
app.get('/api/security/report', asyncRoute(async (req, res) => {
  const asset = await resolveInstallerAsset().catch(() => null);
  const vt = await fetchVtReport();
  return res.json({
    ok: true,
    version: asset && asset.filename ? (asset.filename.match(/(\d+\.\d+\.\d+)/) || [])[1] || null : null,
    filename: asset ? asset.filename : null,
    sha256: INSTALLER_SHA256,
    vt,
  });
}));

/* Instalador sempre atual: 1) arquivo local em public/downloads (dev);
 * 2) última Release do GitHub (lida do latest.yml do auto-update, cache 1h).
 * O binário de 75MB nunca entra no git — o Render não teria como servi-lo. */
const GH_OWNER = 'Rodzin96';
const GH_REPO = 'honest-boost';
let _dlCache = { at: 0, url: null, filename: null, version: null };
// Última Release (via latest.yml do auto-update). Fonte única p/ download,
// versão do site e checagens. Cache 1h; em falha, devolve o último válido.
async function getLatestRelease() {
  if (Date.now() - _dlCache.at < 3600000 && _dlCache.url) return _dlCache;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const resp = await fetch(`https://github.com/${GH_OWNER}/${GH_REPO}/releases/latest/download/latest.yml`, { signal: ctrl.signal });
    if (!resp.ok) return _dlCache.url ? _dlCache : null;
    const yml = await resp.text();
    const version = ((yml.match(/^version:\s*(.+)$/m) || [])[1] || '').trim();
    const asset = ((yml.match(/^path:\s*(.+)$/m) || [])[1] || '').trim();
    if (!version || !asset) return _dlCache.url ? _dlCache : null;
    _dlCache = {
      at: Date.now(), version,
      url: `https://github.com/${GH_OWNER}/${GH_REPO}/releases/download/v${version}/${asset}`,
      filename: asset,
    };
    return _dlCache;
  } catch {
    return _dlCache.url ? _dlCache : null;
  } finally {
    clearTimeout(timer);
  }
}
app.get('/api/app-version', asyncRoute(async (req, res) => {
  const rel = await getLatestRelease().catch(() => null);
  return res.json({ ok: true, version: rel ? rel.version : null });
}));
async function resolveInstallerAsset() {
  return getLatestRelease().catch(() => null);
}
/* Download PÚBLICO (sem login): o instalador sozinho não faz nada — a licença
 * é fiscalizada no app (ativação + seats). Travar download só criava atrito
 * no pós-compra (convidado clicava em baixar e caía no login). */
app.get('/api/download', downloadLimiter, asyncRoute(async (req, res) => {
  const downloadsDir = path.join(__dirname, 'public', 'downloads');
  const local = ['HonestBoostSetup.exe', 'honest-boost-setup.exe'].find((name) =>
    require('fs').existsSync(path.join(downloadsDir, name))
  );
  if (local) return res.json({ ok: true, url: `/downloads/${local}`, filename: local });
  const asset = await resolveInstallerAsset();
  if (!asset || !asset.url) return res.status(503).json({ error: 'download_not_available' });
  return res.json({ ok: true, url: asset.url, filename: asset.filename });
}));

/* API Keys */
app.post('/api/keys', requireAuth, asyncRoute(async (req, res) => {
  if (!dbReady) {
    try {
      await ensureDbReady();
    } catch (err) {
      return res.status(503).json({ error: 'database_not_ready' });
    }
  }
  
  const userId = req.session.user.id;
  const isAdminUser = req.session.user.role === 'admin';
  const entitlement = await accountEntitlement(req.session.user.username, {
    emailVerified: req.session.user.emailVerified,
    isAdmin: isAdminUser
  });
  if (!entitlement.license && !isAdminUser) {
    return res.status(403).json({
      error: entitlement.emailVerified ? 'license_required' : 'email_not_verified'
    });
  }
  // Admin sem licença própria: pode gerar keys de suporte/teste (1 ano, teto 10).
  const keyType = entitlement.keyType || (isAdminUser ? 'premium' : null);
  const maxActive = entitlement.maxActiveKeys || (isAdminUser ? 10 : 0);
  const ttlMs = entitlement.keyTtlMs || (isAdminUser ? 365 * 24 * 60 * 60 * 1000 : 0);

  const activeKeys = await getDb().dbGet(
    'SELECT COUNT(*)::int AS count FROM api_keys WHERE user_id = $1 AND status = $2 AND expires_at > $3',
    [userId, 'active', new Date().toISOString()]
  );
  if (Number(activeKeys && activeKeys.count) >= maxActive) {
    return res.status(409).json({ error: 'device_limit_reached', max: maxActive });
  }
  
  const rawKey = 'hb_' + crypto.randomBytes(24).toString('hex');
  const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
  const keyPrefix = rawKey.slice(0, 8);
  const id = uuidv4();
  const createdAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  
  await getDb().dbRun(
    'INSERT INTO api_keys (id, user_id, key_hash, key_prefix, created_at, expires_at, status, ip_address, key_type, license_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
    [id, userId, keyHash, keyPrefix, createdAt, expiresAt, 'active', req.ip, keyType,
     entitlement.license ? entitlement.license.id : null]
  );
  await audit(req, 'key.create', { keyId: id, keyType, tier: entitlement.tier });
  
  return res.status(201).json({ ok: true, id, key: rawKey, expiresAt, type: keyType, tier: entitlement.tier, maxActive });
}));

app.get('/api/keys', requireAuth, asyncRoute(async (req, res) => {
  if (!dbReady) return res.json({ ok: true, keys: [] });
  
  const userId = req.session.user.id;
  const isAdminUser = req.session.user.role === 'admin';
  const entitlement = await accountEntitlement(req.session.user.username, {
    emailVerified: req.session.user.emailVerified,
    isAdmin: isAdminUser
  });
  const keys = await getDb().dbAll(
    'SELECT id, key_prefix, created_at, expires_at, last_used_at, status, key_type FROM api_keys WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50',
    [userId]
  );
  return res.json({
    ok: true,
    keys,
    emailVerified: entitlement.emailVerified,
    tier: isAdminUser && entitlement.tier === 'trial' ? 'admin' : entitlement.tier,
    keyType: entitlement.keyType,
    maxActive: entitlement.maxActiveKeys || (isAdminUser ? 10 : 0),
    license: entitlement.license ? {
      product: entitlement.license.product,
      status: entitlement.license.status,
      createdAt: entitlement.license.created_at
    } : null
  });
}));

/* Dispositivos por chave/licença do usuário + remoção (libera seat). */
app.get('/api/machines', requireAuth, asyncRoute(async (req, res) => {
  await ensureDbReady();
  const userId = req.session.user.id;
  const email = req.session.user.username;
  const isAdminUser = req.session.user.role === 'admin';
  const emailVerified = Boolean(req.session.user.emailVerified) || isAdminUser;
  const myKeys = await getDb().dbAll('SELECT id, key_hash, key_prefix, key_type FROM api_keys WHERE user_id = $1', [userId]);
  /* Licenças só aparecem para quem provou posse do e-mail; sem isso, listar
   * dispositivos de uma licença alheia (e removê-los) era trivial. As
   * referências expostas são opacas (id interno), nunca key_hash nem
   * license_key em claro — o DELETE resolve a referência no servidor. */
  const myLicenses = emailVerified
    ? await getDb().dbAll(
        `SELECT id, license_key, product, status FROM licenses
          WHERE email = $1 AND status = 'active'
            AND (expires_at IS NULL OR expires_at > $2)`,
        [email, new Date().toISOString()]
      )
    : [];
  const refs = [
    ...myKeys.map(k => ({
      internalRef: k.key_hash,
      ref: 'key:' + k.id,
      label: (k.key_prefix || 'hb_') + '…',
      kind: 'key',
      detail: k.key_type || ''
    })),
    ...myLicenses.map(l => ({
      internalRef: 'lic:' + l.license_key,
      ref: 'lic:' + l.id,
      label: l.license_key.slice(0, 11) + '…',
      kind: 'license',
      detail: l.product || ''
    })),
  ];
  const out = [];
  for (const r of refs) {
    const machines = await getDb().dbAll(
      'SELECT machine_id, hostname, platform, first_seen, last_seen FROM key_machines WHERE key_ref = $1 ORDER BY last_seen DESC',
      [r.internalRef]
    );
    const { internalRef, ...publicRef } = r;
    out.push({ ...publicRef, machines });
  }
  return res.json({ ok: true, devices: out, emailVerified });
}));

/* Admin: dispositivos recentes de todos os clientes (suporte). */
app.get('/api/admin/machines', requireAdmin, asyncRoute(async (req, res) => {
  await ensureDbReady();
  /* key_ref interno (key_hash ou 'lic:'+license_key) nunca sai daqui: a
   * listagem devolve referência opaca por id, que o DELETE resolve. */
  const rows = await getDb().dbAll(
    `SELECT m.machine_id, m.hostname, m.platform, m.first_seen, m.last_seen,
            k.id AS key_id, k.key_prefix, l.id AS license_id, l.product,
            COALESCE(u.username, l.email) AS email
     FROM key_machines m
     LEFT JOIN api_keys k ON k.key_hash = m.key_ref
     LEFT JOIN users u ON u.id = k.user_id
     LEFT JOIN licenses l ON m.key_ref = 'lic:' || l.license_key
     ORDER BY m.last_seen DESC LIMIT 200`
  );
  const out = rows.map((r) => {
    const isLicense = !r.key_id && r.license_id;
    const ref = r.key_id ? 'key:' + r.key_id : (r.license_id ? 'lic:' + r.license_id : null);
    return {
      ref,
      // Compatibilidade com o admin atual, que lê key_ref e só o devolve no
      // DELETE: agora ele carrega a referência opaca, não o segredo.
      key_ref: ref,
      kind: isLicense ? 'license' : 'key',
      label: isLicense ? 'licença ' + (r.product || '') : ((r.key_prefix || 'hb_') + '…'),
      machine_id: r.machine_id,
      hostname: r.hostname,
      platform: r.platform,
      first_seen: r.first_seen,
      last_seen: r.last_seen,
      email: r.email || null
    };
  });
  return res.json({ ok: true, machines: out });
}));

app.delete('/api/machines', requireAuth, asyncRoute(async (req, res) => {
  await ensureDbReady();
  const { keyRef, machineId } = req.body || {};
  if (!keyRef || !machineId) return res.status(400).json({ error: 'missing_fields' });
  const userId = req.session.user.id;
  const email = req.session.user.username;
  const isAdminUser = req.session.user.role === 'admin';
  const emailVerified = Boolean(req.session.user.emailVerified) || isAdminUser;

  /* Resolve a referência opaca (key:<id> / lic:<id>) para o key_ref interno
   * conferindo a posse no caminho. Referências legadas (key_hash ou
   * 'lic:'+license_key) não são mais aceitas: aceitá-las manteria o segredo
   * como credencial de remoção. */
  const ref = String(keyRef);
  let internalRef = null;
  if (ref.startsWith('key:')) {
    const k = await getDb().dbGet('SELECT user_id, key_hash FROM api_keys WHERE id = $1', [ref.slice(4)]);
    if (k && (isAdminUser || Number(k.user_id) === Number(userId))) internalRef = k.key_hash;
  } else if (ref.startsWith('lic:')) {
    const licId = Number(ref.slice(4));
    if (Number.isInteger(licId) && licId > 0) {
      const lic = await getDb().dbGet('SELECT email, license_key FROM licenses WHERE id = $1', [licId]);
      if (lic && (isAdminUser || (emailVerified && lic.email === email))) {
        internalRef = 'lic:' + lic.license_key;
      }
    }
  }
  if (!internalRef) return res.status(403).json({ error: 'forbidden' });
  await getDb().dbRun('DELETE FROM key_machines WHERE key_ref = $1 AND machine_id = $2', [internalRef, String(machineId)]);
  await audit(req, 'machine.remove', { keyRef: ref.slice(0, 20), machineId: String(machineId).slice(0, 12) });
  return res.json({ ok: true });
}));

app.delete('/api/keys/:id', requireAuth, asyncRoute(async (req, res) => {
  if (!dbReady) return res.json({ ok: true });
  
  const userId = req.session.user.id;
  await getDb().dbRun('UPDATE api_keys SET status = $1, revoked_at = $2 WHERE id = $3 AND user_id = $4', ['revoked', new Date().toISOString(), req.params.id, userId]);
  await audit(req, 'key.revoke', { keyId: req.params.id });
  return res.json({ ok: true });
}));

/* App auth */
/* Limite de máquinas do plano (seats). Registra o dispositivo na ativação;
 * máquinas novas além do limite são recusadas SEM gravar (evita lotar seats).
 * keyRef: api_keys.key_hash ou 'lic:' + licenses.license_key. */
async function checkMachineSlot({ keyRef, seats, deviceInfo }) {
  const machineId = String((deviceInfo && deviceInfo.machineId) || '').trim().slice(0, 128);
  if (!machineId) return { error: 'machine_id_required', over: false, used: 0, max: seats, machineId: null };
  const hostname = String((deviceInfo && deviceInfo.hostname) || '').slice(0, 128);
  const platform = String((deviceInfo && deviceInfo.platform) || '').slice(0, 32);
  const now = new Date().toISOString();
  /* Advisory lock por chave dentro da transação: contar e inserir deixam de
   * ser duas operações separadas, então ativações concorrentes não furam o
   * limite de seats. */
  return getDb().withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['machines:' + keyRef]);
    const known = await client.query(
      'SELECT machine_id FROM key_machines WHERE key_ref = $1 AND machine_id = $2',
      [keyRef, machineId]
    );
    if (known.rows.length) {
      await client.query(
        'UPDATE key_machines SET last_seen = $3, hostname = $4, platform = $5 WHERE key_ref = $1 AND machine_id = $2',
        [keyRef, machineId, now, hostname, platform]
      );
      const used = await client.query('SELECT COUNT(*)::int AS count FROM key_machines WHERE key_ref = $1', [keyRef]);
      return { over: false, used: Number(used.rows[0] && used.rows[0].count) || 1, max: seats, machineId };
    }
    const counted = await client.query('SELECT COUNT(*)::int AS count FROM key_machines WHERE key_ref = $1', [keyRef]);
    const used = Number(counted.rows[0] && counted.rows[0].count) || 0;
    if (used >= seats) return { over: true, used, max: seats, machineId };
    await client.query(
      'INSERT INTO key_machines (key_ref, machine_id, hostname, platform, first_seen, last_seen) VALUES ($1,$2,$3,$4,$5,$5)',
      [keyRef, machineId, hostname, platform, now]
    );
    return { over: false, used: used + 1, max: seats, machineId };
  });
}

app.post('/api/app/auth', appAuthLimiter, asyncRoute(async (req, res) => {
  if (!dbReady) {
    try {
      await ensureDbReady();
    } catch (err) {
      return res.status(503).json({ error: 'database_not_ready' });
    }
  }

  const { key, deviceInfo } = req.body || {};
  if (!key || typeof key !== 'string') return res.status(400).json({ error: 'missing_key' });
  /* machineId é obrigatório: sem ele, todos os clientes compartilhavam o
   * slot 'unknown' e o limite de máquinas não existia. O app desktop já
   * envia um id persistente por instalação. */
  const machineId = deviceInfo && typeof deviceInfo.machineId === 'string'
    ? deviceInfo.machineId.trim()
    : '';
  if (!machineId) return res.status(400).json({ error: 'machine_id_required' });

  const keyHash = crypto.createHash('sha256').update(key).digest('hex');
  const dbKey = await getDb().dbGet('SELECT * FROM api_keys WHERE key_hash = $1', [keyHash]);

  if (dbKey) {
    if (dbKey.status !== 'active') return res.status(401).json({ error: 'key_' + dbKey.status });
    if (new Date(dbKey.expires_at) < new Date()) return res.status(401).json({ error: 'key_expired' });

    await getDb().dbRun('UPDATE api_keys SET last_used_at = $1 WHERE id = $2', [new Date().toISOString(), dbKey.id]);

    const user = await getDb().dbGet('SELECT id, username, nickname, role, email_verified FROM users WHERE id = $1', [dbKey.user_id]);
    if (!user) return res.status(404).json({ error: 'user_not_found' });

    /* Key gerada a partir de uma licença morre com ela (expiração/revogação).
     * Keys legadas e as emitidas pelo admin têm license_id NULL e seguem o
     * comportamento anterior, valendo pelo próprio tipo até expirar. */
    let originProduct = null;
    if (dbKey.license_id) {
      const origin = await getDb().dbGet(
        'SELECT status, expires_at, product FROM licenses WHERE id = $1', [dbKey.license_id]
      );
      if (!licenseIsCurrent(origin)) return res.status(401).json({ error: 'license_expired' });
      originProduct = require('./src/products').getProduct(origin.product);
    }

    const entitlement = await accountEntitlement(user.username, {
      emailVerified: Boolean(user.email_verified),
      isAdmin: user.role === 'admin'
    });
    // Sem licença, vale o tipo da key: premium (emitida pelo admin/suporte)
    // responde como Pro com 3 seats; trial responde Trial com 1.
    const isPremiumKey = dbKey.key_type === 'premium';
    const effectiveProduct = entitlement.product || originProduct;
    const tier = entitlement.tier !== 'trial'
      ? entitlement.tier
      : (effectiveProduct ? effectiveProduct.id : (isPremiumKey ? 'pro' : 'trial'));
    const seats = effectiveProduct
      ? Math.max(1, Number(effectiveProduct.seats) || 1)
      : (isPremiumKey ? 3 : 1);
    const slot = await checkMachineSlot({ keyRef: keyHash, seats, deviceInfo });
    if (slot.over) {
      await audit(req, 'app.auth.denied', { keyId: dbKey.id, used: slot.used, max: slot.max });
      return res.status(403).json({ error: 'device_limit_reached', max: slot.max, used: slot.used });
    }
    await audit(req, 'app.auth', { keyId: dbKey.id, tier });

    return res.json({
      ok: true,
      token: key,
      user: { id: user.id, username: user.username, nickname: user.nickname || null, role: user.role, tier },
      expiresAt: dbKey.expires_at,
      lifetime: false,
      tier,
      machines: { used: slot.used, max: slot.max }
    });
  }

  // Ponte HB-: a chave entregue na compra (licenses.license_key, vitalícia)
  // também ativa o app direto, sem exigir conta/dashboard. Chaves têm 128 bits
  // de entropia + este endpoint tem rate limit dedicado.
  const license = await getDb().dbGet(
    'SELECT license_key, email, product, status, expires_at FROM licenses WHERE license_key = $1',
    [String(key).trim()]
  );
  if (!license || license.status !== 'active') return res.status(401).json({ error: 'key_not_found' });
  if (!licenseIsCurrent(license)) return res.status(401).json({ error: 'license_expired' });

  const { getProduct } = require('./src/products');
  const product = getProduct(license.product);
  // Produto fora do catálogo não vira Pro por default: é dado inconsistente
  // e a ativação é recusada até o suporte corrigir a licença.
  if (!product) return res.status(401).json({ error: 'invalid_license' });
  const tier = product.id;
  const seats = Math.max(1, Number(product.seats) || 1);
  const slot = await checkMachineSlot({ keyRef: 'lic:' + license.license_key, seats, deviceInfo: deviceInfo });
  if (slot.over) {
    await audit(req, 'app.auth.denied', { license: license.license_key.slice(0, 12) + '…', used: slot.used, max: slot.max });
    return res.status(403).json({ error: 'device_limit_reached', max: slot.max, used: slot.used });
  }
  const linked = await getDb().dbGet('SELECT id, username, nickname, role FROM users WHERE username = $1', [license.email]);
  await audit(req, 'app.auth', { license: license.license_key.slice(0, 12) + '…', tier });

  return res.json({
    ok: true,
    token: key,
    user: linked
      ? { id: linked.id, username: linked.username, nickname: linked.nickname || null, role: linked.role, tier }
      : { id: null, username: license.email, nickname: null, role: 'user', tier },
    expiresAt: license.expires_at || null,
    lifetime: !license.expires_at,
    tier,
    machines: { used: slot.used, max: slot.max }
  });
}));

/* ============================================================================
 * IA (proxy gratuito) + sincronização de configurações — endpoints do desktop
 *
 * Autenticação: a MESMA chave do /api/app/auth — hb_ (api_keys, gravada só
 * como hash sha256) ou a ponte HB- (licenses.license_key). A chave vai no
 * header "Authorization: Bearer <chave>" (preferido), em "x-api-key" ou, por
 * compatibilidade com o padrão atual do desktop, em body.key. Nunca na query
 * string (vazaria em log de proxy). Seats de máquina NÃO são revalidados
 * aqui: quem consome estes endpoints já passou pelo /api/app/auth, que é
 * onde o limite de dispositivos é aplicado.
 *
 * Identidade do dono (cota/sync): referência opaca e estável, nunca o
 * segredo — 'lic:<licenses.id>' quando há licença (HB- direto ou hb_
 * emitida a partir dela, então os dois caminhos compartilham cota e sync)
 * ou 'user:<users.id>' para hb_ sem licença vinculada (admin/legada).
 *
 * Nenhuma chave de provedor nem conteúdo de mensagem é logado — só
 * metadados (provedor, status HTTP, latência, tamanhos).
 * ========================================================================== */

function appKeyFromRequest(req) {
  const auth = req.get('authorization') || '';
  const bearer = /^Bearer\s+(.+)$/i.exec(auth.trim());
  const candidates = [
    bearer && bearer[1],
    req.get('x-api-key'),
    req.body && typeof req.body.key === 'string' ? req.body.key : null,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      const key = candidate.trim();
      return key.length <= 256 ? key : null;
    }
  }
  return null;
}

function appAuthError(res, status, code, message) {
  return res.status(status).json({ ok: false, code, error: code, message });
}

/* Middleware de autenticação por chave do desktop (hb_/HB-), reaproveitando
 * exatamente as regras do /api/app/auth: hb_ ativa e não expirada, e morta
 * se a licença de origem expirou/foi revogada; HB- ativa, vigente e de
 * produto conhecido do catálogo. Popula req.appAuth = { ownerRef, userId,
 * licenseId, kind }. */
async function requireAppKey(req, res, next) {
  try {
    if (!dbReady) {
      try {
        await ensureDbReady();
      } catch (err) {
        return appAuthError(res, 503, 'database_not_ready', 'Serviço temporariamente indisponível.');
      }
    }

    const key = appKeyFromRequest(req);
    if (!key) return appAuthError(res, 401, 'missing_key', 'Chave de acesso ausente.');

    if (key.startsWith('hb_')) {
      const keyHash = crypto.createHash('sha256').update(key).digest('hex');
      const dbKey = await getDb().dbGet(
        'SELECT id, user_id, status, expires_at, license_id, last_used_at FROM api_keys WHERE key_hash = $1',
        [keyHash]
      );
      if (!dbKey) return appAuthError(res, 401, 'key_not_found', 'Chave não reconhecida.');
      if (dbKey.status !== 'active') return appAuthError(res, 401, 'key_' + dbKey.status, 'Chave inativa.');
      const expiresAt = new Date(dbKey.expires_at).getTime();
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        return appAuthError(res, 401, 'key_expired', 'Chave expirada.');
      }
      if (dbKey.license_id) {
        const origin = await getDb().dbGet(
          'SELECT status, expires_at FROM licenses WHERE id = $1', [dbKey.license_id]
        );
        if (!licenseIsCurrent(origin)) {
          return appAuthError(res, 401, 'license_expired', 'Licença expirada ou revogada.');
        }
      }
      // last_used_at com throttle de 1h: IA/sync são chamadas frequentes e
      // não vale uma escrita por request só para carimbar uso.
      const lastUsed = dbKey.last_used_at ? new Date(dbKey.last_used_at).getTime() : 0;
      if (!Number.isFinite(lastUsed) || Date.now() - lastUsed > 60 * 60 * 1000) {
        getDb().dbRun('UPDATE api_keys SET last_used_at = $1 WHERE id = $2',
          [new Date().toISOString(), dbKey.id]).catch(() => {});
      }
      req.appAuth = {
        kind: 'api_key',
        userId: dbKey.user_id,
        licenseId: dbKey.license_id || null,
        ownerRef: dbKey.license_id ? 'lic:' + dbKey.license_id : 'user:' + dbKey.user_id,
      };
      return next();
    }

    // Ponte HB-: mesma validação do /api/app/auth.
    const license = await getDb().dbGet(
      'SELECT id, license_key, product, status, expires_at FROM licenses WHERE license_key = $1',
      [key]
    );
    if (!license || license.status !== 'active') {
      return appAuthError(res, 401, 'key_not_found', 'Chave não reconhecida.');
    }
    if (!licenseIsCurrent(license)) {
      return appAuthError(res, 401, 'license_expired', 'Licença expirada ou revogada.');
    }
    if (!require('./src/products').getProduct(license.product)) {
      return appAuthError(res, 401, 'invalid_license', 'Licença inválida.');
    }
    req.appAuth = {
      kind: 'license',
      userId: null,
      licenseId: license.id,
      ownerRef: 'lic:' + license.id,
    };
    return next();
  } catch (err) {
    console.error('requireAppKey failed:', err && err.message ? err.message : err);
    return appAuthError(res, 503, 'database_not_ready', 'Serviço temporariamente indisponível.');
  }
}

/* Rate limit em duas camadas: por IP antes da autenticação (protege a
 * consulta da chave contra flood) e por dono depois dela (a cota diária é
 * o teto de uso; isto aqui é só anti-rajada). */
const appKeyIpLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  handler: (req, res) => appAuthError(res, 429, 'rate_limited', 'Muitas requisições. Aguarde um minuto.'),
});
const aiOwnerLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  keyGenerator: (req) => req.appAuth.ownerRef,
  handler: (req, res) => appAuthError(res, 429, 'rate_limited', 'Muitas requisições de IA. Aguarde um minuto.'),
});
const syncOwnerLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: (req) => req.appAuth.ownerRef,
  handler: (req, res) => appAuthError(res, 429, 'rate_limited', 'Muitas sincronizações. Aguarde um minuto.'),
});

/* --- Proxy de IA -----------------------------------------------------------
 * Provedores gratuitos, todos com API compatível com OpenAI
 * (POST /chat/completions), tentados nesta ordem de fallback. As chaves vêm
 * SÓ de variável de ambiente e são lidas a cada request (rotação sem
 * redeploy de código). Sem nenhuma chave: 503 gracioso ai_not_configured. */
function aiProviders() {
  const providers = [];
  // NVIDIA NIM (build.nvidia.com): principal. Termos de prototipacao,
  // por isso o Groq fica de reserva automatica se ela limitar/cair.
  if ((process.env.NVIDIA_API_KEY || '').trim()) {
    // Mesma chave, vários modelos em fallback: se um modelo estiver fora do
    // ar, sem endpoint gratuito para a conta ou só devolver reasoning vazio,
    // o próximo assume. Ids conferidos no catálogo público /v1/models.
    // Não-reasoning primeiro (resposta limpa, sem vazamento de raciocínio);
    // o Nemotron (reasoning) fica por último, só como reserva.
    const nvidiaModels = [
      'google/gemma-3-12b-it',
      'z-ai/glm-5.3-flash',
      (process.env.NVIDIA_MODEL || '').trim(),
      'nvidia/nemotron-3.5-lightning-30b-a3b',
    ].filter((m, i, arr) => m && arr.indexOf(m) === i);
    for (const model of nvidiaModels) {
      providers.push({
        name: 'nvidia',
        url: 'https://integrate.api.nvidia.com/v1/chat/completions',
        apiKey: process.env.NVIDIA_API_KEY.trim(),
        model,
        extraBody: {},
      });
    }
  }
  if ((process.env.GROQ_API_KEY || '').trim()) {
    providers.push({
      name: 'groq',
      url: 'https://api.groq.com/openai/v1/chat/completions',
      apiKey: process.env.GROQ_API_KEY.trim(),
      model: 'openai/gpt-oss-20b',
      extraBody: { reasoning_effort: 'low' },
    });
  }
  if ((process.env.GEMINI_API_KEY || '').trim()) {
    providers.push({
      name: 'gemini',
      url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      apiKey: process.env.GEMINI_API_KEY.trim(),
      model: 'gemini-3.5-flash-lite',
      extraBody: {},
    });
  }
  if ((process.env.OPENROUTER_API_KEY || '').trim()) {
    providers.push({
      name: 'openrouter',
      url: 'https://openrouter.ai/api/v1/chat/completions',
      apiKey: process.env.OPENROUTER_API_KEY.trim(),
      model: 'openrouter/free',
      extraBody: {},
      extraHeaders: {
        'HTTP-Referer': (process.env.PUBLIC_BASE_URL || 'https://honest-boost.onrender.com').replace(/\/$/, ''),
        'X-Title': 'Honest Boost',
      },
    });
  }
  return providers;
}

function aiDailyLimit() {
  const parsed = Number(process.env.AI_DAILY_LIMIT);
  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 10000) return Math.floor(parsed);
  return 30;
}

function aiProviderTimeoutMs() {
  const parsed = Number(process.env.AI_PROVIDER_TIMEOUT_MS);
  if (Number.isFinite(parsed) && parsed >= 3000 && parsed <= 60000) return Math.floor(parsed);
  return 20000;
}

/* Dia da cota em UTC: simples, determinístico entre instâncias e sem
 * depender de fuso do cliente. resetAt é a próxima meia-noite UTC. */
function aiUsageDay(now = new Date()) {
  return now.toISOString().slice(0, 10);
}
function aiQuotaResetAt(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
}

async function aiQuotaSnapshot(ownerRef) {
  const limit = aiDailyLimit();
  const row = await getDb().dbGet(
    'SELECT count FROM ai_usage WHERE owner_ref = $1 AND usage_day = $2',
    [ownerRef, aiUsageDay()]
  );
  const used = row ? Number(row.count) || 0 : 0;
  return { limit, used, remaining: Math.max(0, limit - used), resetAt: aiQuotaResetAt() };
}

/* Reserva 1 unidade de cota atomicamente ANTES de chamar o provedor:
 * o INSERT ... ON CONFLICT ... WHERE count < limit faz check-e-incremento
 * numa instrução só, então requests concorrentes não furam o teto.
 * Retorna o snapshot pós-reserva, ou null se a cota já estourou.
 * Se todos os provedores falharem, aiQuotaRefund devolve a unidade. */
async function aiQuotaReserve(ownerRef) {
  const limit = aiDailyLimit();
  const row = await getDb().dbGet(
    `INSERT INTO ai_usage (owner_ref, usage_day, count, updated_at)
     VALUES ($1, $2, 1, now())
     ON CONFLICT (owner_ref, usage_day)
     DO UPDATE SET count = ai_usage.count + 1, updated_at = now()
     WHERE ai_usage.count < $3
     RETURNING count`,
    [ownerRef, aiUsageDay(), limit]
  );
  if (!row) return null;
  const used = Number(row.count) || limit;
  return { limit, used, remaining: Math.max(0, limit - used), resetAt: aiQuotaResetAt() };
}

async function aiQuotaRefund(ownerRef) {
  try {
    await getDb().dbRun(
      `UPDATE ai_usage SET count = GREATEST(count - 1, 0), updated_at = now()
        WHERE owner_ref = $1 AND usage_day = $2`,
      [ownerRef, aiUsageDay()]
    );
  } catch (err) {
    console.warn('AI quota refund failed:', err && err.message ? err.message : err);
  }
}

const AI_SYSTEM_PROMPT = [
  'Você é o assistente de otimização do Honest Boost, um app de performance para Windows focado em jogos.',
  'Responda SOMENTE com a resposta final, direto em português brasileiro. Nunca mostre seu raciocínio, processo de pensamento, análise interna ou preâmbulos (em inglês ou qualquer idioma) — nada de listas de análise do pedido ou comentários sobre as instruções.',
  'Responda sempre em português brasileiro, de forma curta, prática e direta: no máximo alguns parágrafos ou uma lista enxuta de ações.',
  'Baseie-se apenas nos dados fornecidos pelo app/usuário. Nunca invente especificações, números, temperaturas, FPS ou resultados que não foram informados; se faltar dado, diga o que falta em uma frase.',
  'Nunca peça dados pessoais (nome, e-mail, CPF, senhas, chaves de licença). Se o usuário enviar algo assim, ignore e não repita.',
  'Priorize ações seguras e reversíveis. Avise em uma frase quando uma sugestão tiver risco (ex.: desativar serviço, mexer em registro, overclock) e nunca recomende desativar antivírus/firewall ou baixar executáveis de fontes desconhecidas.',
  'Não prometa ganhos garantidos de FPS. Se a pergunta fugir de Windows/performance/jogos, redirecione gentilmente em uma frase.',
].join(' ');

const AI_MAX_MESSAGES = 20;
const AI_MAX_MESSAGE_CHARS = 4000;
const AI_MAX_TOTAL_CHARS = 12000;
const AI_MAX_CONTEXT_CHARS = 8000;

/* Sanitiza as mensagens do cliente: só user/assistant (system é nosso e não
 * pode ser sobrescrito pelo cliente), texto puro, tamanhos limitados. */
function sanitizeAiMessages(rawMessages) {
  if (!Array.isArray(rawMessages) || !rawMessages.length) return null;
  const messages = [];
  let total = 0;
  for (const raw of rawMessages.slice(-AI_MAX_MESSAGES)) {
    if (!raw || typeof raw !== 'object') continue;
    const role = raw.role === 'assistant' ? 'assistant' : (raw.role === 'user' ? 'user' : null);
    if (!role || typeof raw.content !== 'string') continue;
    const content = raw.content.trim().slice(0, AI_MAX_MESSAGE_CHARS);
    if (!content) continue;
    total += content.length;
    if (total > AI_MAX_TOTAL_CHARS) return null;
    messages.push({ role, content });
  }
  if (!messages.length || messages[messages.length - 1].role !== 'user') return null;
  return messages;
}

/* Contexto resumido do PC enviado pelo desktop (objeto ou texto). Vira JSON
 * truncado; o desktop deve mandar só métricas/especificações, sem dados
 * pessoais — o que vier aqui é repassado ao provedor de IA. */
function serializeAiContext(context) {
  if (context == null) return null;
  let text;
  if (typeof context === 'string') text = context.trim();
  else if (typeof context === 'object') {
    try { text = JSON.stringify(context); } catch { return null; }
  } else return null;
  if (!text) return null;
  return text.slice(0, AI_MAX_CONTEXT_CHARS);
}

/* Remove raciocínio vazado do content: blocos <think>/<thinking>/<reasoning>
 * e preâmbulos tipo "Here's a thinking process:". Se o texto inteiro for
 * raciocínio sem resposta final identificável, retorna '' para cair no
 * próximo modelo — reasoning_content NUNCA é resposta ao usuário. */
function stripAiReasoning(text) {
  let out = text
    .replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(think|thinking|reasoning)>[\s\S]*$/i, '')
    .trim();
  const leakStart = /^(here'?s\s+(a|my|the)\s+thinking\s+process|thinking\s+process\s*:|let\s+me\s+think\b|analysis\s*:|racioc[ií]nio\s*:)/i;
  const leakMarker = /\*\*\s*(analyze|analyse)\s+(the\s+)?(user\s+)?(input|request|data)\b/i;
  if (leakStart.test(out) || leakMarker.test(out.slice(0, 600))) {
    // Procura um marcador de resposta final; sem ele, descarta tudo.
    const finalRe = /(?:^|\n)\s*(?:#{1,3}\s*)?(?:\*\*)?(?:resposta\s+final|final\s+answer|diagn[oó]stico|resumo|conclus[aã]o)(?:\*\*)?\s*:?\s*\n/i;
    const m = out.match(finalRe);
    if (!m) return '';
    out = out.slice(m.index + m[0].length).trim();
    if (!out || leakStart.test(out)) return '';
  }
  return out;
}

function extractAiText(payload) {
  const choice = payload && Array.isArray(payload.choices) ? payload.choices[0] : null;
  const message = choice && choice.message ? choice.message : null;
  const content = message ? message.content : null;
  let text = '';
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    text = content
      .map((part) => (part && typeof part.text === 'string' ? part.text : ''))
      .join('');
  }
  // Só content conta. reasoning_content/reasoning é pensamento interno:
  // se for só isso, retorna '' e o fallback tenta o próximo modelo.
  return stripAiReasoning(text.trim());
}

/* Tenta cada provedor configurado em ordem; timeout, 429 ou qualquer erro
 * cai para o próximo. Loga só metadados (provedor/status/latência). */
async function callAiProviders(messages, maxTokens) {
  const providers = aiProviders();
  for (const provider of providers) {
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), aiProviderTimeoutMs());
    try {
      const response = await fetch(provider.url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + provider.apiKey,
          ...(provider.extraHeaders || {}),
        },
        body: JSON.stringify({
          model: provider.model,
          messages: [{ role: 'system', content: AI_SYSTEM_PROMPT }, ...messages],
          // Piso alto: modelo reasoning consome tokens pensando antes de
          // responder; teto baixo = content vazio e ai_unavailable.
          max_tokens: Math.max(maxTokens || 0, 1500),
          temperature: 0.3,
          ...provider.extraBody,
        }),
      });
      if (!response.ok) {
        // Corpo de erro curto p/ diagnóstico nos logs (sem segredos: a chave
        // vai no header, nunca ecoada pelo provedor).
        const errBody = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
        console.warn(`AI provider ${provider.name}/${provider.model} HTTP ${response.status} (${Date.now() - startedAt}ms): ${errBody} — tentando próximo`);
        continue;
      }
      const payload = await response.json().catch(() => null);
      const text = extractAiText(payload);
      if (!text) {
        const finish = payload && payload.choices && payload.choices[0] ? payload.choices[0].finish_reason : null;
        console.warn(`AI provider ${provider.name}/${provider.model} retornou vazio finish=${finish} (${Date.now() - startedAt}ms), tentando próximo`);
        continue;
      }
      return { text, provider: provider.name, model: provider.model };
    } catch (err) {
      const reason = err && err.name === 'AbortError' ? 'timeout' : 'erro de rede';
      console.warn(`AI provider ${provider.name}/${provider.model} ${reason} (${Date.now() - startedAt}ms), tentando próximo`);
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

/* Cache em memória de diagnósticos idênticos (hash do contexto+pergunta,
 * TTL ~6h): o mesmo PC/pergunta não consome cota nem provedor de novo.
 * Compartilhado entre usuários — por isso o contexto deve ser só métricas
 * do PC, sem dados pessoais (ver serializeAiContext). */
const AI_DIAGNOSE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const AI_DIAGNOSE_CACHE_MAX = 200;
const aiDiagnoseCache = new Map();

function aiDiagnoseCacheGet(hash) {
  const entry = aiDiagnoseCache.get(hash);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    aiDiagnoseCache.delete(hash);
    return null;
  }
  return entry;
}

function aiDiagnoseCacheSet(hash, value) {
  const now = Date.now();
  for (const [key, entry] of aiDiagnoseCache) {
    if (entry.expiresAt <= now) aiDiagnoseCache.delete(key);
  }
  while (aiDiagnoseCache.size >= AI_DIAGNOSE_CACHE_MAX) {
    aiDiagnoseCache.delete(aiDiagnoseCache.keys().next().value);
  }
  aiDiagnoseCache.set(hash, { ...value, expiresAt: now + AI_DIAGNOSE_CACHE_TTL_MS });
}

function aiNotConfigured(res) {
  return res.status(503).json({
    ok: false,
    code: 'ai_not_configured',
    error: 'ai_not_configured',
    message: 'IA não configurada no servidor',
  });
}

function aiQuotaExceeded(res, quota) {
  return res.status(429).json({
    ok: false,
    code: 'ai_quota',
    error: 'ai_quota',
    message: 'Cota diária de IA esgotada. Tente novamente após o reset.',
    quota,
    resetAt: quota.resetAt,
  });
}

/* Fluxo comum chat/diagnose: confere configuração → (cache) → reserva cota
 * → provedores com fallback → devolve cota se tudo falhar. */
async function handleAiRequest(req, res, { messages, maxTokens, cacheHash, maxChars }) {
  const ownerRef = req.appAuth.ownerRef;
  if (!aiProviders().length) return aiNotConfigured(res);

  if (cacheHash) {
    const cached = aiDiagnoseCacheGet(cacheHash);
    if (cached) {
      return res.json({
        ok: true,
        text: cached.text,
        reply: cached.text,
        provider: cached.provider,
        model: cached.model,
        cached: true,
        quota: await aiQuotaSnapshot(ownerRef),
      });
    }
  }

  const quota = await aiQuotaReserve(ownerRef);
  if (!quota) return aiQuotaExceeded(res, await aiQuotaSnapshot(ownerRef));

  const result = await callAiProviders(messages, maxTokens);
  if (!result) {
    await aiQuotaRefund(ownerRef);
    return res.status(502).json({
      ok: false,
      code: 'ai_unavailable',
      error: 'ai_unavailable',
      message: 'IA indisponível no momento. Tente novamente em instantes.',
      quota: await aiQuotaSnapshot(ownerRef),
    });
  }

  if (maxChars && result.text.length > maxChars) {
    // Corta em fronteira de parágrafo/frase para não quebrar no meio.
    const cut = result.text.slice(0, maxChars);
    const boundary = Math.max(cut.lastIndexOf('\n\n'), cut.lastIndexOf('. '));
    result.text = (boundary > maxChars * 0.5 ? cut.slice(0, boundary + 1) : cut).trim() + '…';
  }
  if (cacheHash) {
    aiDiagnoseCacheSet(cacheHash, { text: result.text, provider: result.provider, model: result.model });
  }
  return res.json({
    ok: true,
    text: result.text,
    reply: result.text,
    provider: result.provider,
    model: result.model,
    cached: false,
    quota,
  });
}

/* POST /api/ai/chat — conversa livre.
 * Corpo: { messages: [{role:'user'|'assistant', content}], context? }
 *        ou { message: '...', context? } para pergunta única.
 * Resposta ok: { ok, text, reply, provider, model, cached, quota } */
app.post('/api/ai/chat', appKeyIpLimiter, requireAppKey, aiOwnerLimiter, asyncRoute(async (req, res) => {
  const body = req.body || {};
  let rawMessages = body.messages;
  if (!Array.isArray(rawMessages) && typeof body.message === 'string') {
    rawMessages = [{ role: 'user', content: body.message }];
  }
  const messages = sanitizeAiMessages(rawMessages);
  if (!messages) {
    return appAuthError(res, 400, 'invalid_input',
      `Envie messages (até ${AI_MAX_MESSAGES}, última do usuário) ou message, com até ${AI_MAX_TOTAL_CHARS} caracteres no total.`);
  }
  const contextText = serializeAiContext(body.context);
  if (body.context != null && !contextText) {
    return appAuthError(res, 400, 'invalid_input', 'context inválido.');
  }
  if (contextText) {
    messages.unshift({
      role: 'user',
      content: 'Contexto resumido do meu PC (dados coletados pelo app):\n' + contextText,
    });
  }
  return handleAiRequest(req, res, { messages, maxTokens: 600, cacheHash: null });
}));

/* POST /api/ai/diagnose — diagnóstico a partir do contexto do PC.
 * Corpo: { context: {...}|'...', question? }
 * Resposta ok: igual ao /chat, com cached:true quando veio do cache. */
app.post('/api/ai/diagnose', appKeyIpLimiter, requireAppKey, aiOwnerLimiter, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const contextText = serializeAiContext(body.context);
  if (!contextText) {
    return appAuthError(res, 400, 'invalid_input', 'Envie context (objeto ou texto) com o resumo do PC.');
  }
  const question = typeof body.question === 'string'
    ? body.question.trim().slice(0, AI_MAX_MESSAGE_CHARS)
    : '';
  const messages = [{
    role: 'user',
    content: [
      'Faça um diagnóstico de performance do meu PC para jogos a partir destes dados coletados pelo app:',
      contextText,
      question
        ? 'Minha dúvida: ' + question
        : 'Aponte os principais gargalos e as até 3 ações de maior impacto, em ordem de prioridade.',
    ].join('\n'),
  }];
  // v2: invalida diagnósticos em cache com raciocínio vazado (pré-correção).
  const cacheHash = crypto.createHash('sha256')
    .update('v2\n' + contextText + '\n' + question)
    .digest('hex');
  return handleAiRequest(req, res, { messages, maxTokens: 800, cacheHash, maxChars: 4000 });
}));

/* GET /api/ai/status — o desktop consulta para mostrar/esconder a IA e a
 * cota restante sem gastar chamada de modelo. Não expõe chaves, só os
 * nomes dos provedores configurados. */
app.get('/api/ai/status', appKeyIpLimiter, requireAppKey, asyncRoute(async (req, res) => {
  const providers = aiProviders().map((p) => p.name);
  return res.json({
    ok: true,
    configured: providers.length > 0,
    providers,
    quota: await aiQuotaSnapshot(req.appAuth.ownerRef),
  });
}));

/* --- Sincronização de configurações/perfis --------------------------------
 * GET/PUT /api/sync/settings, autenticado pela mesma chave hb_/HB-.
 * Corpo do PUT: { settings: { ... }, baseUpdatedAt? } — ou o próprio objeto
 * de configurações. Limite ~64KB de JSON. Sem baseUpdatedAt vale
 * last-write-wins; com baseUpdatedAt divergente do servidor, 409
 * sync_conflict devolve a versão atual para o desktop decidir. */
const SYNC_SETTINGS_MAX_BYTES = 64 * 1024;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/* Rejeita chaves perigosas e aninhamento absurdo antes de gravar o JSONB. */
function syncSettingsShapeValid(value, depth) {
  if (depth > 12) return false;
  if (Array.isArray(value)) return value.every((item) => syncSettingsShapeValid(item, depth + 1));
  if (isPlainObject(value)) {
    return Object.entries(value).every(([key, item]) =>
      key !== '__proto__' && key !== 'constructor' && key !== 'prototype'
      && syncSettingsShapeValid(item, depth + 1));
  }
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

function syncSettingsPayload(row) {
  return {
    ok: true,
    settings: row && isPlainObject(row.settings) ? row.settings : {},
    updatedAt: row && row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

app.get('/api/sync/settings', appKeyIpLimiter, requireAppKey, syncOwnerLimiter, asyncRoute(async (req, res) => {
  const row = await getDb().dbGet(
    'SELECT settings, updated_at FROM sync_settings WHERE owner_ref = $1',
    [req.appAuth.ownerRef]
  );
  return res.json(syncSettingsPayload(row));
}));

app.put('/api/sync/settings', appKeyIpLimiter, requireAppKey, syncOwnerLimiter, asyncRoute(async (req, res) => {
  const body = req.body || {};
  let settings = body.settings;
  if (settings === undefined && isPlainObject(body)) {
    // Aceita o objeto direto; remove a chave de autenticação, se veio no corpo.
    const { key, baseUpdatedAt, ...rest } = body;
    settings = rest;
  }
  if (!isPlainObject(settings) || !syncSettingsShapeValid(settings, 0)) {
    return appAuthError(res, 400, 'invalid_input', 'settings deve ser um objeto JSON.');
  }
  const serialized = JSON.stringify(settings);
  if (Buffer.byteLength(serialized, 'utf8') > SYNC_SETTINGS_MAX_BYTES) {
    return appAuthError(res, 413, 'payload_too_large', 'Configurações excedem o limite de 64KB.');
  }

  const ownerRef = req.appAuth.ownerRef;
  if (typeof body.baseUpdatedAt === 'string' && body.baseUpdatedAt) {
    const current = await getDb().dbGet(
      'SELECT settings, updated_at FROM sync_settings WHERE owner_ref = $1', [ownerRef]
    );
    const currentMs = current && current.updated_at ? new Date(current.updated_at).getTime() : null;
    const baseMs = new Date(body.baseUpdatedAt).getTime();
    if (currentMs !== null && Number.isFinite(baseMs) && currentMs !== baseMs) {
      const currentPayload = syncSettingsPayload(current);
      return res.status(409).json({
        ok: false,
        code: 'sync_conflict',
        error: 'sync_conflict',
        message: 'Há uma versão mais nova no servidor.',
        settings: currentPayload.settings,
        updatedAt: currentPayload.updatedAt,
      });
    }
  }

  const row = await getDb().dbGet(
    `INSERT INTO sync_settings (owner_ref, settings, updated_at)
     VALUES ($1, $2::jsonb, now())
     ON CONFLICT (owner_ref)
     DO UPDATE SET settings = EXCLUDED.settings, updated_at = now()
     RETURNING settings, updated_at`,
    [ownerRef, serialized]
  );
  return res.json(syncSettingsPayload(row));
}));

/* Commerce. Creates a Stripe Checkout session; the post-payment webhook
 * attaches the Stripe transaction to our order id and activates the license.
 * One-time (lifetime) plan: customers are linked to a Stripe Customer so the
 * account, receipts and Stripe Tax stay coherent for the same user. */
app.post('/api/create-checkout-session', asyncRoute(async (req, res) => {
  const { getProduct } = require('./src/products');
  const email = normalizeEmail(req.body && req.body.email);
  const product = getProduct(req.body && req.body.product);
  if (!product) return res.status(400).json({ error: 'invalid_product' });
  if (!isValidEmail(email)) return res.status(400).json({ error: 'invalid_email' });

  /* Two providers in parallel: Pix via InfinitePay, card via Stripe. */
  const provider = String((req.body && req.body.provider) || 'stripe').toLowerCase();
  if (provider === 'infinitepay' || provider === 'pix') {
    return createInfinitePayCheckout(req, res, { email, product });
  }

  if (!stripe) return res.status(503).json({
    error: 'checkout_not_configured',
    message: 'O checkout ainda não está configurado. Entre em contato com o suporte.'
  });

  const publicBase = (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');

  /* Link the logged-in user to a Stripe Customer (one per user, reused across
   * orders and future Billing/Invoicing). Guests pay with just the email. */
  let customer;
  if (req.user && req.user.id) {
    await ensureDbReady();
    const row = await getDb().dbGet('SELECT stripe_customer_id FROM users WHERE id = $1', [req.user.id]);
    customer = row && row.stripe_customer_id;
    if (!customer) {
      const created = await stripe.customers.create({
        email,
        metadata: { userId: String(req.user.id), email }
      });
      customer = created.id;
      await getDb().dbRun(
        'UPDATE users SET stripe_customer_id = $1 WHERE id = $2',
        [customer, req.user.id]
      );
    }
  }

  const catalogPrice = product.stripePriceId;
  const enableTax = process.env.ENABLE_STRIPE_TAX === '1';
  /* Token de recibo: gerado aqui, só o hash vai para o banco (no pedido
   * pendente criado logo após a sessão) e o cru viaja na success_url. É ele
   * que prova a compra na volta do checkout — conhecer o orderId não basta. */
  const receiptToken = newReceiptToken();
  let session;
  try {
    session = await stripe.checkout.sessions.create({
      mode: 'payment',
      ...(customer ? { customer } : { customer_email: email }),
      line_items: [{
        quantity: 1,
        ...(catalogPrice
          ? { price: catalogPrice }
          : {
              price_data: {
                currency: 'brl',
                unit_amount: product.amount,
                product_data: {
                  name: `Honest Boost — ${product.name}`,
                  description: product.tagline || undefined
                }
              }
            })
      }],
      metadata: { email, product: product.id, ...(req.user ? { userId: String(req.user.id) } : {}) },
      /* Brazilian digital goods need a billing address + tax id (CPF/CNPJ)
       * for receipts and Stripe Tax; automatic_tax stays opt-in until the
       * registrations are done in the Dashboard. */
      billing_address_collection: 'required',
      tax_id_collection: { enabled: true },
      ...(enableTax ? { automatic_tax: { enabled: true } } : {}),
      locale: 'pt-BR',
      // Stripe replaces {CHECKOUT_SESSION_ID} with the real session id.
      success_url: `${publicBase}/checkout/success/{CHECKOUT_SESSION_ID}?receipt=${receiptToken}`,
      cancel_url: `${publicBase}/checkout.html?plan=${product.id}&cancelled=1`
    });
  } catch (err) {
    console.error('Stripe checkout failed:', err && err.message ? err.message : err);
    return res.status(502).json({ error: 'checkout_failed' });
  }

  /* Pedido pendente com o hash do recibo. Se esta gravação falhar, o webhook
   * ainda provisiona (cria o pedido), mas o comprador convidado perde o
   * acesso anônimo ao recibo e precisará logar com e-mail verificado. */
  try {
    await ensureDbReady();
    const now = new Date().toISOString();
    await getDb().dbRun(
      `INSERT INTO orders (order_id, email, product, amount, status, provider, paid_at, receipt_token_hash, receipt_expires_at, created_at)
       VALUES ($1,$2,$3,$4,'pending','stripe',NULL,$5,$6,$7)
       ON CONFLICT (order_id) DO UPDATE
         SET receipt_token_hash = EXCLUDED.receipt_token_hash,
             receipt_expires_at = EXCLUDED.receipt_expires_at
       WHERE orders.status <> 'paid'`,
      [session.id, email, product.id, product.amount, hashToken(receiptToken),
       Date.now() + RECEIPT_PENDING_TTL_MS, now]
    );
  } catch (err) {
    console.error('✗ Stripe: falha ao gravar pedido pendente/recibo', {
      sessionId: session.id, erro: err && err.message ? err.message : String(err)
    });
  }

  return res.json({ ok: true, checkoutUrl: session.url, orderId: session.id });
}));

/* Which payment providers are configured, so the checkout page can disable
 * unavailable methods instead of surfacing a 503 after the customer clicks. */
app.get('/api/payment-methods', (req, res) => {
  res.json({ stripe: Boolean(stripe), infinitepay: Boolean(INFINITEPAY_HANDLE) });
});

/* InfinitePay checkout: record a pending order, then ask InfinitePay for a
 * hosted payment link and hand its URL to the browser. The webhook below
 * marks the order as paid and activates the license. */
async function createInfinitePayCheckout(req, res, { email, product }) {
  if (!INFINITEPAY_HANDLE) return res.status(503).json({
    error: 'pix_not_configured',
    message: 'O pagamento via Pix ainda não está configurado. Entre em contato com o suporte.'
  });

  const publicBase = (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  const orderId = 'hb_' + crypto.randomBytes(12).toString('hex');
  const receiptToken = newReceiptToken();
  const now = new Date().toISOString();

  await ensureDbReady();
  await getDb().dbRun(
    `INSERT INTO orders (order_id, email, product, amount, status, provider, paid_at, receipt_token_hash, receipt_expires_at, created_at)
     VALUES ($1, $2, $3, $4, 'pending', 'infinitepay', NULL, $5, $6, $7)`,
    [orderId, email, product.id, product.amount, hashToken(receiptToken),
     Date.now() + RECEIPT_PENDING_TTL_MS, now]
  );

  let link;
  try {
    const { createCheckoutLink } = require('./src/infinitepay');
    link = await createCheckoutLink({
      handle: INFINITEPAY_HANDLE,
      items: [{
        quantity: 1,
        price: product.amount,
        description: `Honest Boost — ${product.name}`
      }],
      orderNsu: orderId,
      redirectUrl: `${publicBase}/checkout/success/${orderId}?receipt=${receiptToken}`,
      webhookUrl: `${publicBase}/webhook/infinitepay`
    });
  } catch (err) {
    console.error('InfinitePay link failed:', err && err.message ? err.message : err);
    return res.status(502).json({ error: 'checkout_failed' });
  }

  if (!link.url) return res.status(502).json({ error: 'checkout_failed' });
  return res.json({ ok: true, checkoutUrl: link.url, orderId, provider: 'infinitepay' });
}

/* InfinitePay webhook. It carries no signature, so before granting a license
 * we always re-confirm the payment through payment_check and match the amount
 * against the stored pending order. Respond 2xx only after taking ownership;
 * respond 4xx so InfinitePay retries otherwise. */
app.post('/webhook/infinitepay', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const orderNsu = String(body.order_nsu || '');
  const transactionNsu = String(body.transaction_nsu || '');
  const slug = String(body.invoice_slug || '');
  if (!orderNsu || !transactionNsu || !slug || !INFINITEPAY_HANDLE) {
    return res.status(400).json({ error: 'invalid_payload' });
  }

  try {
    await ensureDbReady();
  } catch (err) {
    return res.status(400).json({ error: 'database_not_ready' });
  }

  const order = await getDb().dbGet('SELECT * FROM orders WHERE order_id = $1', [orderNsu]);
  if (!order) return res.status(400).json({ error: 'order_not_found' });
  /* Sem early-return para 'paid': se uma entrega anterior marcou pago e
   * morreu antes de emitir a licença, a reentrega precisa completar o
   * provisionamento. A transação abaixo é idempotente. */

  let check;
  try {
    const { checkPayment } = require('./src/infinitepay');
    check = await checkPayment({ handle: INFINITEPAY_HANDLE, orderNsu, transactionNsu, slug });
  } catch (err) {
    console.error('InfinitePay payment_check failed:', err && err.message ? err.message : err);
    return res.status(400).json({ error: 'check_failed' });
  }
  if (!check.success || check.paid !== true || Number(check.amount) !== Number(order.amount)) {
    return res.status(400).json({ error: 'payment_not_confirmed' });
  }

  const paidAt = new Date().toISOString();
  const emailProduct = require('./src/products').getProduct(order.product);
  if (!emailProduct) {
    console.error('✗ InfinitePay: produto do pedido não está no catálogo', {
      orderId: orderNsu, product: order.product, email: order.email
    });
    return res.status(400).json({ error: 'unknown_product' });
  }
  const { licenseCreated, licenseKey } = await provisionPaidOrder({
    orderId: orderNsu,
    email: order.email,
    product: emailProduct,
    amount: order.amount,
    provider: 'infinitepay',
    paidAt,
    paymentIntentId: null
  });
  if (licenseCreated) {
    await audit(req, 'payment.completed', {
      orderId: orderNsu, email: order.email, product: order.product,
      amount: order.amount, captureMethod: body.capture_method, provider: 'infinitepay'
    });
    sendLicenseEmail(order.email, licenseKey, emailProduct).catch((err) => {
      console.error('✗ Falha ao enviar email da licença (InfinitePay)', {
        orderId: orderNsu, email: order.email, erro: err && err.message ? err.message : String(err)
      });
    });
  }

  return res.json({ received: true });
}));

/* Volta do checkout: só emite o cookie de recibo quem apresenta o token
 * aleatório gerado na criação do checkout (?receipt=...). O token da URL é
 * trocado por um novo (rotação do hash), então reusar a URL depois não
 * cunha outro cookie. Sem token válido, apenas redireciona — dono logado
 * com e-mail verificado e admin continuam acessando o pedido pela sessão. */
app.get('/checkout/success/:orderId', asyncRoute(async (req, res) => {
  const orderId = String(req.params.orderId || '').trim();
  const receipt = typeof req.query.receipt === 'string' ? req.query.receipt : '';
  try {
    await ensureDbReady();
    const order = await getDb().dbGet('SELECT * FROM orders WHERE order_id = $1', [orderId]);
    if (order && receiptTokenValid(order, receipt)) {
      const cookieToken = newReceiptToken();
      const rotated = await getDb().dbRun(
        `UPDATE orders SET receipt_token_hash = $2, receipt_expires_at = $3
          WHERE order_id = $1 AND receipt_token_hash = $4`,
        [orderId, hashToken(cookieToken), Date.now() + RECEIPT_TTL_MS, order.receipt_token_hash]
      );
      if (rotated.rowCount) {
        res.cookie('hb_order', cookieToken, {
          httpOnly: true,
          sameSite: 'lax',
          secure: IS_PRODUCTION,
          path: '/',
          maxAge: RECEIPT_TTL_MS
        });
      }
    }
  } catch (err) {
    console.error('✗ Checkout success: falha ao validar recibo', {
      orderId, erro: err && err.message ? err.message : String(err)
    });
  }
  return res.redirect('/success.html?order=' + encodeURIComponent(orderId));
}));

app.get('/api/orders/:orderId', asyncRoute(async (req, res) => {
  try {
    await ensureDbReady();
  } catch {
    return res.status(503).json({ error: 'database_not_ready' });
  }
  const order = await getDb().dbGet('SELECT * FROM orders WHERE order_id = $1', [req.params.orderId]);
  if (!order) return res.status(404).json({ error: 'order_not_found' });
  const isAdmin = req.session && req.session.user && req.session.user.role === 'admin';
  /* Dono só com e-mail verificado: sem isso, cadastrar o e-mail do comprador
   * bastava para ler o pedido e a licença dele. */
  const isOwner = req.session && req.session.user
    && order.email === req.session.user.username
    && Boolean(req.session.user.emailVerified);
  const hasReceipt = receiptTokenValid(order, readCookie(req, 'hb_order'));
  if (!isAdmin && !isOwner && !hasReceipt) return res.status(403).json({ error: 'forbidden' });
  const license = await getDb().dbGet('SELECT * FROM licenses WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1', [order.order_id]);
  return res.json(publicOrder(order, license));
}));

app.get('/api/orders', requireAdmin, asyncRoute(async (req, res) => {
  await ensureDbReady();
  const orders = await getDb().dbAll(
    `SELECT id, order_id, email, product, amount, status, provider, paid_at, payment_intent_id, created_at
       FROM orders ORDER BY created_at DESC LIMIT 200`
  );
  return res.json(orders);
}));

app.get('/api/licenses', requireAdmin, asyncRoute(async (req, res) => {
  await ensureDbReady();
  const licenses = await getDb().dbAll('SELECT * FROM licenses ORDER BY created_at DESC LIMIT 200');
  return res.json(licenses);
}));

/* Manual issuance is kept for support and migration. It creates an active
 * entitlement, which is required before a customer can issue desktop keys. */
app.post('/api/licenses', requireAdmin, asyncRoute(async (req, res) => {
  await ensureDbReady();
  const { getProduct } = require('./src/products');
  const email = normalizeEmail(req.body && req.body.email);
  const product = getProduct(req.body && req.body.product);
  if (!isValidEmail(email)) return res.status(400).json({ error: 'invalid_email' });
  if (!product) return res.status(400).json({ error: 'invalid_product' });
  const license = newLicenseKey();
  const createdAt = new Date().toISOString();
  await getDb().dbRun(
    'INSERT INTO licenses (license_key, email, product, status, created_at) VALUES ($1, $2, $3, $4, $5)',
    [license, email, product.id, 'active', createdAt]
  );
  await audit(req, 'license.issue', { email, product: product.id });
  return res.status(201).json({ ok: true, license });
}));

/* Admin: lista usuários (para selecionar o destinatário da key). */
app.get('/api/admin/users', requireAdmin, asyncRoute(async (req, res) => {
  await ensureDbReady();
  const users = await getDb().dbAll(
    'SELECT id, username, nickname, role, created_at FROM users ORDER BY created_at DESC LIMIT 200'
  );
  return res.json({ ok: true, users });
}));

/* Admin: emite hb_ para qualquer usuário, com validade configurável.
 * TTLs permitidos: 4h, 24h, 7d, 30d, 1 ano. Respeita o teto de keys ativas
 * do plano do destinatário (admin revoga antes se precisar exceder). */
const ADMIN_KEY_TTLS = { '4h': 4, '24h': 24, '7d': 168, '30d': 720, '1y': 8760 };
app.post('/api/admin/keys', requireAdmin, asyncRoute(async (req, res) => {
  await ensureDbReady();
  const email = normalizeEmail(req.body && req.body.email);
  const ttlHours = ADMIN_KEY_TTLS[req.body && req.body.ttl];
  if (!isValidEmail(email)) return res.status(400).json({ error: 'invalid_email' });
  if (!ttlHours) return res.status(400).json({ error: 'invalid_ttl' });
  const target = await getDb().dbGet('SELECT id, username, email_verified, role FROM users WHERE username = $1', [email]);
  if (!target) return res.status(404).json({ error: 'user_not_found' });
  const entitlement = await accountEntitlement(email, {
    emailVerified: Boolean(target.email_verified),
    isAdmin: target.role === 'admin'
  });
  const maxActive = Math.max(1, Number(entitlement.maxActiveKeys) || 1);
  const activeKeys = await getDb().dbGet(
    "SELECT COUNT(*)::int AS count FROM api_keys WHERE user_id = $1 AND status = 'active' AND expires_at > $2",
    [target.id, new Date().toISOString()]
  );
  if (Number(activeKeys && activeKeys.count) >= maxActive) {
    return res.status(409).json({ error: 'device_limit_reached', max: maxActive });
  }
  const rawKey = 'hb_' + crypto.randomBytes(24).toString('hex');
  const id = uuidv4();
  const createdAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000).toISOString();
  await getDb().dbRun(
    'INSERT INTO api_keys (id, user_id, key_hash, key_prefix, created_at, expires_at, status, ip_address, key_type) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [id, target.id, crypto.createHash('sha256').update(rawKey).digest('hex'), rawKey.slice(0, 8), createdAt, expiresAt, 'active', req.ip, 'premium']
  );
  await audit(req, 'key.admin-create', { userId: target.id, email, ttlHours });
  return res.status(201).json({ ok: true, id, key: rawKey, expiresAt, ttlHours });
}));

/* Admin: lista hb_ (api_keys) com dono + revogação. */
app.get('/api/admin/keys', requireAdmin, asyncRoute(async (req, res) => {
  await ensureDbReady();
  const keys = await getDb().dbAll(
    `SELECT k.id, k.key_prefix, k.status, k.key_type, k.created_at, k.expires_at, k.last_used_at, u.username AS email
     FROM api_keys k LEFT JOIN users u ON u.id = k.user_id
     ORDER BY k.created_at DESC LIMIT 200`
  );
  return res.json({ ok: true, keys });
}));

app.delete('/api/admin/keys/:id', requireAdmin, asyncRoute(async (req, res) => {
  await ensureDbReady();
  await getDb().dbRun(
    "UPDATE api_keys SET status = 'revoked', revoked_at = $1, revoke_reason = 'admin' WHERE id = $2",
    [new Date().toISOString(), req.params.id]
  );
  await audit(req, 'key.admin-revoke', { keyId: req.params.id });
  return res.json({ ok: true });
}));

app.post('/api/licenses/verify', asyncRoute(async (req, res) => {
  await ensureDbReady();
  const suppliedKey = req.body?.licenseKey || req.body?.license;
  const licenseKey = typeof suppliedKey === 'string' ? suppliedKey.trim() : '';
  const license = await getDb().dbGet(
    'SELECT license_key, email, product, status, expires_at FROM licenses WHERE license_key = $1',
    [licenseKey]
  );
  if (!license || license.status !== 'active') return res.status(401).json({ error: 'invalid_license' });
  if (!licenseIsCurrent(license)) return res.status(401).json({ error: 'license_expired', valid: false });
  const product = require('./src/products').getProduct(license.product);
  if (!product) return res.status(401).json({ error: 'invalid_license', valid: false });
  return res.json({
    ok: true,
    valid: true,
    product: license.product,
    email: license.email,
    expiresAt: license.expires_at || null,
    lifetime: !license.expires_at
  });
}));

/* Dashboard */
app.get('/dashboard', (req, res) => {
  if (req.session && req.session.user) {
    return res.sendFile(path.join(__dirname, 'public', 'dashboard.html'));
  }
  return res.redirect('/login.html?next=%2Fdashboard');
});

app.get('/admin', (req, res) => {
  if (req.session && req.session.user && req.session.user.role === 'admin') {
    return res.sendFile(path.join(__dirname, 'public', 'admin.html'));
  }
  return res.redirect('/login.html?next=%2Fadmin');
});

/* 404 */
app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

/* Error handler */
app.use((err, req, res, next) => {
  if (res.headersSent) return;
  // Erros do body-parser (JSON inválido / corpo acima do limite global de
  // 1mb) são culpa do cliente, não 500 - e sem stack na resposta.
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ ok: false, code: 'payload_too_large', error: 'payload_too_large', message: 'Corpo da requisição muito grande.' });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ ok: false, code: 'invalid_json', error: 'invalid_json', message: 'JSON inválido.' });
  }
  console.error('Error:', err);
  return res.status(500).json({ error: 'internal_error' });
});

/* Boot - start server immediately */
const server = app.listen(PORT, () => {
  console.log(`✓ Server running on port ${PORT}`);
  
  // Init schema after server starts (non-blocking)
  setTimeout(async () => {
    try {
      await ensureDbReady();
    } catch (err) {
      console.error('⚠ Schema init failed:', err.message);
    }
  }, 1000);
});

function shutdown(signal) {
  console.log(`\n${signal} received, shutting down...`);
  const done = () => process.exit(0);
  server.close(done);
  setTimeout(() => process.exit(1), 8000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
