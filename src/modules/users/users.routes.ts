import { Router } from 'express';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import * as ctrl from './users.controller.js';

const router = Router();

// Tüm route'lar auth gerektirir
router.use(authenticate);

router.get('/', requirePermission('user:read'), ctrl.listUsers);
router.get('/:id', requirePermission('user:read'), ctrl.getUser);
router.put('/:id', requirePermission('user:update'), ctrl.updateUser);
router.delete('/:id', requirePermission('user:delete'), ctrl.deleteUser);
router.put('/:id/roles', requirePermission('user:update'), ctrl.updateUserRoles);

export default router;
