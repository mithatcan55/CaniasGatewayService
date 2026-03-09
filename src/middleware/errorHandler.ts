// ============================================================
// MERKEZ HATA YÖNETİM MİDDLEWARE'İ
// ============================================================
//
// MIDDLEWARE NEDİR?
// ─────────────────
// Middleware, HTTP isteği ile yanıt arasında çalışan fonksiyondur.
// Bir fabrikadaki kalite kontrol istasyonu gibi düşün.
//
// İstek akışı:
//   İstek → [Auth MW] → [Log MW] → [Controller] → [Hata MW] → Yanıt
//
// Her middleware ya:
//   1. İsteği bir sonraki adıma geçirir (next())
//   2. Veya isteği durdurur ve yanıt döner
//
// HATA YÖNETİMİ NEDEN ÖNEMLİ?
// ─────────────────────────────
// Hata yönetimi olmazsa:
//   - Uygulama çöker (crash)
//   - Kullanıcı boş ekran görür
//   - Hata neden oldu bilinmez
//   - Log kaydı yapılmaz
//
// Hata yönetimi olursa:
//   - Uygulama çökmez, hata yakalanır
//   - Kullanıcıya anlamlı hata mesajı döner
//   - Log dosyasına detaylı bilgi yazılır
//   - Geliştirici hatayı kolayca bulur
//
// NASIL ÇALIŞIR?
// ──────────────
// Express'te 4 parametreli middleware = hata middleware'idir.
// Normal middleware: (req, res, next)       → 3 parametre
// Hata middleware:   (err, req, res, next)  → 4 parametre
//
// Herhangi bir yerde throw new Error() veya next(error) çağrılırsa,
// Express otomatik olarak bu middleware'e yönlendirir.
// ============================================================

import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger.js';
import { sendError } from '../utils/response.js';

/**
 * Özel hata sınıfı
 * Normal Error'dan farkı: HTTP durum kodu ve hata kodu taşır
 *
 * @example
 * throw new AppError('Kullanıcı bulunamadı', 404, 'USER_NOT_FOUND')
 */
export class AppError extends Error {
  public statusCode: number;
  public code: string;

  constructor(message: string, statusCode: number = 400, code?: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code || 'APP_ERROR';

    // TypeScript'te Error sınıfını extend ederken bu satır gereklidir
    // Prototype zincirini düzeltir
    Object.setPrototypeOf(this, AppError.prototype);
  }
}

/**
 * Merkez hata yakalama middleware'i
 *
 * Bu fonksiyon uygulamadaki TÜM hataları yakalar.
 * app.use(errorHandler) şeklinde Express'e son middleware olarak eklenir.
 */
export function errorHandler(
  err: Error | AppError,
  req: Request,
  res: Response,
  _next: NextFunction
) {
  // Eğer bizim özel hata sınıfımızsa (AppError)
  if (err instanceof AppError) {
    logger.warn(`İstek hatası: ${err.message}`, {
      context: 'errorHandler',
      statusCode: err.statusCode,
      code: err.code,
      path: req.path,
      method: req.method,
    });

    return sendError(res, err.message, err.statusCode, err.code);
  }

  // Prisma hataları (veritabanı hataları)
  if (err.name === 'PrismaClientKnownRequestError') {
    const prismaError = err as any;

    // P2002 = Unique constraint violation (aynı kayıt zaten var)
    if (prismaError.code === 'P2002') {
      const field = prismaError.meta?.target?.[0] || 'alan';
      logger.warn(`Benzersizlik hatası: ${field}`, {
        context: 'prisma',
        path: req.path,
      });
      return sendError(res, `Bu ${field} zaten kullanımda`, 409, 'DUPLICATE_ENTRY');
    }

    // P2025 = Record not found (kayıt bulunamadı)
    if (prismaError.code === 'P2025') {
      return sendError(res, 'Kayıt bulunamadı', 404, 'NOT_FOUND');
    }
  }

  // JWT hataları
  if (err.name === 'JsonWebTokenError') {
    return sendError(res, 'Geçersiz token', 401, 'INVALID_TOKEN');
  }
  if (err.name === 'TokenExpiredError') {
    return sendError(res, 'Token süresi dolmuş', 401, 'TOKEN_EXPIRED');
  }

  // ─── Beklenmeyen hatalar (500) ───
  // Bu noktaya geldi ise bilinmeyen bir hata olmuş demektir
  logger.error(`Beklenmeyen hata: ${err.message}`, {
    context: 'errorHandler',
    stack: err.stack,
    path: req.path,
    method: req.method,
    body: req.body,
    query: req.query,
  });

  // Production'da hata detayını kullanıcıya gösterme
  const message = process.env.NODE_ENV === 'production'
    ? 'Sunucu hatası oluştu'
    : err.message;

  return sendError(res, message, 500, 'INTERNAL_ERROR');
}
