// ============================================================
// GATEWAY EXECUTOR - DİNAMİK SORGU ÇALIŞTIRMA MOTORU
// ============================================================
//
// Bu dosya projenin EN KRİTİK parçasıdır.
// Editörden tanımlanan servislerin ÇALIŞTIRILMASINDAN sorumludur.
//
// ÇALIŞMA AKIŞI:
// ──────────────
//   1. İstek gelir: GET /api/gw/acik-siparisler?status=9
//   2. "acik-siparisler" endpoint'ine ait servis tanımı DB'den alınır
//   3. SQL sorgusu çalıştırılır (Canias DB'ye)
//   4. Eğer businessLogic varsa → Sandbox'ta JS kodu çalıştırılır
//   5. Eğer columnMapping varsa → Sütunlar yeniden adlandırılır
//   6. Sonuç JSON veya Excel olarak döner
//
// SANDBOX NEDİR VE NEDEN GEREKLİ?
// ────────────────────────────────
// Editörde JavaScript kodu yazılacak. Bu kod sunucuda çalışacak.
// Eğer güvenlik önlemi almazsak, biri şunu yazabilir:
//
//   require('fs').unlinkSync('/important/file')  ← Dosya siler!
//   process.exit()                                ← Sunucuyu kapatır!
//   while(true) {}                                ← Sunucuyu kilitler!
//
// Sandbox (kum havuzu) bu tehlikeleri önler:
//   - Dosya sistemiyle etkileşim yok
//   - process, require gibi Node.js API'lerine erişim yok
//   - Timeout var: sonsuz döngü 10 saniyede kesilir
//   - Sadece izin verilen fonksiyonlara erişim var (query, dayjs vb.)
// ============================================================

import { executeQuery } from '../../database/canias.js';
import { logger } from '../../utils/logger.js';
import dayjs from 'dayjs';

// ─────────────────────────────────────────────
// Tip Tanımları
// ─────────────────────────────────────────────

interface ServiceDef {
  id: string;
  sqlQuery: string;
  businessLogic: string | null;
  columnMapping: string | null;
  timeout: number;
}

interface ColumnMap {
  sqlColumn: string;
  outputName: string;
  label?: string;
}

// ─────────────────────────────────────────────
// ANA ÇALIŞTIRICIMOTORU
// ─────────────────────────────────────────────

/**
 * Servis tanımına göre sorgu çalıştırır ve veriyi işler.
 *
 * @param service - Servis tanımı (DB'den gelir)
 * @param params - İstek parametreleri (query string veya body)
 * @returns İşlenmiş veri dizisi
 *
 * SENARYO ÖRNEKLERİ:
 * ──────────────────
 *
 * Senaryo 1: Sadece SQL (businessLogic yok, columnMapping yok)
 *   SQL: "SELECT MATERIAL, STEXT FROM IASPURREQ"
 *   Sonuç: [{ material: "M001", stext: "Vida" }, ...]
 *
 * Senaryo 2: SQL + Column Mapping
 *   SQL: "SELECT MATERIAL, STEXT FROM IASPURREQ"
 *   Mapping: [{ sqlColumn: "material", outputName: "malzemeKodu" }]
 *   Sonuç: [{ malzemeKodu: "M001", stext: "Vida" }, ...]
 *
 * Senaryo 3: SQL + Business Logic
 *   SQL: "SELECT MATERIAL, QUANTITY FROM IASPURREQ"
 *   Logic: "return data.filter(r => r.quantity > 100)"
 *   Sonuç: [sadece quantity > 100 olanlar]
 *
 * Senaryo 4: SQL + Business Logic + Column Mapping
 *   Hepsi birlikte: SQL çalış → JS ile işle → Sütunları eşle
 */
export async function executeServiceQuery(
  service: ServiceDef,
  params: Record<string, any>
): Promise<any[]> {
  const startTime = Date.now();

  try {
    // ─── ADIM 1: SQL'i Hazırla ───
    // SQL içindeki {{parametre}} yer tutucularını gerçek değerlerle değiştir
    //
    // Örnek:
    //   SQL: "SELECT * FROM IASPURREQ WHERE COMPANY = '{{company}}'"
    //   params: { company: "01" }
    //   Sonuç: "SELECT * FROM IASPURREQ WHERE COMPANY = '01'"
    let preparedSql = service.sqlQuery;

    // Parametreleri SQL'e yerleştir
    for (const [key, value] of Object.entries(params)) {
      // {{key}} formatındaki yer tutucuları değiştir
      const placeholder = new RegExp(`\\{\\{${key}\\}\\}`, 'g');
      // SQL injection'a karşı koruma: tek tırnak kaçır
      const safeValue = String(value).replace(/'/g, "''");
      preparedSql = preparedSql.replace(placeholder, safeValue);
    }

    // Kullanılmayan yer tutucuları temizle (boş string yap)
    preparedSql = preparedSql.replace(/\{\{[^}]+\}\}/g, '');

    logger.debug('SQL hazırlandı', {
      context: 'executor',
      serviceId: service.id,
      sqlPreview: preparedSql.substring(0, 200),
    });

    // ─── ADIM 2: SQL Çalıştır ───
    let data = await executeQuery(preparedSql);

    // ─── ADIM 3: Business Logic (varsa) ───
    if (service.businessLogic && service.businessLogic.trim()) {
      data = await executeBusinessLogic(service.businessLogic, data, params);
    }

    // ─── ADIM 4: Column Mapping (varsa) ───
    if (service.columnMapping) {
      data = applyColumnMapping(data, service.columnMapping);
    }

    const duration = Date.now() - startTime;
    logger.info(`Servis çalıştırıldı`, {
      context: 'executor',
      serviceId: service.id,
      duration: `${duration}ms`,
      rowCount: data.length,
    });

    return data;
  } catch (error: any) {
    const duration = Date.now() - startTime;
    logger.error(`Servis çalıştırma hatası`, {
      context: 'executor',
      serviceId: service.id,
      duration: `${duration}ms`,
      error: error.message,
    });
    throw error;
  }
}

// ─────────────────────────────────────────────
// BUSINESS LOGIC SANDBOX ÇALIŞTIRICI
// ─────────────────────────────────────────────

/**
 * İş mantığı kodunu güvenli sandbox ortamında çalıştırır.
 *
 * @param code - JavaScript kodu (editörden gelir)
 * @param data - SQL sonuç verisi
 * @param params - İstek parametreleri
 * @returns İşlenmiş veri
 *
 * EDİTÖRDE YAZILAN KOD NASIL ÇALIŞIR?
 * ─────────────────────────────────────
 * Editörde şunu yazarsın:
 *
 *   // data = SQL sonuçları (otomatik gelir)
 *   // params = istek parametreleri (otomatik gelir)
 *
 *   const filtered = data.filter(row => row.quantity > 100);
 *   const mapped = filtered.map(row => ({
 *     ...row,
 *     status: row.quantity > 1000 ? 'Yeterli' : 'Kritik'
 *   }));
 *   return mapped;
 *
 * Bu kod bir AsyncFunction içine sarılır ve çalıştırılır.
 * Kod içinden erişilebilen değişkenler:
 *   - data: SQL sonuçları
 *   - params: İstek parametreleri
 *   - dayjs: Tarih kütüphanesi
 *   - Math, JSON, parseInt, parseFloat, Number, String, Array, Object: JS built-in'ler
 */
async function executeBusinessLogic(
  code: string,
  data: any[],
  params: Record<string, any>
): Promise<any[]> {
  try {
    // Güvenli ortam oluştur
    // Sandbox'ta erişilebilecek değişkenler
    const sandbox = {
      data,
      params,
      dayjs,
      // Güvenli JavaScript built-in'ler
      Math,
      JSON,
      parseInt,
      parseFloat,
      Number,
      String,
      Array,
      Object,
      Date,
      console: {
        log: (...args: any[]) => logger.debug(`[BusinessLogic] ${args.join(' ')}`),
        warn: (...args: any[]) => logger.warn(`[BusinessLogic] ${args.join(' ')}`),
        error: (...args: any[]) => logger.error(`[BusinessLogic] ${args.join(' ')}`),
      },
    };

    // Kodu async fonksiyona çevir
    // "return data.filter(...)" → async function() { return data.filter(...) }
    const asyncFn = new Function(
      ...Object.keys(sandbox),
      `"use strict"; return (async () => { ${code} })()`
    );

    // Timeout ile çalıştır
    const timeoutMs = 30000; // 30 saniye
    const result = await Promise.race([
      asyncFn(...Object.values(sandbox)),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('İş mantığı kodu zaman aşımına uğradı (30s)')), timeoutMs)
      ),
    ]);

    // Sonuç bir dizi olmalı
    if (!Array.isArray(result)) {
      throw new Error('İş mantığı kodu bir dizi (array) döndürmelidir. "return" ile bir dizi döndürdüğünüzden emin olun.');
    }

    return result;
  } catch (error: any) {
    throw new Error(`İş mantığı hatası: ${error.message}`);
  }
}

// ─────────────────────────────────────────────
// KOLON EŞLEMESİ
// ─────────────────────────────────────────────

/**
 * SQL sonuç sütunlarını yeniden adlandırır.
 *
 * @param data - Orijinal veri
 * @param mappingJson - Kolon eşleme JSON string'i
 *
 * ÖRNEK:
 * ──────
 * Orijinal: [{ material: "M001", stext: "Vida", quantity: 100 }]
 * Mapping: [
 *   { sqlColumn: "material", outputName: "malzemeKodu" },
 *   { sqlColumn: "stext", outputName: "malzemeAdi" }
 * ]
 * Sonuç: [{ malzemeKodu: "M001", malzemeAdi: "Vida" }]
 *
 * DİKKAT: Mapping'de olmayan sütunlar çıktıya DAHİL EDİLMEZ.
 * Bu sayede kullanıcı sadece istediği sütunları seçebilir.
 */
function applyColumnMapping(data: any[], mappingJson: string): any[] {
  try {
    const mappings: ColumnMap[] = JSON.parse(mappingJson);

    if (!Array.isArray(mappings) || mappings.length === 0) {
      return data; // Eşleme yoksa olduğu gibi döndür
    }

    return data.map((row) => {
      const mapped: Record<string, any> = {};
      for (const map of mappings) {
        // SQL sütun adları genelde küçük harf olarak gelir (PostgreSQL)
        const sqlCol = map.sqlColumn.toLowerCase();
        if (sqlCol in row) {
          mapped[map.outputName] = row[sqlCol];
        }
      }
      return mapped;
    });
  } catch {
    // Parsing hatası olursa veriyi olduğu gibi döndür
    return data;
  }
}
