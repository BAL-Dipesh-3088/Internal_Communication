import express from 'express';
import { createServer as createHttpServer, IncomingMessage } from 'http';
import { createServer as createHttpsServer } from 'https';
import fs from 'fs';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import path from 'path';
import { WebSocket, WebSocketServer } from 'ws';
import { config } from './config';
import { testConnection, query } from './database/connection';
import { runMigrations } from './database/migrate';
import { initRedis, clearAllPresence } from './services/redis.service';
import { initSocketIO } from './services/socket.service';

// Routes
import authRoutes from './modules/auth/auth.routes';
import userRoutes from './modules/users/users.routes';
import chatRoutes from './modules/chat/chat.routes';
import fileRoutes from './modules/files/files.routes';
import callRoutes from './modules/calls/calls.routes';
import adminRoutes from './modules/admin/admin.routes';
import emailRoutes from './modules/email/email.routes';
import calendarRoutes from './modules/calendar/calendar.routes';
import aiRoutes from './modules/ai/ai.routes';
import livekitWebhookRoutes from './modules/calls/livekit-webhook.routes';

async function bootstrap() {
  console.log('\n=== ConnectHub Server ===\n');

  // 1. Test database connection
  const dbOk = await testConnection();
  if (!dbOk) {
    console.error('Cannot start without database. Run: docker compose up -d');
    process.exit(1);
  }

  // 2. Run migrations
  try {
    await runMigrations();
  } catch (err) {
    console.error('Migration failed:', err);
    process.exit(1);
  }

  // 2b. Reset all users to offline on server start (clean state)
  await query('UPDATE users SET status = $1', ['offline']);
  console.log('[DB] All users reset to offline');

  // 2c. Clear stale group calls — any call still marked 'ringing'/'answered' from
  // a previous run is a ghost (LiveKit rooms don't survive restarts, and no client
  // is connected to drive the lifecycle). Mark them all ended.
  //
  // We INTENTIONALLY exclude 'scheduled' calls (calendar-event-backed meetings
  // that haven't started yet). Those have no live LiveKit room by design —
  // the room is auto-created when the first participant joins. Marking them
  // ended would silently delete future meetings.
  const ghostCleanup = await query(
    `UPDATE call_history
        SET status = 'ended',
            ended_at = NOW(),
            duration_seconds = EXTRACT(EPOCH FROM (NOW() - started_at))::int
      WHERE is_group_call = TRUE
        AND status IN ('ringing', 'answered')
      RETURNING id`,
  );
  if (ghostCleanup.rows.length > 0) {
    console.log(`[DB] Cleaned up ${ghostCleanup.rows.length} stale group call(s) from previous run`);
  }

  // 3. Init Redis + clear stale presence
  await initRedis();
  await clearAllPresence();
  console.log('[REDIS] All presence data cleared');

  // 4. Create Express app
  const app = express();

  // Behind the nginx reverse proxy. Trust the first hop so req.ip reflects the
  // real client (X-Forwarded-For) instead of the nginx container IP — needed for
  // accurate login-audit IPs and correct per-client rate limiting.
  app.set('trust proxy', 1);

  // Use HTTPS if certificates exist (required for WebRTC mic/camera)
  const certPath = path.resolve(__dirname, '../../certs/server.crt');
  const keyPath = path.resolve(__dirname, '../../certs/server.key');
  const hasSSL = fs.existsSync(certPath) && fs.existsSync(keyPath);
  const httpServer = hasSSL
    ? createHttpsServer({ cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) }, app)
    : createHttpServer(app);
  if (hasSSL) console.log('[SERVER] HTTPS enabled with SSL certificate');

  // Middleware
  app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    // CSP: the main protection against XSS. Scripts may ONLY come from our own
    // origin (no inline/eval), so injected HTML can't run code even if a
    // sanitizer is ever missed. Styles/images are left permissive because
    // email bodies use inline styles and remote/data images.
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        scriptSrcAttr: ["'none'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:', 'http:'],
        fontSrc: ["'self'", 'data:'],
        mediaSrc: ["'self'", 'blob:', 'data:'],
        connectSrc: ["'self'", 'wss:', 'ws:'],
        workerSrc: ["'self'", 'blob:'],
        frameSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: false,
    originAgentCluster: false,
  }));
  app.use(compression());
  app.use(cors({
    origin: config.isDev ? true : config.clientUrl, // Allow all origins in dev for LAN testing
    credentials: true,
  }));
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(morgan('dev'));

  // Static files (uploads)
  // SECURITY: uploaded files are served from our own origin, so anything a
  // browser could execute (.html, .svg, .xml, .js …) must NEVER render inline —
  // it would run with the app's origin and could steal sessions.
  //  - Only well-known media/PDF types render inline (images, audio, video, pdf).
  //  - Everything else is forced to download. `attachment` WITHOUT a filename
  //    keeps the chat's <a download="original name"> working.
  //  - A CSP sandbox blocks scripts even if a file is opened directly.
  const INLINE_SAFE = new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.avif',
    '.mp4', '.webm', '.mov', '.m4v', '.ogv',
    '.mp3', '.wav', '.ogg', '.oga', '.m4a', '.aac', '.opus', '.weba',
    '.pdf',
  ]);
  const uploadHeaders = (res: express.Response, filePath: string) => {
    const ext = path.extname(filePath).toLowerCase();
    if (!INLINE_SAFE.has(ext)) {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment');
    }
    // PDFs open in the browser's built-in viewer, which a CSP can block.
    if (ext === '.pdf') res.removeHeader('Content-Security-Policy');
    else res.setHeader('Content-Security-Policy', 'sandbox');
    res.setHeader('X-Content-Type-Options', 'nosniff');
  };
  // Email attachments are private (served only via /api/email/attachment with auth).
  app.use('/uploads/email-attachments', (_req, res) => { res.status(404).end(); });
  app.use('/uploads', express.static(path.resolve(config.upload.dir), { setHeaders: uploadHeaders, index: false }));
  app.use('/avatars', express.static(path.resolve(config.upload.avatarDir), { setHeaders: uploadHeaders, index: false }));

  // API Routes
  app.use('/api/auth', authRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/conversations', chatRoutes);
  app.use('/api/files', fileRoutes);
  app.use('/api/calls', callRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/email', emailRoutes);
  app.use('/api/calendar', calendarRoutes);
  app.use('/api/ai', aiRoutes);
  // LiveKit egress webhooks (no user auth — validated by signature). Raw body
  // parser lives inside the route, so it must be reachable before any json-only
  // assumptions; mounting here is fine since each router sets its own parser.
  app.use('/api/livekit', livekitWebhookRoutes);

  // Serve React client build in production
  if (process.env.NODE_ENV === 'production') {
    const clientDist = path.resolve(__dirname, '../../client/dist');
    app.use(express.static(clientDist));
    // All non-API routes serve index.html (React SPA routing)
    app.get(/^\/(?!api|uploads|avatars|socket\.io).*/, (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
    console.log('[SERVER] Serving client from', clientDist);
  }

  // Health check
  app.get('/api/health', (req, res) => {
    res.json({
      status: 'ok',
      version: '1.0.0',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
    });
  });

  // 5. Init Socket.IO
  initSocketIO(httpServer);

  // 6. WSS Proxy — Proxies browser SIP.js WebSocket to UCM6304
  // Solves self-signed certificate issue permanently
  const wssProxy = new WebSocketServer({ noServer: true });
  let activeProxyConnections = 0;

  httpServer.on('upgrade', (req: IncomingMessage, socket, head) => {
    const pathname = req.url || '';

    // Only handle /wss-proxy — let Socket.IO handle /socket.io/
    if (pathname === '/wss-proxy') {
      wssProxy.handleUpgrade(req, socket, head, (browserWs) => {
        activeProxyConnections++;
        console.log(`[WSS-PROXY] Browser connected (active: ${activeProxyConnections})`);

        // Connect to the real UCM6304 WebSocket
        const ucmWs = new WebSocket(config.ucm.wssUrl, {
          rejectUnauthorized: false, // Accept UCM's self-signed cert (internal hardware)
        });

        let ucmReady = false;
        const pendingMessages: (string | Buffer)[] = [];

        ucmWs.on('open', () => {
          ucmReady = true;
          console.log('[WSS-PROXY] Connected to UCM6304');
          // Flush any messages that arrived before UCM connection was ready
          for (const msg of pendingMessages) {
            ucmWs.send(msg);
          }
          pendingMessages.length = 0;
        });

        // Browser → UCM
        browserWs.on('message', (data: Buffer | string) => {
          if (ucmReady && ucmWs.readyState === WebSocket.OPEN) {
            ucmWs.send(data);
          } else {
            pendingMessages.push(data);
          }
        });

        // UCM → Browser
        ucmWs.on('message', (data: Buffer | string) => {
          if (browserWs.readyState === WebSocket.OPEN) {
            browserWs.send(data);
          }
        });

        // Close handling
        browserWs.on('close', (code, reason) => {
          activeProxyConnections--;
          console.log(`[WSS-PROXY] Browser disconnected (code: ${code}, active: ${activeProxyConnections})`);
          if (ucmWs.readyState === WebSocket.OPEN || ucmWs.readyState === WebSocket.CONNECTING) {
            ucmWs.close();
          }
        });

        ucmWs.on('close', (code, reason) => {
          console.log(`[WSS-PROXY] UCM disconnected (code: ${code})`);
          if (browserWs.readyState === WebSocket.OPEN) {
            browserWs.close();
          }
        });

        // Error handling
        browserWs.on('error', (err) => {
          console.error('[WSS-PROXY] Browser WS error:', err.message);
          if (ucmWs.readyState === WebSocket.OPEN) ucmWs.close();
        });

        ucmWs.on('error', (err) => {
          console.error('[WSS-PROXY] UCM WS error:', err.message);
          if (browserWs.readyState === WebSocket.OPEN) {
            browserWs.close(1011, 'UCM connection failed');
          }
        });
      });
    }
    // If not /wss-proxy, do nothing — Socket.IO handles /socket.io/ upgrades internally
  });

  // 7. Start server
  httpServer.listen(config.port, '0.0.0.0', () => {
    console.log(`\n[SERVER] Running on http://0.0.0.0:${config.port}`);
    console.log(`[SERVER] Socket.IO ready`);
    console.log(`[SERVER] UCM6304 API: ${config.ucm.apiUrl}`);
    console.log(`[SERVER] UCM6304 WSS: ${config.ucm.wssUrl}`);
    console.log(`[SERVER] Environment: ${config.nodeEnv}\n`);
  });
}

bootstrap().catch((err) => {
  console.error('Fatal error during startup:', err);
  process.exit(1);
});
