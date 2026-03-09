// ============================================================
// TRACE ID (İZLEME KİMLİĞİ) MIDDLEWARE'İ
// ============================================================
//
// TRACE ID NEDİR?
// ───────────────
// Her HTTP isteğine verilen benzersiz bir kimliktir.
// Bir hastane düşün: hastaneye girdiğinde sana bir "dosya numarası"
// veriliyor. O gün aldığın tüm tedaviler, testler, ilaçlar
// hep o dosya numarasına işleniyor. Sonra "12345 numaralı
// hastanın bugünkü işlemlerini göster" diyorsun — hepsini görüyorsun.
//
// Trace ID de aynı mantıkta çalışır:
//   1. İstek gelir → benzersiz ID atanır (örn: "trc_abc123def456")
//   2. Auth kontrolü yapılır → log'a traceId eklenir
//   3. Controller çalışır → log'a traceId eklenir
//   4. Audit log yazılır → log'a traceId eklenir
//   5. Yanıt döner → response header'a traceId eklenir
//
// Böylece bir sorunda:
//   "trc_abc123def456 ID'li istek neler yaptı?"
//   diye sorgulayabilirsin ve TÜM adımları görebilirsin.
//
// NEDEN ÖNEMLİ?
// ──────────────
// - 100 kullanıcı aynı anda istek atıyorsa, hangi log hangi isteğe ait?
// - Hata oluştuğunda, hatanın hangi adımda olduğunu bulmak için
// - Frontend'den "X-Trace-Id: trc_abc123" header'ı gönderebilirsin
//   → böylece frontend ve backend logları eşleşir
//
// FORMAT:
// ───────
// "trc_" ön eki + 16 karakterlik rastgele hexadecimal
// Örnek: trc_a1b2c3d4e5f6g7h8
//
// UUID de kullanılabilir ama daha uzun ve okunması zor.
// Kısa ama yeterince benzersiz bir format tercih ediyoruz.
//
// KULLANIM:
// ─────────
// Middleware olarak app.ts'de TÜM route'lardan önce eklenir:
//   app.use(traceIdMiddleware);
//
// Sonra her yerde req.traceId ile erişilebilir:
//   logger.info('İşlem başarılı', { traceId: req.traceId });
//
// ============================================================

import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';

// ─────────────────────────────────────────────
// TypeScript Tip Genişletme
// ─────────────────────────────────────────────
//
// Express'in Request tipine "traceId" alanı eklemek için
// TypeScript'e bu alanın var olduğunu söylememiz gerekir.
//
// "declare global" nedir?
// ──────────────────────
// TypeScript'te global scope'daki tipleri değiştirmek için kullanılır.
// Express kütüphanesi Request tipini tanımlamış ama "traceId" alanı yok.
// Biz "ey TypeScript, Request'e bir de traceId alanı ekle" diyoruz.
//
// Bu işleme "Declaration Merging" (Deklarasyon Birleştirme) denir.
// TypeScript aynı isimli interface'leri otomatik birleştirir.
//
declare global {
  namespace Express {
    interface Request {
      traceId: string;
    }
  }
}

/**
 * Benzersiz Trace ID oluşturur
 *
 * crypto.randomBytes(8) nedir?
 * ─────────────────────────────
 * Node.js'in kriptografik olarak güvenli rastgele byte üreteci.
 * 8 byte = 16 hexadecimal karakter (her byte 2 hex karakter)
 *
 * Math.random() kullanmıyoruz çünkü:
 *   - Math.random() tahmin edilebilir (güvenli değil)
 *   - crypto.randomBytes() kriptografik olarak güvenli
 *   - Çakışma olasılığı: 16^16 = 18.446.744.073.709.551.616 (18 kentilyon)
 *     Yani çakışma pratik olarak imkansız.
 *
 * .toString('hex') nedir?
 * ──────────────────────
 * Byte dizisini hexadecimal string'e çevirir:
 *   Buffer<a1, b2, c3, d4, e5, f6, 78, 9a> → "a1b2c3d4e5f6789a"
 *
 * @returns "trc_" ön ekli 16 karakterlik rastgele ID
 */
function generateTraceId(): string {
  return 'trc_' + crypto.randomBytes(8).toString('hex');
}

/**
 * Trace ID Middleware
 *
 * Her gelen isteğe benzersiz bir Trace ID atar.
 *
 * İKİ SENARYO:
 * ────────────
 * 1. İstemci kendi Trace ID'sini göndermiş:
 *    Header: X-Trace-Id: trc_frontend123
 *    → Bunu kullan (frontend-backend log eşleştirmesi için)
 *
 * 2. İstemci Trace ID göndermemiş:
 *    → Sunucu tarafında yeni bir Trace ID üret
 *
 * Her iki durumda da:
 *    - req.traceId'ye ata (controller'ların erişmesi için)
 *    - Response header'a ekle (istemcinin görmesi için)
 */
export function traceIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  // İstemciden gelen Trace ID varsa onu kullan, yoksa yeni üret
  const traceId = (req.headers['x-trace-id'] as string) || generateTraceId();

  // Request objesine ekle → tüm controller'lar ve middleware'ler erişebilir
  req.traceId = traceId;

  // Response header'a ekle → istemci (frontend/Postman) görebilir
  // Böylece frontend bir hata aldığında:
  //   "X-Trace-Id: trc_abc123 olan istek hata aldı" diyebilir
  //   Backend'de bu ID ile tüm logları filtreleyebilirsin
  res.setHeader('X-Trace-Id', traceId);

  // Sonraki middleware'e geç
  next();
}
