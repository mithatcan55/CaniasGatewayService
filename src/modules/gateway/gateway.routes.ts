// ============================================================
// GATEWAY ROUTE - DİNAMİK ENDPOINT YÖNLENDİRİCİ
// ============================================================
//
// Bu modül editörden tanımlanan servisleri HTTP endpoint olarak sunar.
//
// Nasıl çalışır?
// ──────────────
// 1. Editörden "acik-siparisler" endpoint'li bir servis oluşturulur
// 2. Bu route otomatik olarak /api/gw/acik-siparisler adresini yakalar
// 3. Servis tanımını DB'den alır
// 4. executor'ı çalıştırır
// 5. Sonucu JSON veya Excel olarak döner
//
// WILDCARD ROUTE (:endpoint)
// ──────────────────────────
// router.get('/:endpoint') → /api/gw/HER-ŞEY buraya gelir
// Express ":endpoint" kısmını req.params.endpoint olarak verir
// Örnek: /api/gw/acik-siparisler → req.params.endpoint = "acik-siparisler"
// ============================================================

import { Router, Request, Response, NextFunction } from 'express';
import prisma from '../../database/prisma.js';
import { authenticate } from '../../middleware/auth.js';
import { executeServiceQuery } from './gateway.executor.js';
import { exportToExcel } from '../excel/excel.service.js';
import { sendSuccess, sendError } from '../../utils/response.js';
import { logger } from '../../utils/logger.js';

const router = Router();

/**
 * Dinamik GET endpoint handler
 *
 * GET /api/gw/:endpoint
 * Query params: format=excel (opsiyonel), diğer parametreler SQL'e geçer
 *
 * Örnekler:
 *   GET /api/gw/acik-siparisler?status=9&company=01
 *   GET /api/gw/acik-siparisler?status=9&format=excel
 */
router.all('/:endpoint', async (req: Request, res: Response, next: NextFunction) => {
  const startTime = Date.now();
  const endpoint = req.params.endpoint;
  let serviceId: string | null = null;

  try {
    // 1. Servis tanımını bul
    const service = await prisma.serviceDefinition.findUnique({
      where: { endpoint },
      include: { excelTemplate: true },
    });

    if (!service) {
      return sendError(res, `"${endpoint}" endpoint'ine ait servis bulunamadı`, 404, 'SERVICE_NOT_FOUND');
    }

    if (!service.isActive) {
      return sendError(res, `"${endpoint}" servisi şu anda devre dışı`, 403, 'SERVICE_DISABLED');
    }

    serviceId = service.id;

    // 2. Auth kontrolü (isPublic değilse)
    if (!service.isPublic) {
      await new Promise<void>((resolve, reject) => {
        authenticate(req, res, (err?: any) => {
          if (err) reject(err);
          else resolve();
        });
      });

      // authenticate sonrası res zaten gönderilmiş olabilir
      if (res.headersSent) return;
    }

    // 3. HTTP metod kontrolü
    if (req.method !== service.method && service.method !== 'ALL') {
      return sendError(
        res,
        `Bu servis sadece ${service.method} metodu ile çağrılabilir`,
        405,
        'METHOD_NOT_ALLOWED'
      );
    }

    // 4. Parametreleri topla (query + body)
    const params = { ...req.query, ...req.body };
    delete params.format; // format parametresini SQL'e geçirme

    // 5. Sorguyu çalıştır
    const data = await executeServiceQuery(service, params);

    // 6. Çıktı formatı
    const format = (req.query.format as string || '').toLowerCase();
    const duration = Date.now() - startTime;

    if (format === 'excel') {
      // Excel çıktısı
      const buffer = await exportToExcel(
        data,
        service.excelTemplate,
        service.excelStartRow || 2,
        service.excelColumnMapping ? JSON.parse(service.excelColumnMapping) : null
      );

      // Log kaydet
      await saveExecutionLog(service.id, req, 200, duration, data.length, null);

      const filename = `${service.endpoint}-${new Date().toISOString().split('T')[0]}.xlsx`;
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send(buffer);
    }

    // JSON çıktısı
    await saveExecutionLog(service.id, req, 200, duration, data.length, null);

    return sendSuccess(res, {
      rows: data,
      meta: {
        endpoint,
        rowCount: data.length,
        duration: `${duration}ms`,
        format: 'json',
      },
    });

  } catch (error: any) {
    const duration = Date.now() - startTime;

    // Hata logunu kaydet
    await saveExecutionLog(serviceId, req, 500, duration, 0, error.message);

    logger.error(`Gateway hatası: ${error.message}`, {
      context: 'gateway',
      endpoint,
      params: req.query,
    });

    return sendError(res, error.message, 500, 'EXECUTION_ERROR');
  }
});

/**
 * Çalıştırma logunu veritabanına kaydet
 */
async function saveExecutionLog(
  serviceId: string | null,
  req: Request,
  statusCode: number,
  duration: number,
  rowCount: number,
  errorMessage: string | null
) {
  try {
    await prisma.executionLog.create({
      data: {
        serviceId,
        userId: req.user?.id || null,
        endpoint: req.path,
        method: req.method,
        statusCode,
        duration,
        rowCount,
        requestParams: JSON.stringify(req.query),
        requestBody: req.body ? JSON.stringify(req.body) : null,
        errorMessage,
        ipAddress: req.ip || req.socket.remoteAddress || null,
        userAgent: req.headers['user-agent'] || null,
      },
    });
  } catch (err: any) {
    // Log kaydetme hatası uygulamayı kesmemeli
    logger.error('Execution log kaydetme hatası', { error: err.message });
  }
}

export default router;
