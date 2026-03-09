// ============================================================
// DİNAMİK SERVİS TANIM CONTROLLER
// ============================================================
//
// Bu modül projenin KALBİDİR.
// Editörden oluşturulan servis tanımlarının CRUD işlemlerini yapar.
//
// BİR SERVİS TANIMI NEYE BENZİR?
// ──────────────────────────────
// {
//   name: "Açık Siparişler",
//   endpoint: "acik-siparisler",          ← /api/gw/acik-siparisler olarak erişilir
//   sqlQuery: "SELECT ... FROM IASPURREQ",
//   businessLogic: "return data.filter(...)",  ← Opsiyonel JS kodu
//   columnMapping: "[{sqlColumn: 'MATERIAL', outputName: 'malzeme'}]",
//   excelTemplateId: "...",               ← Opsiyonel Excel bağlantısı
// }
// ============================================================

import { Request, Response, NextFunction } from 'express';
import prisma from '../../database/prisma.js';
import { validateSQL } from '../../database/canias.js';
import { sendSuccess, sendList, sendError } from '../../utils/response.js';
import { logger } from '../../utils/logger.js';
import { writeAuditLog } from '../../utils/auditLog.js';

/**
 * Servisleri listele
 * GET /api/services?page=1&limit=10&search=sipariş
 */
export async function listServices(req: Request, res: Response, next: NextFunction) {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const search = req.query.search as string;
    const skip = (page - 1) * limit;

    const where = search
      ? {
          OR: [
            { name: { contains: search } },
            { endpoint: { contains: search } },
            { description: { contains: search } },
          ],
        }
      : {};

    const [services, total] = await Promise.all([
      prisma.serviceDefinition.findMany({
        where,
        skip,
        take: limit,
        orderBy: { updatedAt: 'desc' },
        select: {
          id: true,
          name: true,
          endpoint: true,
          description: true,
          method: true,
          isActive: true,
          version: true,
          createdAt: true,
          updatedAt: true,
          createdBy: {
            select: { fullName: true, userCode: true, email: true },
          },
        },
      }),
      prisma.serviceDefinition.count({ where }),
    ]);

    return sendList(res, services, total, page, limit);
  } catch (error) {
    next(error);
  }
}

/**
 * Yeni servis oluştur
 * POST /api/services
 */
export async function createService(req: Request, res: Response, next: NextFunction) {
  try {
    const {
      name,
      endpoint,
      description,
      sqlQuery,
      businessLogic,
      columnMapping,
      excelTemplateId,
      excelStartRow,
      excelColumnMapping,
      method,
      timeout,
      isPublic,
    } = req.body;

    // ─── Validasyon ───
    if (!name || !endpoint || !sqlQuery) {
      return sendError(res, 'Servis adı, endpoint ve SQL sorgusu zorunludur', 400);
    }

    // Endpoint formatı kontrolü: sadece küçük harf, rakam, tire
    const endpointRegex = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;
    if (!endpointRegex.test(endpoint)) {
      return sendError(
        res,
        'Endpoint sadece küçük harf, rakam ve tire içerebilir. Başı ve sonu tire olamaz. Örnek: "acik-siparisler"',
        400,
        'INVALID_ENDPOINT'
      );
    }

    // SQL güvenlik kontrolü
    const sqlValidation = validateSQL(sqlQuery);
    if (!sqlValidation.safe) {
      return sendError(res, sqlValidation.reason!, 400, 'UNSAFE_SQL');
    }

    // Endpoint benzersiz mi?
    const existing = await prisma.serviceDefinition.findUnique({ where: { endpoint } });
    if (existing) {
      return sendError(res, `"${endpoint}" endpoint'i zaten kullanımda`, 409, 'DUPLICATE_ENDPOINT');
    }

    // ─── Oluştur ───
    const service = await prisma.serviceDefinition.create({
      data: {
        name,
        endpoint,
        description,
        sqlQuery,
        businessLogic: businessLogic || null,
        columnMapping: columnMapping ? JSON.stringify(columnMapping) : null,
        excelTemplateId: excelTemplateId || null,
        excelStartRow: excelStartRow || null,
        excelColumnMapping: excelColumnMapping ? JSON.stringify(excelColumnMapping) : null,
        method: method || 'GET',
        timeout: timeout || 30000,
        isPublic: isPublic || false,
        createdById: req.user!.id,
      },
    });

    logger.info(`Yeni servis oluşturuldu: ${service.name} [/${service.endpoint}]`, {
      context: 'services',
      createdBy: req.user?.userCode,
    });

    // Audit log: Servis oluşturma kaydı
    await writeAuditLog({
      userId: req.user?.id,
      userCode: req.user?.userCode,
      action: 'CREATE',
      entity: 'ServiceDefinition',
      entityId: service.id,
      newData: { name: service.name, endpoint: service.endpoint, method: service.method },
      description: `Yeni servis oluşturuldu: ${service.name} [/${service.endpoint}] (oluşturan: ${req.user?.userCode})`,
      req,
    });

    return sendSuccess(res, service, 'Servis oluşturuldu', 201);
  } catch (error) {
    next(error);
  }
}

/**
 * Servis detayı
 * GET /api/services/:id
 */
export async function getService(req: Request, res: Response, next: NextFunction) {
  try {
    const service = await prisma.serviceDefinition.findUnique({
      where: { id: req.params.id },
      include: {
        createdBy: { select: { fullName: true, userCode: true, email: true } },
        excelTemplate: true,
      },
    });

    if (!service) {
      return sendError(res, 'Servis bulunamadı', 404);
    }

    return sendSuccess(res, service);
  } catch (error) {
    next(error);
  }
}

/**
 * Servis güncelle
 * PUT /api/services/:id
 *
 * Güncelleme öncesi mevcut versiyonu ServiceVersion tablosuna kaydeder.
 * Bu sayede "geri al" yapılabilir.
 */
export async function updateService(req: Request, res: Response, next: NextFunction) {
  try {
    const {
      name, endpoint, description, sqlQuery, businessLogic,
      columnMapping, excelTemplateId, excelStartRow, excelColumnMapping,
      method, timeout, isActive, isPublic, changeNote,
    } = req.body;

    // Mevcut servisi bul
    const current = await prisma.serviceDefinition.findUnique({
      where: { id: req.params.id },
    });
    if (!current) {
      return sendError(res, 'Servis bulunamadı', 404);
    }

    // SQL güvenlik kontrolü (değiştiyse)
    if (sqlQuery && sqlQuery !== current.sqlQuery) {
      const sqlValidation = validateSQL(sqlQuery);
      if (!sqlValidation.safe) {
        return sendError(res, sqlValidation.reason!, 400, 'UNSAFE_SQL');
      }
    }

    // Endpoint benzersizliği (değiştiyse)
    if (endpoint && endpoint !== current.endpoint) {
      const existing = await prisma.serviceDefinition.findUnique({ where: { endpoint } });
      if (existing) {
        return sendError(res, `"${endpoint}" endpoint'i zaten kullanımda`, 409);
      }
    }

    // Transaction: eski versiyonu kaydet + güncelle
    const [_, updated] = await prisma.$transaction([
      // 1. Eski versiyonu kaydet
      prisma.serviceVersion.create({
        data: {
          serviceId: current.id,
          version: current.version,
          sqlQuery: current.sqlQuery,
          businessLogic: current.businessLogic,
          columnMapping: current.columnMapping,
          changeNote: changeNote || `v${current.version} yedeği`,
        },
      }),
      // 2. Servisi güncelle
      prisma.serviceDefinition.update({
        where: { id: req.params.id },
        data: {
          ...(name !== undefined && { name }),
          ...(endpoint !== undefined && { endpoint }),
          ...(description !== undefined && { description }),
          ...(sqlQuery !== undefined && { sqlQuery }),
          ...(businessLogic !== undefined && { businessLogic }),
          ...(columnMapping !== undefined && { columnMapping: JSON.stringify(columnMapping) }),
          ...(excelTemplateId !== undefined && { excelTemplateId }),
          ...(excelStartRow !== undefined && { excelStartRow }),
          ...(excelColumnMapping !== undefined && { excelColumnMapping: JSON.stringify(excelColumnMapping) }),
          ...(method !== undefined && { method }),
          ...(timeout !== undefined && { timeout }),
          ...(isActive !== undefined && { isActive }),
          ...(isPublic !== undefined && { isPublic }),
          version: current.version + 1,
        },
      }),
    ]);

    logger.info(`Servis güncellendi: ${updated.name} [v${updated.version}]`, {
      context: 'services',
      updatedBy: req.user?.userCode,
    });

    // Audit log: Servis güncelleme kaydı
    await writeAuditLog({
      userId: req.user?.id,
      userCode: req.user?.userCode,
      action: 'UPDATE',
      entity: 'ServiceDefinition',
      entityId: updated.id,
      oldData: { name: current.name, endpoint: current.endpoint, version: current.version, sqlQuery: current.sqlQuery },
      newData: { name: updated.name, endpoint: updated.endpoint, version: updated.version, sqlQuery: updated.sqlQuery },
      description: `Servis güncellendi: ${updated.name} v${current.version}→v${updated.version} (güncelleyen: ${req.user?.userCode})`,
      req,
    });

    return sendSuccess(res, updated, 'Servis güncellendi');
  } catch (error) {
    next(error);
  }
}

/**
 * Servis sil
 * DELETE /api/services/:id
 */
export async function deleteService(req: Request, res: Response, next: NextFunction) {
  try {
    // Silinmeden önce veriyi al (audit log için)
    const serviceToDelete = await prisma.serviceDefinition.findUnique({
      where: { id: req.params.id },
      select: { id: true, name: true, endpoint: true, version: true },
    });

    if (!serviceToDelete) {
      return sendError(res, 'Servis bulunamadı', 404);
    }

    await prisma.serviceDefinition.delete({
      where: { id: req.params.id },
    });

    logger.info(`Servis silindi: ${serviceToDelete.name}`, {
      context: 'services',
      deletedBy: req.user?.userCode,
    });

    // Audit log: Servis silme kaydı
    await writeAuditLog({
      userId: req.user?.id,
      userCode: req.user?.userCode,
      action: 'DELETE',
      entity: 'ServiceDefinition',
      entityId: serviceToDelete.id,
      oldData: serviceToDelete,
      description: `Servis silindi: ${serviceToDelete.name} [/${serviceToDelete.endpoint}] (silen: ${req.user?.userCode})`,
      req,
    });

    return sendSuccess(res, null, 'Servis silindi');
  } catch (error) {
    next(error);
  }
}

/**
 * SQL doğrulama
 * POST /api/services/validate-sql
 * Body: { sql: "SELECT * FROM ..." }
 *
 * Editörde SQL yazarken canlı kontrol yapar.
 * Frontend bu endpoint'i debounce ile çağırır (her tuşta değil, duraksadıktan sonra).
 */
export async function validateSql(req: Request, res: Response, next: NextFunction) {
  try {
    const { sql } = req.body;

    if (!sql) {
      return sendError(res, 'SQL sorgusu zorunludur', 400);
    }

    const validation = validateSQL(sql);

    return sendSuccess(res, {
      valid: validation.safe,
      reason: validation.reason || null,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * Servisi test et
 * POST /api/services/:id/test
 *
 * Editörde "Test Et" butonuna basınca çalışır.
 * SQL sorgusunu çalıştırır ve sonucu döner (sınırlı satır).
 */
export async function testService(req: Request, res: Response, next: NextFunction) {
  try {
    const service = await prisma.serviceDefinition.findUnique({
      where: { id: req.params.id },
    });

    if (!service) {
      return sendError(res, 'Servis bulunamadı', 404);
    }

    // Gateway executor'ı kullanarak test çalıştır
    // (Bu fonksiyonu gateway modülünde tanımlayacağız)
    const { executeServiceQuery } = await import('../gateway/gateway.executor.js');
    const result = await executeServiceQuery(service, req.body.params || {});

    return sendSuccess(res, {
      rowCount: result.length,
      preview: result.slice(0, 50), // Test'te en fazla 50 satır göster
      columns: result.length > 0 ? Object.keys(result[0]) : [],
    }, 'Test başarılı');
  } catch (error) {
    next(error);
  }
}

/**
 * Servis versiyon geçmişi
 * GET /api/services/:id/versions
 */
export async function getVersions(req: Request, res: Response, next: NextFunction) {
  try {
    const versions = await prisma.serviceVersion.findMany({
      where: { serviceId: req.params.id },
      orderBy: { version: 'desc' },
    });

    return sendSuccess(res, versions);
  } catch (error) {
    next(error);
  }
}
