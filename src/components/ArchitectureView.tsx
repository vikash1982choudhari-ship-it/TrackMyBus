import { useState } from 'react';
import { Download, Database, FolderTree, Layers, Network, ShieldCheck } from 'lucide-react';

const API_ENDPOINTS = [
  { method: 'GET', path: '/api/health', access: 'Public', desc: 'Server status, tracked bus count, active WebSocket connections' },
  { method: 'GET', path: '/api/live-buses', access: 'Staff / Scoped', desc: 'Hydrate latest live GPS coordinates before WebSocket frames arrive' },
  { method: 'GET', path: '/api/osrm/route?coords=...', access: 'Authenticated', desc: 'SSRF-safe proxy to configurable OSRM driving geometry service' },
  { method: 'GET', path: '/api/architecture/schema.sql', access: 'Admin', desc: 'Download 21-table PostgreSQL DDL blueprint for multi-school deployment' },
  { method: 'WS', path: '/ws (subscribe)', access: 'Role-Scoped', desc: 'Join authorized bus rooms (parents restricted to child bus IDs)' },
  { method: 'WS', path: '/ws (gps:update)', access: 'Driver', desc: 'Broadcast 5–10s live GPS coordinates, speed, and heading' },
  { method: 'WS', path: '/ws (attendance:event)', access: 'Conductor / Staff', desc: 'Instant push notice on 4-stage QR scan confirmation' },
  { method: 'WS', path: '/ws (alert:emergency)', access: 'Driver / Conductor', desc: 'Immediate SOS, breakdown, delay, or missing student escalation' },
];

const DB_TABLES = [
  { name: 'schools', keys: 'PK id · UK code', purpose: 'Multi-school tenant profile & campus coordinates' },
  { name: 'admins', keys: 'PK id · FK school_id · UK auth_uid', purpose: 'Verified admin RBAC accounts' },
  { name: 'parents', keys: 'PK id · FK school_id · UK auth_uid', purpose: 'Parent/guardian contact profile' },
  { name: 'students', keys: 'PK id · FK bus_id, route_id, stops', purpose: 'Student roster linked to assigned pickup/drop stops' },
  { name: 'parent_students', keys: 'PK id · FK parent_id, student_id', purpose: 'Many-to-many link supporting multiple children per parent' },
  { name: 'drivers', keys: 'PK id · FK school_id · license_no', purpose: 'Authorized drivers with license expiry tracking' },
  { name: 'conductors', keys: 'PK id · FK school_id · badge_no', purpose: 'Bus attendants authorized to scan boarding/drop QRs' },
  { name: 'school_staff', keys: 'PK id · FK school_id · gate_name', purpose: 'Campus gate officers verifying school arrival QRs' },
  { name: 'buses', keys: 'PK id · UK registration_no', purpose: 'Fleet vehicles with latest GPS & capacity' },
  { name: 'routes', keys: 'PK id · UK (school_id, code)', purpose: 'Morning/afternoon/both route metadata' },
  { name: 'stops', keys: 'PK id · lat/lng CHECK', purpose: 'Geolocated pickup & drop stops with schedules' },
  { name: 'route_stops', keys: 'PK id · UK (route_id, sequence)', purpose: 'Ordered stop sequence & stop ETAs' },
  { name: 'bus_assignments', keys: 'PK id · FK bus, route, crew', purpose: 'Shift crew schedule preventing conflicts' },
  { name: 'student_assignments', keys: 'PK id · FK student, old/new bus', purpose: 'Historical bus/stop reassignment audit trail' },
  { name: 'qr_tokens', keys: 'PK id · UK token_code (NO PII)', purpose: 'Opaque active/revoked QR pass registry' },
  { name: 'trips', keys: 'PK id · FK bus, route, crew', purpose: 'Scheduled, active, delayed, breakdown & completed runs' },
  { name: 'gps_locations', keys: 'PK BIGSERIAL · IDX (trip_id, time)', purpose: 'Historical breadcrumb track for every trip' },
  { name: 'attendance_events', keys: 'PK id · UK (trip, student, stage)', purpose: '4-stage idempotent QR verification records' },
  { name: 'notifications', keys: 'PK id · audience, parent_uids', purpose: '2 km / 1 km / 500 m / boarding / drop / SOS alerts' },
  { name: 'emergency_alerts', keys: 'PK id · severity, status', purpose: 'SOS, breakdown, delay, missing student escalations' },
  { name: 'audit_logs', keys: 'PK BIGSERIAL · immutable', purpose: 'Append-only security & administrative change history' },
];

const FOLDER_STRUCTURE = `saferide-india/
├── server.ts                          # Express + WebSocket (/ws) + SSRF-safe OSRM proxy
├── firebase-blueprint.json            # Intermediate data model specification
├── firestore.rules                    # Eight-Pillars RBAC & parent isolation rules
├── security_spec.md                   # Data invariants & Dirty Dozen threat checks
├── src/
│   ├── App.tsx                        # Auth gate, Admin Web Panel & role workspace router
│   ├── lib/
│   │   ├── firebase.ts                # Firebase SDK init & structured error handler
│   │   ├── geo.ts                     # Haversine distance, ETA, freshness & OSRM helper
│   │   └── seedData.ts                # Explicit one-time South Delhi school setup data
│   ├── hooks/
│   │   ├── useLiveSocket.ts           # Auto-reconnecting WebSocket room client
│   │   └── useSchoolData.ts           # Role-isolated Firestore queries & 6-check QR engine
│   ├── types/models.ts                # Shared TypeScript interfaces (21 entities)
│   └── components/
│       ├── LiveBusMap.tsx             # OpenStreetMap + Leaflet + OSRM polyline map
│       ├── QrCodeModal.tsx            # Zero-PII QR generator, PNG export, rotate & revoke
│       ├── QrScannerPanel.tsx         # jsQR camera scanner + image upload + manual entry
│       ├── DriverPortal.tsx           # Driver mobile app (GPS broadcast, SOS, trip control)
│       ├── ConductorPortal.tsx        # Conductor + Gate Staff QR scanner & offline queue
│       ├── ParentPortal.tsx           # Multi-child live tracking & strict privacy isolation
│       └── ArchitectureView.tsx       # Blueprint, 21-table SQL DDL & API explorer
└── flutter_mobile/ (production roadmap)
    ├── driver_app/                    # flutter_map + geolocator background GPS service
    ├── conductor_app/                 # mobile_scanner + Drift/SQLite offline sync queue
    └── parent_app/                    # Firebase Phone OTP + FCM push notifications`;

export function ArchitectureView() {
  const [tab, setTab] = useState<'overview' | 'schema' | 'api' | 'folders'>('overview');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-bold text-slate-900">System Architecture & Blueprint</h2>
          <p className="text-sm text-slate-600 mt-0.5">
            Reference architecture, 21-table PostgreSQL DDL, REST/WebSocket API contract, and Flutter expansion structure.
          </p>
        </div>
        <a
          href="/api/architecture/schema.sql"
          download="saferide_schema.sql"
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          Download PostgreSQL SQL
        </a>
      </div>

      {/* Segmented filter tabs */}
      <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
        {[
          { id: 'overview', label: 'Architecture', icon: Layers },
          { id: 'schema', label: 'Database Schema (21)', icon: Database },
          { id: 'api', label: 'REST & WebSocket API', icon: Network },
          { id: 'folders', label: 'Folder Structure', icon: FolderTree },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id as typeof tab)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                active ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      {tab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <h3 className="text-sm font-semibold text-slate-900">1. Client Applications</h3>
            <ul className="mt-3 space-y-2 text-xs text-slate-600 leading-relaxed">
              <li><strong className="text-slate-900">Admin Web Panel:</strong> Fleet management, student CRUD, QR token lifecycle, live multi-bus OpenStreetMap, emergency desk, audit trail, reporting.</li>
              <li><strong className="text-slate-900">Driver Mobile App:</strong> Trip start/end, 5–10s live GPS broadcast, upcoming stop sequence, delay/breakdown/SOS reporting. No QR scanning distraction.</li>
              <li><strong className="text-slate-900">Conductor & Gate Staff App:</strong> Camera QR verification across 4 distinct stages with offline sync queue. School arrival strictly verified by gate staff.</li>
              <li><strong className="text-slate-900">Parent Mobile App:</strong> Multi-child profiles, isolated live bus map, ETA, 2 km / 1 km / 500 m proximity alerts, full attendance history.</li>
            </ul>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <h3 className="text-sm font-semibold text-slate-900">2. Real-Time & Open Maps Layer</h3>
            <ul className="mt-3 space-y-2 text-xs text-slate-600 leading-relaxed">
              <li><strong className="text-slate-900">Express + WebSocket Server:</strong> Room-scoped live GPS stream (<span className="font-mono">/ws</span>) preventing parents from subscribing to unrelated buses.</li>
              <li><strong className="text-slate-900">OpenStreetMap + Leaflet:</strong> Zero Google Maps API cost or key dependency. Tile URL and OSRM endpoint are configurable in Settings.</li>
              <li><strong className="text-slate-900">SSRF-Safe OSRM Proxy:</strong> Server validates coordinate pairs and upstream host allowlist, falling back cleanly to direct stop polylines.</li>
              <li><strong className="text-slate-900">GPS Freshness Rules:</strong> Coordinates older than the stale threshold display as <span className="font-mono">STALE</span> or <span className="font-mono">OFFLINE</span>, never as live.</li>
            </ul>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-700" />
              <h3 className="text-sm font-semibold text-slate-900">3. Security & Privacy Controls</h3>
            </div>
            <ul className="mt-3 space-y-2 text-xs text-slate-600 leading-relaxed">
              <li><strong className="text-slate-900">Database-Level Isolation:</strong> Security rules enforce <span className="font-mono">parentUids</span> membership on students, attendance, and notifications.</li>
              <li><strong className="text-slate-900">Zero-PII QR Tokens:</strong> Passes encode only an opaque random identifier (<span className="font-mono">SRQ-...</span>). Names, phones, and addresses never appear in QR codes.</li>
              <li><strong className="text-slate-900">Six-Step Scan Validation:</strong> Blocks invalid tokens, revoked tokens, wrong bus, duplicates, and flags wrong-stop drops with instant parent alerts.</li>
              <li><strong className="text-slate-900">Immutable Audit Log:</strong> Every reassignment, manual correction, QR revocation, and alert escalation is permanently logged with actor and timestamp.</li>
            </ul>
          </div>
        </div>
      )}

      {tab === 'schema' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">
                  <th className="py-3 px-4">Table / Collection</th>
                  <th className="py-3 px-4">Keys & Constraints</th>
                  <th className="py-3 px-4">Purpose</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {DB_TABLES.map((t) => (
                  <tr key={t.name} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4 font-mono font-medium text-slate-900 whitespace-nowrap">{t.name}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-600 whitespace-nowrap">{t.keys}</td>
                    <td className="py-2.5 px-4 text-slate-700">{t.purpose}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'api' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">
                  <th className="py-3 px-4">Method</th>
                  <th className="py-3 px-4">Endpoint / Channel</th>
                  <th className="py-3 px-4">Access</th>
                  <th className="py-3 px-4">Behavior</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {API_ENDPOINTS.map((ep) => (
                  <tr key={ep.path} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4 font-mono font-semibold text-slate-900 whitespace-nowrap">{ep.method}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-700 whitespace-nowrap">{ep.path}</td>
                    <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">{ep.access}</td>
                    <td className="py-2.5 px-4 text-slate-700">{ep.desc}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'folders' && (
        <div className="bg-slate-950 text-slate-100 rounded-xl p-5 overflow-x-auto">
          <pre className="text-xs font-mono leading-relaxed">{FOLDER_STRUCTURE}</pre>
        </div>
      )}
    </div>
  );
}
