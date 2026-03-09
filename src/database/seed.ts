// ============================================================
// VERİTABANI SEED (TOHUM) DOSYASI
// ============================================================
//
// SEED NEDİR?
// ───────────
// Tohum ekmek gibi düşün. Boş bir veritabanına ilk verileri ekler:
//   - Admin kullanıcı
//   - Varsayılan roller
//   - Tüm yetkiler
//
// Bu dosya sadece BİR KERE çalıştırılır: npm run db:seed
// ============================================================

import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Seed başlıyor...\n');

  // ─── 1. YETKİLERİ OLUŞTUR ───
  console.log('📋 Yetkiler oluşturuluyor...');

  const permissionData = [
    // Kullanıcı yetkileri
    { code: 'user:read', name: 'Kullanıcı Görüntüleme', group: 'user', description: 'Kullanıcıları listeleme ve detay görme' },
    { code: 'user:create', name: 'Kullanıcı Oluşturma', group: 'user', description: 'Yeni kullanıcı ekleme' },
    { code: 'user:update', name: 'Kullanıcı Güncelleme', group: 'user', description: 'Kullanıcı bilgilerini düzenleme' },
    { code: 'user:delete', name: 'Kullanıcı Silme', group: 'user', description: 'Kullanıcıyı deaktif etme' },

    // Rol yetkileri
    { code: 'role:read', name: 'Rol Görüntüleme', group: 'role', description: 'Rolleri listeleme' },
    { code: 'role:create', name: 'Rol Oluşturma', group: 'role', description: 'Yeni rol ekleme' },
    { code: 'role:update', name: 'Rol Güncelleme', group: 'role', description: 'Rol ve yetkilerini düzenleme' },
    { code: 'role:delete', name: 'Rol Silme', group: 'role', description: 'Rol silme' },

    // Servis yetkileri
    { code: 'service:read', name: 'Servis Görüntüleme', group: 'service', description: 'Servis tanımlarını listeleme' },
    { code: 'service:create', name: 'Servis Oluşturma', group: 'service', description: 'Yeni servis tanımı ekleme' },
    { code: 'service:update', name: 'Servis Güncelleme', group: 'service', description: 'Servis tanımını düzenleme' },
    { code: 'service:delete', name: 'Servis Silme', group: 'service', description: 'Servis tanımını silme' },
    { code: 'service:execute', name: 'Servis Çalıştırma', group: 'service', description: 'Servisi test etme ve çalıştırma' },

    // Log yetkileri
    { code: 'log:read', name: 'Log Görüntüleme', group: 'log', description: 'Logları görüntüleme' },

    // Excel yetkileri
    { code: 'excel:upload', name: 'Excel Şablon Yükleme', group: 'excel', description: 'Excel şablonu yükleme' },
    { code: 'excel:delete', name: 'Excel Şablon Silme', group: 'excel', description: 'Excel şablonunu silme' },
  ];

  const permissions = [];
  for (const perm of permissionData) {
    const p = await prisma.permission.upsert({
      where: { code: perm.code },
      update: perm,
      create: perm,
    });
    permissions.push(p);
    console.log(`  ✓ ${perm.code}`);
  }

  // ─── 2. ROLLERİ OLUŞTUR ───
  console.log('\n👥 Roller oluşturuluyor...');

  // Admin rolü - tüm yetkiler
  const adminRole = await prisma.role.upsert({
    where: { name: 'admin' },
    update: { description: 'Tam yetkili yönetici' },
    create: {
      name: 'admin',
      description: 'Tam yetkili yönetici - tüm işlemlere erişim',
    },
  });
  console.log(`  ✓ admin rolü`);

  // Admin rolüne tüm yetkileri ata
  await prisma.rolePermission.deleteMany({ where: { roleId: adminRole.id } });
  for (const perm of permissions) {
    await prisma.rolePermission.create({
      data: { roleId: adminRole.id, permissionId: perm.id },
    });
  }

  // Developer rolü - servis ve log yetkileri
  const devRole = await prisma.role.upsert({
    where: { name: 'developer' },
    update: { description: 'Geliştirici - servis oluşturma ve çalıştırma' },
    create: {
      name: 'developer',
      description: 'Geliştirici - servis oluşturma, düzenleme ve çalıştırma',
    },
  });
  console.log(`  ✓ developer rolü`);

  // Developer yetkileri
  const devPerms = permissions.filter((p) =>
    ['service:read', 'service:create', 'service:update', 'service:execute',
     'log:read', 'excel:upload'].includes(p.code)
  );
  await prisma.rolePermission.deleteMany({ where: { roleId: devRole.id } });
  for (const perm of devPerms) {
    await prisma.rolePermission.create({
      data: { roleId: devRole.id, permissionId: perm.id },
    });
  }

  // Viewer rolü - sadece okuma
  const viewerRole = await prisma.role.upsert({
    where: { name: 'viewer' },
    update: { description: 'Görüntüleyici - sadece okuma yetkisi' },
    create: {
      name: 'viewer',
      description: 'Görüntüleyici - sadece servisleri çalıştırma ve logları görme',
    },
  });
  console.log(`  ✓ viewer rolü`);

  const viewerPerms = permissions.filter((p) =>
    ['service:read', 'service:execute', 'log:read'].includes(p.code)
  );
  await prisma.rolePermission.deleteMany({ where: { roleId: viewerRole.id } });
  for (const perm of viewerPerms) {
    await prisma.rolePermission.create({
      data: { roleId: viewerRole.id, permissionId: perm.id },
    });
  }

  // ─── 3. ADMİN KULLANICI OLUŞTUR ───
  console.log('\n👤 Admin kullanıcı oluşturuluyor...');

  const adminPassword = await bcrypt.hash('admin123', 10);
  const adminUser = await prisma.user.upsert({
    where: { userCode: 'admin' },
    update: {},
    create: {
      userCode: 'admin',
      email: 'admin@aygun.com',
      password: adminPassword,
      fullName: 'Sistem Yöneticisi',
    },
  });

  // Admin rolünü ata
  await prisma.userRole.deleteMany({ where: { userId: adminUser.id } });
  await prisma.userRole.create({
    data: { userId: adminUser.id, roleId: adminRole.id },
  });

  console.log(`  ✓ Kullanıcı Kodu: admin / Şifre: admin123 (email: admin@aygun.com)`);

  // ─── ÖZET ───
  console.log('\n' + '='.repeat(50));
  console.log('🎉 Seed tamamlandı!');
  console.log('='.repeat(50));
  console.log(`  Yetkiler: ${permissions.length}`);
  console.log(`  Roller:   3 (admin, developer, viewer)`);
  console.log(`  Kullanıcı: admin / admin123`);
  console.log('='.repeat(50));
}

main()
  .catch((e) => {
    console.error('❌ Seed hatası:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
