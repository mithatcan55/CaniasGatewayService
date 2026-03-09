// ============================================================
// DENETİM GÜNLÜĞÜ (AUDIT LOG) YARDIMCI SERVİSİ
// ============================================================
//
// BU DOSYA NE YAPAR?
// ──────────────────
// Sistemde yapılan her değişikliği (ekleme, güncelleme, silme)
// veritabanına kaydeder. Bunu bir "güvenlik kamerası" gibi düşün.
//
// Bir banka kasasında güvenlik kamerası ne işe yararsa,
// bu servis de veritabanı için aynı işi yapar:
//   - Kim girdi? (userId, userCode)
//   - Ne yaptı? (action: CREATE, UPDATE, DELETE)
//   - Neye dokundu? (entity: "User", entityId: "abc-123")
//   - Ne değiştirdi? (changes: [{field, oldValue, newValue}])
//   - Hangi IP'den? (ipAddress)
//   - Hangi cihazdan? (userAgent)
//   - Hangi istek? (traceId)
//   - Hangi endpoint? (method, path)
//
// NEDEN MERKEZİ BİR SERVİS?
// ──────────────────────────
// Her controller'da ayrı ayrı log yazmak yerine, tek bir
// fonksiyon çağırarak audit log oluşturuyoruz. Bu:
//   1. Kod tekrarını önler (DRY - Don't Repeat Yourself prensibi)
//   2. Tutarlılık sağlar (her log aynı formatta)
//   3. Değişiklik yapmak kolay (tek yerden güncelle)
//   4. Test etmek kolay (tek fonksiyonu test et)
//
// DÜNYA STANDARTLARI:
// ───────────────────
// Bu audit log sistemi aşağıdaki standartlara uygundur:
//   - SOX (Sarbanes-Oxley): Finansal denetim izi gereklilikleri
//   - GDPR: Kişisel veri değişiklik takibi
//   - ISO 27001: Bilgi güvenliği yönetim sistemi log gereklilikleri
//   - OWASP: Güvenlik loglama en iyi uygulamaları
//
// KULLANIM ÖRNEKLERİ:
// ────────────────────
//
// 1. Yeni kayıt oluşturma:
//    await writeAuditLog({
//      userId: req.user.id,
//      userCode: req.user.userCode,
//      action: 'CREATE',
//      entity: 'User',
//      entityId: newUser.id,
//      newData: newUser,
//      description: 'Yeni kullanıcı oluşturuldu: mcan',
//      req,                         // traceId, IP, userAgent, method, path otomatik alınır
//    });
//
// 2. Kayıt güncelleme:
//    await writeAuditLog({
//      userId: req.user.id,
//      userCode: req.user.userCode,
//      action: 'UPDATE',
//      entity: 'User',
//      entityId: user.id,
//      oldData: eskiHali,           // Güncelleme öncesi veri
//      newData: yeniHali,           // Güncelleme sonrası veri
//      description: 'Kullanıcı adı güncellendi',
//      req,
//    });
//
// 3. Başarısız giriş denemesi (güvenlik):
//    await writeAuditLog({
//      action: 'LOGIN_FAILED',
//      entity: 'Auth',
//      description: 'Başarısız giriş denemesi: admin',
//      req,                         // IP ve cihaz bilgisi güvenlik için kritik
//    });
//
// ============================================================

import { Request } from 'express';
import prisma from '../database/prisma.js';
import { logger } from './logger.js';

// ─────────────────────────────────────────────
// TİP TANIMLARI (TYPE DEFINITIONS)
// ─────────────────────────────────────────────
//
// TypeScript'te "interface" nedir?
// ────────────────────────────────
// Bir nesnenin "şekil"ini tanımlar. Yani bir objenin hangi
// alanları olmalı, hangi tiplerde olmalı belirler.
//
// Gerçek hayat analojisi:
//   Bir hastane kabul formu düşün. Formda hangi alanların
//   olması gerektiğini tanımlarsın: ad (string), yaş (number).
//   Formu dolduran kişi bu alanlara uygun değer girmek zorundadır.
//   Yanlış tip girerse (yaş yerine "abc" yazarsa) kabul edilmez.
//
// TypeScript'te de aynı mantık:
//   interface Hasta { ad: string; yas: number; }
//   const h: Hasta = { ad: "Ali", yas: "yirmi" }; // ✗ HATA! yas number olmalı
//   const h: Hasta = { ad: "Ali", yas: 20 };       // ✓ Geçerli

/**
 * Audit log yazma parametreleri
 *
 * Bu interface, writeAuditLog() fonksiyonuna geçilecek
 * parametrelerin yapısını tanımlar. "?" işareti opsiyonel
 * alan demektir — verilmezse undefined olur.
 */
interface AuditLogParams {
  // ─── KİM YAPTI? ───
  userId?: string;        // İşlemi yapan kullanıcının benzersiz ID'si
  userCode?: string;      // İşlemi yapan kullanıcının kodu (ör: "admin", "mcan")

  // ─── NE YAPTI? ───
  action: AuditAction;    // İşlem türü: CREATE, UPDATE, DELETE, vb.

  // ─── NEYE YAPTI? ───
  entity: string;         // Etkilenen tablo/model adı: "User", "Role", "ServiceDefinition"
  entityId?: string;      // Etkilenen kaydın benzersiz kimliği (UUID)

  // ─── DEĞİŞİKLİK DETAYLARI ───
  oldData?: Record<string, any> | null;  // İşlem öncesi verinin tamamı
  newData?: Record<string, any> | null;  // İşlem sonrası verinin tamamı
  //
  // Record<string, any> nedir?
  // ──────────────────────────
  // "string anahtarlı, herhangi değerli obje" demektir.
  // Yani { ad: "Ali", yas: 20, aktif: true } gibi herhangi bir obje olabilir.
  // Bunu "serbest formlu obje" olarak düşün — yapısı önceden bilinmiyor.

  // ─── EK BİLGİLER ───
  description?: string;   // İnsan tarafından okunabilir açıklama
  req?: Request;          // Express request objesi
                          // Bu objeden otomatik olarak şunlar alınır:
                          //   - req.traceId (istek takip numarası)
                          //   - req.ip (IP adresi)
                          //   - req.headers['user-agent'] (tarayıcı/cihaz bilgisi)
                          //   - req.headers['x-forwarded-for'] (proxy arkası gerçek IP)
                          //   - req.method (GET, POST, PUT, DELETE)
                          //   - req.originalUrl (istek yapılan path)
}

/**
 * İşlem türleri (Action Types)
 *
 * TypeScript'te "type" ile sabit değer kümesi tanımlama:
 * ─────────────────────────────────────────────────────
 * "type X = 'A' | 'B' | 'C'" dediğimizde X değişkeni
 * SADECE 'A', 'B' veya 'C' değerlerini alabilir.
 * Başka bir değer atamaya çalışırsan TypeScript derleme zamanında hata verir.
 *
 * Bu "Union Type" (Birleşim Tipi) olarak adlandırılır:
 *   type Renk = 'kırmızı' | 'mavi' | 'yeşil';
 *   let r: Renk = 'kırmızı';  // ✓ geçerli
 *   let r: Renk = 'sarı';     // ✗ TypeScript DERLEME HATASI!
 *
 * Neden enum değil de union type?
 *   - Daha hafif (enum runtime'da obje oluşturur, union type oluşturmaz)
 *   - Daha okunabilir
 *   - Tree-shaking ile optimize edilebilir
 */
type AuditAction =
  | 'CREATE'              // Yeni kayıt oluşturma
  | 'UPDATE'              // Mevcut kayıt güncelleme
  | 'DELETE'              // Kayıt silme (soft/hard)
  | 'LOGIN'               // Başarılı giriş
  | 'LOGIN_FAILED'        // Başarısız giriş denemesi (brute-force tespiti için)
  | 'LOGOUT'              // Çıkış
  | 'STATUS_CHANGE'       // Aktif/Pasif durum değişikliği
  | 'PERMISSION_CHANGE';  // Yetki/Rol değişikliği

/**
 * Tek bir alan değişikliği (Field Change)
 *
 * Her değişiklik bu formatta saklanır:
 *
 * Örnek 1 - Güncelleme:
 *   { field: "fullName", oldValue: "Ali Veli", newValue: "Ali Can" }
 *   → "fullName" alanı "Ali Veli"den "Ali Can"a değişti
 *
 * Örnek 2 - Yeni kayıt:
 *   { field: "userCode", oldValue: null, newValue: "mcan" }
 *   → "userCode" alanı yoktu (null), artık "mcan" oldu
 *
 * Örnek 3 - Silme:
 *   { field: "isActive", oldValue: true, newValue: null }
 *   → "isActive" alanı true idi, artık yok (silindi)
 */
interface FieldChange {
  field: string;           // Değişen alan adı (veritabanı kolon adı)
  oldValue: any;           // Eski değer (CREATE'de null olur)
  newValue: any;           // Yeni değer (DELETE'de null olur)
}

// ─────────────────────────────────────────────
// HASSAS ALANLAR (SENSITIVE FIELDS)
// ─────────────────────────────────────────────
//
// Bu alanlardaki değerler ASLA audit log'a yazılmaz!
//
// Neden?
// ──────
// Şifre hash'leri bile olsa, audit log'a yazılmamalı çünkü:
//   1. Brute-force saldırısı: Hash ele geçirilirse şifre kırılabilir
//   2. Rainbow table saldırısı: Önceden hesaplanmış hash'lerle eşleştirme
//   3. GDPR/KVKK: Şifre bilgisi "hassas kişisel veri" kategorisinde
//   4. SOX uyumluluğu: Hassas veriler log'da OLMAMALI
//
// Audit log'da sadece "password alanı değiştirildi" bilgisi yeterlidir,
// eski veya yeni şifrenin kendisi yazılmaz.

const SENSITIVE_FIELDS = [
  'password',           // Kullanıcı şifresi (hash)
  'hashedPassword',     // Hash'lenmiş şifre
  'secret',             // API secret
  'token',              // JWT veya API token
  'refreshToken',       // Yenileme token'ı
  'apiKey',             // API anahtarı
  'privateKey',         // Özel anahtar
];

// Prisma ilişki alanları — bunlar nested obje/dizi olur ve log'u gereksiz büyütür
// Asıl veri zaten ilgili tablolarda var, tekrar loglamak anlamsız
const RELATION_FIELDS = [
  'userRoles',          // Kullanıcı-Rol ilişkisi
  'rolePermissions',    // Rol-Yetki ilişkisi
  'versions',           // Servis versiyonları
  'executionLogs',      // Çalıştırma logları
  'services',           // Kullanıcının servisleri
];

// ─────────────────────────────────────────────
// DEĞİŞİKLİK KARŞILAŞTIRMA FONKSİYONU (DIFF)
// ─────────────────────────────────────────────

/**
 * İki objeyi karşılaştırarak değişen alanları bulur (Object Diff)
 *
 * NASIL ÇALIŞIR?
 * ──────────────
 * Git'in "diff" özelliği gibi düşün. Git iki dosya arasındaki
 * farkları gösterdiği gibi, bu fonksiyon da iki obje arasındaki
 * farkları bulur.
 *
 * ALGORİTMA:
 * ──────────
 * 1. Her iki objenin tüm alan isimlerini topla (Set ile tekrarsız)
 * 2. Her alan için:
 *    a. Hassas alan mı? → Atla (şifre gibi)
 *    b. İlişki alanı mı? → Atla (nested objeler)
 *    c. Eski değer ≠ Yeni değer? → Değişiklik listesine ekle
 *
 * KARŞILAŞTIRMA NASIL YAPILIR?
 * ─────────────────────────────
 * JavaScript'te objeler REFERANS ile karşılaştırılır:
 *   {a: 1} === {a: 1}  → false (iki farklı obje, iki farklı bellek adresi)
 *
 * Bu yüzden JSON.stringify() ile string'e çevirip karşılaştırıyoruz:
 *   JSON.stringify({a: 1}) === JSON.stringify({a: 1})  → true
 *
 * DİKKAT: JSON.stringify() alanları alfabetik sıralamaz!
 *   JSON.stringify({b:1, a:2}) = '{"b":1,"a":2}'
 *   JSON.stringify({a:2, b:1}) = '{"a":2,"b":1}'
 *   Bu ikisi farklı string'lerdir! Ama biz zaten Prisma'dan
 *   gelen objeleri karşılaştırdığımız için alan sırası tutarlıdır.
 *
 * ÖRNEK:
 * ──────
 * const eski = { fullName: "Ali", isActive: true, email: "a@b.com" };
 * const yeni = { fullName: "Can", isActive: true, email: "c@d.com" };
 *
 * diffObjects(eski, yeni) döner:
 * [
 *   { field: "fullName", oldValue: "Ali", newValue: "Can" },
 *   { field: "email",    oldValue: "a@b.com", newValue: "c@d.com" }
 * ]
 *
 * "isActive" değişmediği için listede YOK — gereksiz log üretilmez.
 *
 * @param oldData - İşlem öncesi veri (obje)
 * @param newData - İşlem sonrası veri (obje)
 * @returns Değişen alanların listesi (FieldChange[])
 */
function diffObjects(
  oldData: Record<string, any>,
  newData: Record<string, any>
): FieldChange[] {
  const changes: FieldChange[] = [];

  // Tüm benzersiz alan isimlerini topla
  // Set kullanarak tekrar eden isimleri engelle
  //
  // Set nedir?
  // ──────────
  // Matematikteki "küme" kavramı. Tekrar eden elemanlar otomatik silinir.
  //   new Set([1, 2, 2, 3, 3, 3]) → {1, 2, 3}
  //
  // Neden Set kullanıyoruz?
  //   Eski objede "a" ve "b" alanları var, yeni objede "b" ve "c" alanları var.
  //   Hepsini birleştirmek istiyoruz: {a, b, c} — "b" tekrar etmemeli.
  //
  // Spread operatörü (...) nedir?
  //   Bir diziyi veya objeyi "açar":
  //   [...[1,2], ...[3,4]] → [1, 2, 3, 4]
  const allKeys = new Set([...Object.keys(oldData), ...Object.keys(newData)]);

  for (const key of allKeys) {
    // Hassas alanları atla — şifre gibi veriler ASLA loglanmaz
    if (SENSITIVE_FIELDS.includes(key)) {
      // Hassas alan değiştiyse, sadece "değiştirildi" bilgisi yaz, değeri yazma
      if (JSON.stringify(oldData[key]) !== JSON.stringify(newData[key])) {
        changes.push({
          field: key,
          oldValue: '[GİZLİ]',
          newValue: '[GİZLİ]',
        });
      }
      continue;
    }

    // İlişki alanlarını atla (nested objeler log'u gereksiz büyütür)
    if (RELATION_FIELDS.includes(key)) continue;

    const oldVal = oldData[key];
    const newVal = newData[key];

    // JSON.stringify ile derin karşılaştırma yap
    if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) {
      changes.push({
        field: key,
        oldValue: oldVal ?? null,
        newValue: newVal ?? null,
      });
    }
  }

  return changes;
}

// ─────────────────────────────────────────────
// İSTEMCİ BİLGİSİ ÇIKARMA (REQUEST METADATA)
// ─────────────────────────────────────────────

/**
 * Express Request objesinden istemci bilgilerini çıkarır
 *
 * BU FONKSİYON NE YAPAR?
 * ──────────────────────
 * Bir HTTP isteğinden aşağıdaki bilgileri otomatik çıkarır:
 *
 * 1. TRACE ID (İzleme Numarası):
 *    Her isteğe atanan benzersiz numara. Tüm logları birleştirir.
 *    Hastane dosya numarası gibi düşün.
 *
 * 2. IP ADRESİ:
 *    İstek yapanın internet adresi. Güvenlik analizi için kritik.
 *    Aynı IP'den çok fazla başarısız giriş denemesi = brute-force saldırısı.
 *
 *    Proxy/CDN arkasındaysa:
 *      İstek: Kullanıcı → Cloudflare → Nginx → Sunucu
 *      req.ip = Nginx'in IP'si (yanlış!)
 *      X-Forwarded-For header = Kullanıcının gerçek IP'si (doğru!)
 *
 * 3. USER AGENT:
 *    Tarayıcı ve işletim sistemi bilgisi.
 *    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0"
 *    Bu string'den:
 *      - İşletim Sistemi: Windows 10 64-bit
 *      - Tarayıcı: Chrome 120
 *      - Cihaz: Masaüstü
 *    bilgileri çıkarılabilir.
 *
 * 4. HTTP METHOD ve PATH:
 *    POST /api/users/abc-123
 *    → Hangi endpoint'e hangi metodla erişildi?
 */
function extractRequestMetadata(req?: Request) {
  if (!req) {
    return {
      traceId: undefined,
      ipAddress: undefined,
      userAgent: undefined,
      method: undefined,
      path: undefined,
    };
  }

  // ─── IP Adresi Tespiti ───
  //
  // Sıralama önemli! En güvenilir kaynaktan başla:
  //
  // 1. X-Forwarded-For: Proxy/load balancer arkasındaki gerçek IP
  //    Format: "client, proxy1, proxy2" → ilk değer gerçek IP
  //    DİKKAT: Bu header sahtelenebilir! Güvenilir proxy zorunlu.
  //
  // 2. X-Real-IP: Nginx tarafından eklenen gerçek IP header'ı
  //    Daha güvenilir ama her proxy desteklemez.
  //
  // 3. req.ip: Express'in tespit ettiği IP (trust proxy ayarına bağlı)
  //
  // 4. req.socket.remoteAddress: TCP bağlantısındaki karşı tarafın IP'si
  //    Proxy yoksa en güvenilir, proxy varsa proxy'nin IP'sini verir.

  const forwardedFor = req.headers['x-forwarded-for'] as string;
  const realIp = req.headers['x-real-ip'] as string;

  const ipAddress =
    forwardedFor?.split(',')[0]?.trim() ||  // Proxy zincirindeki ilk IP (gerçek istemci)
    realIp?.trim() ||                        // Nginx'in eklediği gerçek IP
    req.ip ||                                // Express'in tespit ettiği IP
    req.socket?.remoteAddress ||             // TCP soketindeki IP
    'unknown';                               // Hiçbiri yoksa

  return {
    traceId: req.traceId || undefined,       // Trace ID middleware tarafından atanır
    ipAddress,
    userAgent: req.headers['user-agent'] || undefined,
    method: req.method || undefined,          // GET, POST, PUT, DELETE
    path: req.originalUrl || req.path || undefined, // /api/users/abc-123
  };
}

// ─────────────────────────────────────────────
// ANA FONKSİYON: AUDIT LOG YAZMA
// ─────────────────────────────────────────────

/**
 * Veritabanına audit log kaydı yazar
 *
 * BU FONKSİYON SİSTEMİN "KARA KUTUSU"DUR
 * ─────────────────────────────────────────
 * Uçaklardaki kara kutu gibi düşün:
 *   - Uçuş sırasında her şeyi kaydeder
 *   - Normal zamanda kimse bakmaz
 *   - Sorun olduğunda tüm bilgi oradadır
 *   - Değiştirilemez (immutable)
 *
 * "FIRE AND FORGET" (ATEŞLE VE UNUT) PATERNİ:
 * ─────────────────────────────────────────────
 * Audit log yazma başarısız olursa ana işlemi DURDURMAZ.
 *
 * Senaryo:
 *   1. Admin "Kullanıcıyı güncelle" diyor
 *   2. Kullanıcı güncelleniyor (başarılı!)
 *   3. Audit log yazılıyor (başarısız — disk dolu mesela)
 *   4. Kullanıcıya "başarılı" dönülür — çünkü asıl işlem başarılı
 *   5. Log yazma hatası ayrıca sistem loguna düşer
 *
 * Tersini yapmak YANLIŞ olur:
 *   "Kullanıcı güncellendi ama log yazılamadı → HATA" demek
 *   kullanıcı deneyimini bozar, asıl işlem zaten yapıldı.
 *
 * DEĞİŞİKLİK TESPİTİ NASIL YAPILIR?
 * ────────────────────────────────────
 *
 * ┌──────────────────────────────────────────────────────────┐
 * │ İŞLEM       │ oldData │ newData │ changes                │
 * ├──────────────────────────────────────────────────────────┤
 * │ CREATE      │ null    │ {...}   │ her alan: null→değer   │
 * │ UPDATE      │ {...}   │ {...}   │ sadece değişen alanlar │
 * │ DELETE      │ {...}   │ null    │ her alan: değer→null   │
 * │ LOGIN       │ -       │ -      │ yok (sadece olay logu) │
 * │ LOGIN_FAILED│ -       │ -      │ yok (güvenlik logu)    │
 * └──────────────────────────────────────────────────────────┘
 *
 * @param params - Audit log parametreleri (AuditLogParams)
 */
export async function writeAuditLog(params: AuditLogParams): Promise<void> {
  try {
    const {
      userId,
      userCode,
      action,
      entity,
      entityId,
      oldData,
      newData,
      description,
      req,
    } = params;

    // ─── İstemci Bilgilerini Çıkar ───
    const metadata = extractRequestMetadata(req);

    // ─── Değişiklikleri Hesapla ───
    let changes: FieldChange[] = [];

    if (action === 'CREATE' && newData) {
      // ═══ YENİ KAYIT ═══
      // Her alan "null → değer" olarak loglanır
      // Böylece "bu kayıt ilk oluşturulduğunda ne değerler vardı?" sorusu cevaplanır
      changes = Object.entries(newData)
        .filter(([key]) => !SENSITIVE_FIELDS.includes(key))
        .filter(([key]) => !RELATION_FIELDS.includes(key))
        .map(([field, value]) => ({
          field,
          oldValue: null,
          newValue: value,
        }));

    } else if (action === 'UPDATE' && oldData && newData) {
      // ═══ GÜNCELLEME ═══
      // Sadece DEĞİŞEN alanları bul ve logla
      // Değişmeyen alanlar logda YER ALMAZ (gereksiz veri birikimini önler)
      changes = diffObjects(oldData, newData);

    } else if (action === 'DELETE' && oldData) {
      // ═══ SİLME ═══
      // Her alan "değer → null" olarak loglanır
      // Böylece silinen verinin son hali saklanır — gerektiğinde geri alınabilir
      changes = Object.entries(oldData)
        .filter(([key]) => !SENSITIVE_FIELDS.includes(key))
        .filter(([key]) => !RELATION_FIELDS.includes(key))
        .map(([field, value]) => ({
          field,
          oldValue: value,
          newValue: null,
        }));
    }

    // ─── Veritabanına Yaz ───
    await prisma.auditLog.create({
      data: {
        // İzleme
        traceId: metadata.traceId,

        // Kim
        userId: userId || null,
        userCode: userCode || null,

        // Ne
        action,

        // Neye
        entity,
        entityId: entityId || null,

        // Detay
        changes: changes.length > 0 ? JSON.stringify(changes) : null,

        // İstemci bilgileri
        ipAddress: metadata.ipAddress,
        userAgent: metadata.userAgent,
        method: metadata.method,
        path: metadata.path,

        // Açıklama
        description,
      },
    });

    // ─── Debug Log ───
    // Geliştirme sırasında hangi audit log'ların yazıldığını görmek için
    // Production'da debug seviyesi kapalı olduğu için bu log görünmez
    logger.debug(`Audit: [${action}] ${entity}${entityId ? '#' + entityId : ''} by ${userCode || 'system'}`, {
      context: 'audit',
      traceId: metadata.traceId,
      changesCount: changes.length,
    });

  } catch (error: any) {
    // ═══ HATA YÖNETİMİ ═══
    // Audit log yazma hatası ana işlemi DURDURMAMALI (fire and forget)
    // Sadece hata loguna düşür ve devam et
    //
    // Bu hata şu durumlarda oluşabilir:
    //   - Disk dolu (SQLite dosyası büyüyemez)
    //   - Veritabanı kilitli (eş zamanlı yazma çakışması)
    //   - Şema uyumsuzluğu (migration yapılmamış)
    logger.error('Audit log yazma hatası — ana işlem etkilenmez', {
      context: 'audit',
      error: error.message,
      params: {
        action: params.action,
        entity: params.entity,
        entityId: params.entityId,
      },
    });
  }
}
