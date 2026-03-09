// ============================================================
// CANİAS ERP VERİTABANI BAĞLANTISI (SADECE OKUMA)
// ============================================================
//
// !!! ÖNEMLİ GÜVENLİK KURALLARI !!!
// ──────────────────────────────────
// 1. Bu bağlantı SADECE SELECT sorguları için kullanılır
// 2. INSERT, UPDATE, DELETE kesinlikle çalıştırılmaz
// 3. DDL komutları (CREATE TABLE, DROP, ALTER) çalıştırılmaz
// 4. Her SQL sorgusu çalıştırılmadan önce güvenlik kontrolünden geçer
//
// NEDEN BU KADAR HASSAS?
// ──────────────────────
// Canias ERP canlı üretim veritabanı. Bir yanlış UPDATE sorgusu
// tüm stok bilgilerini bozabilir, siparişleri silebilir, üretimi durdurabilir.
// Bu yüzden bu bağlantı üzerinden ASLA yazma işlemi yapılmaz.
//
// Analoji: Müzedeki tablolara bakabilirsin ama dokunamazsın.
// ============================================================

import postgres from 'postgres';
import config from '../config/index.js';
import { logger } from '../utils/logger.js';

// ─────────────────────────────────────────────
// PostgreSQL Bağlantı Havuzu (Connection Pool)
// ─────────────────────────────────────────────
// Bağlantı havuzu nedir?
//
// Veritabanına her seferinde yeni bağlantı açmak pahalıdır:
//   1. TCP bağlantısı kur → 50ms
//   2. SSL el sıkışma → 30ms
//   3. Kimlik doğrulama → 20ms
//   Toplam: ~100ms sadece bağlantı için!
//
// Bağlantı havuzu önceden birkaç bağlantı açar ve hazır tutar.
// İstek geldiğinde hazır bağlantıyı verir, bitmeyince geri alır.
//
//   İstek geldi → Havuzdan bağlantı al → Sorgu çalıştır → Bağlantıyı havuza geri koy
//
// max: 10 = Aynı anda en fazla 10 sorgu çalışabilir

const caniasDb = postgres({
  host: config.canias.host,
  port: config.canias.port,
  database: config.canias.database,
  username: config.canias.username,
  password: config.canias.password,
  max: 10,                    // Maksimum bağlantı sayısı
  idle_timeout: 20,           // Boşta kalan bağlantı 20 sn sonra kapatılır
  connect_timeout: 10,        // Bağlantı 10 sn'de kuramazsa hata verir
});

// ─────────────────────────────────────────────
// GÜVENLİ SQL ÇALIŞTIRMA FONKSİYONU
// ─────────────────────────────────────────────
// Bu fonksiyon editörden gelen SQL sorgularını çalıştırır.
// Ama önce güvenlik kontrolü yapar.

/**
 * Verilen SQL sorgusunun güvenli olup olmadığını kontrol eder.
 * Sadece SELECT sorgularına izin verir.
 *
 * @param sql - Kontrol edilecek SQL sorgusu
 * @returns { safe: boolean, reason?: string }
 *
 * NASIL ÇALIŞIR?
 * ──────────────
 * 1. SQL'i boşluklardan temizle ve küçük harfe çevir
 * 2. Yasaklı komutlar listesine bak
 * 3. Eğer yasaklı komut varsa → { safe: false, reason: "..." }
 * 4. SELECT ile başlamıyorsa → { safe: false }
 * 5. Her şey tamamsa → { safe: true }
 */
export function validateSQL(sql: string): { safe: boolean; reason?: string } {
  // SQL'i normalize et: fazla boşlukları temizle, küçük harfe çevir
  const normalized = sql.trim().toLowerCase().replace(/\s+/g, ' ');

  // ─── Yasaklı komutlar ───
  // Bu komutlar Canias veritabanında ASLA çalıştırılmamalı
  const forbiddenKeywords = [
    // Veri değiştirme komutları (DML)
    'insert ',         // Yeni kayıt ekleme
    'update ',         // Kayıt güncelleme
    'delete ',         // Kayıt silme
    'merge ',          // Birleştir (insert veya update)

    // Tablo/yapı değiştirme komutları (DDL)
    'create ',         // Tablo/index oluşturma
    'alter ',          // Tablo yapısı değiştirme
    'drop ',           // Tablo/veritabanı silme
    'truncate ',       // Tablodaki tüm verileri silme
    'rename ',         // Tablo/kolon adı değiştirme

    // Yetki komutları (DCL)
    'grant ',          // Yetki verme
    'revoke ',         // Yetki alma

    // Tehlikeli fonksiyonlar
    'pg_terminate',    // Bağlantı sonlandırma
    'pg_cancel',       // Sorgu iptal etme
    'pg_sleep',        // Veritabanını uyutma (DoS saldırısı olabilir)
    'copy ',           // Dosya okuma/yazma

    // Transaction komutları
    'begin ',          // Transaction başlatma
    'commit ',         // Transaction onaylama
    'rollback ',       // Transaction geri alma
    'savepoint ',      // Kayıt noktası

    // Diğer tehlikeli komutlar
    'execute ',        // Dinamik SQL çalıştırma
    'prepare ',        // Prepared statement oluşturma
    'deallocate ',     // Prepared statement silme
    'set ',            // Ayar değiştirme
    'reset ',          // Ayar sıfırlama
    'vacuum ',         // Veritabanı bakımı
    'analyze ',        // İstatistik güncelleme
    'cluster ',        // Tablo yeniden düzenleme
    'reindex ',        // Index yeniden oluşturma
  ];

  // Her yasaklı komutu kontrol et
  for (const keyword of forbiddenKeywords) {
    if (normalized.includes(keyword)) {
      return {
        safe: false,
        reason: `Yasaklı komut tespit edildi: "${keyword.trim().toUpperCase()}". Sadece SELECT sorgularına izin verilmektedir.`,
      };
    }
  }

  // SQL SELECT ile başlamalı (WITH ... SELECT de kabul edilir)
  if (!normalized.startsWith('select ') && !normalized.startsWith('with ')) {
    return {
      safe: false,
      reason: 'SQL sorgusu SELECT veya WITH ile başlamalıdır.',
    };
  }

  // Noktalı virgül kontrolü - birden fazla sorgu çalıştırmayı engelle
  // "SELECT * FROM users; DROP TABLE users;" gibi saldırıları önler
  // Bu tekniğe "SQL Injection via statement chaining" denir
  const withoutStrings = normalized.replace(/'[^']*'/g, ''); // String literal'ları çıkar
  if (withoutStrings.includes(';')) {
    // Son karakter hariç noktalı virgül varsa çoklu sorgu demektir
    const trimmed = withoutStrings.trim();
    if (trimmed.indexOf(';') < trimmed.length - 1) {
      return {
        safe: false,
        reason: 'Birden fazla SQL sorgusu çalıştırmak yasaktır. Sadece tek bir SELECT sorgusu gönderin.',
      };
    }
  }

  return { safe: true };
}

/**
 * Canias veritabanında güvenli SELECT sorgusu çalıştırır.
 *
 * @param sql - Çalıştırılacak SQL sorgusu (sadece SELECT)
 * @returns Sorgu sonuçları
 * @throws SQL güvenli değilse veya bağlantı hatasında hata fırlatır
 *
 * KULLANIM:
 * ────────
 * const result = await executeQuery("SELECT * FROM IASPURREQ WHERE COMPANY = '01'")
 */
export async function executeQuery(sql: string): Promise<any[]> {
  // 1. Güvenlik kontrolü
  const validation = validateSQL(sql);
  if (!validation.safe) {
    throw new Error(`SQL Güvenlik İhlali: ${validation.reason}`);
  }

  // 2. Sorguyu çalıştır
  try {
    const startTime = Date.now();
    const result = await caniasDb.unsafe(sql);
    const duration = Date.now() - startTime;

    logger.info(`Canias sorgusu çalıştırıldı`, {
      duration: `${duration}ms`,
      rowCount: result.length,
      sqlPreview: sql.substring(0, 100) + (sql.length > 100 ? '...' : ''),
    });

    return result as any[];
  } catch (error: any) {
    logger.error(`Canias sorgu hatası`, {
      error: error.message,
      sqlPreview: sql.substring(0, 200),
    });
    throw new Error(`Canias sorgu hatası: ${error.message}`);
  }
}

/**
 * Canias veritabanı bağlantısını test eder.
 * Uygulama başlatılırken çağrılır.
 */
export async function testCaniasConnection(): Promise<boolean> {
  try {
    await caniasDb`SELECT 1 as test`;
    logger.info('Canias ERP veritabanı bağlantısı başarılı');
    return true;
  } catch (error: any) {
    logger.error(`Canias ERP veritabanı bağlantı hatası: ${error.message}`);
    return false;
  }
}

export default caniasDb;
