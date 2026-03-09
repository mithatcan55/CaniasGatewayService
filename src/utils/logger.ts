// ============================================================
// WINSTON LOG SİSTEMİ
// ============================================================
//
// Loglama nedir ve neden önemlidir?
// ─────────────────────────────────
// Düşün ki bir arabanın kara kutusu var. Kaza olduğunda ne olduğunu anlarsın.
// Logger da uygulamanın kara kutusudur.
//
// Uygulama çöktüğünde:
//   - console.log ile yazdıysan → Terminal kapanınca log kaybolur
//   - Winston ile yazdıysan → Dosyada kalıcı olarak saklanır
//
// LOG SEVİYELERİ (önem sırasına göre):
// ─────────────────────────────────────
//   error  → Kritik hata! Uygulama düzgün çalışamıyor (DB bağlantı hatası gibi)
//   warn   → Uyarı. Çalışıyor ama bir şeyler yanlış gidebilir (bellek %90 gibi)
//   info   → Bilgi. Normal işlemler (sunucu başladı, kullanıcı giriş yaptı)
//   debug  → Hata ayıklama. Geliştirici için detaylı bilgi (sorgu parametreleri)
//
// NEDEN WINSTON?
// ──────────────
// - Farklı seviyeler (error, warn, info, debug)
// - Hem konsola hem dosyaya yazabilir
// - Tarih, renk formatlama
// - Dosya boyutu kontrolü (10MB olunca yeni dosya açar)
// - Eski logları otomatik siler
// ============================================================

import winston from 'winston';
import path from 'path';
import { fileURLToPath } from 'url';

// ES Modules'da __dirname yoktur, manuel oluşturmak gerekir
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Log dosyalarının saklanacağı klasör
const LOG_DIR = path.join(__dirname, '../../logs');

// ─────────────────────────────────────────────
// Log formatını tanımla
// ─────────────────────────────────────────────
// Her log satırı şu formatta olacak:
// [2024-03-09 14:30:45] [INFO] [auth] Kullanıcı giriş yaptı {"email":"test@test.com"}

const logFormat = winston.format.combine(
  // Zaman damgası ekle
  winston.format.timestamp({
    format: 'YYYY-MM-DD HH:mm:ss', // Türkiye formatı
  }),

  // Hata objelerini stack trace ile birlikte göster
  winston.format.errors({ stack: true }),

  // JSON formatında meta verileri ekle
  winston.format.json(),
);

// Konsol için renkli ve okunabilir format
const consoleFormat = winston.format.combine(
  winston.format.timestamp({ format: 'HH:mm:ss' }),
  winston.format.colorize(), // Hata=kırmızı, uyarı=sarı, bilgi=yeşil
  winston.format.printf(({ timestamp, level, message, context, ...meta }) => {
    const ctx = context ? `[${context}]` : '';
    const metaStr = Object.keys(meta).length > 0
      ? ' ' + JSON.stringify(meta)
      : '';
    return `[${timestamp}] ${level} ${ctx} ${message}${metaStr}`;
  }),
);

// ─────────────────────────────────────────────
// Winston Logger oluştur
// ─────────────────────────────────────────────

const winstonLogger = winston.createLogger({
  // Minimum log seviyesi
  // 'debug' = tüm seviyeleri göster
  // 'info' = info, warn, error göster (debug gösterme)
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',

  // Varsayılan format
  format: logFormat,

  // Hedefler (Transport): Loglar nereye yazılsın?
  transports: [
    // 1. KONSOL: Geliştirme sırasında terminalde göster
    new winston.transports.Console({
      format: consoleFormat,
    }),

    // 2. DOSYA (Tüm loglar): logs/combined.log
    new winston.transports.File({
      filename: path.join(LOG_DIR, 'combined.log'),
      maxsize: 10 * 1024 * 1024, // 10MB olunca yeni dosya aç
      maxFiles: 5,                // En fazla 5 dosya tut (50MB toplam)
    }),

    // 3. DOSYA (Sadece hatalar): logs/error.log
    new winston.transports.File({
      filename: path.join(LOG_DIR, 'error.log'),
      level: 'error',             // Sadece error seviyesini yaz
      maxsize: 10 * 1024 * 1024,
      maxFiles: 5,
    }),
  ],
});

// ─────────────────────────────────────────────
// Kullanımı kolay wrapper fonksiyonlar
// ─────────────────────────────────────────────
// Doğrudan winstonLogger.info() yerine logger.info() kullanacağız.
// Bu sayede gelecekte Winston'ı başka bir kütüphaneyle değiştirmek
// istesek sadece BU dosyayı değiştirmemiz yeter.

export const logger = {
  /**
   * Bilgi logu - Normal işlemler
   * @example logger.info('Sunucu başlatıldı', { port: 3001 })
   */
  info: (message: string, meta?: Record<string, any>) => {
    winstonLogger.info(message, meta);
  },

  /**
   * Uyarı logu - Dikkat gerektiren durumlar
   * @example logger.warn('Bellek kullanımı yüksek', { usage: '85%' })
   */
  warn: (message: string, meta?: Record<string, any>) => {
    winstonLogger.warn(message, meta);
  },

  /**
   * Hata logu - Kritik hatalar
   * @example logger.error('Veritabanı bağlantı hatası', { error: err.message })
   */
  error: (message: string, meta?: Record<string, any>) => {
    winstonLogger.error(message, meta);
  },

  /**
   * Debug logu - Geliştirici için detaylı bilgi
   * @example logger.debug('Sorgu parametreleri', { params: req.query })
   */
  debug: (message: string, meta?: Record<string, any>) => {
    winstonLogger.debug(message, meta);
  },
};
