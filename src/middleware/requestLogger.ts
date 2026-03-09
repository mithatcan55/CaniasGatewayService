// ============================================================
// İSTEK/YANIT KAYIT MİDDLEWARE'İ (REQUEST/RESPONSE LOGGER)
// ============================================================
//
// BU DOSYA NE YAPAR?
// ──────────────────
// HTTP isteğinin HAYAT DÖNGÜSÜNÜN TAMAMINI kaydeder:
//
//   ┌─────────────────────────────────────────────────────────┐
//   │                    İSTEK HAYAT DÖNGÜSÜ                  │
//   │                                                         │
//   │  İstemci (Tarayıcı/Postman)                             │
//   │     │                                                   │
//   │     ▼                                                   │
//   │  [1] İSTEK GELDİ (requestLogger yakalar)                │
//   │     │  → Zaman damgası                                  │
//   │     │  → IP adresi, User Agent                          │
//   │     │  → HTTP metodu, URL path                          │
//   │     │  → Request body (hassas veriler maskelenir)        │
//   │     │  → Query parametreleri                            │
//   │     │  → Request header'ları                            │
//   │     │  → Trace ID                                       │
//   │     ▼                                                   │
//   │  [2] MİDDLEWARE ZİNCİRİ                                │
//   │     │  → helmet, cors, json parse                       │
//   │     │  → auth (JWT doğrulama)                           │
//   │     │  → permission kontrolü                            │
//   │     ▼                                                   │
//   │  [3] CONTROLLER (iş mantığı çalışır)                    │
//   │     │  → Veritabanı sorgusu                             │
//   │     │  → İş mantığı                                     │
//   │     │  → Audit log yazma                                │
//   │     ▼                                                   │
//   │  [4] YANIT DÖNDÜ (requestLogger yakalar)                │
//   │     │  → HTTP durum kodu (200, 404, 500...)             │
//   │     │  → Yanıt süresi (ms)                              │
//   │     │  → Yanıt boyutu (byte)                            │
//   │     │  → Trace ID (response header'da)                  │
//   │     ▼                                                   │
//   │  İstemciye yanıt gönderildi ✓                           │
//   └─────────────────────────────────────────────────────────┘
//
// NEDEN GEREKLİ?
// ──────────────
// 1. GÜVENLİK: Kim, ne zaman, nereden istek attı?
// 2. PERFORMANS: Hangi endpoint'ler yavaş? (süre takibi)
// 3. HATA TESPİTİ: 500 hatası hangi istekte oluştu?
// 4. SALDIRI TESPİTİ: Aynı IP'den çok sayıda istek = DDoS
// 5. DENETİM: Regülasyonlar her isteğin loglanmasını zorunlu kılar
//
// HASSAS VERİ MASKELEMESİ:
// ────────────────────────
// Request body'de "password", "token" gibi alanlar varsa
// bunlar otomatik maskelenir: "admin123" → "***"
// Böylece log dosyasında şifre ASLA açık metin olarak görünmez.
//
// ============================================================

import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger.js';

// ─────────────────────────────────────────────
// HASSAS VERİ MASKELEMESİ
// ─────────────────────────────────────────────
//
// Loglarda şifre, token gibi hassas verilerin görünmemesi için
// bu alanların değerlerini "***" ile değiştiriyoruz.
//
// Neden maskeleme yapıyoruz?
// ──────────────────────────
// Log dosyaları genelde düz metin olarak saklanır.
// Birisi log dosyasına erişirse (hack, yanlışlıkla paylaşım):
//   Maskesiz: { password: "admin123", token: "eyJ..." }  → TEHLİKE!
//   Maskeli:  { password: "***", token: "***" }           → GÜVENLİ

const SENSITIVE_BODY_FIELDS = [
  'password',           // Kullanıcı şifresi
  'currentPassword',    // Mevcut şifre (şifre değiştirme formunda)
  'newPassword',        // Yeni şifre
  'token',              // JWT veya API token
  'refreshToken',       // Yenileme token'ı
  'secret',             // API secret
  'apiKey',             // API anahtarı
  'authorization',      // Yetkilendirme bilgisi
];

/**
 * Request body'deki hassas alanları maskeler
 *
 * Derin kopyalama (deep clone) yaparak orijinal body'yi değiştirmez.
 *
 * NASIL ÇALIŞIR?
 * ──────────────
 * 1. Body'nin bir kopyasını oluştur (spread operator ile)
 * 2. Her alan için hassas alan mı kontrol et
 * 3. Hassas ise değeri "***" ile değiştir
 * 4. Maskelenmiş kopyayı döndür
 *
 * ÖRNEK:
 * ──────
 * Girdi:  { userCode: "admin", password: "gizli123", fullName: "Ali" }
 * Çıktı:  { userCode: "admin", password: "***",       fullName: "Ali" }
 *
 * @param body - Orijinal request body
 * @returns Hassas alanları maskelenmiş body kopyası
 */
function maskSensitiveData(body: any): any {
  if (!body || typeof body !== 'object') return body;

  const masked = { ...body };
  for (const field of SENSITIVE_BODY_FIELDS) {
    if (masked[field] !== undefined) {
      masked[field] = '***';
    }
  }
  return masked;
}

// ─────────────────────────────────────────────
// REQUEST/RESPONSE LOGGER MIDDLEWARE
// ─────────────────────────────────────────────

/**
 * Her HTTP isteğini baştan sona kaydeden middleware
 *
 * ÇALIŞMA MANTIĞI:
 * ────────────────
 * Bu middleware iki aşamada çalışır:
 *
 * AŞAMA 1 — İSTEK GELDİĞİNDE:
 *   → Zamanı kaydet (süre hesaplamak için)
 *   → İstek bilgilerini logla (IP, method, path, body)
 *
 * AŞAMA 2 — YANIT DÖNDÜĞÜNDe:
 *   → res.on('finish') event'i tetiklenir
 *   → Süreyi hesapla (şimdi - başlangıç zamanı)
 *   → Yanıt bilgilerini logla (status code, süre, boyut)
 *
 * res.on('finish') nedir?
 * ───────────────────────
 * Express Response objesi bir Node.js Stream'dir.
 * Stream'ler "event" (olay) yayabilir:
 *   - 'finish': Yanıt tamamen istemciye gönderildi
 *   - 'close': Bağlantı kapandı
 *   - 'error': Gönderim sırasında hata oluştu
 *
 * Biz 'finish' event'ini dinliyoruz çünkü:
 *   → Yanıt tamamen gönderildiğinde süreyi hesaplıyoruz
 *   → Durum kodunu (200, 404, 500) öğreniyoruz
 *   → Yanıt boyutunu öğreniyoruz
 *
 * process.hrtime() nedir?
 * ───────────────────────
 * Yüksek çözünürlüklü zaman ölçümü (High Resolution Time).
 * Date.now() milisaniye hassasiyetinde ölçer.
 * process.hrtime() ise NANOSANİYE hassasiyetinde ölçer.
 *
 * 1 saniye = 1.000 milisaniye = 1.000.000.000 nanosaniye
 *
 * Neden hrtime?
 *   Date.now() ile:  45ms (belki 44.9, belki 45.1 — bilemeyiz)
 *   hrtime ile:       45.234ms (kesin ölçüm)
 */
export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  // ═══ AŞAMA 1: İSTEK GELDİ ═══

  // Süre ölçümü için başlangıç zamanını kaydet
  const startTime = process.hrtime();
  const startMs = Date.now();

  // ─── İstemci Bilgilerini Topla ───
  const clientInfo = {
    // IP adresi (proxy arkasında gerçek IP)
    ip: (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim()
      || (req.headers['x-real-ip'] as string)?.trim()
      || req.ip
      || req.socket?.remoteAddress
      || 'unknown',

    // User Agent'tan cihaz/tarayıcı bilgisi
    userAgent: req.headers['user-agent'] || 'unknown',

    // Referrer: İsteğin hangi sayfadan geldiği (varsa)
    referer: req.headers['referer'] || req.headers['referrer'] || undefined,

    // Content-Type: İsteğin veri formatı
    contentType: req.headers['content-type'] || undefined,

    // Content-Length: İstek gövdesinin boyutu (byte)
    contentLength: req.headers['content-length'] || undefined,
  };

  // ─── Giriş Logu (Incoming Request) ───
  logger.info(`→ ${req.method} ${req.originalUrl}`, {
    context: 'request',
    traceId: req.traceId,
    phase: 'incoming',
    method: req.method,
    path: req.originalUrl,
    ip: clientInfo.ip,
    userAgent: clientInfo.userAgent,
    // Body'yi maskele (şifre gibi alanlar "***" olur)
    body: req.body && Object.keys(req.body).length > 0
      ? maskSensitiveData(req.body)
      : undefined,
    // Query parametreleri
    query: req.query && Object.keys(req.query).length > 0
      ? req.query
      : undefined,
    contentType: clientInfo.contentType,
    contentLength: clientInfo.contentLength,
    timestamp: new Date(startMs).toISOString(),
  });

  // ═══ AŞAMA 2: YANIT DÖNDÜĞÜNDE ═══
  //
  // res.on('finish') callback'i yanıt gönderildiğinde tetiklenir.
  // Bu noktada durum kodu ve süre bilgisine sahibiz.
  res.on('finish', () => {
    // Süreyi hesapla (nanosaniye → milisaniye)
    const diff = process.hrtime(startTime);
    const durationMs = Math.round(diff[0] * 1000 + diff[1] / 1e6);

    // Yanıt boyutu (Content-Length header'ından)
    const responseSize = res.getHeader('content-length') || 0;

    // Durum koduna göre log seviyesi belirle
    //   2xx (başarılı) → info
    //   3xx (yönlendirme) → info
    //   4xx (istemci hatası) → warn (uyarı)
    //   5xx (sunucu hatası) → error (hata!)
    const statusCode = res.statusCode;
    const logLevel = statusCode >= 500 ? 'error'
      : statusCode >= 400 ? 'warn'
      : 'info';

    // ─── Çıkış Logu (Outgoing Response) ───
    const logMessage = `← ${req.method} ${req.originalUrl} ${statusCode} ${durationMs}ms`;

    logger[logLevel](logMessage, {
      context: 'request',
      traceId: req.traceId,
      phase: 'outgoing',
      method: req.method,
      path: req.originalUrl,
      statusCode,
      durationMs,
      responseSize: Number(responseSize),
      ip: clientInfo.ip,
      // Kullanıcı bilgisi (auth middleware çalışmışsa)
      userId: req.user?.id,
      userCode: req.user?.userCode,
      timestamp: new Date().toISOString(),
    });

    // ─── YAVAŞ İSTEK UYARISI ───
    // 5 saniyeden uzun süren istekleri ayrıca uyar
    // Bu, performans sorunlarını erken tespit etmek içindir
    if (durationMs > 5000) {
      logger.warn(`⚠️ YAVAŞ İSTEK: ${req.method} ${req.originalUrl} — ${durationMs}ms`, {
        context: 'performance',
        traceId: req.traceId,
        durationMs,
        threshold: 5000,
      });
    }
  });

  // Sonraki middleware'e geç
  next();
}
