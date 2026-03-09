import { Router } from 'express';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import * as ctrl from './services.controller.js';

const router = Router();
router.use(authenticate);

// Servis tanımları CRUD
router.get('/', requirePermission('service:read'), ctrl.listServices);
router.post('/', requirePermission('service:create'), ctrl.createService);
router.get('/:id', requirePermission('service:read'), ctrl.getService);
router.put('/:id', requirePermission('service:update'), ctrl.updateService);
router.delete('/:id', requirePermission('service:delete'), ctrl.deleteService);

// SQL doğrulama (editörden yazarken canlı kontrol)
router.post('/validate-sql', requirePermission('service:create'), ctrl.validateSql);

// Test çalıştır (editörde "Test Et" butonu)
router.post('/:id/test', requirePermission('service:execute'), ctrl.testService);

// Versiyon geçmişi
router.get('/:id/versions', requirePermission('service:read'), ctrl.getVersions);

export default router;
