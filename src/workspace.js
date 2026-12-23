import { can } from './permissions.js';

// Keep PAYROLL_READ and FINANCIAL_READ independent. A scoped Viewer must never
// have to fetch an ungranted resource just to display a permitted page.
export function cycleResources(user, cycleId) {
  if (!cycleId || can(user, 'driverSelf')) return {};
  const id = encodeURIComponent(cycleId);
  const jobs = {};
  const add = (key, path, list = false) => { jobs[key] = { path, list }; };
  if (can(user, 'configRead')) add('config', `/config/cycles/${id}`);
  if (can(user, 'operationsRead')) {
    add('progress', `/station/cycles/${id}/progress`);
    add('staffing', `/staffing/cycles/${id}/evaluate`);
    add('exceptions', `/staffing/cycles/${id}/exceptions`);
    add('routes', `/cycles/${id}/routes`, true);
    add('shipments', `/cycles/${id}/shipments`, true);
    add('assignments', `/cycles/${id}/assignments`, true);
    add('authorizations', `/assignments/route-authorizations?cycleId=${id}`, true);
    add('operational', `/reports/cycles/${id}/operational`);
  }
  if (can(user, 'financeRead')) add('financial', `/reports/cycles/${id}/financial`);
  if (can(user, 'payrollRead')) add('payroll', `/payroll?cycleId=${id}&period=DAILY`, true);
  return jobs;
}

export function requiredResources(page, user) {
  if (page === 'routes') return ['routes', 'shipments', 'assignments', 'authorizations', 'staffing'];
  if (page === 'station') return ['progress', 'shipments', 'routes'];
  if (page === 'payroll') return ['payroll'];
  if (page === 'budget') return ['financial'];
  if (page === 'overview' && can(user, 'operationsRead')) return ['progress', 'staffing', 'exceptions', 'operational'];
  return [];
}
