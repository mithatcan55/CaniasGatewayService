// ============================================================
// DENETİM GÜNLÜĞÜ (AUDIT LOG) ROUTE'LARI
// ============================================================
//
// ROUTE'LAR VE ENDPOINT'LER:
// ──────────────────────────
//   GET /api/audit              → Logları listele (filtreli + sayfalı)
//   GET /api/audit/stats        → Dashboard istatistikleri
//   GET /api/audit/:id          → Tek log detayı
//   GET /api/audit/history/:entity/:entityId → Kayıt değişiklik geçmişi
//
// GÜVENLİK:
// ──────────
// Tüm endpoint'ler authentication (kimlik doğrulama) gerektirir.
// Ek olarak "log:read" yetkisi de gereklidir.
// Yani sadece yetkili kullanıcılar audit logları görebilir.
//
// ROUTE SIRASI ÖNEMLİ!
// ─────────────────────
// Express route'ları yukarıdan aşağıya eşleştirir.
// "/stats" ve "/history/:entity/:entityId" gibi spesifik route'lar
// "/:id" gibi genel route'lardan ÖNCE tanımlanmalıdır.
// Aksi halde "/stats" isteği ":id = stats" olarak eşleşir!
//
// ============================================================

import { Router } from 'express';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import * as ctrl from './audit.controller.js';

const router = Router();

// Tüm audit route'ları için auth zorunlu
router.use(authenticate);

// ─── Spesifik route'lar ÖNCE ───
// (":id" parametreli route'tan önce tanımla, yoksa "stats" kelimesi ":id" olarak eşleşir)
router.get('/stats', requirePermission('log:read'), ctrl.getAuditStats);
router.get('/history/:entity/:entityId', requirePermission('log:read'), ctrl.getEntityHistory);

// ─── Genel route'lar SONRA ───
router.get('/', requirePermission('log:read'), ctrl.listAuditLogs);
router.get('/:id', requirePermission('log:read'), ctrl.getAuditLog);

export default router;
