// ============================================================
// STANDART API YANIT FORMATI
// ============================================================
//
// API yanıtları tutarlı bir formatta olmalıdır.
// Her endpoint farklı format dönerse, frontend geliştiricisi
// her endpoint için ayrı kod yazmak zorunda kalır.
//
// KÖTÜ ÖRNEK (tutarsız yanıtlar):
// ──────────────────────────────────
//   GET /users    → { data: [...] }
//   GET /roles    → { result: [...], count: 5 }
//   POST /login   → { token: "abc", user: {...} }
//   GET /services → [...] (direkt array)
//
// İYİ ÖRNEK (tutarlı yanıtlar):
// ──────────────────────────────────
//   Başarılı:
//   {
//     "success": true,
//     "data": { ... },
//     "message": "İşlem başarılı"
//   }
//
//   Hatalı:
//   {
//     "success": false,
//     "error": {
//       "code": "VALIDATION_ERROR",
//       "message": "E-posta alanı zorunludur"
//     }
//   }
//
//   Listeli:
//   {
//     "success": true,
//     "data": [...],
//     "meta": { "total": 150, "page": 1, "limit": 10 }
//   }
// ============================================================

import { Response } from 'express';

/**
 * Başarılı yanıt gönderir
 *
 * @param res - Express Response objesi
 * @param data - Gönderilecek veri
 * @param message - Başarı mesajı (opsiyonel)
 * @param statusCode - HTTP durum kodu (varsayılan: 200)
 *
 * @example
 * // Tek kayıt döndürme
 * sendSuccess(res, user, 'Kullanıcı bulundu')
 *
 * // 201 Created ile kayıt oluşturma
 * sendSuccess(res, newUser, 'Kullanıcı oluşturuldu', 201)
 */
export function sendSuccess(
  res: Response,
  data: any,
  message: string = 'İşlem başarılı',
  statusCode: number = 200
) {
  return res.status(statusCode).json({
    success: true,
    message,
    data,
  });
}

/**
 * Listeli başarılı yanıt gönderir (pagination destekli)
 *
 * @param res - Express Response objesi
 * @param data - Veri listesi (array)
 * @param total - Toplam kayıt sayısı
 * @param page - Mevcut sayfa numarası
 * @param limit - Sayfa başına kayıt sayısı
 *
 * @example
 * sendList(res, users, 150, 1, 10)
 * // Yanıt:
 * // {
 * //   success: true,
 * //   data: [...],
 * //   meta: { total: 150, page: 1, limit: 10, totalPages: 15 }
 * // }
 */
export function sendList(
  res: Response,
  data: any[],
  total: number,
  page: number = 1,
  limit: number = 10
) {
  return res.status(200).json({
    success: true,
    data,
    meta: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  });
}

/**
 * Hata yanıtı gönderir
 *
 * @param res - Express Response objesi
 * @param message - Hata mesajı
 * @param statusCode - HTTP durum kodu (varsayılan: 400)
 * @param code - Hata kodu (opsiyonel, frontend'in kullanması için)
 *
 * HTTP DURUM KODLARI (Sık Kullanılanlar):
 * ───────────────────────────────────────
 *   200 = OK (Başarılı)
 *   201 = Created (Oluşturuldu)
 *   400 = Bad Request (Hatalı istek - validasyon hatası)
 *   401 = Unauthorized (Kimlik doğrulanmadı - token yok/geçersiz)
 *   403 = Forbidden (Yetkisiz - token var ama yetki yok)
 *   404 = Not Found (Kayıt bulunamadı)
 *   409 = Conflict (Çakışma - zaten var)
 *   500 = Internal Server Error (Sunucu hatası - beklenmeyen hata)
 *
 * @example
 * sendError(res, 'E-posta alanı zorunludur', 400, 'VALIDATION_ERROR')
 * sendError(res, 'Kayıt bulunamadı', 404, 'NOT_FOUND')
 */
export function sendError(
  res: Response,
  message: string,
  statusCode: number = 400,
  code?: string
) {
  return res.status(statusCode).json({
    success: false,
    error: {
      code: code || getDefaultErrorCode(statusCode),
      message,
    },
  });
}

/**
 * HTTP durum koduna göre varsayılan hata kodu döner
 */
function getDefaultErrorCode(statusCode: number): string {
  const codes: Record<number, string> = {
    400: 'BAD_REQUEST',
    401: 'UNAUTHORIZED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
    409: 'CONFLICT',
    422: 'VALIDATION_ERROR',
    500: 'INTERNAL_ERROR',
  };
  return codes[statusCode] || 'UNKNOWN_ERROR';
}
