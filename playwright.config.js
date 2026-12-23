import {defineConfig} from '@playwright/test';
const customURL = process.env.ROUTEPAY_UI_URL;
export default defineConfig({
 testDir:'./tests', testMatch:'**/*.spec.js', workers:1, fullyParallel:false, timeout:30000,
 use:{
  baseURL:customURL||'http://127.0.0.1:5173', headless:true, viewport:{width:1440,height:1000},
  launchOptions:process.env.PLAYWRIGHT_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH}:{channel:'msedge'},
  screenshot:'only-on-failure', trace:'retain-on-failure',
 },
 webServer:customURL?undefined:{
  command:'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5173',
  url:'http://127.0.0.1:5173', reuseExistingServer:!process.env.CI,
 },
 reporter:'list',
});
