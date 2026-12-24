const ROLES = Object.freeze(['OWNER', 'OPERATIONS', 'DRIVER', 'VIEWER']);

const VIEWER_PERMISSIONS = Object.freeze([
  'OPERATIONS_READ',
  'PAYROLL_READ',
  'FINANCIAL_READ',
  'CONFIG_READ',
  'AUDIT_READ',
]);

const FINANCIAL_CONFIG_FIELDS = Object.freeze([
  'fixedWagePerRegularRoute',
  'incentivePerDeliveredShipment',
  'fixedRescueWage',
  'rescueDeliveryIncentive',
  'weeklyBudget',
  'cycleBudget',
  'currency',
]);

const FINANCIAL_KEYS = new Set([
  ...FINANCIAL_CONFIG_FIELDS,
  'configSnapshot',
  'payroll',
  'payrollRecord',
  'payrollRecords',
  'payrollException',
  'payrollReviewRequired',
  'financial',
  'weeklySummary',
  'weeklySummaries',
  'calculationBreakdown',
  'breakdown',
  'adjustments',
  'adjustment',
  'amount',
  'totalAmount',
  'baseAmount',
  'adjustmentAmount',
  'routeEarnings',
  'shipmentIncentive',
  'statusTotals',
  'remainingBudget',
  'budgetExceeded',
  'limits',
]);
// Defence in depth for keys added later that the explicit list does not know yet.
const FINANCIAL_KEY_PATTERN = /wage|incentive|budget|payroll|salary|earning|payout/i;

function isFinancialKey(key) {
  return FINANCIAL_KEYS.has(key) || FINANCIAL_KEY_PATTERN.test(key);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// Only arrays and plain objects are walked: Date and Prisma Decimal instances
// are leaves and must not be rebuilt key by key.
function stripFinancial(data, seen = new WeakMap()) {
  if (Array.isArray(data)) {
    if (seen.has(data)) return seen.get(data);
    const out = [];
    seen.set(data, out);
    for (const item of data) out.push(stripFinancial(item, seen));
    return out;
  }
  if (!isPlainObject(data)) return data;
  if (seen.has(data)) return seen.get(data);
  const out = {};
  seen.set(data, out);
  for (const [key, value] of Object.entries(data)) {
    if (!isFinancialKey(key)) out[key] = stripFinancial(value, seen);
  }
  return out;
}

function isRole(value) {
  return ROLES.includes(value);
}

function isViewerPermission(value) {
  return VIEWER_PERMISSIONS.includes(value);
}

module.exports = {
  ROLES,
  VIEWER_PERMISSIONS,
  FINANCIAL_CONFIG_FIELDS,
  isFinancialKey,
  stripFinancial,
  isRole,
  isViewerPermission,
};
