// ============================================================
// AUTH ROUTE TANIMLARI
// ============================================================
//
// ROUTE NEDİR?
// ────────────
// Route = URL yolu + HTTP metodu + işleyici fonksiyon
//
// Gerçek hayat analojisi:
// Bir otelin resepsiyonunda tabelalar var:
//   "Havuz → Sağa dönün"      (GET /pool    → poolController)
//   "Restoran → İkinci kat"   (GET /restaurant → restaurantController)
//   "Oda kayıt → Resepsiyon"  (POST /checkin → checkinController)
//
// Route da aynı mantık:
//   POST /api/auth/login  → loginController (giriş yap)
//   POST /api/auth/register → registerController (kayıt ol)
//   GET  /api/auth/me     → meController (mevcut kullanıcı bilgisi)
//
// HTTP METOTLARI:
// ───────────────
//   GET    → Veri okuma (listeleme, detay görme)
//   POST   → Yeni veri oluşturma (kayıt, giriş)
//   PUT    → Mevcut veriyi tamamen güncelleme
//   PATCH  → Mevcut verinin bir kısmını güncelleme
//   DELETE → Veri silme
// ============================================================

import { Router } from 'express';
import { login, register, getMe, changePassword } from './auth.controller.js';
import { authenticate } from '../../middleware/auth.js';

const router = Router();

// ─── Genel (auth gerektirmeyen) ───
router.post('/login', login);           // Giriş yap

// ─── Korumalı (auth gerektiren) ───
router.post('/register', authenticate, register);    // Yeni kullanıcı oluştur (sadece yetkili)
router.get('/me', authenticate, getMe);               // Mevcut kullanıcı bilgisi
router.put('/change-password', authenticate, changePassword); // Şifre değiştir

export default router;
