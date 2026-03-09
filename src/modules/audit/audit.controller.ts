// ============================================================
// DENETİM GÜNLÜĞÜ (AUDIT LOG) CONTROLLER
// ============================================================
//
// BU CONTROLLER NE YAPAR?
// ───────────────────────
// Frontend'den audit loglarını sorgulamak, filtrelemek ve
// listelemek için API endpoint'leri sağlar.
//
// KULLANIM SENARYOLARI:
// ────────────────────
// 1. "Son 24 saatte kim ne değiştirdi?"
//    → GET /api/audit?since=24h
//
// 2. "admin kullanıcısı bugün ne işlemler yaptı?"
//    → GET /api/audit?userCode=admin&since=today
//
// 3. "User tablosunda hangi değişiklikler yapıldı?"
//    → GET /api/audit?entity=User
//
// 4. "abc-123 ID'li kaydın değişiklik geçmişi ne?"
//    → GET /api/audit?entity=User&entityId=abc-123
//
// 5. "192.168.1.50 IP'sinden hangi işlemler yapılmış?"
//    → GET /api/audit?ipAddress=192.168.1.50
//
// 6. "Başarısız giriş denemeleri (brute-force tespiti)"
//    → GET /api/audit?action=LOGIN_FAILED
//
// 7. "trc_abc123 izleme numaralı isteğin detayları"
//    → GET /api/audit?traceId=trc_abc123
//
// 8. "Dashboard istatistikleri: Bugün kaç CREATE, UPDATE, DELETE yapıldı?"
//    → GET /api/audit/stats
//
// ============================================================

import { Request, Response, NextFunction } from 'express';
import prisma from '../../database/prisma.js';
import { sendSuccess, sendList } from '../../utils/response.js';

// ─────────────────────────────────────────────
// AUDIT LOG LİSTELEME (GELİŞMİŞ FİLTRELEME)
// ─────────────────────────────────────────────

/**
 * Audit loglarını gelişmiş filtreleme ile listele
 *
 * GET /api/audit?page=1&limit=20&action=UPDATE&entity=User&userCode=admin
 *
 * KULLANILABILIR FİLTRELER:
 * ─────────────────────────
 *   page       → Sayfa numarası (varsayılan: 1)
 *   limit      → Sayfa başına kayıt (varsayılan: 50, max: 200)
 *   action     → İşlem türü: CREATE, UPDATE, DELETE, LOGIN, LOGIN_FAILED
 *   entity     → Tablo adı: User, Role, ServiceDefinition, Auth
 *   entityId   → Belirli bir kaydın geçmişi
 *   userId     → Belirli bir kullanıcının yaptığı işlemler
 *   userCode   → Kullanıcı kodu ile filtreleme
 *   traceId    → İstek takip numarası ile filtreleme
 *   ipAddress  → IP adresi ile filtreleme
 *   startDate  → Başlangıç tarihi (ISO format: 2026-03-01)
 *   endDate    → Bitiş tarihi (ISO format: 2026-03-09)
 *   search     → Açıklama (description) içinde arama
 *
 * PAGINATION (SAYFALAMA) NEDİR?
 * ─────────────────────────────
 * Tüm audit logları tek seferde göndermek:
 *   - 100.000 log varsa sunucu belleği dolar
 *   - Ağ trafiği patlar
 *   - Frontend donar
 *
 * Sayfalama ile 50'şer 50'şer göndeririz:
 *   skip = (page - 1) * limit
 *   Sayfa 1: skip=0,  take=50 → ilk 50 kayıt
 *   Sayfa 2: skip=50, take=50 → 51-100 arası
 *
 * SIRALAMA:
 * ─────────
 * En yeni kayıtlar EN ÜSTTE gösterilir (createdAt: 'desc')
 * Neden? Kullanıcı genelde "az önce ne oldu?" sorusunu sorar.
 */
export async function listAuditLogs(req: Request, res: Response, next: NextFunction) {
  try {
    // ─── Pagination parametreleri ───
    const page = parseInt(req.query.page as string) || 1;
    const limit = Math.min(parseInt(req.query.limit as string) || 50, 200); // Max 200
    const skip = (page - 1) * limit;

    // ─── Filtre objesini oluştur ───
    //
    // Prisma'da "where" objesi filtre koşullarını tanımlar.
    // Sadece gönderilen parametreler filtreye eklenir.
    //
    // "any" tipi nedir?
    //   TypeScript'te "herhangi bir tip" demektir.
    //   Normalde kullanmaktan kaçınırız (tip güvenliğini bozar) ama
    //   dinamik where objesi oluştururken bazen gereklidir.
    //   Prisma'nın kendi WhereInput tipleri daha güvenli olurdu
    //   ama kod karmaşıklığını artırır. Pragmatik bir tercih.

    const where: any = {};

    // İşlem türü filtresi: action=UPDATE veya action=LOGIN_FAILED
    if (req.query.action) {
      where.action = req.query.action;
    }

    // Tablo/Model filtresi: entity=User
    if (req.query.entity) {
      where.entity = req.query.entity;
    }

    // Belirli kayıt filtresi: entityId=abc-123
    if (req.query.entityId) {
      where.entityId = req.query.entityId;
    }

    // Kullanıcı ID filtresi: userId=uuid-here
    if (req.query.userId) {
      where.userId = req.query.userId;
    }

    // Kullanıcı kodu filtresi: userCode=admin
    if (req.query.userCode) {
      where.userCode = req.query.userCode;
    }

    // Trace ID filtresi: traceId=trc_abc123
    if (req.query.traceId) {
      where.traceId = req.query.traceId;
    }

    // IP adresi filtresi: ipAddress=192.168.1.50
    if (req.query.ipAddress) {
      where.ipAddress = req.query.ipAddress;
    }

    // Tarih aralığı filtresi
    //
    // "gte" = Greater Than or Equal (büyük veya eşit) → ≥
    // "lte" = Less Than or Equal (küçük veya eşit) → ≤
    //
    // Örnek: startDate=2026-03-01&endDate=2026-03-09
    // → createdAt ≥ 2026-03-01 VE createdAt ≤ 2026-03-09
    if (req.query.startDate || req.query.endDate) {
      where.createdAt = {};
      if (req.query.startDate) {
        where.createdAt.gte = new Date(req.query.startDate as string);
      }
      if (req.query.endDate) {
        // Bitiş tarihinin sonuna kadar dahil et (23:59:59)
        const endDate = new Date(req.query.endDate as string);
        endDate.setHours(23, 59, 59, 999);
        where.createdAt.lte = endDate;
      }
    }

    // Açıklama içinde metin arama: search=kullanıcı oluşturuldu
    //
    // "contains" nedir?
    //   SQL'deki LIKE '%aranacak%' ile aynı şey.
    //   Metnin herhangi bir yerinde eşleşme arar.
    //   Örnek: description LIKE '%oluşturuldu%'
    //   "Yeni kullanıcı oluşturuldu: mcan" → EŞLEŞME!
    if (req.query.search) {
      where.description = { contains: req.query.search as string };
    }

    // ─── Veritabanı Sorgusu ───
    //
    // Promise.all ile iki sorguyu PARALEL çalıştırıyoruz:
    //   1. Filtrelenmiş ve sayfalanmış kayıtları getir
    //   2. Toplam kayıt sayısını getir (sayfalama bilgisi için)
    //
    // Promise.all nedir?
    //   Birden fazla async işlemi aynı anda başlatır.
    //   Hepsi tamamlanınca sonuçları dizi olarak döner.
    //
    //   Sıralı çalıştırma:
    //     const logs = await prisma.auditLog.findMany(...)   // 100ms
    //     const total = await prisma.auditLog.count(...)      // 50ms
    //     // Toplam: 150ms
    //
    //   Paralel çalıştırma (Promise.all):
    //     const [logs, total] = await Promise.all([...])      // ~100ms
    //     // Toplam: 100ms (en yavaş olan kadar sürer)

    const [logs, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' }, // En yeni en üstte
      }),
      prisma.auditLog.count({ where }),
    ]);

    // ─── Sonuçları Dönüştür ───
    //
    // "changes" alanı veritabanında JSON string olarak saklanır.
    // Frontend'e göndermeden önce parse ederek obje'ye çeviriyoruz.
    // Böylece frontend JSON.parse() yapmak zorunda kalmaz.
    //
    // JSON.parse() nedir?
    //   String'i JavaScript objesine çevirir:
    //   JSON.parse('[{"field":"name"}]') → [{field: "name"}]

    const parsedLogs = logs.map((log) => ({
      ...log,
      // "changes" alanını JSON string'den obje dizisine çevir
      changes: log.changes ? JSON.parse(log.changes) : null,
    }));

    return sendList(res, parsedLogs, total, page, limit);
  } catch (error) {
    next(error);
  }
}

// ─────────────────────────────────────────────
// AUDIT LOG DETAYI
// ─────────────────────────────────────────────

/**
 * Tek bir audit log kaydının detayını getir
 *
 * GET /api/audit/:id
 *
 * Bu endpoint, frontend'de bir log satırına tıklandığında
 * detay panelini doldurmak için kullanılır.
 */
export async function getAuditLog(req: Request, res: Response, next: NextFunction) {
  try {
    const log = await prisma.auditLog.findUnique({
      where: { id: req.params.id },
    });

    if (!log) {
      return sendSuccess(res, null, 'Audit log bulunamadı');
    }

    return sendSuccess(res, {
      ...log,
      changes: log.changes ? JSON.parse(log.changes) : null,
    });
  } catch (error) {
    next(error);
  }
}

// ─────────────────────────────────────────────
// BİR KAYDIN DEĞİŞİKLİK GEÇMİŞİ
// ─────────────────────────────────────────────

/**
 * Belirli bir kaydın tüm değişiklik geçmişini getir
 *
 * GET /api/audit/history/:entity/:entityId
 *
 * ÖRNEK:
 *   GET /api/audit/history/User/abc-123
 *   → abc-123 ID'li kullanıcının tüm değişiklik geçmişi
 *
 * Bu endpoint, frontend'de "Değişiklik Geçmişi" sekmesini
 * doldurmak için kullanılır. Bir kaydın tüm hayatını gösterir:
 *   - Ne zaman oluşturuldu?
 *   - Kim oluşturdu?
 *   - Hangi alanlar ne zaman değişti?
 *   - Kim değiştirdi?
 *   - Ne zaman silindi?
 */
export async function getEntityHistory(req: Request, res: Response, next: NextFunction) {
  try {
    const { entity, entityId } = req.params;

    const logs = await prisma.auditLog.findMany({
      where: { entity, entityId },
      orderBy: { createdAt: 'desc' },
    });

    const parsedLogs = logs.map((log) => ({
      ...log,
      changes: log.changes ? JSON.parse(log.changes) : null,
    }));

    return sendSuccess(res, parsedLogs, `${entity}#${entityId} değişiklik geçmişi`);
  } catch (error) {
    next(error);
  }
}

// ─────────────────────────────────────────────
// AUDIT İSTATİSTİKLERİ (DASHBOARD)
// ─────────────────────────────────────────────

/**
 * Audit log istatistiklerini getir (Dashboard widget'ları için)
 *
 * GET /api/audit/stats?period=24h
 *
 * DÖNEN VERİ:
 * ───────────
 * {
 *   totalLogs: 1250,              // Toplam log sayısı
 *   periodLogs: 45,               // Belirtilen süredeki log sayısı
 *   actionBreakdown: {            // İşlem türlerine göre dağılım
 *     CREATE: 12,
 *     UPDATE: 20,
 *     DELETE: 3,
 *     LOGIN: 8,
 *     LOGIN_FAILED: 2
 *   },
 *   entityBreakdown: {            // Tablo/Model'e göre dağılım
 *     User: 15,
 *     Role: 5,
 *     ServiceDefinition: 10,
 *     Auth: 15
 *   },
 *   topUsers: [                   // En aktif kullanıcılar
 *     { userCode: "admin", count: 30 },
 *     { userCode: "mcan", count: 15 }
 *   ],
 *   recentFailedLogins: 2,        // Son dönemdeki başarısız giriş sayısı
 *   uniqueIPs: 5                  // Benzersiz IP sayısı
 * }
 */
export async function getAuditStats(req: Request, res: Response, next: NextFunction) {
  try {
    // Period parametresi: son kaç saatlik istatistik isteniyor?
    // Varsayılan: 24 saat
    const periodHours = parseInt(req.query.period as string) || 24;
    const since = new Date(Date.now() - periodHours * 60 * 60 * 1000);

    // ─── Paralel sorgular ile istatistikleri topla ───
    const [
      totalLogs,
      periodLogs,
      failedLogins,
      // İşlem türüne göre gruplama
      actionGroups,
      // Tablo/Model'e göre gruplama
      entityGroups,
      // En aktif kullanıcılar
      userGroups,
    ] = await Promise.all([
      // Toplam log sayısı
      prisma.auditLog.count(),

      // Belirtilen süredeki log sayısı
      prisma.auditLog.count({
        where: { createdAt: { gte: since } },
      }),

      // Başarısız giriş denemeleri (güvenlik!)
      prisma.auditLog.count({
        where: {
          action: 'LOGIN_FAILED',
          createdAt: { gte: since },
        },
      }),

      // İşlem türüne göre gruplama
      //
      // groupBy nedir?
      //   SQL'deki GROUP BY ile aynı şey.
      //   Aynı değere sahip kayıtları gruplar ve sayar.
      //   Örnek: SELECT action, COUNT(*) FROM AuditLog GROUP BY action
      //   Sonuç: [{action: "CREATE", _count: {id: 12}}, ...]
      prisma.auditLog.groupBy({
        by: ['action'],
        where: { createdAt: { gte: since } },
        _count: { id: true },
      }),

      // Tablo/Model'e göre gruplama
      prisma.auditLog.groupBy({
        by: ['entity'],
        where: { createdAt: { gte: since } },
        _count: { id: true },
      }),

      // En aktif kullanıcılar (top 10)
      prisma.auditLog.groupBy({
        by: ['userCode'],
        where: {
          createdAt: { gte: since },
          userCode: { not: null },
        },
        _count: { id: true },
        orderBy: { _count: { id: 'desc' } },
        take: 10,
      }),
    ]);

    // ─── Sonuçları düzenle ───
    //
    // Prisma groupBy sonucu:
    //   [{action: "CREATE", _count: {id: 12}}, ...]
    //
    // Frontend'in istediği format:
    //   {CREATE: 12, UPDATE: 20, DELETE: 3}
    //
    // reduce() nedir?
    //   Bir diziyi tek bir değere "indirger".
    //   [1, 2, 3].reduce((toplam, sayi) => toplam + sayi, 0) → 6
    //
    //   Burada diziyi objeye çeviriyoruz:
    //   [{action:"CREATE", _count:{id:12}}] → {CREATE: 12}

    const actionBreakdown = actionGroups.reduce((acc, g) => {
      acc[g.action] = g._count.id;
      return acc;
    }, {} as Record<string, number>);

    const entityBreakdown = entityGroups.reduce((acc, g) => {
      acc[g.entity] = g._count.id;
      return acc;
    }, {} as Record<string, number>);

    const topUsers = userGroups.map((g) => ({
      userCode: g.userCode,
      count: g._count.id,
    }));

    return sendSuccess(res, {
      totalLogs,
      periodLogs,
      periodHours,
      recentFailedLogins: failedLogins,
      actionBreakdown,
      entityBreakdown,
      topUsers,
    }, `Son ${periodHours} saatlik audit istatistikleri`);
  } catch (error) {
    next(error);
  }
}
