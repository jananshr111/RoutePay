export const ROLES = Object.freeze(['OWNER', 'OPERATIONS', 'DRIVER', 'VIEWER']);
export const VIEWER_PERMISSIONS = Object.freeze(['OPERATIONS_READ', 'PAYROLL_READ', 'FINANCIAL_READ', 'CONFIG_READ', 'AUDIT_READ']);

// UI hints only. The API checks the account and its current grants on every request.
const MATRIX = Object.freeze({
  cyclesRead: { roles: ['OWNER', 'OPERATIONS'], grants: ['OPERATIONS_READ', 'PAYROLL_READ', 'FINANCIAL_READ'] },
  staffingRead: { roles: ['OWNER', 'OPERATIONS'], grants: ['OPERATIONS_READ'] },
  operationsRead: { roles: ['OWNER', 'OPERATIONS'], grants: ['OPERATIONS_READ'] },
  operationsWrite: { roles: ['OWNER', 'OPERATIONS'] },
  driversRead: { roles: ['OWNER', 'OPERATIONS'], grants: ['OPERATIONS_READ'] },
  driversWrite: { roles: ['OWNER'] },
  configRead: { roles: ['OWNER', 'OPERATIONS'], grants: ['CONFIG_READ'] },
  financeRead: { roles: ['OWNER'], grants: ['FINANCIAL_READ'] },
  payrollRead: { roles: ['OWNER'], grants: ['PAYROLL_READ'] },
  auditRead: { roles: ['OWNER'], grants: ['AUDIT_READ'] },
  payrollCalculate: { roles: ['OWNER', 'OPERATIONS'] },
  payrollSubmit: { roles: ['OWNER', 'OPERATIONS'] },
  payrollApprove: { roles: ['OWNER'] },
  payrollAdjust: { roles: ['OWNER'] },
  owner: { roles: ['OWNER'] },
  exceptionResolve: { roles: ['OWNER', 'OPERATIONS'] },
  driverSelf: { roles: ['DRIVER'] },
});
export const CAPABILITIES = Object.freeze(Object.keys(MATRIX));
export function can(user, capability) {
  if (!user || user.isActive === false || !ROLES.includes(user.role)) return false;
  const rule = MATRIX[capability];
  if (!rule) return false;
  return rule.roles.includes(user.role) || (user.role === 'VIEWER' && (rule.grants || []).some(grant => user.permissions?.includes(grant)));
}
