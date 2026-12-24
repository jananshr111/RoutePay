import {test,expect} from '@playwright/test';

const CYCLE='cycle-res-1';
const json=(route,status,body)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
const page_=items=>({items,total:items.length,page:1,limit:200});
const config={id:'cfg-1',cycleId:CYCLE,version:3,currency:'EGP',regularDriversPerRoute:1,minShipmentsPerDriver:1,maxShipmentsPerDriver:80,maxRescueDrivers:3,maxTotalCapacity:null,multiDriverPerRoute:false,fixedWagePerRegularRoute:'250.00',incentivePerDeliveredShipment:'10.00',fixedRescueWage:'100.00',rescueDeliveryIncentive:null,weeklyBudget:null,cycleBudget:null};
const user=(role,permissions=[])=>({id:`u-${role}`,email:`${role.toLowerCase()}@test.local`,name:`${role} Tester`,role,isActive:true,canApprovePayroll:false,driverId:null,permissions});

// Minimal in-browser API double; every handler can be overridden per test.
function makeApi(role,over={},permissions=[]){
  const calls=[];
  const api={calls,cycles:[{id:CYCLE,name:'Resilience cycle',date:'2026-11-28T00:00:00.000Z',status:'ACTIVE'}],fail:{},delay:{},hits:{}};
  api.handler=async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname.replace(/^\/api/,''),method=req.method();
    calls.push(`${method} ${path}`);api.hits[path]=(api.hits[path]||0)+1;
    if(api.delay[path])await new Promise(r=>setTimeout(r,api.delay[path]));
    const f=api.fail[path];
    if(f)return json(route,f.status||500,{error:f.error||'Simulated failure'});
    if(over[path])return over[path](route,api);
    if(method==='POST'&&path==='/auth/login')return json(route,200,{token:'tok.en.value',user:user(role,permissions)});
    if(path==='/cycles')return json(route,200,page_(api.cycles));
    if(path===`/config/cycles/${CYCLE}`)return json(route,200,config);
    if(path===`/config/cycles/${CYCLE}/history`)return json(route,200,[]);
    if(path===`/station/cycles/${CYCLE}/progress`)return json(route,200,{cycleId:CYCLE,status:'ACTIVE',routeCount:1,totalShipments:1,requiredRegularDrivers:1});
    if(path===`/staffing/cycles/${CYCLE}/evaluate`)return json(route,200,{requiredRegularDrivers:1,totalRegularAssigned:0,totalRescueAssigned:0,maxRescueDrivers:3,totalAssigned:0,routes:[],issues:[],status:'OK'});
    if(path===`/staffing/cycles/${CYCLE}/exceptions`)return json(route,200,page_([]));
    if(path===`/cycles/${CYCLE}/routes`)return json(route,200,page_([{id:'r1',routeId:'R-1',cycleId:CYCLE,shipmentCount:1}]));
    if(path===`/cycles/${CYCLE}/shipments`)return json(route,200,page_([{id:'s1',shipmentId:'SHP-1',cycleId:CYCLE,routeId:'r1',status:'INDUCTED',inductedAt:'2026-11-28T06:00:00.000Z'}]));
    if(path===`/cycles/${CYCLE}/assignments`)return json(route,200,page_([]));
    if(path===`/reports/cycles/${CYCLE}/operational`)return json(route,200,{deliverySuccessRate:0,completedAssignments:0,shipments:{INDUCTED:1}});
    if(path==='/reports/scope/operational')return json(route,200,{summary:{inductedShipments:1,routeCount:1,cycleCount:1,stationCount:1,requiredRegularDrivers:1,requiredRescueDrivers:0,regularDriverShiftsAssigned:0,rescueDriverShiftsAssigned:0,distinctRegularDrivers:0,distinctRescueDrivers:0,completedAssignments:0,deliverySuccessRate:0,shipments:{INDUCTED:1}},cycles:[{cycleId:CYCLE,stationCode:'UNASSIGNED',name:'Resilience cycle',date:'2026-11-28T00:00:00.000Z',inductedShipments:1,requiredRegularDrivers:1,requiredRescueDrivers:0,regularDriverShiftsAssigned:0,rescueDriverShiftsAssigned:0}],exceptions:[]});
    if(path==='/reports/scope/financial')return json(route,200,{summary:{totalWagesSpent:'0.00',regularRouteWages:'0.00',rescueWages:'0.00',shipmentFees:'0.00',adjustmentAmount:'0.00',recordCount:0},cycles:[]});
    if(path==='/assignments/route-authorizations')return json(route,200,page_([]));
    if(path==='/drivers')return json(route,200,page_([]));
    if(path==='/payroll')return json(route,200,page_([]));
    return json(route,404,{error:`Unmocked ${method} ${path}`});
  };
  return api;
}
async function install(page,role,over,permissions){const api=makeApi(role,over,permissions);await page.route('**/api/**',api.handler);return api;}
async function login(page,role='OWNER'){
  await page.goto('/');
  await page.getByLabel('Email address').fill(`${role.toLowerCase()}@test.local`);
  await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button',{name:'Sign in to workspace'}).click();
  await expect(page.getByRole('button',{name:'Refresh workspace'})).toBeVisible();
}
const nav=(page,name)=>page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name,exact:true});
function watch(page){const errors=[];page.on('pageerror',e=>errors.push(e.message));return errors;}
const crashHeading=page=>page.getByRole('heading',{name:'Something interrupted the workspace.'});

test('Operations user opening Data imports lands on the Imports tab',async({page})=>{
  const errors=watch(page);await install(page,'OPERATIONS');await login(page,'OPERATIONS');
  await nav(page,'Data imports').click();
  await expect(page.getByRole('tab',{name:'Imports',exact:true})).toHaveAttribute('aria-selected','true');
  await expect(page.getByRole('heading',{name:'Upload import file'})).toBeVisible();
  await expect(page.getByRole('tab',{name:'Team'})).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('first load with failed routes shows Station unavailable state, no crash',async({page})=>{
  const errors=watch(page);
  const api=await install(page,'OPERATIONS');api.fail[`/cycles/${CYCLE}/routes`]={status:500,error:'routes down'};
  await login(page,'OPERATIONS');
  await nav(page,'Station induction').click();
  await expect(page.getByText('These records are currently unavailable')).toBeVisible();
  await expect(crashHeading(page)).toHaveCount(0);
  await expect(page.getByRole('alert').first()).toContainText('routes down');
  await expect(page.getByRole('button',{name:'Refresh workspace'})).toBeEnabled();
  await nav(page,'Overview').click();
  await expect(crashHeading(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('partial background refresh failure keeps unsaved rule edits and leaves Refresh enabled',async({page})=>{
  const errors=watch(page);const api=await install(page,'OWNER');await login(page,'OWNER');
  await nav(page,'Administration').click();
  const wage=page.getByLabel('Fixed wage per regular route (EGP)');
  await expect(wage).toHaveValue('250.00');
  await wage.fill('275.50');
  await page.getByLabel('Audit reason (required)').first().fill('Draft reason kept');
  api.fail['/drivers']={status:500,error:'drivers unavailable'};
  api.fail[`/cycles/${CYCLE}/shipments`]={status:500,error:'shipments unavailable'};
  const before=api.hits[`/cycles/${CYCLE}/shipments`];
  await page.getByRole('button',{name:'Refresh workspace'}).click();
  await expect(page.getByText('Some records could not be refreshed.')).toBeVisible();
  expect(api.hits[`/cycles/${CYCLE}/shipments`]).toBeGreaterThan(before);
  await expect(page.getByLabel('Fixed wage per regular route (EGP)')).toHaveValue('275.50');
  await expect(page.getByLabel('Audit reason (required)').first()).toHaveValue('Draft reason kept');
  await expect(page.getByRole('button',{name:'Refresh workspace'})).toBeEnabled();
  expect(errors).toEqual([]);
});

test('new owner with no cycles sees the empty state, not a spinner',async({page})=>{
  const errors=watch(page);const api=await install(page,'OWNER');api.cycles=[];
  await page.goto('/');await page.getByLabel('Email address').fill('owner@test.local');await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button',{name:'Sign in to workspace'}).click();
  await expect(page.getByText('Your first cycle starts here')).toBeVisible();
  await expect(page.getByRole('status').filter({hasText:'Bringing your operation into focus'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Refresh workspace'})).toBeEnabled();
  await expect(page.getByRole('button',{name:'New cycle'})).toBeVisible();
  expect(errors).toEqual([]);
});

test('401 during load signs out, and re-login to an empty account does not deadlock',async({page})=>{
  const errors=watch(page);const api=await install(page,'OWNER');
  api.delay[`/station/cycles/${CYCLE}/progress`]=400;api.fail[`/station/cycles/${CYCLE}/progress`]={status:401,error:'Token expired'};
  await page.goto('/');await page.getByLabel('Email address').fill('owner@test.local');await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button',{name:'Sign in to workspace'}).click();
  await expect(page.getByRole('button',{name:'Sign in to workspace'})).toBeVisible();
  await expect(page.getByText('Your session expired. Please sign in again.')).toBeVisible();
  delete api.fail[`/station/cycles/${CYCLE}/progress`];api.cycles=[];
  await page.getByLabel('Email address').fill('owner@test.local');await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button',{name:'Sign in to workspace'}).click();
  await expect(page.getByText('Your first cycle starts here')).toBeVisible();
  await expect(page.getByRole('status').filter({hasText:'Bringing your operation into focus'})).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('bearer token is sent only to /api and not stored in browser storage',async({page})=>{
  const auth=[];await install(page,'OWNER');
  page.on('request',r=>{const u=new URL(r.url());if(u.pathname.startsWith('/api')&&u.pathname!=='/api/auth/login')auth.push(r.headers().authorization);});
  await login(page,'OWNER');
  expect(auth.length).toBeGreaterThan(0);
  expect(auth.every(h=>h==='Bearer tok.en.value')).toBe(true);
  const stored=await page.evaluate(()=>JSON.stringify([{...localStorage},{...sessionStorage}]));
  expect(stored).not.toContain('tok.en.value');
});

test('PAYROLL_READ-only viewer loads payroll without ungranted calls',async({page})=>{
  const errors=watch(page);const api=await install(page,'VIEWER',{},['PAYROLL_READ']);await login(page,'VIEWER');
  await expect(nav(page,'Payroll')).toBeVisible();
  for(const name of ['Routes & staffing','Station induction','Drivers','Budget & reports','Administration','Data imports'])await expect(nav(page,name)).toHaveCount(0);
  await nav(page,'Payroll').click();
  await expect(crashHeading(page)).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  const ungranted=api.calls.filter(c=>!/^(POST \/auth\/login|GET \/auth\/me|GET \/cycles|GET \/payroll)$/.test(c));
  expect(ungranted).toEqual([]);
  expect(errors).toEqual([]);
});

test('CONFIG_READ-only viewer retries the same cycle UUID after a failed config load',async({page})=>{
  const errors=watch(page);const uuid='8b1c6f0e-1111-4000-8000-000000000001';const path=`/config/cycles/${uuid}`;
  const operational={id:'cfg-u',cycleId:uuid,version:1,regularDriversPerRoute:1,minShipmentsPerDriver:1,maxShipmentsPerDriver:77,maxRescueDrivers:3,maxTotalCapacity:null,multiDriverPerRoute:false};
  const api=await install(page,'VIEWER',{[path]:(route,a)=>a.hits[path]===1?json(route,500,{error:'config store down'}):json(route,200,operational)},['CONFIG_READ']);
  await page.goto('/');await page.getByLabel('Email address').fill('viewer@test.local');await page.getByLabel('Password').fill('correct-horse-battery');
  await page.getByRole('button',{name:'Sign in to workspace'}).click();
  await nav(page,'Administration').click();
  const load=()=>page.getByRole('button',{name:'Load config',exact:true}).click();
  await page.getByLabel('Cycle ID (UUID)').fill(uuid);await load();
  await expect(page.getByText('config store down')).toBeVisible();
  await expect(page.getByLabel('Max shipments per driver')).toHaveCount(0);
  await load();
  await expect(page.getByLabel('Max shipments per driver')).toHaveValue('77');
  await expect(page.getByText('config store down')).toHaveCount(0);
  expect(api.hits[path]).toBe(2);
  await expect(page.getByLabel('Fixed wage per regular route (EGP)')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Save rules'})).toHaveCount(0);
  const ungranted=api.calls.filter(c=>!/^(POST \/auth\/login|GET \/auth\/me|GET \/config\/cycles\/[^/]+)$/.test(c));
  expect(ungranted).toEqual([]);
  expect(errors).toEqual([]);
});
