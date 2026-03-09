// ============================================================
// PRİSMA CLIENT (Config Veritabanı Bağlantısı)
// ============================================================
//
// Bu dosya SQLite config veritabanına bağlantıyı yönetir.
// Kullanıcılar, roller, servis tanımları burada tutulur.
//
// SINGLETON PATTERN
// ─────────────────
// Prisma client'ı bir kez oluşturulur, her yerde aynı instance kullanılır.
//
// Neden?
// ─────
// Her import'ta yeni bir PrismaClient oluşturulsa:
//   - Her seferinde yeni veritabanı bağlantısı açılır
//   - Bellekte gereksiz yer kaplar
//   - Bağlantı limiti aşılabilir
//
// Singleton ile:
//   - Tek bir bağlantı var
//   - Tüm uygulama aynı client'ı kullanır
//   - Verimli ve güvenli
//
// ÖRNEK:
// ──────
// import prisma from './database/prisma.js'
// const users = await prisma.user.findMany()
// ============================================================

import { PrismaClient } from '@prisma/client';

// Global scope'da prisma'yı tanımla
// Bu sayede hot-reload (geliştirme sırasında otomatik yeniden başlatma) sırasında
// birden fazla PrismaClient oluşturulması engellenir
const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

// Eğer daha önce oluşturulmuşsa onu kullan, yoksa yeni oluştur
const prisma = globalForPrisma.prisma ?? new PrismaClient({
  // Log ayarları - geliştirme sırasında SQL sorgularını görmek istersin
  log: process.env.NODE_ENV === 'development'
    ? ['warn', 'error']  // Dev: uyarılar ve hatalar
    : ['error'],          // Production: sadece hatalar
});

// Geliştirme ortamında global'e ata (hot-reload koruması)
if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

export default prisma;
