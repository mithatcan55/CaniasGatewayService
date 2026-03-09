// ============================================================
// CANIAS GATEWAY SERVICE - ANA UYGULAMA DOSYASI
// ============================================================
//
// Bu dosya uygulamanın GİRİŞ NOKTASIDIR (Entry Point).
// Tüm parçaları bir araya getirir ve sunucuyu başlatır.
//
// AKIŞ:
// ─────
//   1. Ortam değişkenlerini yükle (.env)
//   2. Express uygulamasını oluştur
//   3. Middleware'leri ekle (güvenlik, loglama, JSON parse)
//   4. Route'ları ekle (auth, users, roles, services, gateway)
//   5. Hata yönetimini ekle (en son!)
//   6. Sunucuyu başlat
//
// MİDDLEWARE SIRASI ÖNEMLİDİR!
// ─────────────────────────────
// İstek şu sırayla middleware'lerden geçer:
//
//   İstek → helmet → cors → json → morgan → [route] → errorHandler → Yanıt
//
//   1. helmet: Güvenlik header'larını ekler
//   2. cors: Cross-origin isteklere izin verir
//   3. json: Body'deki JSON'ı parse eder
//   4. morgan: İsteği loglar
//   5. [route]: İlgili route handler'ı çalışır
//   6. errorHandler: Hata varsa yakalar, güzel format döner
// ============================================================

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import path from 'path';
import { fileURLToPath } from 'url';

// Konfigürasyon ve yardımcılar
import config from './config/index.js';
import { logger } from './utils/logger.js';
import { errorHandler } from './middleware/errorHandler.js';
import { traceIdMiddleware } from './middleware/traceId.js';
import { requestLogger } from './middleware/requestLogger.js';

// Route'lar
import authRoutes from './modules/auth/auth.routes.js';
import userRoutes from './modules/users/users.routes.js';
import roleRoutes from './modules/roles/roles.routes.js';
import serviceRoutes from './modules/services/services.routes.js';
import gatewayRoutes from './modules/gateway/gateway.routes.js';
import logRoutes from './modules/logs/logs.routes.js';
import auditRoutes from './modules/audit/audit.routes.js';

// ─────────────────────────────────────────────
// Express Uygulaması
// ─────────────────────────────────────────────

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

// ─── 0. Trace ID + Request Logger Middleware'leri ───
//
// SIRA ÖNEMLİ! Bu ikisi TÜM route'lardan ve diğer middleware'lerden ÖNCE çalışmalı:
//
//   İstek → [traceId] → [requestLogger] → helmet → cors → ... → controller → yanıt
//                                                                        │
//   traceId: Her isteğe benzersiz takip numarası atar (trc_abc123)       │
//   requestLogger: İsteğin girişini loglar, yanıt dönünce çıkışını loglar ◄┘
//
// Böylece:
//   1. TraceId atanır → tüm sonraki loglar bu ID'yi taşır
//   2. İstek girişi loglanır (IP, method, path, body)
//   3. Middleware zinciri çalışır
//   4. Controller çalışır, yanıt döner
//   5. Yanıt çıkışı loglanır (status, süre, boyut)

app.use(traceIdMiddleware);
app.use(requestLogger);

// ─── 1. Güvenlik Middleware'leri ───

// Helmet: HTTP güvenlik başlıklarını ekler
// X-Content-Type-Options, X-Frame-Options, X-XSS-Protection vb.
// Basit bir satır ama birçok saldırı vektörünü kapatır
app.use(helmet());

// CORS: Cross-Origin Resource Sharing
// Frontend (localhost:5173) backend'e (localhost:3001) istek atabilsin
// Tarayıcı güvenlik politikası gereği farklı origin'ler arası istek varsayılan olarak engellidir
app.use(cors({
  origin: config.isDev
    ? '*'                              // Geliştirmede: herkese izin ver
    : ['http://localhost:5173'],       // Production'da: sadece frontend'e izin ver
  credentials: true,                    // Cookie/Auth header gönderilmesine izin ver
}));

// ─── 2. İstek İşleme Middleware'leri ───

// JSON body parser
// İstekteki JSON gövdeyi parse eder → req.body olarak erişilebilir yapar
// limit: 10MB → çok büyük istekleri engeller (DoS koruması)
app.use(express.json({ limit: '10mb' }));

// URL-encoded body parser (form verileri için)
app.use(express.urlencoded({ extended: true }));

// ─── 3. Loglama Middleware'i ───

// Morgan: HTTP istek logları
// ':method :url :status :response-time ms'
// Örnek: GET /api/users 200 45ms
app.use(morgan('short', {
  stream: {
    write: (message: string) => {
      logger.info(message.trim(), { context: 'http' });
    },
  },
}));

// ─── 4. Statik Dosyalar ───
// uploads klasöründeki dosyalara HTTP ile erişim
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// ─── 5. Sağlık Kontrolü ───
// Load balancer ve monitoring araçları bu endpoint'i kontrol eder
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    version: '1.0.0',
  });
});

// ─── 6. API Route'ları ───
//
// Route yapısı:
//   /api/auth/*      → Kimlik doğrulama (login, register)
//   /api/users/*     → Kullanıcı yönetimi (CRUD)
//   /api/roles/*     → Rol ve yetki yönetimi (CRUD)
//   /api/services/*  → Servis tanım yönetimi (CRUD + test)
//   /api/gw/*        → Dinamik gateway (tanımlanan servisleri çalıştırır)
//   /api/logs/*      → Log yönetimi
//
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/roles', roleRoutes);
app.use('/api/services', serviceRoutes);
app.use('/api/gw', gatewayRoutes);
app.use('/api/logs', logRoutes);
app.use('/api/audit', auditRoutes);

// ─── 7. 404 Handler ───
// Tanımlı olmayan route'lara gelen istekler
app.use((_req, res) => {
  res.status(404).json({
    success: false,
    error: {
      code: 'NOT_FOUND',
      message: 'İstenen endpoint bulunamadı',
    },
  });
});

// ─── 8. Merkez Hata Yönetimi ───
// Bu middleware EN SON eklenir
// Tüm route'lardaki next(error) çağrıları buraya düşer
app.use(errorHandler);

// ─── 9. Sunucuyu Başlat ───
app.listen(config.port, () => {
  logger.info(`🚀 Canias Gateway Service başlatıldı`, {
    port: config.port,
    env: config.nodeEnv,
    docs: `http://localhost:${config.port}/health`,
  });

  console.log('\n' + '='.repeat(55));
  console.log('  CANIAS GATEWAY SERVICE');
  console.log('='.repeat(55));
  console.log(`  Sunucu:    http://localhost:${config.port}`);
  console.log(`  Ortam:     ${config.nodeEnv}`);
  console.log(`  Health:    http://localhost:${config.port}/health`);
  console.log(`  Gateway:   http://localhost:${config.port}/api/gw/:endpoint`);
  console.log('='.repeat(55) + '\n');
});

export default app;
