// ============================================================
// KULLANICI YÖNETİM CONTROLLER
// ============================================================
//
// CRUD İşlemleri:
//   C = Create (Oluştur) → auth/register'da yapıldı
//   R = Read   (Oku)     → listUsers, getUser
//   U = Update (Güncelle) → updateUser
//   D = Delete (Sil)     → deleteUser
// ============================================================

import { Request, Response, NextFunction } from 'express';
import prisma from '../../database/prisma.js';
import { sendSuccess, sendList, sendError } from '../../utils/response.js';
import { logger } from '../../utils/logger.js';
import { writeAuditLog } from '../../utils/auditLog.js';

/**
 * Kullanıcıları listele (pagination destekli)
 * GET /api/users?page=1&limit=10&search=ahmet
 *
 * PAGINATION (Sayfalama) NEDİR?
 * ─────────────────────────────
 * 10.000 kullanıcı varsa hepsini tek seferde göndermek:
 *   - Sunucuyu yorar
 *   - Ağı tıkar
 *   - Frontend kasılır
 *
 * Sayfalama ile 10'ar 10'ar göndeririz:
 *   Sayfa 1: 1-10 arası
 *   Sayfa 2: 11-20 arası
 *   ...
 *
 * skip = (page - 1) * limit
 *   Sayfa 1: skip=0,  limit=10 → ilk 10 kayıt
 *   Sayfa 2: skip=10, limit=10 → 11-20 arası
 *   Sayfa 3: skip=20, limit=10 → 21-30 arası
 */
export async function listUsers(req: Request, res: Response, next: NextFunction) {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 10;
    const search = req.query.search as string;
    const skip = (page - 1) * limit;

    // Arama filtresi: userCode, email veya fullName'de arama
    const where = search
      ? {
          OR: [
            { userCode: { contains: search } },
            { email: { contains: search } },
            { fullName: { contains: search } },
          ],
        }
      : {};

    // Paralel sorgular: hem veriyi hem toplam sayıyı aynı anda al
    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          userCode: true,
          email: true,
          fullName: true,
          isActive: true,
          createdAt: true,
          updatedAt: true,
          userRoles: {
            include: { role: true },
          },
        },
      }),
      prisma.user.count({ where }),
    ]);

    return sendList(res, users, total, page, limit);
  } catch (error) {
    next(error);
  }
}

/**
 * Tekil kullanıcı detayı
 * GET /api/users/:id
 */
export async function getUser(req: Request, res: Response, next: NextFunction) {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        userCode: true,
        email: true,
        fullName: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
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

    if (!user) {
      return sendError(res, 'Kullanıcı bulunamadı', 404);
    }

    return sendSuccess(res, user);
  } catch (error) {
    next(error);
  }
}

/**
 * Kullanıcı güncelle
 * PUT /api/users/:id
 * Body: { fullName: "Yeni Ad", isActive: false }
 */
export async function updateUser(req: Request, res: Response, next: NextFunction) {
  try {
    const { fullName, isActive, email } = req.body;

    // ─── Güncelleme öncesi eski veriyi al (audit log için) ───
    // Neden? Çünkü "ne değişti?" sorusuna cevap vermek için
    // güncelleme öncesindeki veriyi bilmemiz gerekir.
    const oldUser = await prisma.user.findUnique({
      where: { id: req.params.id },
      select: { id: true, userCode: true, email: true, fullName: true, isActive: true },
    });

    if (!oldUser) {
      return sendError(res, 'Kullanıcı bulunamadı', 404);
    }

    const user = await prisma.user.update({
      where: { id: req.params.id },
      data: {
        ...(fullName !== undefined && { fullName }),
        ...(isActive !== undefined && { isActive }),
        ...(email !== undefined && { email: email.toLowerCase().trim() }),
      },
      select: {
        id: true,
        userCode: true,
        email: true,
        fullName: true,
        isActive: true,
        updatedAt: true,
      },
    });

    logger.info(`Kullanıcı güncellendi: ${user.userCode}`, {
      context: 'users',
      updatedBy: req.user?.userCode,
    });

    // Audit log: Güncelleme öncesi/sonrası karşılaştır
    await writeAuditLog({
      userId: req.user?.id,
      userCode: req.user?.userCode,
      action: 'UPDATE',
      entity: 'User',
      entityId: user.id,
      oldData: oldUser,
      newData: user,
      description: `Kullanıcı güncellendi: ${user.userCode} (güncelleyen: ${req.user?.userCode})`,
      req,
    });

    return sendSuccess(res, user, 'Kullanıcı güncellendi');
  } catch (error) {
    next(error);
  }
}

/**
 * Kullanıcı sil (soft delete - deaktif et)
 * DELETE /api/users/:id
 *
 * SOFT DELETE vs HARD DELETE:
 * ──────────────────────────
 * Hard Delete: Kayıt veritabanından tamamen silinir. Geri alınamaz!
 * Soft Delete: Kayıt silinmez, isActive=false yapılır. Geri alınabilir.
 *
 * Biz Soft Delete kullanıyoruz çünkü:
 *   - Log kayıtları kullanıcıya referans verir
 *   - Yanlışlıkla silinen hesap geri açılabilir
 *   - Denetim izi (audit trail) korunur
 */
export async function deleteUser(req: Request, res: Response, next: NextFunction) {
  try {
    // Kendini silemezsin
    if (req.params.id === req.user?.id) {
      return sendError(res, 'Kendi hesabınızı silemezsiniz', 400, 'SELF_DELETE');
    }

    const user = await prisma.user.update({
      where: { id: req.params.id },
      data: { isActive: false },
    });

    logger.info(`Kullanıcı deaktif edildi: ${user.userCode}`, {
      context: 'users',
      deletedBy: req.user?.userCode,
    });

    // Audit log: Kullanıcı deaktif etme (soft delete)
    await writeAuditLog({
      userId: req.user?.id,
      userCode: req.user?.userCode,
      action: 'STATUS_CHANGE',
      entity: 'User',
      entityId: user.id,
      oldData: { isActive: true },
      newData: { isActive: false },
      description: `Kullanıcı deaktif edildi: ${user.userCode} (silen: ${req.user?.userCode})`,
      req,
    });

    return sendSuccess(res, null, 'Kullanıcı deaktif edildi');
  } catch (error) {
    next(error);
  }
}

/**
 * Kullanıcının rollerini güncelle
 * PUT /api/users/:id/roles
 * Body: { roleIds: ["role-id-1", "role-id-2"] }
 */
export async function updateUserRoles(req: Request, res: Response, next: NextFunction) {
  try {
    const { roleIds } = req.body;

    if (!Array.isArray(roleIds)) {
      return sendError(res, 'roleIds bir dizi olmalıdır', 400);
    }

    // Mevcut rolleri sil, yenilerini ekle (transaction ile)
    await prisma.$transaction([
      prisma.userRole.deleteMany({ where: { userId: req.params.id } }),
      ...roleIds.map((roleId: string) =>
        prisma.userRole.create({
          data: { userId: req.params.id, roleId },
        })
      ),
    ]);

    // Güncel kullanıcıyı rolleriyle döndür
    const user = await prisma.user.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        userCode: true,
        email: true,
        fullName: true,
        userRoles: { include: { role: true } },
      },
    });

    logger.info(`Kullanıcı rolleri güncellendi: ${user?.userCode}`, {
      context: 'users',
      newRoles: roleIds,
      updatedBy: req.user?.userCode,
    });

    // Audit log: Rol değişikliği
    await writeAuditLog({
      userId: req.user?.id,
      userCode: req.user?.userCode,
      action: 'PERMISSION_CHANGE',
      entity: 'UserRole',
      entityId: req.params.id,
      newData: { roleIds },
      description: `Kullanıcı rolleri güncellendi: ${user?.userCode} (güncelleyen: ${req.user?.userCode})`,
      req,
    });

    return sendSuccess(res, user, 'Roller güncellendi');
  } catch (error) {
    next(error);
  }
}
