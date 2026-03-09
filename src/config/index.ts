// ============================================================
// MERKEZ KONFİGÜRASYON DOSYASI
// ============================================================
//
// Bu dosya tüm ayarları TEK bir yerden yönetir.
// .env dosyasındaki değerleri okur ve tip güvenli şekilde export eder.
//
// NEDEN TEK BİR DOSYADA?
// ────────────────────────
// Düşün ki 50 tane dosyanda process.env.PORT yazıyorsun.
// Bir gün PORT'un adını değiştirmen gerekti. 50 dosyayı mı değiştireceksin?
// Hayır! Tek bir dosyada tanımla, her yerde config.port olarak kullan.
// Değişiklik lazımsa sadece BU dosyayı değiştir.
//
// Bu pattern'e "Single Source of Truth" (Tek Doğru Kaynak) denir.
// ============================================================

import dotenv from 'dotenv';

// .env dosyasını oku ve process.env'ye yükle
// Bu satır olmazsa process.env.PORT = undefined olur
dotenv.config();

// ─────────────────────────────────────────────
// Ortam değişkenlerini güvenli şekilde oku
// ─────────────────────────────────────────────
// process.env her zaman string döner.
// PORT=3001 yazdığında bile string "3001" gelir.
// Bu yüzden number'a çevirme (parseInt) yapıyoruz.

const config = {
  // Sunucu ayarları
  port: parseInt(process.env.PORT || '3001', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  isDev: process.env.NODE_ENV !== 'production',

  // JWT ayarları
  jwt: {
    secret: process.env.JWT_SECRET || 'default-secret-change-this',
    expiresIn: process.env.JWT_EXPIRES_IN || '24h',
  },

  // Canias ERP Veritabanı (SADECE OKUMA)
  canias: {
    host: process.env.CANIAS_DB_HOST || 'localhost',
    port: parseInt(process.env.CANIAS_DB_PORT || '5432', 10),
    database: process.env.CANIAS_DB_NAME || 'aygun',
    username: process.env.CANIAS_DB_USER || 'apisal',
    password: process.env.CANIAS_DB_PASSWORD || '',
  },
} as const;
// "as const" ne yapar?
// config objesinin değerlerini değiştirilemez (readonly) yapar.
// Yanlışlıkla config.port = 5000 yazarsan TypeScript hata verir.

export default config;
