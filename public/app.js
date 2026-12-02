/**
 * XTREME GYM MANAGEMENT SYSTEM - FRONT-DESK CLIENT CONTROLLER
 * Zero external libraries, ultra-responsive, front-desk optimized.
 */

const apiBaseUrl = window.location.protocol === 'file:' || window.location.port === '8000'
  ? 'http://localhost:3000'
  : '';
const nativeFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  if (typeof input === 'string' && input.startsWith('/api/')) {
    return nativeFetch(`${apiBaseUrl}${input}`, init);
  }
  return nativeFetch(input, init);
};

class GymApp {
  constructor() {
    this.currentTab = 'overview';
    this.currentMemberFilter = 'all';
    this.currentClassDayFilter = '';
    this.searchDebounceTimer = null;
    this.selectedMember = null;
    this.activeMemberDetailId = null;
    this.audioCtx = null;
    this.gymSettings = null;
    this.activeAlertData = null;
    this.pendingGymLogo = null;
    this.financeChartPeriod = 'daily';
    this.financeChartType = 'bar';
    this.attendanceChartPeriod = 'daily';
    this.attendanceChartRequestId = 0;
  }

  // --- INITIALIZATION ---
  async init() {
    this.initTheme();
    this.initClock();
    this.initKeyboardShortcuts();
    this.initSearchInput();
    this.initAlertTextarea();
    this.initFinancePaymentModal();
    this.initFinanceChartControls();
    await this.loadGymSettings();
    this.loadDashboardStats();
    this.loadTodayAttendance();
    this.loadClasses();
    this.loadMembers();
    this.loadRenewalsAlerts();

    // Auto-refresh stats and attendance every 60 seconds
    setInterval(() => {
      this.loadDashboardStats();
      if (this.currentTab === 'checkin') {
        this.loadTodayAttendance();
      } else if (this.currentTab === 'activity') {
        this.loadActivity();
      } else if (this.currentTab === 'finance') {
        this.loadFinance();
      }
    }, 60000);
  }

  initTheme() {
    const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    this.setTheme(theme, false);
  }

  toggleTheme() {
    const nextTheme = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    this.setTheme(nextTheme);
  }

  setTheme(theme, persist = true) {
    document.documentElement.dataset.theme = theme;
    const toggle = document.getElementById('themeToggle');
    const icon = document.getElementById('themeToggleIcon');
    const label = document.getElementById('themeToggleLabel');
    const nextLabel = theme === 'dark' ? 'Light' : 'Dark';
    if (toggle) {
      toggle.setAttribute('aria-label', `Switch to ${nextLabel.toLowerCase()} theme`);
      toggle.title = `Switch to ${nextLabel.toLowerCase()} theme`;
    }
    if (icon) icon.textContent = theme === 'dark' ? '☼' : '☾';
    if (label) label.textContent = nextLabel;
    if (persist) {
      try {
        localStorage.setItem('gymnast-theme', theme);
      } catch (error) {
        console.warn('Could not save theme preference:', error);
      }
    }
  }

  initAlertTextarea() {
    const area = document.getElementById('alertMessageTextarea');
    const count = document.getElementById('alertCharCount');
    if (area && count) {
      area.addEventListener('input', () => {
        count.textContent = `${area.value.length} characters`;
      });
    }
  }

  initFinancePaymentModal() {
    const form = document.getElementById('financePaymentForm');
    if (form) form.addEventListener('submit', (event) => this.handleFinancePaymentSubmit(event));
    const logoInput = document.getElementById('settingsGymLogo');
    if (logoInput) logoInput.addEventListener('change', (event) => this.handleGymLogoSelection(event));
  }

  initFinanceChartControls() {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const dateInput = document.getElementById('financeChartDate');
    const monthInput = document.getElementById('financeChartMonth');
    const yearInput = document.getElementById('financeChartYear');

    if (dateInput) {
      dateInput.value = today;
      dateInput.max = today;
    }
    if (monthInput) {
      monthInput.value = today.slice(0, 7);
      monthInput.max = today.slice(0, 7);
    }
    if (yearInput) {
      yearInput.value = String(now.getFullYear());
      yearInput.min = '1900';
      yearInput.max = String(now.getFullYear());
    }
    this.updateFinanceChartDateControl();
  }

  updateFinanceChartDateControl() {
    const activeControl = {
      daily: 'financeChartDate',
      monthly: 'financeChartMonth',
      annual: 'financeChartYear'
    }[this.financeChartPeriod];
    document.querySelectorAll('.chart-date-input').forEach(input => {
      input.classList.toggle('hidden', input.id !== activeControl);
    });
  }

  // Web Audio synthetic chimes (No sound files needed)
  playAudioFeedback(type = 'success') {
    try {
      if (!this.audioCtx) {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return;
        this.audioCtx = new AudioContext();
      }
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume();
      }

      const now = this.audioCtx.currentTime;
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);

      if (type === 'success') {
        // High 2-tone pleasant ping (D5 -> A5)
        osc.type = 'sine';
        osc.frequency.setValueAtTime(587.33, now);
        osc.frequency.setValueAtTime(880.00, now + 0.08);
        gain.gain.setValueAtTime(0.15, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
        osc.start(now);
        osc.stop(now + 0.3);
      } else if (type === 'warning') {
        // Double low beep
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(220, now);
        gain.gain.setValueAtTime(0.2, now);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 0.25);
        osc.start(now);
        osc.stop(now + 0.25);
      }
    } catch (e) {
      // Audio not supported or blocked, ignore gracefully
    }
  }

  initClock() {
    const timeEl = document.getElementById('liveTime');
    const dateEl = document.getElementById('liveDate');

    const updateTime = () => {
      const now = new Date();
      timeEl.textContent = now.toLocaleTimeString('en-US', { hour12: false });
      dateEl.textContent = now.toLocaleDateString('en-US', { 
        weekday: 'short', 
        month: 'short', 
        day: 'numeric', 
        year: 'numeric' 
      });
    };
    updateTime();
    setInterval(updateTime, 1000);
  }

  initKeyboardShortcuts() {
    window.addEventListener('keydown', (e) => {
      // '/' focuses search bar from anywhere
      if (e.key === '/' && document.activeElement.tagName !== 'INPUT') {
        e.preventDefault();
        this.switchTab('checkin');
        const searchInput = document.getElementById('checkinSearchInput');
        if (searchInput) searchInput.focus();
      }
      // 'Escape' closes open modals
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-overlay').forEach(m => m.classList.add('hidden'));
      }
    });
  }

  // Switch Main Navigation Tabs
  switchTab(tabName) {
    this.currentTab = tabName;
    document.querySelectorAll('.nav-tab').forEach(btn => {
      const isActive = btn.dataset.tab === tabName;
      btn.classList.toggle('active', isActive);
      if (isActive) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });

    document.querySelectorAll('.view-panel').forEach(panel => {
      panel.classList.remove('active');
    });

    const target = {
      'overview': 'viewOverview',
      'checkin': 'viewCheckin',
      'members': 'viewMembers',
      'classes': 'viewClasses',
      'renewals': 'viewRenewals',
      'activity': 'viewActivity',
      'finance': 'viewFinance'
    }[tabName];

    if (target) {
      document.getElementById(target).classList.add('active');
    }

    if (tabName === 'overview') {
      this.loadDashboardStats();
    } else if (tabName === 'checkin') {
      const searchInput = document.getElementById('checkinSearchInput');
      if (searchInput) searchInput.focus();
    } else if (tabName === 'members') {
      this.loadMembers();
    } else if (tabName === 'classes') {
      this.loadClasses();
    } else if (tabName === 'renewals') {
      this.loadRenewalsAlerts();
    } else if (tabName === 'activity') {
      this.loadActivity();
    } else if (tabName === 'finance') {
      this.loadFinance();
    }
  }

  // --- GYM PROFILE & SETTINGS ---
  async loadGymSettings() {
    try {
      const res = await fetch('/api/settings');
      if (!res.ok) return;
      const data = await res.json();
      this.gymSettings = data;
      this.applyGymSettingsToUI(data);

      if (!data.is_configured) {
        this.openGymSettingsModal(true); // Force onboarding modal on first login / launch
      }
    } catch (err) {
      console.error('Failed to load gym settings:', err);
    }
  }

  applyGymSettingsToUI(settings) {
    const title = document.getElementById('gymTitle');
    const subtitle = document.getElementById('gymSubtitle');
    const logoWrap = document.getElementById('gymLogoWrap');
    const logoImg = document.getElementById('gymLogoImage');
    const logoFallback = document.getElementById('gymLogoFallback');

    if (logoWrap && logoImg && logoFallback) {
      logoImg.onerror = () => {
        logoImg.style.display = 'none';
        logoFallback.style.display = 'block';
      };
      const logoUrl = settings.gym_logo?.trim();
      if (logoUrl) {
        logoImg.src = logoUrl;
        logoImg.alt = `${settings.gym_name || 'Gym'} logo`;
        logoImg.style.display = 'block';
        logoFallback.style.display = 'none';
      } else {
        logoImg.onerror = null;
        logoImg.removeAttribute('src');
        logoImg.style.display = 'none';
        logoFallback.style.display = 'block';
      }
    }

    if (title) {
      title.textContent = settings.gym_name || 'GYMNAST';
    }

    if (subtitle) {
      if (settings.gym_name) {
        subtitle.textContent = `${settings.gym_name} • ${settings.gym_phone || 'Front-Desk'}`;
        document.title = `Gymnast - ${settings.gym_name}`;
      } else {
        subtitle.textContent = 'Please register your gym profile';
        document.title = 'Gymnast';
      }
    }
  }

  openGymSettingsModal(isForced = false) {
    const title = document.getElementById('gymSettingsTitle');
    const banner = document.getElementById('gymSettingsBanner');
    const closeBtn = document.getElementById('gymSettingsCloseBtn');
    const cancelBtn = document.getElementById('btnCancelGymSettings');

    if (isForced) {
      title.textContent = 'Welcome to Gymnast - Register Your Gym';
      banner.innerHTML = '<strong>First-Time Setup:</strong> Please register your gym name, phone number, and official email. This information will brand your reception station and be automatically attached to client alert notifications.';
      if (closeBtn) closeBtn.classList.add('hidden');
      if (cancelBtn) cancelBtn.classList.add('hidden');
    } else {
      title.textContent = 'Gym Profile & Contact Settings';
      banner.innerHTML = 'Update your gym information. These credentials appear on your dashboard header, client SMS/WhatsApp alerts, and email notifications.';
      if (closeBtn) closeBtn.classList.remove('hidden');
      if (cancelBtn) cancelBtn.classList.remove('hidden');
    }

    if (this.gymSettings) {
      document.getElementById('settingsGymName').value = this.gymSettings.gym_name || '';
      document.getElementById('settingsGymPhone').value = this.gymSettings.gym_phone || '';
      document.getElementById('settingsGymEmail').value = this.gymSettings.gym_email || '';
      document.getElementById('settingsGymAddress').value = this.gymSettings.gym_address || '';
      document.getElementById('settingsGymTagline').value = this.gymSettings.gym_tagline || '';
      this.pendingGymLogo = this.gymSettings.gym_logo || null;
      this.updateGymLogoUploadPreview(this.pendingGymLogo);
    }

    this.openModal('modalGymSettings');
  }

  async handleGymSettingsSubmit(e) {
    e.preventDefault();
    const form = e.target;
    const formData = new FormData(form);

    const payload = {
      gym_name: formData.get('gym_name'),
      gym_phone: formData.get('gym_phone'),
      gym_email: formData.get('gym_email'),
      gym_address: formData.get('gym_address'),
      gym_tagline: formData.get('gym_tagline'),
      gym_logo: this.pendingGymLogo || ''
    };

    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();

      if (!res.ok) {
          this.showToast(data.error || 'Could not save settings. Make sure the Gymnast server is running.', 'danger');
        return;
      }

      this.gymSettings = data.settings;
      this.applyGymSettingsToUI(this.gymSettings);
      this.closeModal('modalGymSettings');
      this.showToast(`Gym registered: ${this.gymSettings.gym_name}`, 'success');
      this.loadDashboardStats();
    } catch (err) {
        this.showToast('Network error while saving settings', 'danger');
    }
  }

  handleGymLogoSelection(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      this.showToast('Please choose an image file.', 'danger');
      e.target.value = '';
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      this.showToast('Logo image must be 2 MB or smaller.', 'danger');
      e.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      this.pendingGymLogo = reader.result;
      this.updateGymLogoUploadPreview(this.pendingGymLogo);
    };
    reader.readAsDataURL(file);
  }

  updateGymLogoUploadPreview(logoData) {
    const wrap = document.getElementById('gymLogoUploadPreviewWrap');
    const preview = document.getElementById('gymLogoUploadPreview');
    if (!wrap || !preview) return;
    if (logoData) {
      preview.src = logoData;
      wrap.classList.remove('hidden');
    } else {
      preview.removeAttribute('src');
      wrap.classList.add('hidden');
    }
  }

  clearGymLogoSelection() {
    this.pendingGymLogo = null;
    const input = document.getElementById('settingsGymLogo');
    if (input) input.value = '';
    this.updateGymLogoUploadPreview(null);
  }

  // --- CLIENT ALERTS & NOTIFICATIONS ---
  async openAlertModal(memberId, defaultType = 'expiring_soon') {
    try {
      const res = await fetch(`/api/alerts/preview?member_id=${memberId}&type=${defaultType}`);
      if (!res.ok) {
        const err = await res.json();
        this.showToast(err.error || 'Failed to generate alert preview', 'danger');
        return;
      }
      const data = await res.json();
      this.activeAlertData = data;

      document.getElementById('alertRecipientName').textContent = data.member_name;
      document.getElementById('alertRecipientPhone').textContent = data.member_phone || 'No Phone';
      document.getElementById('alertRecipientEmail').textContent = data.member_email || 'No Email';
      document.getElementById('alertSenderGymName').textContent = data.gym_name || 'Gymnast';

      this.updateAlertTypePills(defaultType);

      const textarea = document.getElementById('alertMessageTextarea');
      textarea.value = data.sms_text;
      const count = document.getElementById('alertCharCount');
      if (count) count.textContent = `${textarea.value.length} characters`;

      this.openModal('modalSendAlert');
    } catch (err) {
      console.error('Error opening alert modal:', err);
      this.showToast('Failed to prepare client alert', 'danger');
    }
  }

  updateAlertTypePills(activeType) {
    document.querySelectorAll('#alertTypePills .pill').forEach(p => {
      p.classList.toggle('active', p.dataset.type === activeType);
    });
    const badge = document.getElementById('alertModalTypeBadge');
    if (badge) {
      const labels = {
        'expiring_soon': 'Expiring Soon',
        'expired': 'Expired / Lapsed',
        'unpaid': 'Payment Pending',
        'welcome': 'Welcome / General'
      };
      badge.textContent = labels[activeType] || activeType;
    }
  }

  async changeAlertType(type) {
    if (!this.activeAlertData) return;
    try {
      const memberId = this.activeAlertData.member_id;
      const res = await fetch(`/api/alerts/preview?member_id=${memberId}&type=${type}`);
      if (!res.ok) return;
      const data = await res.json();
      this.activeAlertData = data;

      this.updateAlertTypePills(type);

      const textarea = document.getElementById('alertMessageTextarea');
      textarea.value = data.sms_text;
      const count = document.getElementById('alertCharCount');
      if (count) count.textContent = `${textarea.value.length} characters`;
    } catch (err) {
      console.error('Failed to change alert type:', err);
    }
  }

  dispatchWhatsApp() {
    if (!this.activeAlertData) return;
    const phone = (this.activeAlertData.member_phone || '').replace(/[^0-9]/g, '');
    const text = document.getElementById('alertMessageTextarea').value;

    if (!phone) {
      this.showToast('Member does not have a valid numeric phone number', 'warning');
      return;
    }

    const url = `https://api.whatsapp.com/send?phone=${encodeURIComponent(phone)}&text=${encodeURIComponent(text)}`;
    window.open(url, '_blank');
    this.showToast('Opening WhatsApp with pre-filled alert message', 'success');
  }

  dispatchEmail() {
    if (!this.activeAlertData) return;
    const email = (this.activeAlertData.member_email || '').trim();
    const text = document.getElementById('alertMessageTextarea').value;
    const subject = this.activeAlertData.email_subject || `Notification from ${this.activeAlertData.gym_name}`;

    if (!email) {
      this.showToast('Member does not have an email address recorded', 'warning');
      return;
    }

    const mailto = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
    window.location.href = mailto;
    this.showToast('Opening default email client', 'success');
  }

  async copyAlertText() {
    const text = document.getElementById('alertMessageTextarea').value;
    try {
      await navigator.clipboard.writeText(text);
      this.showToast('Alert message copied to clipboard!', 'success');
    } catch (e) {
      const textarea = document.getElementById('alertMessageTextarea');
      textarea.select();
      document.execCommand('copy');
      this.showToast('Alert message copied!', 'success');
    }
  }

  // --- DASHBOARD STATS ---
  async loadDashboardStats() {
    try {
      const res = await fetch('/api/stats/dashboard');
      if (!res.ok) return;
      const data = await res.json();

      if (data.gym) {
        this.gymSettings = data.gym;
        this.applyGymSettingsToUI(data.gym);
      }

      document.getElementById('countTodayCheckins').textContent = data.today_checkins;
      document.getElementById('countActiveMembers').textContent = data.active_members;
      document.getElementById('countExpiringSoon').textContent = data.expiring_soon_count;
      document.getElementById('alertExpiringCount').textContent = data.expiring_soon_count;
      document.getElementById('alertExpiredCount').textContent = data.expired_members;

      const overviewValues = {
        overviewTotalMembers: data.total_members,
        overviewMembers: data.active_members,
        overviewAtRisk: data.at_risk_members,
        quickAccessCheckins: data.today_checkins,
        quickAccessActiveMembers: data.active_members,
        quickAccessRenewals: data.expiring_soon_count,
        quickAccessClasses: (data.today_classes || []).length
      };
      Object.entries(overviewValues).forEach(([id, value]) => {
        const element = document.getElementById(id);
        if (element) element.textContent = value;
      });

      const dateLabel = document.getElementById('overviewDateLabel');
      if (dateLabel) {
        dateLabel.textContent = new Date(`${data.date}T12:00:00`).toLocaleDateString('en-US', {
          weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'
        });
      }

      this.renderOverviewCharts(data);

      const classesList = document.getElementById('overviewClasses');
      if (classesList) {
        const classes = data.today_classes || [];
        classesList.innerHTML = classes.length
          ? classes.slice(0, 5).map(session => `
              <div class="overview-list-item">
                <span class="overview-list-icon class-icon" aria-hidden="true">▦</span>
                <div class="overview-list-copy">
                  <strong>${this.escapeHtml(session.name)}</strong>
                  <span>${this.escapeHtml(session.instructor || 'Trainer to be confirmed')} · ${this.escapeHtml(session.room || 'Studio')}</span>
                </div>
                <span class="overview-list-meta">${this.escapeHtml(session.start_time || '')}</span>
              </div>
            `).join('')
          : '<div class="overview-empty">No classes scheduled for today.</div>';
      }

      const renewalList = document.getElementById('overviewRenewalList');
      if (renewalList) {
        const renewals = data.expiring_soon || [];
        renewalList.innerHTML = renewals.length
          ? renewals.slice(0, 5).map(member => `
              <div class="overview-list-item">
                <span class="overview-list-icon renewal-icon" aria-hidden="true">${this.escapeHtml((member.full_name || '?').slice(0, 1).toUpperCase())}</span>
                <div class="overview-list-copy">
                  <strong>${this.escapeHtml(member.full_name)}</strong>
                  <span>${this.escapeHtml(member.plan_name || 'Membership')}</span>
                </div>
                <button class="overview-renewal-action" onclick="app.openAlertModal(${Number(member.id)}, 'expiring_soon')">${Number(member.days_left)}d left</button>
              </div>
            `).join('')
          : '<div class="overview-empty">No memberships expiring in the next 7 days.</div>';
      }

      // Populate today's classes dropdown in check-in station
      const classSelect = document.getElementById('checkinClassSelect');
      if (classSelect) {
        const currentVal = classSelect.value;
        classSelect.innerHTML = '<option value="">General Gym Access (No Class)</option>';
        (data.today_classes || []).forEach(c => {
          const opt = document.createElement('option');
          opt.value = c.id;
          opt.textContent = `${c.start_time} - ${c.name} (${c.instructor}, ${c.room || 'Studio'})`;
          classSelect.appendChild(opt);
        });
        classSelect.value = currentVal;
      }

      if (this.currentTab === 'overview') this.loadQuickAccessDetails(data.date);
    } catch (err) {
      console.error('Failed to load stats:', err);
    }
  }

  renderOverviewCharts(data) {
    this.loadAttendanceTrend();
    this.renderMembershipRisk(data);
    this.renderClassCapacity(data);
    this.renderAttendanceHeatmap(data);
    this.renderMembershipPlanMix(data);
  }

  setAttendanceChartPeriod(period) {
    if (!['hourly', 'daily', 'monthly'].includes(period)) return;
    this.attendanceChartPeriod = period;
    document.querySelectorAll('[data-attendance-period]').forEach(button => {
      const active = button.dataset.attendancePeriod === period;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    this.loadAttendanceTrend();
  }

  async loadAttendanceTrend() {
    const chart = document.getElementById('overviewAttendanceChart');
    if (!chart) return;

    const requestId = ++this.attendanceChartRequestId;
    const summary = document.getElementById('overviewAttendanceSummary');
    const params = new URLSearchParams({ period: this.attendanceChartPeriod });
    chart.setAttribute('aria-busy', 'true');

    try {
      const response = await fetch(`/api/stats/attendance-trend?${params}`);
      if (!response.ok) throw new Error(`Attendance trend request failed (${response.status})`);
      const data = await response.json();
      if (requestId !== this.attendanceChartRequestId) return;
      this.renderAttendanceTrend(data);
    } catch (error) {
      if (requestId !== this.attendanceChartRequestId) return;
      console.error('Failed to load attendance trend:', error);
      chart.textContent = 'Could not load attendance data.';
      if (summary) summary.textContent = 'Attendance data is unavailable';
    } finally {
      if (requestId === this.attendanceChartRequestId) chart.removeAttribute('aria-busy');
    }
  }

  renderAttendanceTrend(data) {
    const chart = document.getElementById('overviewAttendanceChart');
    if (!chart) return;

    const points = data.buckets || [];
    if (!points.length) {
      chart.textContent = 'No attendance data for this time frame.';
      return;
    }
    const summary = document.getElementById('overviewAttendanceSummary');
    const rangeLabel = {
      hourly: 'today',
      daily: 'last 7 days',
      monthly: 'last 12 months'
    }[data.period];
    if (summary) {
      const peak = Math.max(...points.map(point => point.count));
      const unit = data.period === 'hourly' ? 'hour' : data.period === 'daily' ? 'day' : 'month';
      summary.textContent = `${data.total} check-ins ${rangeLabel} · peak ${peak} per ${unit}`;
    }

    const width = 700;
    const height = 138;
    const left = 34;
    const right = 24;
    const top = 18;
    const bottom = 24;
    const plotWidth = width - left - right;
    const plotHeight = height - top - bottom;
    const peak = Math.max(1, ...points.map(point => point.count));
    const plottedPoints = points.map((point, index) => {
      const x = left + (plotWidth / Math.max(1, points.length - 1)) * index;
      const y = top + plotHeight - (point.count / peak) * plotHeight;
      return { ...point, x, y };
    });
    const line = plottedPoints.map((point, index) => {
      if (index === 0) return `M ${point.x} ${point.y}`;
      const previous = plottedPoints[index - 1];
      const midpoint = (previous.x + point.x) / 2;
      return `C ${midpoint} ${previous.y}, ${midpoint} ${point.y}, ${point.x} ${point.y}`;
    }).join(' ');
    const area = `${line} L ${plottedPoints[plottedPoints.length - 1].x} ${top + plotHeight} L ${plottedPoints[0].x} ${top + plotHeight} Z`;
    const yLines = [0, 0.25, 0.5, 0.75, 1].map(ratio => {
      const y = top + plotHeight - plotHeight * ratio;
      const value = Math.round(peak * ratio);
      return `<line class="attendance-chart-grid" x1="${left}" y1="${y}" x2="${width - right}" y2="${y}"></line>
        <text class="attendance-chart-label" x="${left - 8}" y="${y + 3}" text-anchor="end">${value}</text>`;
    }).join('');
    const labelEvery = data.period === 'hourly' ? 4 : 1;
    const xLabels = plottedPoints.map((point, index) => {
      const showLabel = index % labelEvery === 0 || index === plottedPoints.length - 1;
      const showCount = data.period !== 'hourly' || (point.count === peak && point.count > 0);
      return `${showLabel ? `<text class="attendance-chart-label" x="${point.x}" y="${height - 4}">${point.label}</text>` : ''}
        ${showCount ? `<text class="attendance-chart-count" x="${point.x}" y="${point.y - 9}">${point.count}</text>` : ''}
        <circle class="attendance-chart-point" cx="${point.x}" cy="${point.y}" r="${data.period === 'hourly' ? 2.5 : 4}"><title>${point.label}: ${point.count} check-ins</title></circle>`;
    }).join('');

    chart.setAttribute('aria-label', `${data.period} check-ins, ${data.total} total ${rangeLabel}`);
    chart.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-hidden="true">
      ${yLines}
      <path class="attendance-chart-area" d="${area}"></path>
      <path class="attendance-chart-line" d="${line}"></path>
      ${xLabels}
    </svg>`;
  }

  renderMembershipRisk(data) {
    const donut = document.getElementById('overviewRiskDonut');
    const legend = document.getElementById('overviewRiskLegend');
    const totalElement = document.getElementById('overviewRiskTotal');
    if (!donut || !legend || !totalElement) return;

    const statusCounts = data.membership_status_counts || {};
    const segments = [
      { key: 'active', label: 'Active', color: '#a9d84b' },
      { key: 'expiring_soon', label: 'Expiring soon', color: '#e8bd57' },
      { key: 'expired', label: 'Expired', color: '#df756c' },
      { key: 'unpaid', label: 'Unpaid', color: '#df9a55' },
      { key: 'none', label: 'No plan', color: '#747d72' }
    ].map(segment => ({ ...segment, count: Number(statusCounts[segment.key]) || 0 }));
    const total = segments.reduce((sum, segment) => sum + segment.count, 0);
    totalElement.textContent = total;

    if (!total) {
      donut.style.background = '#303630';
      legend.innerHTML = '<p class="overview-empty">No member data to display.</p>';
      return;
    }

    let offset = 0;
    const gradient = segments.map(segment => {
      const start = offset;
      offset += (segment.count / total) * 100;
      return `${segment.color} ${start.toFixed(2)}% ${offset.toFixed(2)}%`;
    });
    donut.style.background = `conic-gradient(${gradient.join(', ')})`;
    donut.setAttribute('aria-label', segments.map(segment => `${segment.label}: ${segment.count}`).join(', '));
    legend.innerHTML = segments.map(segment => `
      <div class="risk-legend-item">
        <span class="risk-legend-label"><i style="background:${segment.color}"></i>${segment.label}</span>
        <strong>${segment.count}</strong>
      </div>
    `).join('');
  }

  renderClassCapacity(data) {
    const container = document.getElementById('overviewCapacity');
    if (!container) return;
    const classes = data.today_classes || [];
    if (!classes.length) {
      container.innerHTML = '<p class="overview-empty">No classes scheduled today.</p>';
      return;
    }

    container.innerHTML = classes.slice(0, 5).map(session => {
      const capacity = Number(session.capacity) || 0;
      const checkedIn = Number(session.checked_in) || 0;
      const occupancy = capacity ? Math.min(100, Math.round((checkedIn / capacity) * 100)) : 0;
      return `
        <div class="capacity-item">
          <div class="capacity-item-heading">
            <strong>${this.escapeHtml(session.name)}</strong>
            <span>${checkedIn} / ${capacity || '—'}</span>
          </div>
          <div class="capacity-track" role="progressbar" aria-label="${this.escapeHtml(session.name)} attendance" aria-valuemin="0" aria-valuemax="${capacity}" aria-valuenow="${Math.min(checkedIn, capacity)}">
            <i style="width:${occupancy}%"></i>
          </div>
          <span class="capacity-item-note">${this.escapeHtml(session.start_time || '')} · ${occupancy}% full</span>
        </div>
      `;
    }).join('');
  }

  renderAttendanceHeatmap(data) {
    const heatmap = document.getElementById('overviewHeatmap');
    if (!heatmap) return;
    const weekdays = data.attendance_heatmap || [];
    if (!weekdays.length) {
      heatmap.innerHTML = '<p class="overview-empty">No recent attendance to display.</p>';
      return;
    }

    const maximum = Math.max(1, ...weekdays.flatMap(day => day.blocks || []));
    const timeLabels = ['12a', '6a', '12p', '6p'];
    heatmap.innerHTML = `
      <div class="heatmap-time-labels"><span></span>${Array.from({ length: 12 }, (_, block) => `<span>${block % 3 === 0 ? timeLabels[block / 3] : ''}</span>`).join('')}</div>
      ${weekdays.map(day => `
        <div class="heatmap-row">
          <span class="heatmap-day-label">${this.escapeHtml(day.weekday)}</span>
          ${(day.blocks || []).map((count, block) => {
            const level = count ? Math.max(1, Math.ceil((count / maximum) * 4)) : 0;
            const time = `${String(block * 2).padStart(2, '0')}:00`;
            return `<span class="heatmap-cell heat-${level}" title="${this.escapeHtml(day.weekday)} ${time}: ${Number(count)} check-ins" aria-hidden="true"></span>`;
          }).join('')}
        </div>
      `).join('')}
    `;
  }

  renderMembershipPlanMix(data) {
    const container = document.getElementById('overviewPlanMix');
    if (!container) return;
    const plans = data.membership_plan_mix || [];
    if (!plans.length) {
      container.innerHTML = '<p class="overview-empty">No membership plan data to display.</p>';
      return;
    }

    const maximum = Math.max(1, ...plans.map(plan => Number(plan.member_count) || 0));
    container.innerHTML = plans.map(plan => {
      const count = Number(plan.member_count) || 0;
      const share = Math.round((count / maximum) * 100);
      return `
        <div class="plan-mix-row">
          <div class="plan-mix-heading">
            <strong>${this.escapeHtml(plan.plan_name || 'No plan')}</strong>
            <span>${count} member${count === 1 ? '' : 's'}</span>
          </div>
          <div class="plan-mix-track" aria-hidden="true"><i style="width:${share}%"></i></div>
        </div>
      `;
    }).join('');
  }

  async loadQuickAccessDetails(date) {
    const today = /^\d{4}-\d{2}-\d{2}$/.test(date || '')
      ? date
      : new Date().toISOString().slice(0, 10);
    const params = new URLSearchParams({
      chart_period: 'monthly',
      chart_date: today.slice(0, 7)
    });
    const activityParams = new URLSearchParams({ from: today, to: today, limit: '500' });

    try {
      const [financeResponse, activityResponse] = await Promise.all([
        fetch(`/api/finance?${params}`),
        fetch(`/api/activity?${activityParams}`)
      ]);

      if (financeResponse.ok) {
        const finance = await financeResponse.json();
        const amount = Number(finance.totals?.monthly_gross) || 0;
        const previousMonth = Number(finance.totals?.previous_month_gross) || 0;
        const compactAmount = amount >= 1000000
          ? `KSh ${(amount / 1000000).toFixed(1)}m`
          : amount >= 1000
            ? `KSh ${(amount / 1000).toFixed(1)}k`
            : `KSh ${Math.round(amount)}`;
        const financeNumber = document.getElementById('quickAccessFinance');
        if (financeNumber) financeNumber.textContent = compactAmount;

        const growthValue = document.getElementById('overviewRevenueGrowth');
        const growthNote = document.getElementById('overviewRevenueGrowthNote');
        if (growthValue && growthNote) {
          if (previousMonth > 0) {
            const percentage = ((amount - previousMonth) / previousMonth) * 100;
            growthValue.textContent = `${percentage > 0 ? '+' : ''}${percentage.toFixed(1)}%`;
            growthNote.textContent = `vs ${this.formatCurrency(previousMonth)} last month`;
          } else if (amount > 0) {
            growthValue.textContent = 'New';
            growthNote.textContent = 'No previous-month baseline';
          } else {
            growthValue.textContent = '0.0%';
            growthNote.textContent = 'No collections this month or last month';
          }
        }
      }

      if (activityResponse.ok) {
        const events = await activityResponse.json();
        const activityNumber = document.getElementById('quickAccessActivity');
        if (activityNumber) activityNumber.textContent = events.length;
      }
    } catch (err) {
      console.error('Failed to load Quick access summaries:', err);
    }
  }

  // --- 1. FAST CHECK-IN STATION ---
  initSearchInput() {
    const input = document.getElementById('checkinSearchInput');
    if (!input) return;

    input.addEventListener('input', (e) => {
      clearTimeout(this.searchDebounceTimer);
      const q = e.target.value.trim();
      if (!q) {
        this.clearCheckinSearch();
        return;
      }
      this.searchDebounceTimer = setTimeout(() => this.performCheckinSearch(q), 120);
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        // If an action card is active, execute check-in
        if (this.selectedMember) {
          this.executeCheckin(this.selectedMember.id, false);
        } else {
          // If search results exist, check in the first one
          const firstCard = document.querySelector('.member-search-card');
          if (firstCard && firstCard.dataset.memberId) {
            const memberId = Number(firstCard.dataset.memberId);
            this.executeCheckin(memberId, false);
          }
        }
      }
    });
  }

  async performCheckinSearch(query) {
    try {
      const res = await fetch(`/api/members/search?q=${encodeURIComponent(query)}`);
      const results = await res.json();
      this.renderCheckinResults(results);
    } catch (err) {
      console.error('Search error:', err);
    }
  }

  async handleGuestCheckin(e) {
    e.preventDefault();
    const classSelect = document.getElementById('checkinClassSelect');
    const paymentAmount = Number(document.getElementById('guestPaymentAmount').value || 0);
    const accessType = document.getElementById('guestAccessType').value;
    const payload = {
      full_name: document.getElementById('guestFullName').value.trim(),
      phone: document.getElementById('guestPhone').value.trim(),
      class_id: classSelect && classSelect.value ? classSelect.value : null,
      payment_amount: paymentAmount,
      access_type: accessType
    };

    try {
      const res = await fetch('/api/guest-checkin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) {
        this.showToast(data.error || 'Guest check-in failed', 'danger');
        return;
      }

      this.playAudioFeedback('success');
      this.showToast(data.message, 'success');
      e.target.reset();
      document.getElementById('guestPaymentAmount').value = '0';
      this.loadTodayAttendance();
      this.loadDashboardStats();
    } catch (err) {
      console.error('Guest check-in error:', err);
      this.showToast('Network error during guest check-in', 'danger');
    }
  }

  renderCheckinResults(members) {
    const container = document.getElementById('checkinResultsContainer');
    if (!members || members.length === 0) {
      container.innerHTML = `
        <div class="search-empty-state">
          <div class="empty-label">No matches</div>
          <p>No member found. Check spelling or <a href="#" onclick="app.openNewMemberModal(); return false;" style="color:var(--primary); font-weight:600;">register new member</a>.</p>
        </div>
      `;
      this.hideActionCard();
      return;
    }

    // Render list
    container.innerHTML = members.map(m => {
      const sub = m.subscription;
      let badgeClass = 'badge-muted';
      if (sub.status === 'active') badgeClass = 'badge-success';
      else if (sub.status === 'expiring_soon') badgeClass = 'badge-warning';
      else if (sub.status === 'expired') badgeClass = 'badge-danger';
      else if (sub.status === 'unpaid') badgeClass = 'badge-orange';

      let planText = sub.plan_name ? `${sub.plan_name} • ` : 'No Plan';
      if (sub.status === 'active') planText += `${sub.days_left}d left`;
      else if (sub.status === 'expiring_soon') planText += `Expiring in ${sub.days_left}d`;
      else if (sub.status === 'expired') planText += `Expired ${sub.days_expired}d ago`;
      else if (sub.status === 'unpaid') planText += `Unpaid (${this.formatCurrency(sub.price)})`;

      return `
        <div class="member-search-card" data-member-id="${m.id}" onclick="app.selectMemberForCheckin(${m.id})">
          <div class="member-info-col">
            <span class="member-card-name">${this.escapeHtml(m.full_name)}</span>
            <span class="member-card-sub">
              <span>Phone: ${this.escapeHtml(m.phone)}</span>
              <span>• ${planText}</span>
            </span>
          </div>
          <span class="badge ${badgeClass}">${sub.badge}</span>
        </div>
      `;
    }).join('');

    // If exact single match or user has typed a phone number, select it right away
    if (members.length === 1) {
      this.selectMemberForCheckin(members[0].id);
    }
  }

  async selectMemberForCheckin(memberId) {
    try {
      const res = await fetch(`/api/members/${memberId}`);
      if (!res.ok) return;
      const member = await res.json();
      this.selectedMember = member;

      // Highlight card in list
      document.querySelectorAll('.member-search-card').forEach(c => {
        c.classList.toggle('selected', Number(c.dataset.memberId) === memberId);
      });

      this.renderActionCard(member);
    } catch (err) {
      console.error('Failed to select member:', err);
    }
  }

  renderActionCard(member) {
    const card = document.getElementById('checkinActionCard');
    const sub = member.current_subscription;

    let bannerClass = 'banner-none';
    let bannerHtml = '';
    let buttonsHtml = '';

    if (sub.status === 'active') {
      bannerClass = 'banner-active';
      bannerHtml = `
        <span><strong>Active:</strong> ${this.escapeHtml(sub.plan_name)}</span>
        <span>Valid until ${sub.end_date} (${sub.days_left} days remaining)</span>
      `;
      buttonsHtml = `
        <button class="btn-hero-checkin" onclick="app.executeCheckin(${member.id}, false)">
          CHECK IN NOW (Press Enter)
        </button>
      `;
    } else if (sub.status === 'expiring_soon') {
      bannerClass = 'banner-expiring';
      bannerHtml = `
        <span><strong>Expiring Soon:</strong> ${this.escapeHtml(sub.plan_name)}</span>
        <span>Expires on ${sub.end_date} (Only ${sub.days_left} days left)</span>
      `;
      buttonsHtml = `
        <button class="btn-hero-checkin" onclick="app.executeCheckin(${member.id}, false)">
          CHECK IN NOW (Press Enter)
        </button>
        <button class="btn btn-primary" onclick="app.openRenewModal(${member.id}, '${this.escapeHtml(member.full_name)}')">
          Renew Plan
        </button>
        <button class="btn btn-outline" onclick="app.openAlertModal(${member.id}, 'expiring_soon')">
          Send Alert
        </button>
      `;
    } else if (sub.status === 'expired') {
      bannerClass = 'banner-expired';
      bannerHtml = `
        <span><strong>EXPIRED:</strong> ${this.escapeHtml(sub.plan_name)}</span>
        <span>Lapsed ${sub.days_expired} day(s) ago (${sub.end_date})</span>
      `;
      buttonsHtml = `
        <button class="btn-hero-override" onclick="app.executeCheckin(${member.id}, true)">
          Allow 1-Day Override Check-In
        </button>
        <button class="btn btn-primary" onclick="app.openRenewModal(${member.id}, '${this.escapeHtml(member.full_name)}')">
          Renew Membership Now
        </button>
        <button class="btn btn-outline" onclick="app.openAlertModal(${member.id}, 'expired')">
          Send Alert
        </button>
      `;
    } else if (sub.status === 'unpaid') {
      bannerClass = 'banner-unpaid';
      bannerHtml = `
        <span><strong>PAYMENT PENDING:</strong> ${this.escapeHtml(sub.plan_name)}</span>
        <span>Amount due: ${this.formatCurrency(sub.price)}</span>
      `;
      buttonsHtml = `
        <button class="btn-hero-override" onclick="app.executeCheckin(${member.id}, true)">
          Allow Override Check-In
        </button>
        <button class="btn btn-primary" onclick="app.markSubPaid(${sub.sub_id}, ${member.id})">
          Mark Paid & Check-In
        </button>
        <button class="btn btn-outline" onclick="app.openAlertModal(${member.id}, 'unpaid')">
          Send Alert
        </button>
      `;
    } else {
      bannerClass = 'banner-none';
      bannerHtml = `
        <span><strong>No Active Membership Plan</strong></span>
        <span>Member has no registered subscription</span>
      `;
      buttonsHtml = `
        <button class="btn-hero-override" onclick="app.executeCheckin(${member.id}, true)">
          Allow Guest / Day Pass Check-In
        </button>
        <button class="btn btn-primary" onclick="app.openRenewModal(${member.id}, '${this.escapeHtml(member.full_name)}')">
          Assign Plan
        </button>
      `;
    }

    card.innerHTML = `
      <div class="action-card-header">
        <div>
          <div class="action-member-title">${this.escapeHtml(member.full_name)}</div>
          <div class="text-secondary" style="font-size:13px; margin-top:2px;">
            Phone: ${this.escapeHtml(member.phone)} ${member.email ? `• Email: ${this.escapeHtml(member.email)}` : ''}
            ${member.notes ? `• <em>"${this.escapeHtml(member.notes)}"</em>` : ''}
          </div>
        </div>
        <button class="btn btn-sm btn-outline" onclick="app.openMemberDetailModal(${member.id})">
          View Profile
        </button>
      </div>

      <div class="action-status-banner ${bannerClass}">
        ${bannerHtml}
      </div>

      <div class="checkin-payment-row">
        <div class="form-group">
          <label for="checkinPaymentAmount">Payment collected at check-in (KSh)</label>
          <input type="number" id="checkinPaymentAmount" class="form-input" min="0" step="0.01" value="0" placeholder="0.00">
        </div>
        <div class="form-group">
          <label for="checkinPaymentStatus">Payment status</label>
          <select id="checkinPaymentStatus" class="form-select">
            <option value="not_charged">No payment</option>
            <option value="paid">Paid</option>
            <option value="partial">Partial</option>
            <option value="unpaid">Unpaid</option>
          </select>
        </div>
      </div>

      <div class="action-buttons-group">
        ${buttonsHtml}
      </div>
    `;

    card.classList.remove('hidden');
  }

  hideActionCard() {
    this.selectedMember = null;
    const card = document.getElementById('checkinActionCard');
    if (card) card.classList.add('hidden');
  }

  clearCheckinSearch() {
    const input = document.getElementById('checkinSearchInput');
    if (input) {
      input.value = '';
      input.focus();
    }
    const container = document.getElementById('checkinResultsContainer');
    if (container) container.innerHTML = '';
    this.hideActionCard();
  }

  // Execute Check-in API Call
  async executeCheckin(memberId, override = false) {
    const classSelect = document.getElementById('checkinClassSelect');
    const classId = classSelect && classSelect.value ? classSelect.value : null;
    const paymentAmountInput = document.getElementById('checkinPaymentAmount');
    const paymentStatusInput = document.getElementById('checkinPaymentStatus');
    const paymentAmount = paymentAmountInput ? Number(paymentAmountInput.value || 0) : 0;
    const selectedPaymentStatus = paymentStatusInput ? paymentStatusInput.value : 'not_charged';
    const paymentStatus = selectedPaymentStatus === 'not_charged' && paymentAmount > 0
      ? 'paid'
      : selectedPaymentStatus;

    try {
      const res = await fetch('/api/attendance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          member_id: memberId,
          class_id: classId,
          override: override,
          payment_amount: paymentAmount,
          payment_status: paymentStatus
        })
      });

      const data = await res.json();

      if (res.status === 422) {
        // Blocked - requires override
        this.playAudioFeedback('warning');
        this.showToast(data.message, 'warning');
        // Re-render action card so receptionist can click override
        this.selectMemberForCheckin(memberId);
        return;
      }

      if (!res.ok) {
        this.showToast(data.error || 'Check-in failed', 'danger');
        return;
      }

      // Success
      this.playAudioFeedback('success');
      let msg = data.message;
      if (data.already_checked_in_today) {
        msg += ` (Note: Already checked in earlier at ${data.previous_checkin_time.split(' ')[1]})`;
      }
      this.showToast(msg, 'success');

      // Reset search for next member
      this.clearCheckinSearch();
      this.loadTodayAttendance();
      this.loadDashboardStats();

    } catch (err) {
      console.error('Check-in error:', err);
      this.showToast('Network error during check-in', 'danger');
    }
  }

  // Load Today's Attendance Feed
  async loadTodayAttendance() {
    try {
      const res = await fetch('/api/attendance/today');
      if (!res.ok) return;
      const list = await res.json();

      const container = document.getElementById('todayAttendanceList');
      const badge = document.getElementById('feedCountBadge');
      if (badge) badge.textContent = list.length;

      if (!list || list.length === 0) {
        container.innerHTML = `
          <div class="search-empty-state">
            <div class="empty-label">No visits yet</div>
            <p>No check-ins recorded yet today.</p>
          </div>
        `;
        return;
      }

      container.innerHTML = list.map(item => {
        const timePart = item.check_in_time.split(' ')[1] || item.check_in_time;
        const initials = item.full_name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();

        let statusTag = '';
        if (item.status_at_checkin === 'expired_override') {
          statusTag = '<span class="badge badge-danger">Expired Override</span>';
        } else if (item.status_at_checkin === 'unpaid_override') {
          statusTag = '<span class="badge badge-orange">Unpaid Override</span>';
        } else if (item.status_at_checkin === 'no_plan_override') {
          statusTag = '<span class="badge badge-muted">Guest / Day Pass</span>';
        }

        const classTag = item.class_name ? `• Class: ${this.escapeHtml(item.class_name)}` : '';

        return `
          <div class="feed-item">
            <div class="feed-item-left">
              <div class="feed-avatar">${initials}</div>
              <div>
                <div class="feed-name">${this.escapeHtml(item.full_name)}</div>
                <div class="feed-details">
                  <span>Phone: ${this.escapeHtml(item.phone)}</span>
                  ${classTag}
                  ${statusTag}
                </div>
              </div>
            </div>
            <div class="feed-item-right">
              <span class="feed-time">${timePart}</span>
              <button class="btn-undo" onclick="app.undoAttendance(${item.id})">Undo</button>
            </div>
          </div>
        `;
      }).join('');
    } catch (err) {
      console.error('Failed to load attendance:', err);
    }
  }

  async loadActivity() {
    const table = document.getElementById('activityTableBody');
    const summary = document.getElementById('activitySummary');
    if (!table || !summary) return;

    const params = new URLSearchParams({
      type: document.getElementById('activityTypeFilter')?.value || '',
      search: document.getElementById('activitySearchInput')?.value.trim() || '',
      from: document.getElementById('activityFromDate')?.value || '',
      to: document.getElementById('activityToDate')?.value || '',
      limit: '500'
    });

    try {
      const res = await fetch(`/api/activity?${params}`);
      if (!res.ok) throw new Error('Activity request failed');
      const records = await res.json();
      summary.textContent = `${records.length} event${records.length === 1 ? '' : 's'} found`;

      if (!records.length) {
        table.innerHTML = '<tr><td colspan="5" class="activity-empty">No activity matches these filters.</td></tr>';
        return;
      }

      const eventMeta = {
        login: ['System login', 'activity-login'],
        registration: ['Registration', 'activity-registration'],
        check_in: ['Check-in', 'activity-checkin'],
        override: ['Override check-in', 'activity-override'],
        renewal: ['Renewal', 'activity-renewal'],
        profile_update: ['Profile update', 'activity-registration']
      };

      table.innerHTML = records.map(record => {
        const [label, className] = eventMeta[record.event_type] || [record.event_type, ''];
        const amount = Number(record.amount || 0);
        return `
          <tr>
            <td class="activity-time">${this.escapeHtml(record.created_at || '-')}</td>
            <td><span class="activity-event ${className}">${label}</span><strong>${this.escapeHtml(record.title || '')}</strong></td>
            <td>${record.member_name ? `<strong>${this.escapeHtml(record.member_name)}</strong><small>${this.escapeHtml(record.member_phone || '')}</small>` : '<span class="text-muted">System</span>'}</td>
            <td class="activity-details">${this.escapeHtml(record.details || '-')}</td>
            <td class="text-right">${amount ? this.formatCurrency(amount) : '-'}</td>
          </tr>
        `;
      }).join('');
    } catch (err) {
      summary.textContent = 'Activity unavailable';
      table.innerHTML = '<tr><td colspan="5" class="activity-empty">Could not load the activity log.</td></tr>';
      console.error('Failed to load activity:', err);
    }
  }

  toggleFinanceChart() {
    const panel = document.getElementById('financeChartPanel');
    const button = document.getElementById('financeChartToggle');
    if (!panel || !button) return;

    const isOpen = panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !isOpen);
    button.textContent = isOpen ? 'Hide chart' : 'View chart';
    button.setAttribute('aria-expanded', String(isOpen));
    if (isOpen) this.renderFinanceChart();
  }

  setFinanceChartPeriod(period) {
    if (!['daily', 'monthly', 'annual'].includes(period)) return;
    this.financeChartPeriod = period;
    document.querySelectorAll('[data-finance-period]').forEach(button => {
      const isActive = button.dataset.financePeriod === period;
      button.classList.toggle('active', isActive);
      button.setAttribute('aria-pressed', String(isActive));
    });
    this.updateFinanceChartDateControl();
    if (!document.getElementById('financeChartPanel')?.classList.contains('hidden')) {
      this.loadFinance();
    }
  }

  setFinanceChartDate() {
    const inputId = {
      daily: 'financeChartDate',
      monthly: 'financeChartMonth',
      annual: 'financeChartYear'
    }[this.financeChartPeriod];
    const input = document.getElementById(inputId);
    if (!input || !input.value || !input.checkValidity()) return;
    this.loadFinance();
  }

  getFinanceChartDate() {
    const inputId = {
      daily: 'financeChartDate',
      monthly: 'financeChartMonth',
      annual: 'financeChartYear'
    }[this.financeChartPeriod];
    return document.getElementById(inputId)?.value || '';
  }

  setFinanceChartType(type) {
    if (!['bar', 'line'].includes(type)) return;
    this.financeChartType = type;
    document.querySelectorAll('[data-finance-chart]').forEach(button => {
      const isActive = button.dataset.financeChart === type;
      button.classList.toggle('active', isActive);
      button.setAttribute('aria-pressed', String(isActive));
    });
    this.renderFinanceChart();
  }

  renderFinanceChart() {
    const svg = document.getElementById('financeChartSvg');
    const summary = document.getElementById('financeChartSummary');
    if (!svg || !summary) return;

    const points = this.financeChartSeries?.[this.financeChartPeriod] || [];
    const width = 840;
    const height = 280;
    const plot = { left: 78, right: 18, top: 18, bottom: 42 };
    const plotWidth = width - plot.left - plot.right;
    const plotHeight = height - plot.top - plot.bottom;
    const values = points.flatMap(point => [Number(point.received) || 0, Number(point.outstanding) || 0]);
    const maxValue = Math.max(1, ...values);
    const axisMax = Math.ceil(maxValue / 4) * 4 || 4;
    const y = value => plot.top + plotHeight * (1 - value / axisMax);
    const x = index => plot.left + (points.length <= 1 ? plotWidth / 2 : (index / (points.length - 1)) * plotWidth);
    const compactCurrency = value => {
      if (value >= 1000000) return `KSh ${(value / 1000000).toFixed(1)}m`;
      if (value >= 1000) return `KSh ${(value / 1000).toFixed(1)}k`;
      return `KSh ${Math.round(value)}`;
    };
    const add = (tag, attributes = {}, text = '') => {
      const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
      Object.entries(attributes).forEach(([name, value]) => element.setAttribute(name, String(value)));
      if (text) element.textContent = text;
      svg.appendChild(element);
      return element;
    };

    svg.replaceChildren();
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('aria-label', `${this.financeChartPeriod} financial chart showing received and outstanding amounts`);

    for (let tick = 0; tick <= 4; tick++) {
      const value = axisMax * tick / 4;
      const position = y(value);
      add('line', { x1: plot.left, y1: position, x2: width - plot.right, y2: position, class: 'finance-chart-gridline' });
      add('text', { x: plot.left - 10, y: position + 4, 'text-anchor': 'end', class: 'finance-chart-axis-label' }, compactCurrency(value));
    }

    const series = [
      { key: 'received', className: 'received', label: 'Received' },
      { key: 'outstanding', className: 'outstanding', label: 'Outstanding' }
    ];

    if (this.financeChartType === 'bar') {
      const barWidth = Math.max(3, Math.min(18, (plotWidth / Math.max(points.length, 1)) * 0.34));
      points.forEach((point, index) => {
        const center = points.length <= 1 ? plot.left + plotWidth / 2 : plot.left + (index / points.length) * plotWidth + plotWidth / points.length / 2;
        series.forEach((item, seriesIndex) => {
          const value = Number(point[item.key]) || 0;
          const barHeight = (value / axisMax) * plotHeight;
          add('rect', {
            x: center + (seriesIndex === 0 ? -barWidth : 1),
            y: y(value),
            width: barWidth - 1,
            height: barHeight,
            rx: 2,
            class: `finance-chart-bar-${item.className}`,
            'aria-label': `${point.label}: ${item.label} ${this.formatCurrency(value)}`
          });
        });
      });
    } else {
      series.forEach(item => {
        const path = points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${x(index)} ${y(Number(point[item.key]) || 0)}`).join(' ');
        add('path', { d: path, class: `finance-chart-line-${item.className}` });
        points.forEach((point, index) => {
          add('circle', {
            cx: x(index),
            cy: y(Number(point[item.key]) || 0),
            r: points.length > 20 ? 2 : 3,
            class: `finance-chart-point-${item.className}`
          });
        });
      });
    }

    const labelInterval = Math.max(1, Math.ceil(points.length / 8));
    points.forEach((point, index) => {
      if (index % labelInterval !== 0 && index !== points.length - 1) return;
      const labelX = this.financeChartType === 'bar' && points.length > 1
        ? plot.left + (index / points.length) * plotWidth + plotWidth / points.length / 2
        : x(index);
      add('text', {
        x: labelX,
        y: height - 12,
        'text-anchor': 'middle',
        class: 'finance-chart-axis-label'
      }, point.label);
    });

    const receivedTotal = points.reduce((sum, point) => sum + (Number(point.received) || 0), 0);
    const outstandingTotal = points.reduce((sum, point) => sum + (Number(point.outstanding) || 0), 0);
    summary.textContent = `Received ${this.formatCurrency(receivedTotal)} · Outstanding ${this.formatCurrency(outstandingTotal)}`;
  }

  async loadFinance() {
    const table = document.getElementById('financeTableBody');
    const metrics = document.getElementById('financeMetrics');
    const summary = document.getElementById('financeSummary');
    if (!table || !metrics || !summary) return;

    const params = new URLSearchParams({
      from: document.getElementById('financeFromDate')?.value || '',
      to: document.getElementById('financeToDate')?.value || '',
      chart_period: this.financeChartPeriod,
      chart_date: this.getFinanceChartDate()
    });

    try {
      const res = await fetch(`/api/finance?${params}`);
      if (!res.ok) throw new Error('Finance request failed');
      const data = await res.json();
      const totals = data.totals;
      this.financeChartSeries = data.chart_series || {};
      const metricValues = [totals.daily_gross, totals.monthly_gross, totals.annual_gross, totals.outstanding];
      metrics.innerHTML = metricValues.map((value, index) => `
        <div class="finance-metric ${index === 0 ? 'finance-metric-primary' : ''} ${index === 3 ? 'finance-metric-warning' : ''}">
          <span>${['Today', 'This month', 'This year', 'Outstanding'][index]}</span>
          <strong>${this.formatCurrency(value)}</strong>
        </div>
      `).join('');
      summary.textContent = `${totals.paid_count} paid transaction${totals.paid_count === 1 ? '' : 's'} • ${totals.outstanding_count} outstanding • Lifetime gross: ${this.formatCurrency(totals.lifetime_gross)}`;
      this.renderFinanceChart();

      if (!data.transactions.length) {
        table.innerHTML = '<tr><td colspan="9" class="activity-empty">No plan payments match these dates.</td></tr>';
        return;
      }

      table.innerHTML = data.transactions.map(transaction => `
        <tr>
          <td class="activity-time">${this.escapeHtml(transaction.created_at || '-')}</td>
          <td><strong>${this.escapeHtml(transaction.full_name)}</strong><small>${this.escapeHtml(transaction.phone || '')}</small></td>
          <td><span class="finance-source">${transaction.payment_source === 'check_in' ? 'Check-in / Day Pass' : 'Membership Plan'}</span><strong>${this.escapeHtml(transaction.plan_name)}</strong></td>
          <td>${this.escapeHtml(transaction.start_date)} to ${this.escapeHtml(transaction.end_date)}</td>
          <td><span class="finance-payment-status ${transaction.payment_status === 'paid' ? 'finance-paid' : 'finance-unpaid'}">${this.escapeHtml(transaction.payment_status)}</span></td>
          <td class="text-right">${this.formatCurrency(transaction.price)}</td>
          <td class="text-right"><strong>${this.formatCurrency(transaction.amount_paid)}</strong></td>
          <td class="text-right ${transaction.balance > 0 ? 'text-warning' : 'text-success'}"><strong>${this.formatCurrency(transaction.balance)}</strong></td>
          <td class="text-right">${transaction.price > 0 ? `<button type="button" class="btn btn-sm btn-outline" data-finance-edit="${transaction.id}" data-finance-total="${transaction.price}" data-finance-paid="${transaction.amount_paid}" data-finance-source="${transaction.payment_source}">Edit payment</button>${transaction.balance > 0 ? ` <button type="button" class="btn btn-sm btn-danger" data-finance-delete="${transaction.id}" data-finance-source="${transaction.payment_source}">Delete</button>` : ''}` : '-'}</td>
        </tr>
      `).join('');
      table.onclick = (event) => {
        const editButton = event.target.closest('[data-finance-edit]');
        if (editButton) {
          this.openFinancePaymentModal(
            Number(editButton.dataset.financeEdit),
            Number(editButton.dataset.financeTotal),
            Number(editButton.dataset.financePaid),
            editButton.dataset.financeSource
          );
          return;
        }

        const deleteButton = event.target.closest('[data-finance-delete]');
        if (deleteButton) {
          this.deleteFinancePayment(Number(deleteButton.dataset.financeDelete), deleteButton.dataset.financeSource);
        }
      };
    } catch (err) {
      summary.textContent = 'Finance data unavailable';
      table.innerHTML = '<tr><td colspan="9" class="activity-empty">Could not load the finance ledger.</td></tr>';
      console.error('Failed to load finance:', err);
    }
  }

  toggleExpandedView(viewName) {
    const panel = document.getElementById(viewName === 'activity' ? 'viewActivity' : 'viewFinance');
    const button = document.getElementById(viewName === 'activity' ? 'expandActivityBtn' : 'expandFinanceBtn');
    if (!panel || !button) return;

    const expanded = panel.classList.toggle('table-expanded');
    button.textContent = expanded ? 'Collapse' : 'Expand';
    button.title = expanded ? 'Return to normal table size' : `Expand ${viewName} table`;
    button.setAttribute('aria-pressed', String(expanded));
  }

  openFinancePaymentModal(transactionId, total, currentPaid, source) {
    document.getElementById('financePaymentId').value = transactionId;
    document.getElementById('financePaymentSource').value = source;
    document.getElementById('financePaymentAmount').value = currentPaid;
    document.getElementById('financePaymentAmount').removeAttribute('max');
    document.getElementById('financePaymentLimit').textContent = `Amount due: ${this.formatCurrency(total)}. Enter any correction or payment amount.`;
    this.openModal('modalFinancePayment');
  }

  async handleFinancePaymentSubmit(event) {
    event.preventDefault();
    const id = Number(document.getElementById('financePaymentId').value);
    const source = document.getElementById('financePaymentSource').value;
    const amount = Number(document.getElementById('financePaymentAmount').value);
    await this.editFinancePayment(id, amount, source);
  }

  async editFinancePayment(transactionId, amountPaid, source = 'plan') {
    if (!Number.isFinite(amountPaid) || amountPaid < 0) {
      this.showToast('Enter a valid non-negative amount.', 'danger');
      return;
    }

    try {
      const endpoint = source === 'check_in' ? `/api/attendance/${transactionId}` : `/api/subscriptions/${transactionId}`;
      const res = await fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(source === 'check_in' ? { payment_amount: amountPaid } : { amount_paid: amountPaid })
      });
      const data = await res.json();
      if (!res.ok) {
        this.showToast(data.error || 'Failed to update payment', 'danger');
        return;
      }
      this.closeModal('modalFinancePayment');
      this.showToast(data.balance > 0 ? 'Partial payment recorded' : 'Payment completed', 'success');
      this.loadFinance();
      this.loadDashboardStats();
    } catch (err) {
      this.showToast('Network error while updating payment', 'danger');
    }
  }

  async deleteFinancePayment(transactionId, source) {
    if (!confirm('Delete this unpaid or partial payment record? The client profile will be kept.')) return;
    try {
      const endpoint = source === 'check_in' ? `/api/attendance/${transactionId}` : `/api/subscriptions/${transactionId}`;
      const res = await fetch(endpoint, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) {
        this.showToast(data.error || 'Failed to delete payment record', 'danger');
        return;
      }
      this.showToast('Payment record deleted; client data was kept', 'success');
      this.loadFinance();
      this.loadDashboardStats();
    } catch (err) {
      this.showToast('Network error while deleting payment record', 'danger');
    }
  }

  // Undo Check-in
  async undoAttendance(attId) {
    if (!confirm('Are you sure you want to undo this check-in?')) return;
    try {
      const res = await fetch(`/api/attendance/${attId}`, { method: 'DELETE' });
      if (res.ok) {
        this.showToast('Check-in reversed', 'success');
        this.loadTodayAttendance();
        this.loadDashboardStats();
      }
    } catch (err) {
      this.showToast('Failed to undo check-in', 'danger');
    }
  }

  // --- 2. MEMBERS DIRECTORY ---
  setMemberFilter(filter) {
    this.currentMemberFilter = filter;
    document.querySelectorAll('#memberFilterPills .pill').forEach(p => {
      p.classList.toggle('active', p.dataset.filter === filter);
    });
    this.loadMembers();
  }

  async loadMembers() {
    const searchInput = document.getElementById('membersSearchInput');
    const q = searchInput ? searchInput.value.trim() : '';

    try {
      const res = await fetch(`/api/members?filter=${this.currentMemberFilter}&search=${encodeURIComponent(q)}`);
      if (!res.ok) return;
      const members = await res.json();

      const tbody = document.getElementById('membersTableBody');
      if (!members || members.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="text-muted text-center" style="padding:24px;">No members found matching filter.</td></tr>`;
        return;
      }

      tbody.innerHTML = members.map(m => {
        const sub = m.subscription;
        let badgeClass = 'badge-muted';
        if (sub.status === 'active') badgeClass = 'badge-success';
        else if (sub.status === 'expiring_soon') badgeClass = 'badge-warning';
        else if (sub.status === 'expired') badgeClass = 'badge-danger';
        else if (sub.status === 'unpaid') badgeClass = 'badge-orange';

        let expiryDisplay = sub.end_date || '-';
        if (sub.status === 'active') expiryDisplay += ` (${sub.days_left}d left)`;
        else if (sub.status === 'expiring_soon') expiryDisplay += ` (${sub.days_left}d left)`;
        else if (sub.status === 'expired') expiryDisplay += ` (${sub.days_expired}d ago)`;

        return `
          <tr>
            <td><strong>${this.escapeHtml(m.full_name)}</strong></td>
            <td>${this.escapeHtml(m.phone)}</td>
            <td>${sub.plan_name ? this.escapeHtml(sub.plan_name) : '<span class="text-muted">None</span>'}</td>
            <td>${expiryDisplay}</td>
            <td>${sub.payment_status === 'paid' ? 'Paid' : (sub.payment_status === 'unpaid' ? 'Unpaid' : '-')}</td>
            <td><span class="badge ${badgeClass}">${sub.badge}</span></td>
            <td class="text-right">
              <button class="btn btn-sm btn-outline" onclick="app.openMemberDetailModal(${m.id})">Profile</button>
              <button class="btn btn-sm btn-primary" onclick="app.openRenewModal(${m.id}, '${this.escapeHtml(m.full_name)}')">Renew</button>
              <button class="btn btn-sm btn-outline" onclick="app.quickCheckinFromTable(${m.id})">Check In</button>
            </td>
          </tr>
        `;
      }).join('');
    } catch (err) {
      console.error('Failed to load members:', err);
    }
  }

  quickCheckinFromTable(memberId) {
    this.switchTab('checkin');
    this.selectMemberForCheckin(memberId);
  }

  // --- MEMBER PROFILE DRAWER / MODAL ---
  async openMemberDetailModal(memberId) {
    try {
      const res = await fetch(`/api/members/${memberId}`);
      if (!res.ok) return;
      const member = await res.json();
      this.activeMemberDetailId = memberId;
      this.activeMemberDetail = member;

      document.getElementById('detailMemberName').textContent = member.full_name;
      document.getElementById('detailMemberPhone').textContent = member.phone;
      document.getElementById('detailMemberEmail').textContent = member.email || 'None';
      document.getElementById('detailMemberEmergency').textContent = member.emergency_contact || 'None';
      document.getElementById('detailMemberNotes').textContent = member.notes || 'None';

      const statusBadge = document.getElementById('detailMemberStatusBadge');
      const sub = member.current_subscription;
      let badgeClass = 'badge-muted';
      if (sub.status === 'active') badgeClass = 'badge-success';
      else if (sub.status === 'expiring_soon') badgeClass = 'badge-warning';
      else if (sub.status === 'expired') badgeClass = 'badge-danger';
      else if (sub.status === 'unpaid') badgeClass = 'badge-orange';
      statusBadge.className = `badge ${badgeClass}`;
      statusBadge.textContent = sub.badge;

      // Render Subscriptions History Table
      const subsTbody = document.getElementById('detailSubsTableBody');
      if (!member.subscriptions || member.subscriptions.length === 0) {
        subsTbody.innerHTML = `<tr><td colspan="8" class="text-muted">No subscriptions on record.</td></tr>`;
      } else {
        subsTbody.innerHTML = member.subscriptions.map(s => {
          const isPaid = s.payment_status === 'paid';
          const amountPaid = Number(s.amount_paid || 0);
          const balance = Math.max(Number(s.price || 0) - amountPaid, 0);
          return `
            <tr>
              <td><strong>${this.escapeHtml(s.plan_name)}</strong></td>
              <td>${s.start_date}</td>
              <td>${s.end_date}</td>
              <td>${this.formatCurrency(s.price)}</td>
              <td>${this.formatCurrency(amountPaid)}</td>
              <td class="${balance > 0 ? 'text-warning' : 'text-success'}">${this.formatCurrency(balance)}</td>
              <td>${isPaid ? 'Paid' : (s.payment_status === 'partial' ? 'Partial' : 'Unpaid')}</td>
              <td>
                ${balance > 0 ? `<span class="text-muted">Manage on Finance</span>` : ''}
              </td>
            </tr>
          `;
        }).join('');
      }

      // Render Attendance History Table
      const attTbody = document.getElementById('detailAttendanceTableBody');
      if (!member.attendance || member.attendance.length === 0) {
        attTbody.innerHTML = `<tr><td colspan="4" class="text-muted">No attendance history logged.</td></tr>`;
      } else {
        attTbody.innerHTML = member.attendance.map(a => {
          return `
            <tr>
              <td>${a.check_in_time}</td>
              <td>${a.class_name ? this.escapeHtml(a.class_name) : 'General Gym'}</td>
              <td><span class="badge ${a.status_at_checkin === 'valid' ? 'badge-success' : 'badge-danger'}">${a.status_at_checkin}</span></td>
              <td>${this.escapeHtml(a.notes || '-')}</td>
            </tr>
          `;
        }).join('');
      }

      this.openModal('modalMemberDetail');
    } catch (err) {
      console.error('Error opening member details:', err);
    }
  }

  openRenewModalForCurrent() {
    if (!this.activeMemberDetailId) return;
    const name = document.getElementById('detailMemberName').textContent;
    this.closeModal('modalMemberDetail');
    this.openRenewModal(this.activeMemberDetailId, name);
  }

  openEditMemberModal() {
    if (!this.selectedMember && !this.activeMemberDetailId) return;
    const member = this.selectedMember;
    const name = document.getElementById('detailMemberName').textContent;
    document.getElementById('editMemberName').value = member?.full_name || name;
    document.getElementById('editMemberPhone').value = member?.phone || document.getElementById('detailMemberPhone').textContent;
    document.getElementById('editMemberEmail').value = member?.email || document.getElementById('detailMemberEmail').textContent.replace(/^None$/, '');
    document.getElementById('editMemberEmergency').value = member?.emergency_contact || document.getElementById('detailMemberEmergency').textContent.replace(/^None$/, '');
    document.getElementById('editMemberNotes').value = member?.notes || document.getElementById('detailMemberNotes').textContent.replace(/^None$/, '');
    document.getElementById('editMemberStatus').value = member?.status || this.activeMemberDetail?.status || 'active';
    this.openModal('modalEditMember');
  }

  async handleEditMemberSubmit(e) {
    e.preventDefault();
    if (!this.activeMemberDetailId) return;

    const payload = {
      full_name: document.getElementById('editMemberName').value.trim(),
      phone: document.getElementById('editMemberPhone').value.trim(),
      email: document.getElementById('editMemberEmail').value.trim(),
      emergency_contact: document.getElementById('editMemberEmergency').value.trim(),
      notes: document.getElementById('editMemberNotes').value.trim(),
      status: document.getElementById('editMemberStatus').value
    };

    try {
      const res = await fetch(`/api/members/${this.activeMemberDetailId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) {
        this.showToast(data.error || 'Failed to update client profile', 'danger');
        return;
      }

      this.closeModal('modalEditMember');
      this.showToast('Client profile updated', 'success');
      this.loadMembers();
      await this.openMemberDetailModal(this.activeMemberDetailId);
      if (this.selectedMember && this.selectedMember.id === this.activeMemberDetailId) {
        await this.selectMemberForCheckin(this.activeMemberDetailId);
      }
    } catch (err) {
      console.error('Failed to update member:', err);
      this.showToast('Network error while updating profile', 'danger');
    }
  }

  openAlertModalForCurrent() {
    if (!this.activeMemberDetailId) return;
    this.openAlertModal(this.activeMemberDetailId, 'expiring_soon');
  }

  async markSubPaid(subId, memberId) {
    try {
      const res = await fetch(`/api/subscriptions/${subId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payment_status: 'paid' })
      });
      if (res.ok) {
        this.showToast('Subscription marked as Paid', 'success');
        this.loadDashboardStats();
        if (this.currentTab === 'members') this.loadMembers();
        if (this.selectedMember && this.selectedMember.id === memberId) {
          this.selectMemberForCheckin(memberId);
        }
        if (this.activeMemberDetailId === memberId) {
          this.openMemberDetailModal(memberId);
        }
      }
    } catch (err) {
      this.showToast('Failed to update subscription', 'danger');
    }
  }

  async deleteSubscription(subId, memberId) {
    if (!confirm('Are you sure you want to delete this subscription record?')) return;
    try {
      const res = await fetch(`/api/subscriptions/${subId}`, { method: 'DELETE' });
      if (res.ok) {
        this.showToast('Subscription removed', 'success');
        this.openMemberDetailModal(memberId);
        this.loadDashboardStats();
      }
    } catch (err) {
      this.showToast('Failed to delete subscription', 'danger');
    }
  }

  async deleteCurrentMember() {
    if (!this.activeMemberDetailId) return;
    if (!confirm('Archive this client? Their subscriptions and attendance history will be preserved.')) return;

    try {
      const res = await fetch(`/api/members/${this.activeMemberDetailId}`, { method: 'DELETE' });
      if (res.ok) {
        this.showToast('Client archived; subscriptions and attendance were preserved', 'success');
        this.closeModal('modalMemberDetail');
        this.loadMembers();
        this.loadDashboardStats();
      }
    } catch (err) {
      this.showToast('Failed to delete member', 'danger');
    }
  }

  // --- 3. REGISTRATION / NEW MEMBER ---
  openNewMemberModal() {
    const form = document.getElementById('newMemberForm');
    if (form) form.reset();
    this.openModal('modalNewMember');
  }

  handleNewMemberPlanChange() {
    const select = document.getElementById('newMemberPlanSelect');
    const val = select.value;
    const durationInput = document.getElementById('newMemberDuration');
    const priceInput = document.getElementById('newMemberPrice');

    if (val === 'Monthly All-Access') {
      durationInput.value = 1;
      priceInput.value = '3500.00';
    } else if (val === 'Monthly Partial Access') {
      durationInput.value = 1;
      priceInput.value = '3000.00';
    } else if (val === '3-Month Pass') {
      durationInput.value = 3;
      priceInput.value = '10500.00';
    } else if (val === 'Annual Premium Pass') {
      durationInput.value = 12;
      priceInput.value = '42000.00';
    } else if (val === '10-Session Punchcard') {
      durationInput.value = 3;
      priceInput.value = '90.00';
    }
  }

  async handleNewMemberSubmit(e) {
    e.preventDefault();
    const form = e.target;
    const formData = new FormData(form);

    const payload = {
      full_name: formData.get('full_name'),
      phone: formData.get('phone'),
      email: formData.get('email'),
      emergency_contact: formData.get('emergency_contact'),
      notes: formData.get('notes'),
    };

    const planName = formData.get('plan_name');
    if (planName) {
      payload.initial_plan = {
        plan_name: planName,
        duration_months: Number(formData.get('duration_months') || 1),
        price: Number(formData.get('price') || 0),
        amount_paid: Number(formData.get('amount_paid') || 0),
        payment_status: formData.get('payment_status') || 'paid'
      };
    }

    try {
      const res = await fetch('/api/members', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();

      if (!res.ok) {
        this.showToast(data.error || 'Failed to create member', 'danger');
        return;
      }

      this.showToast('Member registered successfully!', 'success');
      this.closeModal('modalNewMember');
      this.loadDashboardStats();
      this.loadMembers();

      // Immediately select newly registered member in check-in station!
      this.switchTab('checkin');
      this.selectMemberForCheckin(data.id);

    } catch (err) {
      this.showToast('Network error during registration', 'danger');
    }
  }

  // --- 4. RENEW SUBSCRIPTIONS ---
  openRenewModal(memberId, memberName) {
    document.getElementById('renewMemberId').value = memberId;
    document.getElementById('renewMemberBanner').innerHTML = `Renewing for: <strong>${this.escapeHtml(memberName)}</strong>`;

    // Set default start date to today
    const today = new Date().toISOString().split('T')[0];
    document.getElementById('renewStartDate').value = today;

    // Apply default 1-month preset
    this.applyRenewPreset('1month');
    this.openModal('modalRenewSubscription');
  }

  applyRenewPreset(type) {
    const startInput = document.getElementById('renewStartDate');
    const endInput = document.getElementById('renewEndDate');
    const planInput = document.getElementById('renewPlanName');
    const priceInput = document.getElementById('renewPrice');

    const startDateStr = startInput.value || new Date().toISOString().split('T')[0];
    const d = new Date(startDateStr + 'T00:00:00');

    if (type === '1month') {
      d.setMonth(d.getMonth() + 1);
      planInput.value = 'Monthly All-Access';
      priceInput.value = '3500.00';
    } else if (type === '1month-partial') {
      d.setMonth(d.getMonth() + 1);
      planInput.value = 'Monthly Partial Access';
      priceInput.value = '3000.00';
    } else if (type === '3months') {
      d.setMonth(d.getMonth() + 3);
      planInput.value = '3-Month Pass';
      priceInput.value = '10500.00';
    } else if (type === '1year') {
      d.setFullYear(d.getFullYear() + 1);
      planInput.value = 'Annual Premium Pass';
      priceInput.value = '42000.00';
    }

    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    endInput.value = `${year}-${month}-${day}`;
  }

  async handleRenewSubmit(e) {
    e.preventDefault();
    const form = e.target;
    const formData = new FormData(form);
    const memberId = formData.get('member_id');

    const payload = {
      plan_name: formData.get('plan_name'),
      start_date: formData.get('start_date'),
      end_date: formData.get('end_date'),
      price: Number(formData.get('price') || 0),
      amount_paid: Number(formData.get('amount_paid') || 0),
      payment_status: formData.get('payment_status'),
      notes: formData.get('notes')
    };

    try {
      const res = await fetch(`/api/members/${memberId}/subscriptions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();

      if (!res.ok) {
        this.showToast(data.error || 'Failed to renew subscription', 'danger');
        return;
      }

      this.showToast('Subscription renewed successfully!', 'success');
      this.closeModal('modalRenewSubscription');
      this.loadDashboardStats();
      this.loadMembers();
      this.loadRenewalsAlerts();

      if (this.selectedMember && this.selectedMember.id === Number(memberId)) {
        this.selectMemberForCheckin(Number(memberId));
      }

    } catch (err) {
      this.showToast('Failed to submit renewal', 'danger');
    }
  }

  // --- 5. CLASS TIMETABLE ---
  setClassDayFilter(day) {
    this.currentClassDayFilter = day;
    document.querySelectorAll('#dayFilterPills .pill').forEach(p => {
      p.classList.toggle('active', p.dataset.day === day);
    });
    this.loadClasses();
  }

  async loadClasses() {
    try {
      let url = '/api/classes';
      if (this.currentClassDayFilter) {
        url += `?day=${encodeURIComponent(this.currentClassDayFilter)}`;
      }

      const res = await fetch(url);
      if (!res.ok) return;
      const classes = await res.json();

      const container = document.getElementById('classesGrid');
      if (!classes || classes.length === 0) {
        container.innerHTML = `
          <div class="search-empty-state" style="grid-column: 1 / -1;">
            <div class="empty-label">No classes</div>
            <p>No classes scheduled for this day. Click "+ Add Class" to create one.</p>
          </div>
        `;
        return;
      }

      const todayName = new Date().toLocaleDateString('en-US', { weekday: 'long' });

      container.innerHTML = classes.map(c => {
        const isToday = c.day_of_week === todayName;
        return `
          <div class="class-card ${isToday ? 'today-class' : ''}">
            <div class="class-card-top">
              <div>
                <span class="badge ${isToday ? 'badge-success' : 'badge-muted'}">${c.day_of_week} ${isToday ? '(Today)' : ''}</span>
                <div class="class-name" style="margin-top:6px;">${this.escapeHtml(c.name)}</div>
                <div class="class-time">${c.start_time} - ${c.end_time}</div>
              </div>
            </div>

            <div>
              <div class="class-instructor">Instructor: <strong>${this.escapeHtml(c.instructor)}</strong></div>
              <div class="class-meta" style="margin-top:8px;">
                <span>Room: ${this.escapeHtml(c.room || 'General Studio')}</span>
                <span>Max: ${c.capacity} members</span>
              </div>
            </div>

            <div class="class-actions">
              <button class="btn btn-sm btn-outline" onclick="app.openEditClassModal(${JSON.stringify(c).replace(/"/g, '&quot;')})">Edit</button>
              <button class="btn-undo" onclick="app.deleteClass(${c.id})">Delete</button>
            </div>
          </div>
        `;
      }).join('');
    } catch (err) {
      console.error('Failed to load classes:', err);
    }
  }

  openNewClassModal() {
    const form = document.getElementById('classForm');
    form.reset();
    document.getElementById('classEditId').value = '';
    document.getElementById('modalClassTitle').textContent = 'Add Scheduled Class';
    this.openModal('modalClass');
  }

  openEditClassModal(c) {
    document.getElementById('classEditId').value = c.id;
    document.getElementById('classNameInput').value = c.name;
    document.getElementById('classInstructorInput').value = c.instructor;
    document.getElementById('classDayInput').value = c.day_of_week;
    document.getElementById('classStartTimeInput').value = c.start_time;
    document.getElementById('classEndTimeInput').value = c.end_time;
    document.getElementById('classRoomInput').value = c.room || '';
    document.getElementById('classCapacityInput').value = c.capacity || 20;

    document.getElementById('modalClassTitle').textContent = 'Edit Class';
    this.openModal('modalClass');
  }

  async handleClassSubmit(e) {
    e.preventDefault();
    const form = e.target;
    const formData = new FormData(form);
    const classId = formData.get('class_id');

    const payload = {
      name: formData.get('name'),
      instructor: formData.get('instructor'),
      day_of_week: formData.get('day_of_week'),
      start_time: formData.get('start_time'),
      end_time: formData.get('end_time'),
      room: formData.get('room'),
      capacity: Number(formData.get('capacity') || 20)
    };

    try {
      const url = classId ? `/api/classes/${classId}` : '/api/classes';
      const method = classId ? 'PUT' : 'POST';

      const res = await fetch(url, {
        method: method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        this.showToast('Failed to save class', 'danger');
        return;
      }

      this.showToast(classId ? 'Class updated' : 'Class added to timetable', 'success');
      this.closeModal('modalClass');
      this.loadClasses();
      this.loadDashboardStats();

    } catch (err) {
      this.showToast('Failed to save class', 'danger');
    }
  }

  async deleteClass(classId) {
    if (!confirm('Are you sure you want to remove this class from the schedule?')) return;
    try {
      const res = await fetch(`/api/classes/${classId}`, { method: 'DELETE' });
      if (res.ok) {
        this.showToast('Class deleted', 'success');
        this.loadClasses();
        this.loadDashboardStats();
      }
    } catch (err) {
      this.showToast('Failed to delete class', 'danger');
    }
  }

  // --- 6. RENEWALS & ALERTS ---
  async loadRenewalsAlerts() {
    try {
      const res = await fetch('/api/stats/dashboard');
      if (!res.ok) return;
      const stats = await res.json();

      // Expiring Table
      const expTbody = document.getElementById('expiringTableBody');
      const expiringList = stats.expiring_soon || [];

      if (expiringList.length === 0) {
        expTbody.innerHTML = `<tr><td colspan="6" class="text-muted text-center">No members expiring in next 7 days.</td></tr>`;
      } else {
        expTbody.innerHTML = expiringList.map(m => `
          <tr>
            <td><strong>${this.escapeHtml(m.full_name)}</strong></td>
            <td>${this.escapeHtml(m.phone)}</td>
            <td>${this.escapeHtml(m.plan_name)}</td>
            <td>${m.end_date}</td>
            <td><span class="badge badge-warning">${m.days_left} days</span></td>
            <td class="text-right">
              <button class="btn btn-sm btn-outline" onclick="app.openAlertModal(${m.id}, 'expiring_soon')">Alert</button>
              <button class="btn btn-sm btn-primary" onclick="app.openRenewModal(${m.id}, '${this.escapeHtml(m.full_name)}')">Renew</button>
            </td>
          </tr>
        `).join('');
      }

      // Expired Table
      const expiredRes = await fetch('/api/members?filter=expired');
      if (!expiredRes.ok) return;
      const expiredList = await expiredRes.json();

      const expiredTbody = document.getElementById('expiredTableBody');
      if (expiredList.length === 0) {
        expiredTbody.innerHTML = `<tr><td colspan="6" class="text-muted text-center">No expired members found.</td></tr>`;
      } else {
        expiredTbody.innerHTML = expiredList.map(m => {
          const sub = m.subscription;
          return `
            <tr>
              <td><strong>${this.escapeHtml(m.full_name)}</strong></td>
              <td>${this.escapeHtml(m.phone)}</td>
              <td>${this.escapeHtml(sub.plan_name || 'None')}</td>
              <td>${sub.end_date || '-'}</td>
              <td><span class="badge badge-danger">${sub.days_expired} days</span></td>
              <td class="text-right">
                <button class="btn btn-sm btn-outline" onclick="app.openAlertModal(${m.id}, 'expired')">Alert</button>
                <button class="btn btn-sm btn-primary" onclick="app.openRenewModal(${m.id}, '${this.escapeHtml(m.full_name)}')">Renew</button>
              </td>
            </tr>
          `;
        }).join('');
      }

    } catch (err) {
      console.error('Failed to load renewals:', err);
    }
  }

  // --- MODAL UTILITIES ---
  openModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) modal.classList.remove('hidden');
  }

  closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) modal.classList.add('hidden');
  }

  // --- TOAST NOTIFICATIONS ---
  showToast(message, type = 'success') {
    const container = document.getElementById('toastContainer');
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    const status = type === 'success' ? 'Success' : (type === 'warning' ? 'Warning' : 'Error');
    toast.innerHTML = `<strong>${status}</strong> <span>${this.escapeHtml(message)}</span>`;
    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.3s ease';
      setTimeout(() => toast.remove(), 300);
    }, 3500);
  }

  formatCurrency(amount) {
    return `KSh ${Number(amount || 0).toFixed(2)}`;
  }

  escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }
}

// Global App Instance
const app = new GymApp();
window.app = app;
window.addEventListener('DOMContentLoaded', () => app.init());
