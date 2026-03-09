// ============================================================
// ROL VE YETKİ YÖNETİMİ CONTROLLER
// ============================================================
//
// ROL SİSTEMİ NASIL ÇALIŞIR?
// ──────────────────────────
// Yetkilendirme 3 katmanlıdır:
//
//   Kullanıcı → Rol(ler) → Yetki(ler)
//
//   Örnek:
//   ┌──────────┐     ┌───────────┐     ┌─────────────────┐
//   │ Ahmet    │────▶│ developer │────▶│ service:create  │
//   │          │     │           │────▶│ service:execute │
//   │          │     │           │────▶│ service:read    │
//   └──────────┘     └───────────┘     └─────────────────┘
//
//   ┌──────────┐     ┌───────────┐     ┌─────────────────┐
//   │ Admin    │────▶│ admin     │────▶│ TÜM YETKİLER   │
//   └──────────┘     └───────────┘     └─────────────────┘
//
// Bu yapıya RBAC (Role-Based Access Control) denir.
// RBAC'ın avantajı: 100 kullanıcıya tek tek yetki vermek yerine,
// bir "developer" rolü oluşturup hepsine bu rolü atarsın.
// Yetki eklemek/çıkarmak istersen sadece rolü güncelle → herkes etkilenir.
//
// CONTROLLER İŞLEMLERİ:
// ─────────────────────
//   POST   /api/roles                    → Yeni rol oluştur
//   GET    /api/roles                    → Tüm rolleri listele
//   GET    /api/roles/:id                → Rol detayı
//   PUT    /api/roles/:id                → Rol güncelle
//   DELETE /api/roles/:id                → Rol sil
//   PUT    /api/roles/:id/permissions    → Rol yetkilerini güncelle
//   GET    /api/roles/permissions/all    → Tüm yetkileri listele
//
// ============================================================

import { Request, Response, NextFunction } from 'express';
import prisma from '../../database/prisma.js';
import { sendSuccess, sendList, sendError } from '../../utils/response.js';
import { logger } from '../../utils/logger.js';
import { writeAuditLog } from '../../utils/auditLog.js';

/**
 * Rolleri listele
 * GET /api/roles
 *
 * Tüm rolleri yetkileriy ile birlikte döner.
 * _count ile her role sahip kaç kullanıcı olduğunu da döner.
 * Frontend'de "Roller" tablosunu doldurmak için kullanılır.
 */
export async function listRoles(req: Request, res: Response, next: NextFunction) {
  try {
    const roles = await prisma.role.findMany({
      include: {
        rolePermissions: {
          include: { permission: true },
        },
        // _count: Prisma'nın "saymadan döndür" özelliği
        // SQL karşılığı: SELECT *, (SELECT COUNT(*) FROM UserRole WHERE roleId = Role.id) AS userCount
        _count: { select: { userRoles: true } },
      },
      orderBy: { name: 'asc' },
    });

    return sendSuccess(res, roles);
  } catch (error) {
    next(error);
  }
}

/**
 * Yeni rol oluştur
 * POST /api/roles
 * Body: { name: "developer", description: "Geliştirici rolü", permissionIds: ["perm-1", "perm-2"] }
 *
 * İŞLEM AKIŞI:
 * ────────────
 * 1. İsimde validasyon yap (boş olamaz)
 * 2. Rolü oluştur (lowercase, trim)
 * 3. permissionIds varsa yetkileri ata
 * 4. Audit log yaz (kim oluşturdu, ne oluşturdu)
 * 5. Yanıt dön
 */
export async function createRole(req: Request, res: Response, next: NextFunction) {
  try {
    const { name, description, permissionIds } = req.body;

    if (!name) {
      return sendError(res, 'Rol adı zorunludur', 400);
    }

    const role = await prisma.role.create({
      data: {
        name: name.toLowerCase().trim(),
        description,
        rolePermissions: permissionIds?.length > 0
          ? {
              create: permissionIds.map((permissionId: string) => ({
                permissionId,
              })),
            }
          : undefined,
      },
      include: {
        rolePermissions: {
          include: { permission: true },
        },
      },
    });

    logger.info(`Yeni rol oluşturuldu: ${role.name}`, {
      context: 'roles',
      createdBy: req.user?.userCode,
    });

    // Audit log: Rol oluşturma kaydı
    await writeAuditLog({
      userId: req.user?.id,
      userCode: req.user?.userCode,
      action: 'CREATE',
      entity: 'Role',
      entityId: role.id,
      newData: { name: role.name, description: role.description },
      description: `Yeni rol oluşturuldu: ${role.name} (oluşturan: ${req.user?.userCode})`,
      req,
    });

    return sendSuccess(res, role, 'Rol oluşturuldu', 201);
  } catch (error) {
    next(error);
  }
}

/**
 * Rol detayı
 * GET /api/roles/:id
 *
 * Rolün tüm bilgilerini, yetkilerini ve bu role sahip
 * kullanıcıların listesini döner.
 */
export async function getRole(req: Request, res: Response, next: NextFunction) {
  try {
    const role = await prisma.role.findUnique({
      where: { id: req.params.id },
      include: {
        rolePermissions: {
          include: { permission: true },
        },
        userRoles: {
          include: {
            user: {
              select: { id: true, userCode: true, email: true, fullName: true },
            },
          },
        },
      },
    });

    if (!role) {
      return sendError(res, 'Rol bulunamadı', 404);
    }

    return sendSuccess(res, role);
  } catch (error) {
    next(error);
  }
}

/**
 * Rol güncelle
 * PUT /api/roles/:id
 * Body: { name: "yeni-ad", description: "yeni açıklama", isActive: false }
 *
 * Güncelleme öncesi eski değerleri alır ve audit log'a yazar.
 * Böylece "bu rolü kim değiştirdi, eski adı neydi?" sorusu cevaplanır.
 */
export async function updateRole(req: Request, res: Response, next: NextFunction) {
  try {
    const { name, description, isActive } = req.body;

    // ─── Güncelleme öncesi eski veriyi al (audit log için) ───
    const oldRole = await prisma.role.findUnique({
      where: { id: req.params.id },
      select: { id: true, name: true, description: true, isActive: true },
    });

    if (!oldRole) {
      return sendError(res, 'Rol bulunamadı', 404);
    }

    const role = await prisma.role.update({
      where: { id: req.params.id },
      data: {
        ...(name !== undefined && { name: name.toLowerCase().trim() }),
        ...(description !== undefined && { description }),
        ...(isActive !== undefined && { isActive }),
      },
    });

    logger.info(`Rol güncellendi: ${role.name}`, {
      context: 'roles',
      updatedBy: req.user?.userCode,
    });

    // Audit log: Güncelleme öncesi/sonrası karşılaştır
    await writeAuditLog({
      userId: req.user?.id,
      userCode: req.user?.userCode,
      action: 'UPDATE',
      entity: 'Role',
      entityId: role.id,
      oldData: oldRole,
      newData: role,
      description: `Rol güncellendi: ${role.name} (güncelleyen: ${req.user?.userCode})`,
      req,
    });

    return sendSuccess(res, role, 'Rol güncellendi');
  } catch (error) {
    next(error);
  }
}

/**
 * Rol sil
 * DELETE /api/roles/:id
 *
 * DİKKAT: "admin" rolü SİLİNEMEZ!
 * Neden? Çünkü admin rolü sistemin temel rolüdür.
 * Silinirse kimse yönetim paneline erişemez ve sistem kilitlenir.
 *
 * Cascade (Zincirleme) Silme:
 * ──────────────────────────
 * Prisma şemasında "onDelete: Cascade" tanımladık.
 * Rol silindiğinde, o role ait UserRole ve RolePermission kayıtları
 * da otomatik silinir. Bu, "yetim kayıt" (orphan record) oluşmasını önler.
 */
export async function deleteRole(req: Request, res: Response, next: NextFunction) {
  try {
    // admin rolü silinemez — güvenlik önlemi
    const role = await prisma.role.findUnique({ where: { id: req.params.id } });
    if (!role) {
      return sendError(res, 'Rol bulunamadı', 404);
    }
    if (role.name === 'admin') {
      return sendError(res, 'Admin rolü silinemez', 400, 'PROTECTED_ROLE');
    }

    await prisma.role.delete({ where: { id: req.params.id } });

    logger.info(`Rol silindi: ${role.name}`, {
      context: 'roles',
      deletedBy: req.user?.userCode,
    });

    // Audit log: Rol silme kaydı (silinen rolün tüm bilgisi saklanır)
    await writeAuditLog({
      userId: req.user?.id,
      userCode: req.user?.userCode,
      action: 'DELETE',
      entity: 'Role',
      entityId: role.id,
      oldData: role,
      description: `Rol silindi: ${role.name} (silen: ${req.user?.userCode})`,
      req,
    });

    return sendSuccess(res, null, 'Rol silindi');
  } catch (error) {
    next(error);
  }
}

/**
 * Rolün yetkilerini güncelle
 * PUT /api/roles/:id/permissions
 * Body: { permissionIds: ["perm-1", "perm-2"] }
 *
 * Transaction (İşlem Grubu) nedir?
 * ─────────────────────────────────
 * Birden fazla veritabanı işlemini TEK BİR ADIM olarak çalıştırır.
 * Ya HEPSI başarılı olur, ya HİÇBİRİ uygulanmaz (rollback).
 *
 * Neden gerekli?
 * Diyelim ki mevcut yetkileri sildin ama yenilerini eklerken hata oluştu.
 * Transaction olmadan: Eski yetkiler silinmiş, yenileri eklenmemiş → BOZUK DURUM!
 * Transaction ile: Hata oluşursa tüm işlem geri alınır → eski yetkilere dönülür.
 */
export async function updateRolePermissions(req: Request, res: Response, next: NextFunction) {
  try {
    const { permissionIds } = req.body;

    if (!Array.isArray(permissionIds)) {
      return sendError(res, 'permissionIds bir dizi olmalıdır', 400);
    }

    // Eski yetkileri kaydet (audit log için)
    const oldPermissions = await prisma.rolePermission.findMany({
      where: { roleId: req.params.id },
      include: { permission: true },
    });

    // Transaction: mevcut yetkileri sil, yenilerini ekle — atomik işlem
    await prisma.$transaction([
      prisma.rolePermission.deleteMany({ where: { roleId: req.params.id } }),
      ...permissionIds.map((permissionId: string) =>
        prisma.rolePermission.create({
          data: { roleId: req.params.id, permissionId },
        })
      ),
    ]);

    const role = await prisma.role.findUnique({
      where: { id: req.params.id },
      include: {
        rolePermissions: { include: { permission: true } },
      },
    });

    logger.info(`Rol yetkileri güncellendi: ${role?.name}`, {
      context: 'roles',
      updatedBy: req.user?.userCode,
    });

    // Audit log: Yetki değişikliği kaydı
    await writeAuditLog({
      userId: req.user?.id,
      userCode: req.user?.userCode,
      action: 'PERMISSION_CHANGE',
      entity: 'Role',
      entityId: req.params.id,
      oldData: {
        permissions: oldPermissions.map((p) => p.permission.code),
      },
      newData: {
        permissions: role?.rolePermissions.map((p) => p.permission.code) || [],
      },
      description: `Rol yetkileri güncellendi: ${role?.name} (güncelleyen: ${req.user?.userCode})`,
      req,
    });

    return sendSuccess(res, role, 'Yetkiler güncellendi');
  } catch (error) {
    next(error);
  }
}

/**
 * Tüm yetkileri listele (gruplu)
 * GET /api/roles/permissions/all
 *
 * Frontend'de "rol oluştururken yetki seçme" ekranında kullanılır.
 *
 * Yanıt formatı:
 * {
 *   permissions: [...tüm yetkiler...],
 *   grouped: {
 *     "user": [user:read, user:create, ...],
 *     "service": [service:read, service:create, ...],
 *     "log": [log:read],
 *     "excel": [excel:upload, excel:delete]
 *   }
 * }
 *
 * reduce() ile gruplama nedir?
 * ────────────────────────────
 * Bir diziyi iteratif olarak tek bir değere "indirger".
 *
 * Örnek:
 *   [
 *     {code: "user:read", group: "user"},
 *     {code: "service:read", group: "service"},
 *     {code: "user:create", group: "user"},
 *   ]
 *   → reduce ile →
 *   {
 *     "user": [{code: "user:read"}, {code: "user:create"}],
 *     "service": [{code: "service:read"}]
 *   }
 */
export async function listPermissions(req: Request, res: Response, next: NextFunction) {
  try {
    const permissions = await prisma.permission.findMany({
      orderBy: [{ group: 'asc' }, { code: 'asc' }],
    });

    // Grupla: { "service": [...], "user": [...] }
    const grouped = permissions.reduce((acc: Record<string, any[]>, perm) => {
      if (!acc[perm.group]) acc[perm.group] = [];
      acc[perm.group].push(perm);
      return acc;
    }, {});

    return sendSuccess(res, { permissions, grouped });
  } catch (error) {
    next(error);
  }
}
