const authService = require('../services/authService');
const { asyncHandler } = require('../middleware/errorHandler');

const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'email and password are required' });
  }
  res.json(await authService.login(email, password));
});

const me = asyncHandler(async (req, res) => {
  const { isActive, ...user } = req.user;
  res.json(user);
});

const createStaffUser = asyncHandler(async (req, res) => {
  const user = await authService.createStaffUser(req.user, req.body || {});
  res.status(201).json(user);
});

const listUsers = asyncHandler(async (req, res) => {
  res.json(await authService.listUsers(req.user, { role: req.query.role, isActive: req.query.isActive }));
});

const updateUser = asyncHandler(async (req, res) => {
  res.json(await authService.updateUser(req.user, req.params.id, req.body || {}));
});

const deactivateUser = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const unknown = Object.keys(body).filter((k) => k !== 'reason');
  if (unknown.length) return res.status(400).json({ error: `Unsupported fields: ${unknown.join(', ')}` });
  res.json(await authService.deactivateUser(req.user, req.params.id, body.reason));
});

module.exports = { login, me, createStaffUser, listUsers, updateUser, deactivateUser };
