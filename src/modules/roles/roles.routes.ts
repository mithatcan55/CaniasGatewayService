import { Router } from 'express';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import * as ctrl from './roles.controller.js';

const router = Router();
router.use(authenticate);

// Roller
router.get('/', requirePermission('role:read'), ctrl.listRoles);
router.post('/', requirePermission('role:create'), ctrl.createRole);
router.get('/:id', requirePermission('role:read'), ctrl.getRole);
router.put('/:id', requirePermission('role:update'), ctrl.updateRole);
router.delete('/:id', requirePermission('role:delete'), ctrl.deleteRole);
router.put('/:id/permissions', requirePermission('role:update'), ctrl.updateRolePermissions);

// Yetkiler
router.get('/permissions/all', requirePermission('role:read'), ctrl.listPermissions);

export default router;
