import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const {
  canSwitchToView,
  getAuthorizedSwitchViews,
  isManagementRole,
} = await import('../../src/components/dashboard/roleAccess.ts');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS [${passed}]: ${name}`);
}

test('Authorized role switcher strictly blocks unauthorized role switching & escalation', () => {
  for (const r of ['teacher', 'driver', 'conductor', 'school_staff', 'parent', 'super_admin', null]) {
    assert.deepEqual(getAuthorizedSwitchViews(r), [], `Role ${String(r)} must NOT see role switcher`);
  }

  assert.equal(canSwitchToView('driver', 'admin'), false);
  assert.equal(canSwitchToView('driver', 'principal'), false);
  assert.equal(canSwitchToView('driver', 'school_owner'), false);
  assert.equal(canSwitchToView('teacher', 'admin'), false);
  assert.equal(canSwitchToView('parent', 'driver'), false);
  assert.equal(canSwitchToView('admin', 'principal'), false);
  assert.equal(canSwitchToView('admin', 'school_owner'), false);
  assert.equal(canSwitchToView('principal', 'school_owner'), false);
  assert.equal(canSwitchToView('super_admin', 'admin'), false);

  assert.equal(canSwitchToView('admin', 'driver'), true);
  assert.equal(canSwitchToView('principal', 'teacher'), true);
  assert.equal(canSwitchToView('principal', 'admin'), true);
  assert.equal(canSwitchToView('school_owner', 'principal'), true);
  assert.equal(isManagementRole('school_owner'), true);
  assert.equal(isManagementRole('principal'), true);
  assert.equal(isManagementRole('admin'), true);
  assert.equal(isManagementRole('teacher'), false);
  assert.equal(isManagementRole('super_admin'), false);
});

test('Super Admin overview tab is strictly minimal (3 KPIs + search + filters + schools list, NO map/charts)', () => {
  const src = fs.readFileSync(path.resolve('src/components/SuperAdminPortal.tsx'), 'utf8');
  const start = src.indexOf('{activeTab === \'overview\'');
  const end = src.indexOf('{/* SCHOOL REGISTRATION REQUESTS TAB */}');
  assert.ok(start > 0 && end > start, 'Could not locate Super Admin overview block');
  const overviewBlock = src.slice(start, end);

  assert.ok(overviewBlock.includes('Attached Schools'), 'Missing Attached Schools KPI');
  assert.ok(overviewBlock.includes('Buses On Road'), 'Missing Buses On Road KPI');
  assert.ok(overviewBlock.includes('Total Students'), 'Missing Total Students KPI');
  assert.ok(overviewBlock.includes('On-Road Buses'), 'Missing school row on-road buses metric');
  assert.ok(overviewBlock.includes('Active Trips'), 'Missing school row active trips metric');
  assert.ok(overviewBlock.includes('type="search"'), 'Missing search input');
  assert.ok(overviewBlock.includes('setOverviewFilter'), 'Missing filter controls');

  assert.ok(!overviewBlock.includes('<LiveBusMap'), 'Super Admin dashboard must NOT include a map');
  assert.ok(!overviewBlock.includes('<BarChart'), 'Super Admin dashboard must NOT include charts');
  assert.ok(!overviewBlock.includes('<ResponsiveContainer'), 'Super Admin dashboard must NOT include analytics containers');
  assert.ok(!overviewBlock.includes('Global Map Configuration'), 'Super Admin dashboard must NOT include extra config cards');
});

test('Driver dashboard enforces SOS ConfirmModal, End Trip safety modal, and honest diagnostics', () => {
  const src = fs.readFileSync(path.resolve('src/components/DriverPortal.tsx'), 'utf8');
  assert.ok(src.includes('<ConfirmModal'), 'Driver SOS must use ConfirmModal');
  assert.ok(src.includes('Confirm Emergency SOS Alert'), 'Missing SOS confirmation title');
  assert.ok(src.includes('Bus Empty Confirmation'), 'Missing End Trip bus-empty confirmation');
  assert.ok(src.includes('No sensor'), 'Missing honest unavailable state for vehicle sensors');
  assert.ok(src.includes('RoleBottomNav'), 'Missing Driver bottom navigation');
  assert.ok(src.includes('Control Room'), 'Missing Call Control Room action');
  assert.ok(src.includes('Navigate'), 'Missing Navigate action');
});

test('Transport Manager dashboard has fleet filters, live alerts, broadcast, and honest Fuel & Maintenance state', () => {
  const src = fs.readFileSync(path.resolve('src/components/dashboards/TransportManagerDashboard.tsx'), 'utf8');
  for (const label of ['Active Buses', 'On-Time Rate', 'Students Live', 'Fleet Safety', 'Notify Parents', 'Assign Driver', 'Route Planner', 'Fuel & Maintenance']) {
    assert.ok(src.includes(label), `Missing Transport Manager element: ${label}`);
  }
  assert.ok(src.includes("'delayed'") && src.includes("'sos'") && src.includes("'idle'"), 'Missing map filter states');
  assert.ok(src.includes('UnavailableModuleCard'), 'Fuel & Maintenance must show honest unavailable state');
});

test('Class Teacher dashboard has class selector, boarding filters, and honest Parent Notes state', () => {
  const src = fs.readFileSync(path.resolve('src/components/TeacherPortal.tsx'), 'utf8');
  for (const label of ['Class Total', 'Students on Bus', 'Arrived at School', 'Class Bus Map', 'Parent Notes & Acknowledge', 'Early Leave & Safe Handover']) {
    assert.ok(src.includes(label), `Missing Class Teacher element: ${label}`);
  }
  assert.ok(src.includes("'boarded'") && src.includes("'pending'") && src.includes("'absent'"), 'Missing boarding filter states');
  assert.ok(src.includes('UnavailableModuleCard'), 'Parent Notes must show honest unavailable state');
});

test('Principal & School Owner dashboards enforce honest CCTV / Revenue / Compliance / Rating states', () => {
  const principalSrc = fs.readFileSync(path.resolve('src/components/dashboards/PrincipalDashboard.tsx'), 'utf8');
  assert.ok(principalSrc.includes('Fleet Operational'));
  assert.ok(principalSrc.includes('On-Time Arrival'));
  assert.ok(principalSrc.includes('School-Wide Broadcast'));
  assert.ok(principalSrc.includes('Live CCTV Feed'));
  assert.ok(principalSrc.includes('No authorized CCTV stream URL'));

  const ownerSrc = fs.readFileSync(path.resolve('src/components/dashboards/SchoolOwnerDashboard.tsx'), 'utf8');
  assert.ok(ownerSrc.includes('Total Fleet'));
  assert.ok(ownerSrc.includes('Transport Revenue'));
  assert.ok(ownerSrc.includes('No billing module enabled'));
  assert.ok(ownerSrc.includes('Revenue & Collection Progress'));
  assert.ok(ownerSrc.includes('Compliance Records'));
  assert.ok(ownerSrc.includes('Maintenance & Operating Costs'));
  assert.ok(ownerSrc.includes('Parent Rating'));
  assert.ok(!/₹\s*\d/.test(ownerSrc), 'School Owner dashboard must NEVER contain hardcoded rupee/revenue values');
});

test('App shell implements dark navy header/footer, amber accents, mobile preview toggle, and authorized-only switcher', () => {
  const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.ok(appSrc.includes('bg-[#0F172A]'), 'Missing dark navy header/sidebar/footer');
  assert.ok(appSrc.includes('amber-400'), 'Missing School Bus Yellow/Amber accent');
  assert.ok(appSrc.includes('authorizedSwitchViews.length > 0'), 'Role switcher must be gated to authorized roles only');
  assert.ok(appSrc.includes('mobilePreview'), 'Missing desktop mobile-frame preview toggle');
  assert.ok(appSrc.includes('<OfflineStatusBanner'), 'Missing offline/reconnect banner');
  assert.ok(appSrc.includes('<footer'), 'Missing dark navy footer');
});

console.log(`\nALL ${passed}/${passed} SIX-DASHBOARD VERIFICATION TESTS PASSED.`);
