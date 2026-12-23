# Backend refactor file inventory

Compared against the saved pre-refactor source baseline. Generated for the 2026-12-06 backend handoff.

## Modified existing files

- `.env.example`
- `README.md`
- `docs/API.md`
- `docs/IMPLEMENTATION_PLAN.md`
- `docs/openapi.json`
- `examples/create-staff-user.json`
- `examples/payroll-adjustment.json`
- `package-lock.json`
- `package.json`
- `prisma/schema.prisma`
- `scripts/test-local.js`
- `src/app.js`
- `src/controllers/configController.js`
- `src/controllers/importController.js`
- `src/controllers/onRoadController.js`
- `src/controllers/payrollController.js`
- `src/controllers/stationController.js`
- `src/middleware/auth.js`
- `src/routes/configRoutes.js`
- `src/routes/managementRoutes.js`
- `src/routes/onRoadRoutes.js`
- `src/routes/payrollRoutes.js`
- `src/routes/staffingRoutes.js`
- `src/routes/stationRoutes.js`
- `src/services/authService.js`
- `src/services/importService.js`
- `src/services/onRoadIntegrationService.js`
- `src/services/ownerConfigService.js`
- `src/services/payrollCalculationEngine.js`
- `src/services/reportingService.js`
- `src/services/routePlanningStaffingEngine.js`
- `src/services/stationIntegrationService.js`
- `tests/migration.test.js`
- `tests/money.test.js`

## New files

- `docs/REFACTOR_SUMMARY.md`
- `docs/VERIFICATION.md`
- `examples/config-draft.json`
- `examples/config-publish.json`
- `examples/create-driver-user.json`
- `examples/create-finance-viewer.json`
- `examples/create-integration-credential.json`
- `examples/driver-claim.json`
- `examples/driver-results.json`
- `examples/route-authorization.json`
- `jest.config.js`
- `prisma/migrations/20261206000000_modular_rules/migration.sql`
- `src/controllers/managementController.js`
- `src/domain/permissions.js`
- `src/domain/rulesEngine.js`
- `src/middleware/integrationAuth.js`
- `src/modules/driver/controller.js`
- `src/modules/driver/repository.js`
- `src/modules/driver/routes.js`
- `src/modules/driver/service.js`
- `src/modules/integrations/controller.js`
- `src/modules/integrations/repository.js`
- `src/modules/integrations/routes.js`
- `src/modules/integrations/service.js`
- `src/repositories/configRepository.js`
- `src/repositories/importRepository.js`
- `src/repositories/managementRepository.js`
- `src/repositories/payrollRepository.js`
- `src/repositories/userRepository.js`
- `src/services/importWorkflowService.js`
- `src/services/managementService.js`
- `src/utils/audit.js`
- `tests/api/driver-flows.test.js`
- `tests/api/integration.test.js`
- `tests/api/rbac-audit-config.test.js`
- `tests/domain-rules.test.js`
- `tests/helpers/api.js`
- `tests/helpers/migrations.js`
- `tests/helpers/safety.js`
- `tests/modular-migration.test.js`
- `docs/CHANGE_INVENTORY.md` (this generated file)

## Removed or moved files

- `tests/integration.test.js`

The original tests/integration.test.js moved to tests/api/integration.test.js and was converted from node:test to Jest. Assertions were updated for four-role authorization; the prior integration cases are retained.

## Preservation and export exclusions

At the original backend checkpoint, all 31 frontend and historical-migration files tracked in that baseline retained identical SHA-256 hashes. Historical SQL migrations were not edited. The subsequent frontend inventory is in `FRONTEND_UPDATE.md`.

The backend-only export excludes the frontend, dependency folders, real environment files, Neon CLI state, neon.ts, bun.lock, logs and temporary files. Install dependencies with npm ci. The source workspace retains these excluded existing files.

The export adds FILE_SHA256.json, containing checksums of its source/documentation files. See VERIFICATION.md for completed checks and remaining staging work.
