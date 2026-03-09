// ============================================================
// KİMLİK DOĞRULAMA VE YETKİLENDİRME MİDDLEWARE'İ
// ============================================================
//
// JWT (JSON Web Token) NEDİR?
// ───────────────────────────
// JWT, kullanıcının kim olduğunu kanıtlayan dijital bir kimliktir.
//
// Gerçek hayat analojisi:
//   1. Havalimanına gidiyorsun (API'ye istek atıyorsun)
//   2. Pasaport kontrolüne geliyorsun (auth middleware)
//   3. Pasaportunu gösteriyorsun (JWT token)
//   4. Pasaport doğrulanıyor (token verify)
//   5. Geçebilirsin deniliyor (next())
//
// JWT'nin yapısı (3 parçadan oluşur, nokta ile ayrılır):
//   eyJhbGciOiJIUzI1NiJ9.eyJpZCI6IjEyMyIsImVtYWlsIjoiYUBiLmNvbSJ9.imza
//   ┃                    ┃                                           ┃
//   ┣━ HEADER            ┣━ PAYLOAD (veri)                          ┣━ SIGNATURE (imza)
//   ┃  (algoritma bilgisi)┃  (kullanıcı id, email, roller)           ┃  (gizli anahtar ile)
//
// NASIL ÇALIŞIR?
// ──────────────
// 1. Kullanıcı login olur → Sunucu JWT oluşturur → Kullanıcıya verir
// 2. Kullanıcı her istekte JWT'yi header'da gönderir:
//    Authorization: Bearer eyJhbGciOiJIUzI1NiJ9...
// 3. Sunucu JWT'yi doğrular → Geçerli ise işlemi yapar
//
// ROL ve YETKİ SİSTEMİ
// ────────────────────
//   Kullanıcı → Rol(ler) → Yetki(ler)
//
//   Örnek:
//   Ahmet → "developer" rolü → ["service:create", "service:execute", "service:read"]
//   Mehmet → "viewer" rolü  → ["service:read", "service:execute"]
//   Admin  → "admin" rolü   → ["*"] (tüm yetkiler)
// ============================================================

import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import prisma from '../database/prisma.js';
import config from '../config/index.js';
import { sendError } from '../utils/response.js';
import { logger } from '../utils/logger.js';

// ─────────────────────────────────────────────
// TypeScript Tip Tanımları
// ─────────────────────────────────────────────
// Express'in Request objesine "user" alanı eklemek için
// TypeScript'e bu alanın var olduğunu söylememiz gerekir.

/**
 * JWT payload'ında taşınan kullanıcı bilgileri
 *
 * Token'ın içinde minimum bilgi taşınır:
 *   - userId: Veritabanından kullanıcıyı bulmak için
 *   - userCode: Log ve debug amaçlı (hızlı kimlik tespiti)
 */
export interface JwtPayload {
  userId: string;
  userCode: string;
}

/**
 * Auth middleware'i sonrası req.user'da bulunan kullanıcı bilgileri
 *
 * Bu bilgiler her istekte veritabanından taze çekilir.
 * Neden? Çünkü kullanıcının yetkileri token oluşturulduktan sonra değişmiş olabilir.
 */
export interface AuthUser {
  id: string;
  userCode: string;
  email: string | null;
  fullName: string;
  permissions: string[];  // ["service:create", "service:execute", ...]
  roles: string[];        // ["admin", "developer", ...]
}

// Express Request tipine user alanı ekle
declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

// ─────────────────────────────────────────────
// AUTH MIDDLEWARE
// ─────────────────────────────────────────────

/**
 * Kimlik doğrulama middleware'i
 *
 * Her korumalı endpoint'in başında çalışır.
 * Token'ı kontrol eder, kullanıcıyı bulur, yetkilerini yükler.
 *
 * KULLANIM:
 * ────────
 * router.get('/users', authenticate, (req, res) => {
 *   console.log(req.user) // { id: '...', email: '...', permissions: [...] }
 * })
 */
export async function authenticate(req: Request, res: Response, next: NextFunction) {
  try {
    // 1. Token'ı header'dan al
    // Format: "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9..."
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return sendError(res, 'Erişim token\'ı gerekli. Header: Authorization: Bearer <token>', 401, 'NO_TOKEN');
    }

    // "Bearer " kısmını çıkar, sadece token'ı al
    const token = authHeader.split(' ')[1];

    // 2. Token'ı doğrula
    // jwt.verify() token'ın imzasını kontrol eder.
    // Eğer token değiştirilmişse veya süresi dolmuşsa hata fırlatır.
    const decoded = jwt.verify(token, config.jwt.secret) as JwtPayload;

    // 3. Kullanıcıyı veritabanından bul
    // Token geçerli olsa bile kullanıcı silinmiş veya deaktif edilmiş olabilir
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      include: {
        // Kullanıcının rollerini ve her rolün yetkilerini de getir
        // Bu SQL'de JOIN gibi düşün:
        // SELECT * FROM User
        // JOIN UserRole ON ...
        // JOIN Role ON ...
        // JOIN RolePermission ON ...
        // JOIN Permission ON ...
        userRoles: {
          include: {
            role: {
              include: {
                rolePermissions: {
                  include: {
                    permission: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    // 4. Kullanıcı kontrolü
    if (!user) {
      return sendError(res, 'Kullanıcı bulunamadı', 401, 'USER_NOT_FOUND');
    }

    if (!user.isActive) {
      return sendError(res, 'Hesabınız deaktif edilmiş', 401, 'ACCOUNT_DISABLED');
    }

    // 5. Yetkileri düz bir listeye çevir
    // user.userRoles[0].role.rolePermissions[0].permission.code
    // şeklinde iç içe geçmiş yapıyı düzleştiriyoruz
    const permissions = new Set<string>();
    const roles: string[] = [];

    for (const userRole of user.userRoles) {
      if (userRole.role.isActive) {
        roles.push(userRole.role.name);

        for (const rp of userRole.role.rolePermissions) {
          permissions.add(rp.permission.code);
        }
      }
    }

    // 6. Kullanıcı bilgilerini request'e ekle
    // Bundan sonraki tüm middleware ve controller'lar req.user'a erişebilir
    req.user = {
      id: user.id,
      userCode: user.userCode,
      email: user.email,
      fullName: user.fullName,
      permissions: Array.from(permissions),
      roles,
    };

    // 7. Sonraki adıma geç
    next();
  } catch (error: any) {
    // JWT hataları
    if (error.name === 'JsonWebTokenError') {
      return sendError(res, 'Geçersiz token', 401, 'INVALID_TOKEN');
    }
    if (error.name === 'TokenExpiredError') {
      return sendError(res, 'Token süresi dolmuş. Lütfen tekrar giriş yapın.', 401, 'TOKEN_EXPIRED');
    }

    logger.error('Auth middleware hatası', { error: error.message });
    return sendError(res, 'Kimlik doğrulama hatası', 500, 'AUTH_ERROR');
  }
}

// ─────────────────────────────────────────────
// YETKİ KONTROL MIDDLEWARE'İ
// ─────────────────────────────────────────────

/**
 * Yetki kontrol middleware'i oluşturur (Higher-Order Function)
 *
 * Higher-Order Function nedir?
 * ───────────────────────────
 * Fonksiyon dönen fonksiyon. Neden? Çünkü middleware'e parametre geçmek istiyoruz.
 *
 * Express middleware imzası: (req, res, next) - parametre geçemezsin.
 * Ama fonksiyon dönen fonksiyon yaparsak:
 *   requirePermission('service:create') → (req, res, next) fonksiyonu döner
 *
 * KULLANIM:
 * ────────
 * // Tek yetki kontrolü
 * router.post('/services', authenticate, requirePermission('service:create'), controller)
 *
 * // Birden fazla yetki (hepsine sahip olmalı)
 * router.delete('/services/:id', authenticate, requirePermission('service:delete', 'service:manage'), controller)
 */
export function requirePermission(...requiredPermissions: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    // authenticate middleware'i çalışmamışsa user olmaz
    if (!req.user) {
      return sendError(res, 'Önce kimlik doğrulaması yapılmalı', 401, 'NOT_AUTHENTICATED');
    }

    // Admin her şeye erişebilir
    if (req.user.roles.includes('admin')) {
      return next();
    }

    // Gerekli yetkilerin hepsine sahip mi?
    const hasAllPermissions = requiredPermissions.every(
      (perm) => req.user!.permissions.includes(perm)
    );

    if (!hasAllPermissions) {
      logger.warn('Yetkisiz erişim denemesi', {
        context: 'auth',
        userId: req.user.id,
        userCode: req.user.userCode,
        required: requiredPermissions,
        has: req.user.permissions,
        path: req.path,
      });

      return sendError(
        res,
        `Bu işlem için gerekli yetki(ler): ${requiredPermissions.join(', ')}`,
        403,
        'INSUFFICIENT_PERMISSION'
      );
    }

    next();
  };
}
