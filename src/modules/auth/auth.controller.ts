// ============================================================
// AUTH CONTROLLER
// ============================================================
//
// CONTROLLER NEDİR?
// ─────────────────
// Controller, gelen HTTP isteğini karşılayan fonksiyondur.
// Restoran analojisi ile:
//   - Route = Garson (siparişi alır, mutfağa iletir)
//   - Controller = Aşçı (yemeği yapar)
//   - Service = Malzeme deposu (verileri sağlar)
//
// Controller'ın görevleri:
//   1. İstekten verileri al (req.body, req.params, req.query)
//   2. Validasyon yap (veriler doğru mu?)
//   3. İş mantığını çalıştır (service'i çağır)
//   4. Yanıtı oluştur ve gönder (res.json)
//
// Controller'da YAPILMAMASI gerekenler:
//   - Doğrudan veritabanı sorgusu (bu service'in işi)
//   - Karmaşık iş mantığı (bu service'in işi)
// ============================================================

import { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import prisma from '../../database/prisma.js';
import config from '../../config/index.js';
import { sendSuccess, sendError } from '../../utils/response.js';
import { logger } from '../../utils/logger.js';
import { AppError } from '../../middleware/errorHandler.js';
import type { JwtPayload } from '../../middleware/auth.js';
import { writeAuditLog } from '../../utils/auditLog.js';

// ─────────────────────────────────────────────
// LOGIN (Giriş)
// ─────────────────────────────────────────────
/**
 * Kullanıcı girişi yapar ve JWT token döner
 *
 * POST /api/auth/login
 * Body: { userCode: "admin", password: "123456" }
 *
 * AKIŞ:
 * ─────
 * 1. Kullanıcı kodu ve şifreyi body'den al
 * 2. userCode ile kullanıcıyı bul
 * 3. Şifreyi karşılaştır (bcrypt)
 * 4. JWT token oluştur
 * 5. Token'ı döndür
 *
 * NEDEN EMAIL DEĞİL USER CODE?
 * ─────────────────────────────
 * Bu sistem son kullanıcıya açık değil. Sadece yetkili developer'lar
 * kullanacak. ERP sistemlerinde olduğu gibi kısa bir "kullanıcı kodu"
 * ile giriş yapılır: "mcan", "adev", "admin" gibi.
 * Email opsiyoneldir, sadece bilgi amaçlı tutulur.
 *
 * ŞİFRE NASIL KONTROL EDİLİR?
 * ────────────────────────────
 * Veritabanında şifre düz metin olarak saklanmaz!
 * Kayıt sırasında: "123456" → bcrypt → "$2a$10$X7..." (hash)
 * Giriş sırasında: bcrypt.compare("123456", "$2a$10$X7...") → true/false
 *
 * Neden hash? Çünkü veritabanı çalınırsa bile şifreler okunamaz.
 * Hash tek yönlüdür: hash'ten şifreye geri dönülemez.
 */
export async function login(req: Request, res: Response, next: NextFunction) {
  try {
    const { userCode, password } = req.body;

    // 1. Validasyon
    if (!userCode || !password) {
      return sendError(res, 'Kullanıcı kodu ve şifre zorunludur', 400, 'MISSING_CREDENTIALS');
    }

    // 2. Kullanıcıyı bul (userCode ile)
    const user = await prisma.user.findUnique({
      where: { userCode: userCode.trim() },
      include: {
        userRoles: {
          include: {
            role: {
              include: {
                rolePermissions: {
                  include: { permission: true },
                },
              },
            },
          },
        },
      },
    });

    // 3. Kullanıcı var mı?
    // DİKKAT: "Kullanıcı bulunamadı" veya "Şifre yanlış" demiyoruz.
    // Neden? Çünkü saldırgan hangi kodların kayıtlı olduğunu öğrenir.
    // Güvenlik kuralı: Her iki durumda da aynı mesajı ver.
    if (!user) {
      // Başarısız giriş denemesini logla (güvenlik: brute-force tespiti için)
      await writeAuditLog({
        action: 'LOGIN_FAILED',
        entity: 'Auth',
        description: `Başarısız giriş denemesi — kullanıcı kodu bulunamadı: ${userCode}`,
        req,
      });
      return sendError(res, 'Kullanıcı kodu veya şifre hatalı', 401, 'INVALID_CREDENTIALS');
    }

    // 4. Hesap aktif mi?
    if (!user.isActive) {
      await writeAuditLog({
        action: 'LOGIN_FAILED',
        entity: 'Auth',
        userId: user.id,
        userCode: user.userCode,
        description: `Deaktif hesapla giriş denemesi: ${user.userCode}`,
        req,
      });
      return sendError(res, 'Hesabınız deaktif edilmiş. Yönetici ile iletişime geçin.', 401, 'ACCOUNT_DISABLED');
    }

    // 5. Şifre kontrolü
    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
      // Yanlış şifre denemesini logla (güvenlik: brute-force tespiti için)
      await writeAuditLog({
        action: 'LOGIN_FAILED',
        entity: 'Auth',
        userId: user.id,
        userCode: user.userCode,
        description: `Başarısız giriş denemesi — yanlış şifre: ${user.userCode}`,
        req,
      });
      return sendError(res, 'Kullanıcı kodu veya şifre hatalı', 401, 'INVALID_CREDENTIALS');
    }

    // 6. Yetkileri topla
    const permissions: string[] = [];
    const roles: string[] = [];

    for (const ur of user.userRoles) {
      if (ur.role.isActive) {
        roles.push(ur.role.name);
        for (const rp of ur.role.rolePermissions) {
          if (!permissions.includes(rp.permission.code)) {
            permissions.push(rp.permission.code);
          }
        }
      }
    }

    // 7. JWT Token oluştur
    const payload: JwtPayload = {
      userId: user.id,
      userCode: user.userCode,
    };

    const token = jwt.sign(payload, config.jwt.secret, {
      expiresIn: config.jwt.expiresIn,
    });

    // 8. Log ve Audit
    logger.info(`Kullanıcı giriş yaptı: ${user.userCode}`, {
      context: 'auth',
      userId: user.id,
    });

    // Başarılı girişi audit log'a yaz
    await writeAuditLog({
      userId: user.id,
      userCode: user.userCode,
      action: 'LOGIN',
      entity: 'Auth',
      description: `Başarılı giriş: ${user.userCode}`,
      req,
    });

    // 9. Yanıt
    return sendSuccess(res, {
      token,
      user: {
        id: user.id,
        userCode: user.userCode,
        email: user.email,
        fullName: user.fullName,
        roles,
        permissions,
      },
    }, 'Giriş başarılı');

  } catch (error) {
    next(error);
  }
}

// ─────────────────────────────────────────────
// REGISTER (Kayıt)
// ─────────────────────────────────────────────
/**
 * Yeni kullanıcı oluşturur (sadece admin veya yetkili kullanıcı yapabilir)
 *
 * POST /api/auth/register
 * Body: { userCode: "mcan", password: "123456", fullName: "Mehmet Can", email: "m@aygun.com", roleIds: ["role-id-1"] }
 *
 * NOT: Bu endpoint PUBLIC DEĞİLDİR.
 * Sadece giriş yapmış admin kullanıcı yeni hesap oluşturabilir.
 * Self-registration (kendi kendine kayıt) YOKTUR.
 */
export async function register(req: Request, res: Response, next: NextFunction) {
  try {
    const { userCode, email, password, fullName, roleIds } = req.body;

    // 1. Validasyon
    if (!userCode || !password || !fullName) {
      return sendError(res, 'Kullanıcı kodu, şifre ve ad soyad zorunludur', 400, 'MISSING_FIELDS');
    }

    // Kullanıcı kodu formatı: sadece harf, rakam, nokta ve alt çizgi
    if (!/^[a-zA-Z0-9._]+$/.test(userCode)) {
      return sendError(res, 'Kullanıcı kodu sadece harf, rakam, nokta ve alt çizgi içerebilir', 400, 'INVALID_USERCODE');
    }

    // Şifre en az 6 karakter olmalı
    if (password.length < 6) {
      return sendError(res, 'Şifre en az 6 karakter olmalıdır', 400, 'WEAK_PASSWORD');
    }

    // Yetki kontrolü: sadece admin yeni kullanıcı ekleyebilir
    if (!req.user?.roles.includes('admin')) {
      return sendError(res, 'Yeni kullanıcı oluşturma yetkisi sadece admin\'de', 403, 'FORBIDDEN');
    }

    // 2. Kullanıcı kodu kullanılıyor mu?
    const existing = await prisma.user.findUnique({
      where: { userCode: userCode.trim() },
    });
    if (existing) {
      return sendError(res, 'Bu kullanıcı kodu zaten kayıtlı', 409, 'USERCODE_EXISTS');
    }

    // 3. Şifreyi hash'le
    const hashedPassword = await bcrypt.hash(password, 10);

    // 4. Kullanıcıyı oluştur
    const user = await prisma.user.create({
      data: {
        userCode: userCode.trim(),
        email: email ? email.toLowerCase().trim() : null,
        password: hashedPassword,
        fullName: fullName.trim(),
        userRoles: roleIds?.length > 0
          ? {
              create: roleIds.map((roleId: string) => ({
                roleId,
              })),
            }
          : undefined,
      },
      select: {
        id: true,
        userCode: true,
        email: true,
        fullName: true,
        isActive: true,
        createdAt: true,
        userRoles: {
          include: { role: true },
        },
      },
    });

    logger.info(`Yeni kullanıcı oluşturuldu: ${user.userCode}`, {
      context: 'auth',
      createdBy: req.user?.userCode,
    });

    // Audit log: Yeni kullanıcı oluşturma kaydı
    await writeAuditLog({
      userId: req.user?.id,
      userCode: req.user?.userCode,
      action: 'CREATE',
      entity: 'User',
      entityId: user.id,
      newData: user,
      description: `Yeni kullanıcı oluşturuldu: ${user.userCode} (oluşturan: ${req.user?.userCode})`,
      req,
    });

    return sendSuccess(res, user, 'Kullanıcı başarıyla oluşturuldu', 201);

  } catch (error) {
    next(error);
  }
}

// ─────────────────────────────────────────────
// GET ME (Mevcut Kullanıcı Bilgisi)
// ─────────────────────────────────────────────
/**
 * Giriş yapmış kullanıcının bilgilerini döner
 *
 * GET /api/auth/me
 * Header: Authorization: Bearer <token>
 *
 * Bu endpoint frontend'in "kim giriş yapmış?" sorusuna cevap verir.
 * Sayfa yenilendiğinde token'dan kullanıcı bilgisini yeniden alır.
 */
export async function getMe(req: Request, res: Response, next: NextFunction) {
  try {
    return sendSuccess(res, req.user, 'Kullanıcı bilgisi');
  } catch (error) {
    next(error);
  }
}

// ─────────────────────────────────────────────
// CHANGE PASSWORD (Şifre Değiştirme)
// ─────────────────────────────────────────────
/**
 * Kullanıcının kendi şifresini değiştirir
 *
 * PUT /api/auth/change-password
 * Body: { currentPassword: "eski123", newPassword: "yeni456" }
 */
export async function changePassword(req: Request, res: Response, next: NextFunction) {
  try {
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      return sendError(res, 'Mevcut şifre ve yeni şifre zorunludur', 400);
    }

    if (newPassword.length < 6) {
      return sendError(res, 'Yeni şifre en az 6 karakter olmalıdır', 400);
    }

    // Mevcut kullanıcıyı bul (şifre ile birlikte)
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
    });

    if (!user) {
      return sendError(res, 'Kullanıcı bulunamadı', 404);
    }

    // Mevcut şifre doğru mu?
    const isValid = await bcrypt.compare(currentPassword, user.password);
    if (!isValid) {
      return sendError(res, 'Mevcut şifre hatalı', 400, 'WRONG_PASSWORD');
    }

    // Yeni şifreyi hash'le ve güncelle
    const hashedNewPassword = await bcrypt.hash(newPassword, 10);
    await prisma.user.update({
      where: { id: user.id },
      data: { password: hashedNewPassword },
    });

    logger.info(`Şifre değiştirildi: ${user.userCode}`, { context: 'auth' });

    // Audit log: Şifre değişikliğini kaydet (şifre değeri loglanmaz!)
    await writeAuditLog({
      userId: user.id,
      userCode: user.userCode,
      action: 'UPDATE',
      entity: 'User',
      entityId: user.id,
      description: `Şifre değiştirildi: ${user.userCode}`,
      req,
    });

    return sendSuccess(res, null, 'Şifre başarıyla değiştirildi');

  } catch (error) {
    next(error);
  }
}
