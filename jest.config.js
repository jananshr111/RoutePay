// API suites (tests/api) need the private database the runner provides; run
// them through `npm test`, which starts one disposable PGlite per file.
module.exports = {
  testEnvironment: 'node',
  rootDir: __dirname,
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.js'],
  testPathIgnorePatterns: ['/node_modules/', '/tests/helpers/'],
  modulePathIgnorePatterns: ['<rootDir>/frontend/'],
  maxWorkers: 1,
  watchman: false,
  testTimeout: 120000,
  restoreMocks: true,
};
