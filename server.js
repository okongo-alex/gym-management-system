const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { db, DB_PATH } = require('./db.js');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');


// --- DATE HELPERS ---
function getLocalDateString(d = new Date()) {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getDayName(d = new Date()) {
  return d.toLocaleDateString('en-US', { weekday: 'long' });
}

function calculateDiffDays(targetDateStr, baseDateStr) {
  const target = new Date(targetDateStr + 'T00:00:00');
  const base = new Date(baseDateStr + 'T00:00:00');
  const diffTime = target - base;
  return Math.round(diffTime / (1000 * 60 * 60 * 24));
}

function isKenyanPhone(phone) {
  return /^(?:\+254\s[17]\d{8}|0[17]\d{8})$/.test(phone);
}

// Compute member's active subscription status
function getMemberSubscriptionStatus(memberId) {
  const todayStr = getLocalDateString();
  const sub = db.prepare(`
    SELECT * FROM subscriptions 
    WHERE member_id = ? 
    ORDER BY end_date DESC, id DESC 
    LIMIT 1
  `).get(memberId);

  if (!sub) {
    return {
      status: 'none',
      badge: 'No Plan',
      plan_name: null,
      start_date: null,
      end_date: null,
      days_left: 0,
      payment_status: null,
      sub_id: null
    };
  }

  const daysDiff = calculateDiffDays(sub.end_date, todayStr);

  if (sub.payment_status !== 'paid') {
    return {
      status: 'unpaid',
      badge: 'Unpaid',
      plan_name: sub.plan_name,
      start_date: sub.start_date,
      end_date: sub.end_date,
      days_left: daysDiff,
      payment_status: sub.payment_status,
      sub_id: Number(sub.id)
    };
  }

  if (daysDiff < 0) {
    return {
      status: 'expired',
      badge: 'Expired',
      plan_name: sub.plan_name,
      start_date: sub.start_date,
      end_date: sub.end_date,
      days_expired: Math.abs(daysDiff),
      days_left: daysDiff,
      payment_status: sub.payment_status,
      sub_id: Number(sub.id)
    };
  }

  return {
    status: daysDiff <= 7 ? 'expiring_soon' : 'active',
    badge: daysDiff <= 7 ? `Expiring (${daysDiff}d)` : 'Active',
    plan_name: sub.plan_name,
    start_date: sub.start_date,
    end_date: sub.end_date,
    days_left: daysDiff,
    payment_status: sub.payment_status,
    sub_id: Number(sub.id)
  };
}

// --- GYM PROFILE & SETTINGS HELPERS ---
function getGymSettings() {
  const rows = db.prepare(`SELECT key, value FROM settings`).all();
  const settings = {
    gym_name: '',
    gym_phone: '',
    gym_email: '',
    gym_tagline: 'Gym Management Station',
    gym_address: '',
    gym_logo: '',
    is_configured: false
  };
  for (const r of rows) {
    settings[r.key] = r.value;
  }
  settings.is_configured = Boolean(settings.gym_name && settings.gym_phone && settings.gym_email);
  return settings;
}

function saveGymSettings(data) {
  const stmt = db.prepare(`
    INSERT INTO settings (key, value, updated_at) 
    VALUES (?, ?, datetime('now', 'localtime'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `);

  if (data.gym_name !== undefined) stmt.run('gym_name', String(data.gym_name).trim());
  if (data.gym_phone !== undefined) stmt.run('gym_phone', String(data.gym_phone).trim());
  if (data.gym_email !== undefined) stmt.run('gym_email', String(data.gym_email).trim());
  if (data.gym_tagline !== undefined) stmt.run('gym_tagline', String(data.gym_tagline).trim());
  if (data.gym_address !== undefined) stmt.run('gym_address', String(data.gym_address).trim());
  if (data.gym_logo !== undefined) stmt.run('gym_logo', String(data.gym_logo).trim());

  return getGymSettings();
}

// --- ACTIVITY & AUDIT LOGGING HELPERS ---
function logActivity(eventType, title, details = '', memberId = null, amount = 0, timestamp = null) {
  try {
    const stmt = db.prepare(`
      INSERT INTO activity_logs (event_type, title, details, member_id, amount, created_at)
      VALUES (?, ?, ?, ?, ?, COALESCE(?, datetime('now', 'localtime')))
    `);
    stmt.run(eventType, title, details, memberId, Number(amount || 0), timestamp);
  } catch (err) {
    console.error('Failed to log activity:', err);
  }
}

function backfillActivityLogs() {
  try {
    const count = db.prepare(`SELECT count(*) as count FROM activity_logs`).get().count;
    if (count > 0) return;

    console.log('Backfilling historical activity logs...');

    // 1. Members registration
    const members = db.prepare(`SELECT id, full_name, phone, created_at FROM members`).all();
    for (const m of members) {
      logActivity('registration', 'New Member Registered', `${m.full_name} (${m.phone}) joined`, Number(m.id), 0, m.created_at);
    }

    // 2. Subscriptions
    const subs = db.prepare(`
      SELECT s.*, m.full_name 
      FROM subscriptions s 
      JOIN members m ON s.member_id = m.id
    `).all();
    for (const s of subs) {
      logActivity(
        'renewal',
        'Membership Plan Created / Renewed',
        `${s.full_name} enrolled in ${s.plan_name} (${s.payment_status.toUpperCase()}) until ${s.end_date}`,
        Number(s.member_id),
        Number(s.price || 0),
        s.created_at
      );
    }

    // 3. Attendance
    const atts = db.prepare(`
      SELECT a.*, m.full_name, c.name as class_name 
      FROM attendance a 
      JOIN members m ON a.member_id = m.id
      LEFT JOIN classes c ON a.class_id = c.id
    `).all();
    for (const a of atts) {
      const isOverride = a.status_at_checkin && a.status_at_checkin.includes('override');
      logActivity(
        isOverride ? 'override' : 'check_in',
        `${a.full_name} Check-In`,
        `${a.class_name ? 'Class: ' + a.class_name : 'General Gym Session'} • Status: ${a.status_at_checkin}`,
        Number(a.member_id),
        0,
        a.check_in_time
      );
    }

    // 4. Initial System Start entry
    logActivity('login', 'System Initialization', 'Gymnast Front-Desk Station ready', null, 0);
    console.log('Historical activity logs backfilled.');
  } catch (err) {
    console.error('Error in backfillActivityLogs:', err);
  }
}

// Run backfill on load
backfillActivityLogs();
logActivity('login', 'Front Desk Login', 'Gymnast Front-Desk Station started', null, 0);

// --- BODY PARSER HELPER ---
function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 5e6) { // 5MB JSON limit for uploaded logo data
        req.destroy();
        reject(new Error('Request entity too large'));
      }
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch (err) {
        reject(new Error('Invalid JSON format'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache'
  });
  res.end(JSON.stringify(data));
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { error: message });
}

// --- STATIC FILE SERVER ---
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function serveStatic(req, res, pathname) {
  let safePath = path.normalize(pathname).replace(/^(\.\.[\/\\])+/, '');
  if (safePath === '/' || safePath === '\\') safePath = '/index.html';
  const filePath = pathname === '/vendor/gsap.min.js'
    ? require.resolve('gsap/dist/gsap.min.js')
    : path.join(PUBLIC_DIR, safePath);

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('404 Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': contentType });
    fs.createReadStream(filePath).pipe(res);
  });
}

// --- SERVER INSTANCE ---
const server = http.createServer(async (req, res) => {
  // CORS Preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    return res.end();
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost:3000'}`);
  const pathname = url.pathname;
  const method = req.method;

  try {
    // --- API ROUTES ---
    if (pathname.startsWith('/api/')) {

      // Health Check
      if (pathname === '/api/health' && method === 'GET') {
        return sendJson(res, 200, { status: 'ok', server_time: new Date().toISOString() });
      }

      // Gym Profile / Settings
      if (pathname === '/api/settings' && method === 'GET') {
        return sendJson(res, 200, getGymSettings());
      }

      // Update / Register Gym Profile
      if (pathname === '/api/settings' && method === 'POST') {
        const body = await readRequestBody(req);
        if (!body.gym_name || !body.gym_phone || !body.gym_email) {
          return sendError(res, 400, 'Gym name, phone number, and contact email are all required.');
        }
        const updated = saveGymSettings(body);
        return sendJson(res, 200, {
          message: 'Gym profile saved successfully',
          settings: updated
        });
      }

      // Client Alert Message Preview
      if (pathname === '/api/alerts/preview' && method === 'GET') {
        const memberId = Number(url.searchParams.get('member_id'));
        const type = url.searchParams.get('type') || 'expiring_soon';

        if (!memberId) return sendError(res, 400, 'member_id query parameter is required');

        const member = db.prepare(`SELECT * FROM members WHERE id = ?`).get(memberId);
        if (!member) return sendError(res, 404, 'Member not found');

        const settings = getGymSettings();
        const gymName = settings.gym_name || 'Gymnast Fitness';
        const gymPhone = settings.gym_phone || 'Front Desk';
        const gymEmail = settings.gym_email || 'info@gym.com';

        const sub = getMemberSubscriptionStatus(memberId);

        let smsText = '';
        let emailSubject = '';

        if (type === 'expiring_soon') {
          emailSubject = `Reminder: Your ${gymName} membership is expiring soon`;
          smsText = `Hi ${member.full_name}, this is ${gymName}. A quick reminder that your ${sub.plan_name || 'gym'} pass expires in ${sub.days_left} day(s) on ${sub.end_date}. Please visit our front desk to renew, or call/text us at ${gymPhone} (${gymEmail}). Keep crushing your goals!`;
        } else if (type === 'expired') {
          emailSubject = `Your ${gymName} membership has expired`;
          smsText = `Hi ${member.full_name}, your ${sub.plan_name || 'membership'} at ${gymName} expired on ${sub.end_date} (${sub.days_expired} days ago). We'd love to see you back on the floor! Please visit the front desk or contact us at ${gymPhone} (${gymEmail}) to renew your pass.`;
        } else if (type === 'unpaid') {
          emailSubject = `Payment Reminder from ${gymName}`;
          smsText = `Hi ${member.full_name}, your membership payment for ${sub.plan_name || 'your pass'} ($${sub.price || 0}) at ${gymName} is currently pending. Please drop by the front desk or reach us at ${gymPhone} (${gymEmail}) to complete your payment. Thank you!`;
        } else {
          emailSubject = `Update from ${gymName}`;
          smsText = `Hello ${member.full_name}, this is ${gymName}. For any questions regarding your membership or class schedule, reach out to our front desk at ${gymPhone} or reply to ${gymEmail}. Have a great workout!`;
        }

        return sendJson(res, 200, {
          member_id: memberId,
          member_name: member.full_name,
          member_phone: member.phone,
          member_email: member.email,
          gym_name: gymName,
          gym_phone: gymPhone,
          gym_email: gymEmail,
          type: type,
          sms_text: smsText,
          email_subject: emailSubject,
          email_body: smsText
        });
      }

      if (pathname === '/api/stats/attendance-trend' && method === 'GET') {
        const period = url.searchParams.get('period') || 'daily';
        if (!['hourly', 'daily', 'monthly'].includes(period)) {
          return sendError(res, 400, 'Period must be hourly, daily, or monthly.');
        }

        const today = new Date();
        const todayStr = getLocalDateString(today);
        let buckets;
        let rows;

        if (period === 'hourly') {
          rows = db.prepare(`
            SELECT strftime('%H', check_in_time) AS bucket, count(*) AS count
            FROM attendance
            WHERE date(check_in_time) = ?
            GROUP BY bucket
          `).all(todayStr);
          buckets = Array.from({ length: 24 }, (_, hour) => {
            const date = new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour);
            return {
              key: String(hour).padStart(2, '0'),
              label: date.toLocaleTimeString('en-US', { hour: 'numeric', hour12: true }).replace(' ', '')
            };
          });
        } else if (period === 'daily') {
          const firstDay = new Date(`${todayStr}T12:00:00`);
          firstDay.setDate(firstDay.getDate() - 6);
          const firstDayStr = getLocalDateString(firstDay);
          rows = db.prepare(`
            SELECT date(check_in_time) AS bucket, count(*) AS count
            FROM attendance
            WHERE date(check_in_time) BETWEEN ? AND ?
            GROUP BY bucket
          `).all(firstDayStr, todayStr);
          buckets = Array.from({ length: 7 }, (_, index) => {
            const date = new Date(`${firstDayStr}T12:00:00`);
            date.setDate(date.getDate() + index);
            return {
              key: getLocalDateString(date),
              label: date.toLocaleDateString('en-US', { weekday: 'short' })
            };
          });
        } else {
          const firstMonth = new Date(today.getFullYear(), today.getMonth() - 11, 1, 12);
          const firstMonthKey = `${firstMonth.getFullYear()}-${String(firstMonth.getMonth() + 1).padStart(2, '0')}`;
          const currentMonthKey = todayStr.slice(0, 7);
          rows = db.prepare(`
            SELECT strftime('%Y-%m', check_in_time) AS bucket, count(*) AS count
            FROM attendance
            WHERE strftime('%Y-%m', check_in_time) BETWEEN ? AND ?
            GROUP BY bucket
          `).all(firstMonthKey, currentMonthKey);
          buckets = Array.from({ length: 12 }, (_, index) => {
            const date = new Date(firstMonth.getFullYear(), firstMonth.getMonth() + index, 1, 12);
            return {
              key: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`,
              label: date.toLocaleDateString('en-US', { month: 'short' })
            };
          });
        }

        const countsByBucket = new Map(rows.map(row => [row.bucket, Number(row.count)]));
        const series = buckets.map(bucket => ({
          ...bucket,
          count: countsByBucket.get(bucket.key) || 0
        }));
        return sendJson(res, 200, {
          period,
          buckets: series,
          total: series.reduce((sum, bucket) => sum + bucket.count, 0)
        });
      }

      // Dashboard Stats
      if (pathname === '/api/stats/dashboard' && method === 'GET') {
        const todayStr = getLocalDateString();
        const todayDay = getDayName();
        const settings = getGymSettings();

        const totalMembers = db.prepare(`SELECT count(*) as count FROM members WHERE status != 'deleted'`).get().count;

        const checkinsToday = db.prepare(`
          SELECT count(*) as count FROM attendance 
          WHERE date(check_in_time) = date('now', 'localtime')
        `).get().count;

        const attendanceWeek = db.prepare(`
          SELECT date(check_in_time) as date, count(*) as count
          FROM attendance
          WHERE date(check_in_time) >= date('now', 'localtime', '-6 days')
          GROUP BY date(check_in_time)
          ORDER BY date(check_in_time) ASC
        `).all();

        const allMembers = db.prepare(`SELECT id, full_name, phone FROM members WHERE status = 'active'`).all();
        let activeCount = 0;
        let expiringSoon = [];
        let expiredCount = 0;
        const membershipStatusCounts = { active: 0, expiring_soon: 0, expired: 0, unpaid: 0, none: 0 };

        for (const m of allMembers) {
          const subInfo = getMemberSubscriptionStatus(m.id);
          if (subInfo.status === 'active' || subInfo.status === 'expiring_soon') {
            activeCount++;
          }
          membershipStatusCounts[subInfo.status] = (membershipStatusCounts[subInfo.status] || 0) + 1;
          if (subInfo.status === 'expired') {
            expiredCount++;
          }
          if (subInfo.status === 'expiring_soon') {
            expiringSoon.push({
              id: Number(m.id),
              full_name: m.full_name,
              phone: m.phone,
              plan_name: subInfo.plan_name,
              end_date: subInfo.end_date,
              days_left: subInfo.days_left
            });
          }
        }

        const todayClasses = db.prepare(`
          SELECT * FROM classes 
          WHERE day_of_week = ? AND active = 1 
          ORDER BY start_time ASC
        `).all(todayDay);

        const todayClassAttendance = db.prepare(`
          SELECT class_id, count(*) AS count
          FROM attendance
          WHERE class_id IS NOT NULL AND date(check_in_time) = date('now', 'localtime')
          GROUP BY class_id
        `).all();
        const attendanceByClass = new Map(todayClassAttendance.map(row => [Number(row.class_id), Number(row.count)]));

        const activityHeatmapRows = db.prepare(`
          SELECT CAST(strftime('%w', check_in_time) AS INTEGER) AS weekday,
                 CAST(CAST(strftime('%H', check_in_time) AS INTEGER) / 2 AS INTEGER) AS time_block,
                 count(*) AS count
          FROM attendance
          WHERE date(check_in_time) >= date('now', 'localtime', '-29 days')
          GROUP BY weekday, time_block
        `).all();
        const activityBySlot = new Map(activityHeatmapRows.map(row => [
          `${Number(row.weekday)}:${Number(row.time_block)}`,
          Number(row.count)
        ]));

        const membershipPlanMix = db.prepare(`
          SELECT COALESCE(s.plan_name, 'No plan') AS plan_name,
                 count(*) AS member_count,
                 COALESCE(sum(s.amount_paid), 0) AS revenue
          FROM members m
          LEFT JOIN subscriptions s ON s.id = (
            SELECT current.id
            FROM subscriptions current
            WHERE current.member_id = m.id
            ORDER BY current.end_date DESC, current.id DESC
            LIMIT 1
          )
          WHERE m.status = 'active'
          GROUP BY s.plan_name
          ORDER BY member_count DESC, plan_name ASC
          LIMIT 6
        `).all();

        return sendJson(res, 200, {
          date: todayStr,
          day: todayDay,
          total_members: Number(totalMembers),
          active_members: activeCount,
          membership_status_counts: membershipStatusCounts,
          at_risk_members: membershipStatusCounts.expiring_soon + membershipStatusCounts.expired + membershipStatusCounts.unpaid,
          expired_members: expiredCount,
          today_checkins: Number(checkinsToday),
          attendance_week: attendanceWeek.map(day => ({ date: day.date, count: Number(day.count) })),
          expiring_soon_count: expiringSoon.length,
          expiring_soon: expiringSoon,
          gym: settings,
          today_classes: todayClasses.map(c => {
            const capacity = Number(c.capacity);
            const checked_in = attendanceByClass.get(Number(c.id)) || 0;
            return {
              ...c,
              id: Number(c.id),
              capacity,
              checked_in,
              occupancy_percent: capacity > 0 ? Math.min(100, Math.round((checked_in / capacity) * 100)) : 0
            };
          }),
          attendance_heatmap: Array.from({ length: 7 }, (_, weekday) => ({
            weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][weekday],
            blocks: Array.from({ length: 12 }, (_, timeBlock) => activityBySlot.get(`${weekday}:${timeBlock}`) || 0)
          })),
          membership_plan_mix: membershipPlanMix.map(plan => ({
            plan_name: plan.plan_name,
            member_count: Number(plan.member_count),
            revenue: Number(plan.revenue || 0)
          }))
        });
      }

      // Activity Log
      if (pathname === '/api/activity' && method === 'GET') {
        const eventType = (url.searchParams.get('type') || '').trim();
        const search = (url.searchParams.get('search') || '').trim();
        const from = (url.searchParams.get('from') || '').trim();
        const to = (url.searchParams.get('to') || '').trim();
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit') || 200), 1), 500);
        const conditions = [];
        const params = [];

        if (eventType) {
          conditions.push('a.event_type = ?');
          params.push(eventType);
        }
        if (search) {
          conditions.push('(a.title LIKE ? OR a.details LIKE ? OR m.full_name LIKE ? OR m.phone LIKE ?)');
          const pattern = `%${search}%`;
          params.push(pattern, pattern, pattern, pattern);
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(from)) {
          conditions.push("date(a.created_at) >= date(?)");
          params.push(from);
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
          conditions.push("date(a.created_at) <= date(?)");
          params.push(to);
        }

        const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
        const records = db.prepare(`
          SELECT a.id, a.event_type, a.title, a.details, a.member_id, a.amount, a.created_at,
                 m.full_name AS member_name, m.phone AS member_phone
          FROM activity_logs a
          LEFT JOIN members m ON m.id = a.member_id
          ${where}
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT ?
        `).all(...params, limit);

        return sendJson(res, 200, records.map(record => ({
          ...record,
          id: Number(record.id),
          member_id: record.member_id === null ? null : Number(record.member_id),
          amount: Number(record.amount || 0)
        })));
      }

      // Finance Summary and Payment Ledger
      if (pathname === '/api/finance' && method === 'GET') {
        const from = (url.searchParams.get('from') || '').trim();
        const to = (url.searchParams.get('to') || '').trim();
        const subscriptionConditions = [];
        const attendanceConditions = [];
        const subscriptionParams = [];
        const attendanceParams = [];

        if (/^\d{4}-\d{2}-\d{2}$/.test(from)) {
          subscriptionConditions.push("date(s.created_at) >= date(?)");
          attendanceConditions.push("date(a.check_in_time) >= date(?)");
          subscriptionParams.push(from);
          attendanceParams.push(from);
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
          subscriptionConditions.push("date(s.created_at) <= date(?)");
          attendanceConditions.push("date(a.check_in_time) <= date(?)");
          subscriptionParams.push(to);
          attendanceParams.push(to);
        }

        const subscriptionWhere = subscriptionConditions.length ? `AND ${subscriptionConditions.join(' AND ')}` : '';
        const attendanceWhere = attendanceConditions.length ? `AND ${attendanceConditions.join(' AND ')}` : '';
        const subscriptionTotals = db.prepare(`
          SELECT
            COALESCE(SUM(CASE WHEN date(s.created_at) = date('now', 'localtime') THEN s.amount_paid ELSE 0 END), 0) AS daily_gross,
            COALESCE(SUM(CASE WHEN strftime('%Y-%m', s.created_at) = strftime('%Y-%m', 'now', 'localtime') THEN s.amount_paid ELSE 0 END), 0) AS monthly_gross,
            COALESCE(SUM(CASE WHEN strftime('%Y', s.created_at) = strftime('%Y', 'now', 'localtime') THEN s.amount_paid ELSE 0 END), 0) AS annual_gross,
            COALESCE(SUM(s.amount_paid), 0) AS lifetime_gross,
            COALESCE(SUM(MAX(s.price - s.amount_paid, 0)), 0) AS outstanding,
            COUNT(*) AS plan_count,
            SUM(CASE WHEN s.amount_paid >= s.price THEN 1 ELSE 0 END) AS paid_count,
            SUM(CASE WHEN s.amount_paid < s.price THEN 1 ELSE 0 END) AS outstanding_count
          FROM subscriptions s
          WHERE 1 = 1 ${subscriptionWhere}
        `).get(...subscriptionParams);
        const attendanceTotals = db.prepare(`
          SELECT
            COALESCE(SUM(CASE WHEN date(a.check_in_time) = date('now', 'localtime') THEN a.payment_amount ELSE 0 END), 0) AS daily_gross,
            COALESCE(SUM(CASE WHEN strftime('%Y-%m', a.check_in_time) = strftime('%Y-%m', 'now', 'localtime') THEN a.payment_amount ELSE 0 END), 0) AS monthly_gross,
            COALESCE(SUM(CASE WHEN strftime('%Y', a.check_in_time) = strftime('%Y', 'now', 'localtime') THEN a.payment_amount ELSE 0 END), 0) AS annual_gross,
            COALESCE(SUM(a.payment_amount), 0) AS lifetime_gross,
            COALESCE(SUM(MAX(a.payment_due - a.payment_amount, 0)), 0) AS outstanding,
            COUNT(*) AS plan_count,
            SUM(CASE WHEN a.payment_amount >= a.payment_due THEN 1 ELSE 0 END) AS paid_count,
            SUM(CASE WHEN a.payment_amount < a.payment_due THEN 1 ELSE 0 END) AS outstanding_count
          FROM attendance a
          WHERE a.payment_amount > 0 ${attendanceWhere}
        `).get(...attendanceParams);

        const transactions = db.prepare(`
          SELECT id, member_id, plan_name, start_date, end_date, price, amount_paid, payment_status,
                 notes, created_at, full_name, phone, payment_source
          FROM (
            SELECT s.id, s.member_id, s.plan_name, s.start_date, s.end_date, s.price, s.amount_paid,
                   s.payment_status, s.notes, s.created_at, m.full_name, m.phone,
                   'plan' AS payment_source, s.created_at AS sort_time
            FROM subscriptions s
            JOIN members m ON m.id = s.member_id
            WHERE 1 = 1 ${subscriptionWhere}
            UNION ALL
            SELECT a.id, a.member_id, 'Check-in / Day Pass' AS plan_name,
                   date(a.check_in_time) AS start_date, date(a.check_in_time) AS end_date,
                   a.payment_due AS price, a.payment_amount AS amount_paid, a.payment_status, a.notes,
                   a.check_in_time AS created_at, m.full_name, m.phone,
                   'check_in' AS payment_source, a.check_in_time AS sort_time
            FROM attendance a
            JOIN members m ON m.id = a.member_id
            WHERE a.payment_due > 0 ${attendanceWhere}
          )
          ORDER BY sort_time DESC, id DESC
          LIMIT 500
        `).all(...subscriptionParams, ...attendanceParams);

        const totals = ['daily_gross', 'monthly_gross', 'annual_gross', 'lifetime_gross', 'outstanding', 'plan_count', 'paid_count', 'outstanding_count']
          .reduce((result, key) => {
            result[key] = Number(subscriptionTotals[key] || 0) + Number(attendanceTotals[key] || 0);
            return result;
          }, {});
        const previousMonthGross = Number(db.prepare(`
          SELECT COALESCE(SUM(amount), 0) AS gross
          FROM (
            SELECT amount_paid AS amount, created_at AS paid_at FROM subscriptions
            UNION ALL
            SELECT payment_amount AS amount, check_in_time AS paid_at
            FROM attendance WHERE payment_due > 0
          )
          WHERE strftime('%Y-%m', paid_at) = strftime('%Y-%m', 'now', 'localtime', '-1 month')
        `).get().gross || 0);

        const now = new Date();
        const today = getLocalDateString(now);
        const currentYear = now.getFullYear();
        const chartPeriod = ['daily', 'monthly', 'annual'].includes(url.searchParams.get('chart_period'))
          ? url.searchParams.get('chart_period')
          : 'daily';
        let chartDate = (url.searchParams.get('chart_date') || '').trim();
        let chartConfig;

        if (chartPeriod === 'daily') {
          const candidate = new Date(`${chartDate}T12:00:00`);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(chartDate) || Number.isNaN(candidate.getTime()) || getLocalDateString(candidate) !== chartDate || chartDate > today) {
            chartDate = today;
          }
          chartConfig = {
            format: '%H', start: chartDate, end: chartDate,
            buckets: Array.from({ length: 24 }, (_, hour) => ({
              key: String(hour).padStart(2, '0'),
              label: `${hour % 12 || 12}${hour < 12 ? 'a' : 'p'}`
            }))
          };
        } else if (chartPeriod === 'monthly') {
          const monthMatch = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(chartDate);
          if (!monthMatch || Number(monthMatch[1]) < 1900 || chartDate > today.slice(0, 7)) {
            chartDate = today.slice(0, 7);
          }
          const [year, month] = chartDate.split('-').map(Number);
          const monthStart = `${chartDate}-01`;
          const monthEnd = getLocalDateString(new Date(year, month, 0));
          const monthDayCount = new Date(year, month, 0).getDate();
          chartConfig = {
            format: '%Y-%m-%d', start: monthStart, end: monthEnd,
            buckets: Array.from({ length: monthDayCount }, (_, index) => {
              const date = getLocalDateString(new Date(year, month - 1, index + 1));
              return { key: date, label: String(index + 1) };
            })
          };
        } else {
          if (!/^\d{4}$/.test(chartDate) || Number(chartDate) < 1900 || Number(chartDate) > currentYear) {
            chartDate = String(currentYear);
          }
          const year = Number(chartDate);
          chartConfig = {
            format: '%Y-%m', start: `${chartDate}-01-01`, end: `${chartDate}-12-31`,
            buckets: Array.from({ length: 12 }, (_, index) => ({
              key: `${chartDate}-${String(index + 1).padStart(2, '0')}`,
              label: new Date(year, index, 1).toLocaleDateString('en-US', { month: 'short' })
            }))
          };
        }

        const rows = db.prepare(`
          SELECT bucket, SUM(received) AS received, SUM(outstanding) AS outstanding
          FROM (
            SELECT strftime(?, s.created_at) AS bucket,
                   s.amount_paid AS received,
                   MAX(s.price - s.amount_paid, 0) AS outstanding
            FROM subscriptions s
            WHERE date(s.created_at) >= date(?) AND date(s.created_at) <= date(?)
            UNION ALL
            SELECT strftime(?, a.check_in_time) AS bucket,
                   a.payment_amount AS received,
                   MAX(a.payment_due - a.payment_amount, 0) AS outstanding
            FROM attendance a
            WHERE a.payment_due > 0
              AND date(a.check_in_time) >= date(?) AND date(a.check_in_time) <= date(?)
          )
          WHERE bucket IS NOT NULL
          GROUP BY bucket
        `).all(chartConfig.format, chartConfig.start, chartConfig.end, chartConfig.format, chartConfig.start, chartConfig.end);
        const valuesByBucket = new Map(rows.map(row => [row.bucket, {
          received: Number(row.received || 0),
          outstanding: Number(row.outstanding || 0)
        }]));
        const chartSeries = {
          [chartPeriod]: chartConfig.buckets.map(bucket => ({
            ...bucket,
            ...(valuesByBucket.get(bucket.key) || { received: 0, outstanding: 0 })
          }))
        };

        return sendJson(res, 200, {
          totals: {
            daily_gross: totals.daily_gross,
            monthly_gross: totals.monthly_gross,
            annual_gross: totals.annual_gross,
            previous_month_gross: previousMonthGross,
            lifetime_gross: totals.lifetime_gross,
            outstanding: totals.outstanding,
            plan_count: totals.plan_count,
            paid_count: totals.paid_count,
            outstanding_count: totals.outstanding_count
          },
          chart_series: chartSeries,
          transactions: transactions.map(transaction => ({
            ...transaction,
            id: Number(transaction.id),
            member_id: Number(transaction.member_id),
            price: Number(transaction.price || 0),
            amount_paid: Number(transaction.amount_paid || 0),
            balance: Math.max(Number(transaction.price || 0) - Number(transaction.amount_paid || 0), 0)
          }))
        });
      }

      // Quick Search Members (for receptionist check-in station)
      if (pathname === '/api/members/search' && method === 'GET') {
        const query = (url.searchParams.get('q') || '').trim();
        if (!query) {
          return sendJson(res, 200, []);
        }

        const sql = `
          SELECT id, full_name, phone, email, notes, status 
          FROM members 
          WHERE (full_name LIKE ? OR phone LIKE ?) AND status = 'active'
          ORDER BY full_name ASC 
          LIMIT 10
        `;
        const pattern = `%${query}%`;
        const members = db.prepare(sql).all(pattern, pattern);

        const enriched = members.map(m => {
          const subStatus = getMemberSubscriptionStatus(m.id);
          return {
            ...m,
            id: Number(m.id),
            subscription: subStatus
          };
        });

        return sendJson(res, 200, enriched);
      }

      // Members List (Full with filtering)
      if (pathname === '/api/members' && method === 'GET') {
        const filter = url.searchParams.get('filter') || 'all';
        const search = (url.searchParams.get('search') || '').trim();

        let sql = `SELECT * FROM members WHERE status != 'deleted'`;
        const params = [];

        if (search) {
          sql += ` AND (full_name LIKE ? OR phone LIKE ? OR email LIKE ?)`;
          const p = `%${search}%`;
          params.push(p, p, p);
        }
        sql += ` ORDER BY full_name ASC`;

        const members = db.prepare(sql).all(...params);
        let enriched = members.map(m => {
          const sub = getMemberSubscriptionStatus(m.id);
          return {
            ...m,
            id: Number(m.id),
            subscription: sub
          };
        });

        if (filter === 'active') {
          enriched = enriched.filter(m => m.subscription.status === 'active' || m.subscription.status === 'expiring_soon');
        } else if (filter === 'expired') {
          enriched = enriched.filter(m => m.subscription.status === 'expired');
        } else if (filter === 'expiring_soon') {
          enriched = enriched.filter(m => m.subscription.status === 'expiring_soon');
        } else if (filter === 'unpaid') {
          enriched = enriched.filter(m => m.subscription.status === 'unpaid');
        } else if (filter === 'none') {
          enriched = enriched.filter(m => m.subscription.status === 'none');
        }

        return sendJson(res, 200, enriched);
      }

      // Member Single Details (with full subscription & attendance history)
      const memberIdMatch = pathname.match(/^\/api\/members\/(\d+)$/);
      if (memberIdMatch && method === 'GET') {
        const memberId = Number(memberIdMatch[1]);
        const member = db.prepare(`SELECT * FROM members WHERE id = ?`).get(memberId);
        if (!member) return sendError(res, 404, 'Member not found');

        const subStatus = getMemberSubscriptionStatus(memberId);
        const allSubs = db.prepare(`
          SELECT * FROM subscriptions WHERE member_id = ? ORDER BY end_date DESC, id DESC
        `).all(memberId);

        const recentAttendance = db.prepare(`
          SELECT a.*, c.name as class_name 
          FROM attendance a 
          LEFT JOIN classes c ON a.class_id = c.id
          WHERE a.member_id = ? 
          ORDER BY a.check_in_time DESC 
          LIMIT 25
        `).all(memberId);

        return sendJson(res, 200, {
          ...member,
          id: Number(member.id),
          current_subscription: subStatus,
          subscriptions: allSubs.map(s => ({
            ...s,
            id: Number(s.id),
            member_id: Number(s.member_id),
            price: Number(s.price)
          })),
          attendance: recentAttendance.map(a => ({
            ...a,
            id: Number(a.id),
            member_id: Number(a.member_id)
          }))
        });
      }

      // Create Member (with optional initial subscription)
      if (pathname === '/api/members' && method === 'POST') {
        const body = await readRequestBody(req);
        if (!body.full_name || !body.phone) {
          return sendError(res, 400, 'Full name and phone number are required');
        }

        if (!isKenyanPhone(body.phone.trim())) {
          return sendError(res, 400, 'Phone number must use Kenyan format, e.g. 0700123456 or +254 700123456');
        }

        const existing = db.prepare(`SELECT id FROM members WHERE phone = ?`).get(body.phone.trim());
        if (existing) {
          return sendError(res, 400, 'A member with this phone number already exists');
        }

        const insertMember = db.prepare(`
          INSERT INTO members (full_name, phone, email, emergency_contact, notes, status)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        const result = insertMember.run(
          body.full_name.trim(),
          body.phone.trim(),
          (body.email || '').trim(),
          (body.emergency_contact || '').trim(),
          (body.notes || '').trim(),
          body.status || 'active'
        );
        const newMemberId = Number(result.lastInsertRowid);

        if (body.initial_plan && body.initial_plan.plan_name) {
          const plan = body.initial_plan;
          const startDate = plan.start_date || getLocalDateString();
          let endDate = plan.end_date;

          if (!endDate && plan.duration_months) {
            const d = new Date(startDate + 'T00:00:00');
            d.setMonth(d.getMonth() + Number(plan.duration_months));
            endDate = getLocalDateString(d);
          }

          if (endDate) {
            const initialSubscription = db.prepare(`
              INSERT INTO subscriptions (member_id, plan_name, start_date, end_date, price, amount_paid, payment_status, notes)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
              newMemberId,
              plan.plan_name,
              startDate,
              endDate,
              Number(plan.price || 0),
              plan.payment_status === 'paid' ? Number(plan.price || 0) : Number(plan.amount_paid || 0),
              plan.payment_status || 'paid',
              plan.notes || ''
            );
            logActivity(
              'renewal',
              'Membership Plan Created',
              `${body.full_name.trim()} enrolled in ${plan.plan_name} (${plan.payment_status || 'paid'}) until ${endDate}`,
              newMemberId,
              Number(plan.price || 0)
            );
          }
        }

        logActivity('registration', 'New Member Registered', `${body.full_name.trim()} (${body.phone.trim()}) joined`, newMemberId);

        return sendJson(res, 201, { id: newMemberId, message: 'Member created successfully' });
      }

      // Register and check in a new non-member guest in one transaction.
      if (pathname === '/api/guest-checkin' && method === 'POST') {
        const body = await readRequestBody(req);
        const fullName = String(body.full_name || '').trim();
        const phone = String(body.phone || '').trim();
        const paymentAmount = Number(body.payment_amount || 0);
        const accessType = body.access_type === 'partial' ? 'partial' : 'full';
        const paymentDue = accessType === 'partial' ? 150 : 200;
        const paymentStatus = paymentAmount >= paymentDue ? 'paid' : paymentAmount > 0 ? 'partial' : 'unpaid';

        if (!fullName || !phone) return sendError(res, 400, 'Client name and phone number are required');
        if (!isKenyanPhone(phone)) return sendError(res, 400, 'Phone number must use Kenyan format, e.g. 0700123456 or +254 700123456');
        if (!Number.isFinite(paymentAmount) || paymentAmount < 0) return sendError(res, 400, 'payment_amount must be a non-negative number');
        if (paymentAmount > paymentDue) return sendError(res, 400, `Guest payment cannot exceed the KSh ${paymentDue} access fee`);

        const existing = db.prepare(`SELECT id FROM members WHERE phone = ?`).get(phone);
        if (existing) return sendError(res, 409, 'A client with this phone number already exists. Search for them to check in.');

        const classId = body.class_id ? Number(body.class_id) : null;
        const createGuest = db.prepare(`
          INSERT INTO members (full_name, phone, status, notes)
          VALUES (?, ?, 'active', 'Registered from guest check-in')
        `);
        const attendance = db.prepare(`
          INSERT INTO attendance (member_id, class_id, status_at_checkin, payment_amount, payment_due, payment_status, notes)
          VALUES (?, ?, 'no_plan_override', ?, ?, ?, 'Guest / Day Pass')
        `);

        db.exec('BEGIN');
        try {
          const memberId = Number(createGuest.run(fullName, phone).lastInsertRowid);
          const attendanceId = Number(attendance.run(memberId, classId, paymentAmount, paymentDue, paymentStatus).lastInsertRowid);
          logActivity('registration', 'New Guest Registered', `${fullName} (${phone}) joined as a guest`, memberId);
          const className = classId ? db.prepare(`SELECT name FROM classes WHERE id = ?`).get(classId)?.name : null;
          logActivity(
            'override',
            `${fullName} Guest Check-In`,
            `${className ? `Class: ${className}` : 'General Gym Session'} • Guest / Day Pass`,
            memberId,
            paymentStatus === 'paid' ? paymentAmount : 0
          );
          db.exec('COMMIT');
          return sendJson(res, 201, { id: memberId, attendance_id: attendanceId, member_name: fullName, payment_due: paymentDue, balance: paymentDue - paymentAmount, message: `${fullName} registered and checked in successfully!` });
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      }

      // Update Member
      if (memberIdMatch && method === 'PUT') {
        const memberId = Number(memberIdMatch[1]);
        const body = await readRequestBody(req);

        if (!body.full_name || !body.phone) {
          return sendError(res, 400, 'Full name and phone number are required');
        }

        if (!isKenyanPhone(body.phone.trim())) {
          return sendError(res, 400, 'Phone number must use Kenyan format, e.g. 0700123456 or +254 700123456');
        }

        const dup = db.prepare(`SELECT id FROM members WHERE phone = ? AND id != ?`).get(body.phone.trim(), memberId);
        if (dup) return sendError(res, 400, 'Another member has this phone number');

        db.prepare(`
          UPDATE members 
          SET full_name = ?, phone = ?, email = ?, emergency_contact = ?, notes = ?, status = ?
          WHERE id = ?
        `).run(
          body.full_name.trim(),
          body.phone.trim(),
          (body.email || '').trim(),
          (body.emergency_contact || '').trim(),
          (body.notes || '').trim(),
          body.status || 'active',
          memberId
        );

        logActivity('profile_update', 'Client Profile Updated', `${body.full_name.trim()} profile details were updated`, memberId);

        return sendJson(res, 200, { message: 'Member updated successfully' });
      }

      // Delete Member
      if (memberIdMatch && method === 'DELETE') {
        const memberId = Number(memberIdMatch[1]);
        const member = db.prepare(`SELECT full_name FROM members WHERE id = ?`).get(memberId);
        if (!member) return sendError(res, 404, 'Member not found');
        db.prepare(`UPDATE members SET status = 'deleted' WHERE id = ?`).run(memberId);
        logActivity('profile_archive', 'Client Profile Archived', `${member.full_name} was archived; subscriptions and attendance were preserved`, memberId);
        return sendJson(res, 200, { message: 'Member archived successfully; related records were preserved' });
      }

      // Add Subscription to Member (Renewal)
      const memberSubMatch = pathname.match(/^\/api\/members\/(\d+)\/subscriptions$/);
      if (memberSubMatch && method === 'POST') {
        const memberId = Number(memberSubMatch[1]);
        const body = await readRequestBody(req);

        if (!body.plan_name || !body.start_date || !body.end_date) {
          return sendError(res, 400, 'Plan name, start date, and end date are required');
        }

        const resSub = db.prepare(`
          INSERT INTO subscriptions (member_id, plan_name, start_date, end_date, price, amount_paid, payment_status, notes)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          memberId,
          body.plan_name ?? null,
          body.start_date ?? null,
          body.end_date ?? null,
          Number(body.price || 0),
          body.payment_status === 'paid' ? Number(body.price || 0) : Number(body.amount_paid || 0),
          body.payment_status || 'paid',
          body.notes || ''
        );

        const member = db.prepare(`SELECT full_name FROM members WHERE id = ?`).get(memberId);
        logActivity(
          'renewal',
          'Membership Renewed',
          `${member ? member.full_name : 'Member'} enrolled in ${body.plan_name} (${body.payment_status || 'paid'}) until ${body.end_date}`,
          memberId,
          Number(body.price || 0)
        );

        return sendJson(res, 201, { id: Number(resSub.lastInsertRowid), message: 'Subscription added successfully' });
      }

      // Update Subscription (e.g. mark as paid)
      const subIdMatch = pathname.match(/^\/api\/subscriptions\/(\d+)$/);
      if (subIdMatch && method === 'PUT') {
        const subId = Number(subIdMatch[1]);
        const body = await readRequestBody(req);
        const current = db.prepare(`SELECT * FROM subscriptions WHERE id = ?`).get(subId);
        if (!current) return sendError(res, 404, 'Subscription not found');

        const price = body.price !== undefined ? Number(body.price) : Number(current.price);
        const amountPaid = body.amount_paid !== undefined
          ? Number(body.amount_paid)
          : body.payment_status === 'paid' ? price : Number(current.amount_paid || 0);
        if (!Number.isFinite(price) || price < 0 || !Number.isFinite(amountPaid) || amountPaid < 0) {
          return sendError(res, 400, 'Amount paid must be a non-negative number');
        }
        const paymentStatus = amountPaid >= price ? 'paid' : amountPaid > 0 ? 'partial' : 'unpaid';

        db.prepare(`
          UPDATE subscriptions 
          SET plan_name = COALESCE(?, plan_name),
              start_date = COALESCE(?, start_date),
              end_date = COALESCE(?, end_date),
                price = ?,
                amount_paid = ?,
                payment_status = ?,
              notes = COALESCE(?, notes)
          WHERE id = ?
        `).run(
          body.plan_name ?? null,
          body.start_date ?? null,
          body.end_date ?? null,
          price,
          amountPaid,
          paymentStatus,
          body.notes ?? null,
          subId
        );

        const member = db.prepare(`SELECT full_name FROM members WHERE id = ?`).get(current.member_id);
        logActivity('payment', 'Membership Payment Updated', `${member?.full_name || 'Member'} payment updated to ${amountPaid} of ${price} (${paymentStatus})`, current.member_id, amountPaid - Number(current.amount_paid || 0));

        return sendJson(res, 200, { message: 'Subscription updated successfully', amount_paid: amountPaid, balance: Math.max(price - amountPaid, 0), payment_status: paymentStatus });
      }

      // Delete Subscription
      if (subIdMatch && method === 'DELETE') {
        const subId = Number(subIdMatch[1]);
        db.prepare(`DELETE FROM subscriptions WHERE id = ?`).run(subId);
        return sendJson(res, 200, { message: 'Subscription deleted successfully' });
      }

      // --- ATTENDANCE ROUTES ---

      // Today's Check-ins
      if (pathname === '/api/attendance/today' && method === 'GET') {
        const records = db.prepare(`
          SELECT a.id, a.member_id, a.check_in_time, a.status_at_checkin, a.payment_amount, a.payment_status, a.notes,
                 m.full_name, m.phone, c.name as class_name
          FROM attendance a
          JOIN members m ON a.member_id = m.id
          LEFT JOIN classes c ON a.class_id = c.id
          WHERE date(a.check_in_time) = date('now', 'localtime')
          ORDER BY a.check_in_time DESC
        `).all();

        return sendJson(res, 200, records.map(r => ({
          ...r,
          id: Number(r.id),
          member_id: Number(r.member_id)
        })));
      }

      // Record Check-in
      if (pathname === '/api/attendance' && method === 'POST') {
        const body = await readRequestBody(req);
        if (!body.member_id) return sendError(res, 400, 'member_id is required');

        const paymentAmount = Number(body.payment_amount || 0);
        if (!Number.isFinite(paymentAmount) || paymentAmount < 0) {
          return sendError(res, 400, 'payment_amount must be a non-negative number');
        }
        const paymentStatus = body.payment_status || (paymentAmount > 0 ? 'paid' : 'not_charged');
        if (!['paid', 'partial', 'unpaid', 'not_charged'].includes(paymentStatus)) {
          return sendError(res, 400, 'Invalid check-in payment status');
        }

        const memberId = Number(body.member_id);
        const member = db.prepare(`SELECT * FROM members WHERE id = ?`).get(memberId);
        if (!member) return sendError(res, 404, 'Member not found');

        const sub = getMemberSubscriptionStatus(memberId);

        const existingToday = db.prepare(`
          SELECT id, check_in_time FROM attendance 
          WHERE member_id = ? AND date(check_in_time) = date('now', 'localtime')
          ORDER BY check_in_time DESC LIMIT 1
        `).get(memberId);

        let statusAtCheckin = 'valid';

        if (sub.status === 'none') {
          if (!body.override) {
            return sendJson(res, 422, {
              status: 'blocked',
              reason: 'no_plan',
              message: `${member.full_name} has no active subscription. Override required.`,
              sub
            });
          }
          statusAtCheckin = 'no_plan_override';
        } else if (sub.status === 'expired') {
          if (!body.override) {
            return sendJson(res, 422, {
              status: 'blocked',
              reason: 'expired',
              message: `${member.full_name}'s subscription expired ${sub.days_expired} day(s) ago (${sub.end_date}). Override required.`,
              sub
            });
          }
          statusAtCheckin = 'expired_override';
        } else if (sub.status === 'unpaid') {
          if (!body.override) {
            return sendJson(res, 422, {
              status: 'blocked',
              reason: 'unpaid',
              message: `${member.full_name}'s membership is unpaid. Override required.`,
              sub
            });
          }
          statusAtCheckin = 'unpaid_override';
        }

        const classId = body.class_id ? Number(body.class_id) : null;
        const insertRes = db.prepare(`
          INSERT INTO attendance (member_id, class_id, status_at_checkin, payment_amount, payment_due, payment_status, notes)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(memberId, classId, statusAtCheckin, paymentAmount, paymentAmount, paymentStatus, body.notes || '');

        const className = classId
          ? db.prepare(`SELECT name FROM classes WHERE id = ?`).get(classId)?.name
          : null;
        logActivity(
          statusAtCheckin === 'valid' ? 'check_in' : 'override',
          `${member.full_name} Check-In`,
          `${className ? `Class: ${className}` : 'General Gym Session'} • Status: ${statusAtCheckin}`,
          memberId,
          paymentStatus === 'paid' ? paymentAmount : 0
        );

        return sendJson(res, 201, {
          id: Number(insertRes.lastInsertRowid),
          member_name: member.full_name,
          status_at_checkin: statusAtCheckin,
          already_checked_in_today: Boolean(existingToday),
          previous_checkin_time: existingToday ? existingToday.check_in_time : null,
          message: `${member.full_name} checked in successfully!`
        });
      }

      // Undo Check-in
      const attendanceIdMatch = pathname.match(/^\/api\/attendance\/(\d+)$/);
      if (attendanceIdMatch && method === 'PUT') {
        const attId = Number(attendanceIdMatch[1]);
        const body = await readRequestBody(req);
        const current = db.prepare(`SELECT payment_due FROM attendance WHERE id = ?`).get(attId);
        if (!current) return sendError(res, 404, 'Attendance record not found');

        const paymentAmount = Number(body.payment_amount);
        const paymentDue = Number(current.payment_due || 0);
        if (!Number.isFinite(paymentAmount) || paymentAmount < 0) {
          return sendError(res, 400, 'Payment must be a non-negative number');
        }
        const paymentStatus = paymentAmount >= paymentDue ? 'paid' : paymentAmount > 0 ? 'partial' : 'unpaid';
        db.prepare(`UPDATE attendance SET payment_amount = ?, payment_status = ? WHERE id = ?`).run(paymentAmount, paymentStatus, attId);
        return sendJson(res, 200, { message: 'Guest payment updated successfully', amount_paid: paymentAmount, balance: paymentDue - paymentAmount, payment_status: paymentStatus });
      }

      if (attendanceIdMatch && method === 'DELETE') {
        const attId = Number(attendanceIdMatch[1]);
        db.prepare(`DELETE FROM attendance WHERE id = ?`).run(attId);
        return sendJson(res, 200, { message: 'Attendance record removed' });
      }

      // --- CLASS TIMETABLE ROUTES ---

      // List Classes
      if (pathname === '/api/classes' && method === 'GET') {
        const dayFilter = url.searchParams.get('day');
        let sql = `SELECT * FROM classes WHERE active = 1`;
        const params = [];

        if (dayFilter) {
          sql += ` AND day_of_week = ?`;
          params.push(dayFilter);
        }

        sql += ` ORDER BY CASE day_of_week
          WHEN 'Monday' THEN 1
          WHEN 'Tuesday' THEN 2
          WHEN 'Wednesday' THEN 3
          WHEN 'Thursday' THEN 4
          WHEN 'Friday' THEN 5
          WHEN 'Saturday' THEN 6
          WHEN 'Sunday' THEN 7
        END, start_time ASC`;

        const classes = db.prepare(sql).all(...params);
        return sendJson(res, 200, classes.map(c => ({
          ...c,
          id: Number(c.id),
          capacity: Number(c.capacity)
        })));
      }

      // Create Class
      if (pathname === '/api/classes' && method === 'POST') {
        const body = await readRequestBody(req);
        if (!body.name || !body.instructor || !body.day_of_week || !body.start_time || !body.end_time) {
          return sendError(res, 400, 'Class name, instructor, day, start and end times are required');
        }

        const resClass = db.prepare(`
          INSERT INTO classes (name, instructor, day_of_week, start_time, end_time, room, capacity, active)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          body.name.trim(),
          body.instructor.trim(),
          body.day_of_week,
          body.start_time,
          body.end_time,
          (body.room || '').trim(),
          Number(body.capacity || 20),
          1
        );

        return sendJson(res, 201, { id: Number(resClass.lastInsertRowid), message: 'Class added successfully' });
      }

      // Update Class
      const classIdMatch = pathname.match(/^\/api\/classes\/(\d+)$/);
      if (classIdMatch && method === 'PUT') {
        const classId = Number(classIdMatch[1]);
        const body = await readRequestBody(req);

        db.prepare(`
          UPDATE classes 
          SET name = COALESCE(?, name),
              instructor = COALESCE(?, instructor),
              day_of_week = COALESCE(?, day_of_week),
              start_time = COALESCE(?, start_time),
              end_time = COALESCE(?, end_time),
              room = COALESCE(?, room),
              capacity = COALESCE(?, capacity),
              active = COALESCE(?, active)
          WHERE id = ?
        `).run(
          body.name,
          body.instructor,
          body.day_of_week,
          body.start_time,
          body.end_time,
          body.room,
          body.capacity !== undefined ? Number(body.capacity) : null,
          body.active !== undefined ? Number(body.active) : null,
          classId
        );

        return sendJson(res, 200, { message: 'Class updated successfully' });
      }

      // Delete Class
      if (classIdMatch && method === 'DELETE') {
        const classId = Number(classIdMatch[1]);
        db.prepare(`DELETE FROM classes WHERE id = ?`).run(classId);
        return sendJson(res, 200, { message: 'Class deleted successfully' });
      }

      return sendError(res, 404, 'API endpoint not found');
    }

    // --- STATIC FILES ---
    if (method === 'GET' || method === 'HEAD') {
      return serveStatic(req, res, pathname);
    }

    res.writeHead(405, { 'Content-Type': 'text/plain' });
    res.end('Method Not Allowed');

  } catch (err) {
    console.error('Server error:', err);
    sendError(res, 500, err.message || 'Internal Server Error');
  }
});

function startServer(port = PORT) {
  return new Promise((resolve, reject) => {
    const handleError = (error) => {
      server.off('listening', handleListening);
      reject(error);
    };
    const handleListening = () => {
      server.off('error', handleError);
      resolve(server.address().port);
    };

    server.once('error', handleError);
    server.once('listening', handleListening);
    server.listen(port, '127.0.0.1');
  });
}

if (require.main === module) {
  startServer().then((port) => {
    console.log(`====================================================`);
    console.log(`  GYM MANAGEMENT SYSTEM (Local Front-Desk Station)  `);
    console.log(`  Server running at: http://localhost:${port}        `);
    console.log(`  Database connected: ${DB_PATH}                    `);
    console.log(`====================================================`);
  }).catch((error) => {
    console.error('Unable to start server:', error);
    process.exitCode = 1;
  });
}

module.exports = { server, startServer };
