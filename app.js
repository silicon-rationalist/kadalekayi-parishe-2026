/* ======================================================================
   Plastic-Free Kadalekayi Parishe 2026  |  app.js
   Vanilla JS + Supabase (RPC + Storage). No frameworks.
   ====================================================================== */
(function () {
  'use strict';

  /* ---------- Helpers ---------- */
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const USN_RE = /^1RN[0-9]{2}[A-Z]{2}[0-9]{3}$/;
  const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
  const PHONE_RE = /^[0-9]{10}$/;
  const BUCKET = 'submission-photos';

  const configured =
    typeof SUPABASE_URL === 'string' && typeof SUPABASE_ANON_KEY === 'string' &&
    /^https:\/\//.test(SUPABASE_URL) && !/YOUR-/.test(SUPABASE_URL) && !/YOUR-/.test(SUPABASE_ANON_KEY);

  let sb = null;
  if (configured && window.supabase) {
    sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  }

  const state = { phase: 'PRE_EVENT', pin: null, cert: null, verifiedRows: [], lookup: null, pass: null };
  const EMAIL_DOMAIN = '@rnsit.ac.in';
  const EMAIL_LOCAL_RE = /^[a-zA-Z0-9._+-]+$/;

  async function rpc(name, args) {
    if (!sb) {
      throw { code: 'NO_CONFIG', message: 'NO_CONFIG' };
    }
    const { data, error } = await sb.rpc(name, args || {});
    if (error) throw error;
    return data;
  }

  const setText = (el, msg) => { if (el) el.textContent = msg || ''; };
  const NO_CONFIG_MSG = 'The website is not connected to Supabase yet. Add your project URL and anon key in config.js.';
  const NETWORK_MSG = 'Something went wrong. Please check your connection and try again.';

  const LOCK_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg>';
  const UNLOCK_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 7.4-2"></path></svg>';

  /* ---------- Modal / drawer manager ---------- */
  let lastFocus = null;

  function openModal(id) {
    closeAll(true);
    const el = document.getElementById(id);
    if (!el) return;
    if (id === 'menuDrawer') {
      const note = $('#menuCertNote');
      if (note) note.hidden = true;
    }
    lastFocus = document.activeElement;
    el.classList.add('open');
    el.setAttribute('aria-hidden', 'false');
    document.body.classList.add('lock');
    const focusable = el.querySelector('input:not([type=hidden]):not([disabled]), button.combo-trigger, button:not(.modal-close)');
    setTimeout(() => focusable && focusable.focus({ preventScroll: true }), 60);
  }

  function closeAll(keepLock) {
    $$('.overlay.open').forEach((o) => {
      o.classList.remove('open');
      o.setAttribute('aria-hidden', 'true');
    });
    closeCombo(false);
    if (!keepLock) {
      document.body.classList.remove('lock');
      if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
    }
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { closeAll(); }
  });

  /* ---------- Tactile button press feedback ---------- */
  const PRESS_SELECTOR = '.pill, .btn, .modal-close, .menu-card, .squircle-btn';
  const pressState = new WeakMap();

  function triggerPress(el, fromClick) {
    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
    const prev = pressState.get(el);
    if (fromClick && prev && Date.now() - prev.start < 320) return;
    if (prev) clearTimeout(prev.timer);
    el.classList.add('is-pressed', 'is-clicked');
    const start = Date.now();
    const timer = setTimeout(() => {
      el.classList.remove('is-pressed', 'is-clicked');
      pressState.delete(el);
    }, 150);
    pressState.set(el, { timer, start });
  }

  document.addEventListener('pointerdown', (e) => {
    const el = e.target.closest(PRESS_SELECTOR);
    if (el) triggerPress(el, false);
  });

  document.addEventListener('click', (e) => {
    const el = e.target.closest(PRESS_SELECTOR);
    if (el) triggerPress(el, true);
  });

  /* ---------- Zero-jank scroll-triggered floating dock ---------- */
  const dock = $('.floating-dock');
  const sentinel = $('#scroll-sentinel');

  function setDockVisible(show) {
    if (!dock) return;
    dock.classList.toggle('is-visible', show);
    dock.setAttribute('aria-hidden', show ? 'false' : 'true');
    if ('inert' in dock) dock.inert = !show;
  }

  function initDockObserver() {
    if (!dock || !sentinel) return;
    setDockVisible(false);
    if (!('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setDockVisible(!entry.isIntersecting);
      },
      { threshold: 0 }
    );
    observer.observe(sentinel);
  }

  /* ---------- Navigation & Menu Drawer ---------- */
  function scrollToId(id) {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  $('#btnWhatToDo').addEventListener('click', () => scrollToId('what-to-do'));
  $('#btnMenu').addEventListener('click', () => openModal('menuDrawer'));

  $('#menuVolunteer').addEventListener('click', () => {
    openModal('volunteerModal');
    if (state.pin) refreshVerifiedList();
  });

  $('#menuCert').addEventListener('click', () => {
    const note = $('#menuCertNote');
    if (state.phase !== 'POST_EVENT') {
      if (note) {
        note.textContent = 'Unlocks Friday evening after Dec 2 bag verification';
        note.hidden = false;
      }
      return;
    }
    if (note) note.hidden = true;
    resetCertModal();
    openModal('certModal');
  });

  /* ---------- Event phase ---------- */
  function applyPhase() {
    const closed = state.phase === 'POST_EVENT';
    $$('[data-register]').forEach((btn) => {
      if (!btn.dataset.label) btn.dataset.label = btn.innerHTML;
      if (closed) {
        btn.disabled = true;
        btn.textContent = 'Registration closed';
      } else {
        btn.disabled = false;
        btn.innerHTML = btn.dataset.label;
      }
    });
    const cert = $('#menuCert');
    const certIcon = $('#menuCertIcon');
    const certSub = $('#menuCertSub');
    const certTag = $('#menuCertTag');
    const certNote = $('#menuCertNote');
    if (cert) {
      cert.setAttribute('aria-disabled', closed ? 'false' : 'true');
      if (certIcon) certIcon.innerHTML = closed ? UNLOCK_SVG : LOCK_SVG;
      if (certSub) certSub.textContent = closed ? 'Download & Verify' : 'Locked \u2022 Yet to Open';
      if (certTag) certTag.textContent = closed ? 'Open' : 'Yet to Open';
      if (closed && certNote) certNote.hidden = true;
    }
  }

  async function loadPhase() {
    if (sb) {
      try {
        const phase = await rpc('get_event_phase');
        if (phase) state.phase = phase;
      } catch (_) {
        try {
          const { data } = await sb.from('event_config').select('phase').limit(1).maybeSingle();
          if (data && data.phase) state.phase = data.phase;
        } catch (_) { /* keep default */ }
      }
    }
    applyPhase();
  }

  /* ---------- Custom Neo-Brutalist Department Combobox ---------- */
  const deptCombo = $('#deptCombo');
  const deptTrigger = $('#deptCombobox');
  const deptValueEl = $('#deptValue');
  const deptListbox = $('#deptListbox');
  const deptInput = $('#regDept');
  const deptOptions = $$('.combo-option', deptListbox);
  let comboActiveIdx = -1;

  function setActiveOption(idx) {
    deptOptions.forEach((opt, i) => opt.classList.toggle('is-active', i === idx));
    comboActiveIdx = idx;
    if (idx >= 0 && deptOptions[idx]) {
      deptTrigger.setAttribute('aria-activedescendant', deptOptions[idx].id);
      deptOptions[idx].scrollIntoView({ block: 'nearest' });
    } else {
      deptTrigger.removeAttribute('aria-activedescendant');
    }
  }

  function openCombo() {
    if (!deptCombo || deptCombo.classList.contains('is-open')) return;
    deptCombo.classList.add('is-open');
    deptTrigger.setAttribute('aria-expanded', 'true');
    const selectedIdx = deptOptions.findIndex((o) => o.dataset.value === deptInput.value);
    setActiveOption(selectedIdx >= 0 ? selectedIdx : 0);
  }

  function closeCombo(returnFocus) {
    if (!deptCombo || !deptCombo.classList.contains('is-open')) return;
    deptCombo.classList.remove('is-open');
    deptTrigger.setAttribute('aria-expanded', 'false');
    deptTrigger.removeAttribute('aria-activedescendant');
    comboActiveIdx = -1;
    deptOptions.forEach((opt) => opt.classList.remove('is-active'));
    if (returnFocus && deptTrigger) deptTrigger.focus({ preventScroll: true });
  }

  const DEPT_SHORT_MAP = {
    'Computer Science and Engineering (CSE)': 'CSE',
    'Computer Science and Engineering': 'CSE',
    'Information Science and Engineering (ISE)': 'ISE',
    'Information Science and Engineering': 'ISE',
    'CSE (Artificial Intelligence and Machine Learning)': 'CSE (AI & ML)',
    'CSE (Data Science)': 'CSE (DS)',
    'CSE (Cyber Security)': 'CSE (Cyber)',
    'Computer Science and Business Systems (CSBS)': 'CSBS',
    'Electronics and Communication Engineering (ECE)': 'ECE',
    'Electronics and Communication Engineering': 'ECE',
    'Electronics Engineering (VLSI Design and Technology)': 'VLSI',
    'Electrical and Electronics Engineering (EEE)': 'EEE',
    'Electrical and Electronics Engineering': 'EEE',
    'Mechanical Engineering (ME)': 'ME',
    'Mechanical Engineering': 'ME',
    'Civil Engineering (CV)': 'CV',
    'Civil Engineering': 'CV'
  };

  function getDeptShort(dept) {
    return DEPT_SHORT_MAP[dept] || dept || '';
  }

  function selectDeptOption(opt) {
    if (!opt) return;
    const val = opt.dataset.value || opt.textContent.trim();
    const shortLabel = opt.dataset.short || getDeptShort(val);
    deptInput.value = val;
    deptValueEl.textContent = shortLabel;
    deptValueEl.classList.remove('is-placeholder');
    deptOptions.forEach((o) => o.setAttribute('aria-selected', o === opt ? 'true' : 'false'));
    fieldErr('department', '');
    closeCombo(true);
  }

  function resetDeptCombo() {
    if (!deptInput) return;
    deptInput.value = '';
    deptValueEl.textContent = 'Select department';
    deptValueEl.classList.add('is-placeholder');
    deptOptions.forEach((o) => {
      o.setAttribute('aria-selected', 'false');
      o.classList.remove('is-active');
    });
    deptTrigger.setAttribute('aria-invalid', 'false');
    closeCombo(false);
  }

  if (deptTrigger && deptListbox) {
    deptTrigger.addEventListener('click', () => {
      if (deptCombo.classList.contains('is-open')) closeCombo(false);
      else openCombo();
    });

    deptOptions.forEach((opt, idx) => {
      opt.addEventListener('pointerenter', () => setActiveOption(idx));
      opt.addEventListener('click', (e) => {
        e.stopPropagation();
        selectDeptOption(opt);
      });
    });

    deptTrigger.addEventListener('keydown', (e) => {
      const isOpen = deptCombo.classList.contains('is-open');
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (!isOpen) openCombo();
        else setActiveOption((comboActiveIdx + 1) % deptOptions.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (!isOpen) openCombo();
        else setActiveOption((comboActiveIdx - 1 + deptOptions.length) % deptOptions.length);
      } else if (e.key === 'Home' && isOpen) {
        e.preventDefault();
        setActiveOption(0);
      } else if (e.key === 'End' && isOpen) {
        e.preventDefault();
        setActiveOption(deptOptions.length - 1);
      } else if (e.key === 'Enter' || e.key === ' ') {
        if (isOpen) {
          e.preventDefault();
          selectDeptOption(deptOptions[comboActiveIdx >= 0 ? comboActiveIdx : 0]);
        } else if (e.key === ' ') {
          e.preventDefault();
          openCombo();
        }
      } else if (e.key === 'Escape' && isOpen) {
        e.preventDefault();
        closeCombo(true);
      } else if (e.key === 'Tab' && isOpen) {
        closeCombo(false);
      }
    });

    document.addEventListener('click', (e) => {
      if (deptCombo && !deptCombo.contains(e.target)) closeCombo(false);
    });
  }

  /* ---------- Student registration ---------- */
  const WEBSITE_QR_URL = 'https://kadalekayi-parishe-2026.vercel.app/';
  const registerFormView = $('#register-form-view');
  const ticketStage = $('#ticket-stage');
  const regForm = $('#regForm');
  const regUsn = $('#regUsn');
  const regEmail = $('#regEmail');
  const emailGroup = $('#emailGroup');
  const regPhone = $('#regPhone');

  function openRegisterModal() {
    if (state.phase === 'POST_EVENT') return;
    if (registerFormView) {
      registerFormView.hidden = false;
      registerFormView.style.display = 'block';
    }
    if (ticketStage) {
      ticketStage.hidden = true;
      ticketStage.style.display = 'none';
    }
    const card = $('#sharePassCard');
    if (card) card.classList.remove('is-printing');
    const fb = $('#shareFeedback');
    if (fb) { fb.hidden = true; fb.textContent = ''; }
    const dlBtn = $('#download-pass-btn');
    if (dlBtn) {
      if (saveMorphTimer) { clearTimeout(saveMorphTimer); saveMorphTimer = null; }
      dlBtn.classList.remove('is-saved');
      dlBtn.setAttribute('aria-label', 'Save Pass PNG');
      dlBtn.innerHTML = DOWNLOAD_TRAY_SVG;
    }
    $('#regTitle').textContent = 'Student Registration';
    setText($('#regError'), '');
    closeCombo(false);
    openModal('registerModal');
  }

  $$('[data-register]').forEach((btn) => {
    btn.addEventListener('click', openRegisterModal);
  });

  regUsn.addEventListener('input', () => {
    const pos = regUsn.selectionStart;
    regUsn.value = regUsn.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    try { regUsn.setSelectionRange(pos, pos); } catch (_) {}
  });

  function stripRnsitDomain(val) {
    return String(val || '')
      .replace(/\s+/g, '')
      .replace(/(@rnsit\.ac\.in)+$/i, '');
  }

  regEmail.addEventListener('input', () => {
    const cleaned = stripRnsitDomain(regEmail.value);
    if (cleaned !== regEmail.value) regEmail.value = cleaned;
  });

  regEmail.addEventListener('blur', () => {
    regEmail.value = stripRnsitDomain(regEmail.value);
  });

  regPhone.addEventListener('input', () => { regPhone.value = regPhone.value.replace(/\D/g, '').slice(0, 10); });

  function fieldErr(name, msg) {
    const span = $('[data-err="' + name + '"]', regForm);
    setText(span, msg);
    if (name === 'department') {
      if (deptTrigger) deptTrigger.setAttribute('aria-invalid', msg ? 'true' : 'false');
      return;
    }
    if (name === 'email' && emailGroup) {
      emailGroup.setAttribute('aria-invalid', msg ? 'true' : 'false');
    }
    const input = regForm.elements[name];
    if (input) input.setAttribute('aria-invalid', msg ? 'true' : 'false');
  }

  const REG_CODE_RE = /^[A-Z]{3}$/;

  function generateRandomThreeLetters() {
    return Array.from({ length: 3 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('');
  }

  async function isRegCodeAvailable(code) {
    if (!REG_CODE_RE.test(code) || !sb) return true;
    try {
      const ok = await rpc('is_reg_code_available', { p_code: code });
      if (typeof ok === 'boolean') return ok;
    } catch (_) {}
    try {
      const { data, error } = await sb
        .from('registrations')
        .select('reg_code')
        .eq('reg_code', code)
        .maybeSingle();
      if (!error) return !data;
    } catch (_) {}
    return true;
  }

  async function generateUniqueRegCode() {
    for (let i = 0; i < 12; i++) {
      const candidate = generateRandomThreeLetters();
      if (await isRegCodeAvailable(candidate)) return candidate;
    }
    return generateRandomThreeLetters();
  }

  async function ensureThreeLetterCode(record) {
    if (!record) return record;
    const raw = String(record.reg_code || '').trim().toUpperCase();
    if (REG_CODE_RE.test(raw)) {
      record.reg_code = raw;
      return record;
    }
    const fresh = await generateUniqueRegCode();
    record.reg_code = fresh;
    if (sb && record.usn) {
      try {
        await sb.from('registrations').update({ reg_code: fresh }).eq('usn', record.usn);
      } catch (_) {}
    }
    return record;
  }

  async function findExistingByUsn(usn) {
    try {
      const r = await rpc('lookup_registration_by_usn', { p_usn: usn });
      if (r && r.found) return await ensureThreeLetterCode(r);
      if (r && r.found === false) return null;
    } catch (ex) {
      if (ex && ex.code === 'NO_CONFIG') throw ex;
    }
    try {
      const { data, error } = await sb
        .from('registrations')
        .select('id, reg_code, full_name, usn, department')
        .eq('usn', usn)
        .maybeSingle();
      if (!error && data) return await ensureThreeLetterCode(data);
    } catch (_) {}
    return null;
  }

  async function insertRegistration(payload) {
    const regCode = await generateUniqueRegCode();
    try {
      const res = await rpc('register_student', {
        p_full_name: payload.full_name,
        p_usn: payload.usn,
        p_department: payload.department,
        p_email: payload.email,
        p_phone: payload.phone,
        p_reg_code: regCode
      });
      return await ensureThreeLetterCode(res);
    } catch (ex) {
      const msg = String((ex && ex.message) || '');
      const missing6ArgRpc = ex && (ex.code === 'PGRST202' || ex.code === '42883' || /Could not find the function/i.test(msg));
      if (!missing6ArgRpc) throw ex;

      // Fallback 1: legacy 5-arg register_student RPC
      try {
        const res5 = await rpc('register_student', {
          p_full_name: payload.full_name,
          p_usn: payload.usn,
          p_department: payload.department,
          p_email: payload.email,
          p_phone: payload.phone
        });
        return await ensureThreeLetterCode(res5);
      } catch (ex5) {
        const msg5 = String((ex5 && ex5.message) || '');
        const missing5ArgRpc = ex5 && (ex5.code === 'PGRST202' || ex5.code === '42883' || /Could not find the function/i.test(msg5));
        if (!missing5ArgRpc) throw ex5;
      }

      // Fallback 2: direct table insert
      const { data, error } = await sb
        .from('registrations')
        .insert({
          reg_code: regCode,
          full_name: payload.full_name,
          usn: payload.usn,
          department: payload.department,
          email: payload.email,
          phone: payload.phone,
          status: 'CONFIRMED'
        })
        .select('id, reg_code, full_name, usn, department')
        .single();
      if (error) throw error;
      return await ensureThreeLetterCode(data);
    }
  }

  regForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#regError');
    setText(err, '');

    const name = regForm.elements.name.value.trim().replace(/\s+/g, ' ');
    const usn = regForm.elements.usn.value.trim().toUpperCase();
    const department = regForm.elements.department.value;
    const emailLocal = stripRnsitDomain(regEmail.value).toLowerCase();
    regEmail.value = emailLocal;
    const email = emailLocal ? (emailLocal + EMAIL_DOMAIN) : '';
    const phone = regForm.elements.phone.value.trim();

    let ok = true;
    const check = (field, cond, msg) => { fieldErr(field, cond ? '' : msg); if (!cond) ok = false; };
    check('name', name.length >= 2, 'Please enter your full name.');
    check('usn', USN_RE.test(usn), 'Enter a valid USN, for example 1RN26CS001.');
    check('department', !!department, 'Please select your department.');
    check('email', EMAIL_LOCAL_RE.test(emailLocal) && EMAIL_RE.test(email), 'Enter your @rnsit.ac.in email prefix.');
    check('phone', PHONE_RE.test(phone), 'Enter a 10-digit mobile number.');
    if (!ok) return;

    const btn = $('#regSubmit');
    btn.disabled = true;
    const prev = btn.innerHTML;
    btn.textContent = 'Submitting...';

    try {
      const existing = await findExistingByUsn(usn);
      if (existing) {
        renderPass(existing, true);
        regForm.reset();
        resetDeptCombo();
        return;
      }

      const data = await insertRegistration({
        full_name: name,
        usn,
        department,
        email,
        phone
      });
      renderPass(data, !!(data && data.already_registered));
      regForm.reset();
      resetDeptCombo();
    } catch (ex) {
      if (ex && ex.code === '23505') {
        try {
          const existingOnConflict = await findExistingByUsn(usn);
          if (existingOnConflict) {
            renderPass(existingOnConflict, true);
            regForm.reset();
            resetDeptCombo();
            return;
          }
        } catch (_) {}
      }
      handleRegError(ex);
    } finally {
      btn.disabled = false;
      btn.innerHTML = prev;
    }
  });

  function handleRegError(ex) {
    const err = $('#regError');
    const msg = String((ex && ex.message) || '');
    if (ex && ex.code === 'NO_CONFIG') return setText(err, NO_CONFIG_MSG);
    if (ex && ex.code === '23505') {
      if (/email/i.test(msg)) {
        fieldErr('email', 'This email is already registered.');
        return setText(err, 'This email has already been used for a registration.');
      }
      fieldErr('usn', 'This USN is already registered.');
      return setText(err, 'This USN is already registered, but the existing pass could not be fetched.');
    }
    if (/REGISTRATION_CLOSED/.test(msg)) {
      state.phase = 'POST_EVENT'; applyPhase();
      return setText(err, 'Registration is closed.');
    }
    if (ex && ex.code === '23514') return setText(err, 'Some details look invalid. Please re-check the form.');
    setText(err, NETWORK_MSG);
  }

  function getCleanHostAndUrl() {
    const rawHost = window.location.host;
    const cleanHost = rawHost && !rawHost.includes('localhost') && !rawHost.startsWith('127.')
      ? rawHost
      : 'kadalekayi-parishe.vercel.app';
    return { cleanHost, qrUrl: 'https://' + cleanHost };
  }

  function renderTicketQr(targetUrl) {
    const qrEl = $('#passQrContainer');
    if (!qrEl) return;
    qrEl.innerHTML = '';
    if (typeof QRCode === 'function') {
      new QRCode(qrEl, {
        text: targetUrl,
        width: 144,
        height: 144,
        colorDark: '#141414',
        colorLight: '#FFFFFF',
        correctLevel: QRCode.CorrectLevel.M
      });
    } else if (typeof qrcode === 'function') {
      const c = document.createElement('canvas');
      c.width = 144;
      c.height = 144;
      const qctx = c.getContext('2d');
      qctx.fillStyle = '#FFFFFF';
      qctx.fillRect(0, 0, 144, 144);
      drawQR(qctx, targetUrl, 0, 0, 144);
      qrEl.appendChild(c);
    }
  }

  function renderPass(d, isReprint) {
    const rawCode = String((d && d.reg_code) || '').trim().toUpperCase();
    const regCode = REG_CODE_RE.test(rawCode) ? rawCode : generateRandomThreeLetters();
    const deptShort = getDeptShort(d.department);

    state.pass = {
      full_name: d.full_name,
      usn: d.usn,
      department: d.department,
      dept_short: deptShort,
      reg_code: regCode
    };

    const pill = $('#passStatusPill');
    if (pill) {
      pill.textContent = isReprint ? 'ALREADY REGISTERED \u2014 REPRINTING PASS' : 'REGISTRATION CONFIRMED';
      pill.classList.toggle('is-reprint', !!isReprint);
    }

    setText($('#passUserName'), String(d.full_name || '').toUpperCase());
    setText($('#passUserDept'), deptShort + ' \u00B7 RNSIT');
    setText($('#passCode'), regCode);

    const { cleanHost, qrUrl } = getCleanHostAndUrl();
    setText($('#passDisplayUrl'), cleanHost);
    renderTicketQr(qrUrl);

    if (registerFormView) {
      registerFormView.hidden = true;
      registerFormView.style.display = 'none';
    }
    if (ticketStage) {
      ticketStage.hidden = false;
      ticketStage.style.display = 'flex';
      ticketStage.style.flexDirection = 'column';
      ticketStage.style.alignItems = 'center';
    }
    const fb = $('#shareFeedback');
    if (fb) { fb.hidden = true; fb.textContent = ''; }
    $('#regTitle').textContent = 'Entry Pass';

    const card = $('#sharePassCard');
    if (card) {
      card.classList.remove('is-printing');
      void card.offsetWidth;
      card.classList.add('is-printing');
    }

    const modalCard = $('#registerModal .modal-card');
    if (modalCard) modalCard.scrollTop = 0;
  }

  function canvasToBlob(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('blob'));
      }, 'image/png');
    });
  }

  async function captureSharePassCanvas() {
    try {
      if (document.fonts && document.fonts.ready) await document.fonts.ready;
    } catch (_) {}

    const cardEl = $('#sharePassCard');
    if (typeof html2canvas === 'function' && cardEl) {
      return await html2canvas(cardEl, {
        scale: 3,
        backgroundColor: null,
        useCORS: true,
        logging: false,
        onclone: (clonedDoc) => {
          const clonedCard = clonedDoc.getElementById('sharePassCard');
          if (clonedCard) {
            clonedCard.style.transform = 'none';
            clonedCard.style.margin = '0';
            clonedCard.style.animation = 'none';
            const stub = clonedCard.querySelector('.pass-stub');
            if (stub) stub.style.animation = 'none';
          }
        }
      });
    }

    // Fallback offscreen canvas if html2canvas CDN is unreachable
    const canvas = document.createElement('canvas');
    canvas.width = 1080;
    canvas.height = 1920;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#F6F1E3';
    ctx.fillRect(0, 0, 1080, 1920);
    ctx.fillStyle = '#1B3B1E';
    ctx.fillRect(0, 0, 1080, 260);
    ctx.fillStyle = '#FFFDF7';
    ctx.font = '800 42px Fraunces, Georgia, serif';
    ctx.fillText('PLASTIC-FREE KADALEKAYI PARISHE 2026', 60, 160);
    ctx.fillStyle = '#141414';
    ctx.font = '800 48px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(state.pass ? state.pass.full_name : '', 60, 620);
    ctx.fillStyle = '#B64522';
    ctx.font = '900 72px monospace';
    ctx.fillText(state.pass ? state.pass.reg_code : 'KPR', 60, 720);
    return canvas;
  }

  function triggerCanvasDownload(canvas, filename) {
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function showShareFeedback(msg) {
    const fb = $('#shareFeedback');
    if (!fb) return;
    fb.textContent = msg;
    fb.hidden = false;
  }

  const DOWNLOAD_TRAY_SVG = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" style="display:block;flex-shrink:0;" aria-hidden="true"><path d="M12 3v11"></path><path d="m7 10 5 5 5-5"></path><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"></path></svg>';
  const CHECKMARK_SVG = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" style="display:block;flex-shrink:0;" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';
  let saveMorphTimer = null;

  // Button 1: Instagram Share
  $('#share-insta-btn').addEventListener('click', async () => {
    const btn = $('#share-insta-btn');
    if (!state.pass) return;
    btn.disabled = true;
    try {
      const canvas = await captureSharePassCanvas();
      const blob = await canvasToBlob(canvas);
      const passFile = new File([blob], 'Parishe26-Pass-' + state.pass.usn + '.png', { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [passFile] })) {
        await navigator.share({
          files: [passFile],
          title: 'Kadalekayi Parishe 2026 Pass'
        });
      } else {
        triggerCanvasDownload(canvas, 'Parishe26-Pass-' + state.pass.usn + '.png');
        showShareFeedback('Pass saved \u2014 ready to post on Instagram');
      }
    } catch (ex) {
      if (ex && ex.name === 'AbortError') return;
      try {
        const canvas = await captureSharePassCanvas();
        triggerCanvasDownload(canvas, 'Parishe26-Pass-' + state.pass.usn + '.png');
        showShareFeedback('Pass saved \u2014 ready to post on Instagram');
      } catch (_) {
        showShareFeedback('Unable to export pass in this browser.');
      }
    } finally {
      btn.disabled = false;
    }
  });

  // Button 2: WhatsApp Share
  $('#share-whatsapp-btn').addEventListener('click', async () => {
    const btn = $('#share-whatsapp-btn');
    const { qrUrl } = getCleanHostAndUrl();
    const waText = "I'm joining Plastic-Free Kadalekayi Parishe 2026 at RNSIT (Dec 2, 4:30 PM)! Register here: " + qrUrl;
    btn.disabled = true;
    try {
      const canvas = await captureSharePassCanvas();
      const blob = await canvasToBlob(canvas);
      const fname = state.pass ? ('Parishe26-Pass-' + state.pass.usn + '.png') : 'Parishe26-Pass.png';
      const passFile = new File([blob], fname, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [passFile] })) {
        await navigator.share({
          files: [passFile],
          title: 'Kadalekayi Parishe 2026 Pass',
          text: waText
        });
      } else {
        window.open('https://wa.me/?text=' + encodeURIComponent(waText), '_blank', 'noopener');
      }
    } catch (ex) {
      if (ex && ex.name === 'AbortError') return;
      window.open('https://wa.me/?text=' + encodeURIComponent(waText), '_blank', 'noopener');
    } finally {
      btn.disabled = false;
    }
  });

  // Button 3: Download PNG
  $('#download-pass-btn').addEventListener('click', async () => {
    const btn = $('#download-pass-btn');
    if (!state.pass) return;
    btn.disabled = true;
    try {
      const canvas = await captureSharePassCanvas();
      triggerCanvasDownload(canvas, 'Parishe26-Pass-' + state.pass.usn + '.png');
      if (saveMorphTimer) clearTimeout(saveMorphTimer);
      btn.classList.add('is-saved');
      btn.setAttribute('aria-label', 'Pass saved');
      btn.innerHTML = CHECKMARK_SVG;
      saveMorphTimer = setTimeout(() => {
        btn.classList.remove('is-saved');
        btn.setAttribute('aria-label', 'Save Pass PNG');
        btn.innerHTML = DOWNLOAD_TRAY_SVG;
        saveMorphTimer = null;
      }, 1600);
    } catch (_) {
      showShareFeedback('Download is blocked by the browser here. Please take a screenshot.');
    } finally {
      btn.disabled = false;
    }
  });

  /* ---------- Volunteer console ---------- */
  const pinForm = $('#pinForm');
  const volConsole = $('#volConsole');
  const usnSearchForm = $('#usnSearchForm');
  const verifyForm = $('#verifyForm');
  const volUsn = $('#volUsn');

  function showVolPin() {
    state.pin = null;
    state.lookup = null;
    pinForm.hidden = false;
    volConsole.hidden = true;
    verifyForm.hidden = true;
    $('#volPin').value = '';
  }

  function sanitizeUsnInput(input) {
    input.addEventListener('input', () => {
      input.value = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    });
  }
  sanitizeUsnInput(volUsn);
  sanitizeUsnInput($('#certUsn'));

  pinForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#pinError');
    setText(err, '');
    const pin = $('#volPin').value;
    if (!pin) return setText(err, 'Enter the volunteer PIN.');

    const btn = $('#pinSubmit');
    btn.disabled = true;
    try {
      const ok = await rpc('verify_volunteer_pin', { p_pin: pin });
      if (!ok) return setText(err, 'Incorrect PIN.');
      state.pin = pin;
      pinForm.hidden = true;
      volConsole.hidden = false;
      refreshVerifiedList();
      volUsn.focus();
    } catch (ex) {
      setText(err, ex && ex.code === 'NO_CONFIG' ? NO_CONFIG_MSG : NETWORK_MSG);
    } finally {
      btn.disabled = false;
    }
  });

  $('#volLock').addEventListener('click', showVolPin);

  function pinRejected(ex) {
    if (ex && (ex.code === '28000' || /INVALID_PIN/.test(String(ex.message || '')))) {
      showVolPin();
      setText($('#pinError'), 'PIN rejected. Please enter it again.');
      return true;
    }
    return false;
  }

  usnSearchForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#usnError');
    setText(err, '');
    verifyForm.hidden = true;
    setText($('#verifyError'), '');
    setText($('#verifyOk'), '');

    const usn = volUsn.value.trim().toUpperCase();
    if (!USN_RE.test(usn)) return setText(err, 'Enter a valid USN, for example 1RN23CS001.');

    const btn = $('#usnSearchBtn');
    btn.disabled = true;
    try {
      const r = await rpc('volunteer_lookup_usn', { p_pin: state.pin, p_usn: usn });
      if (!r || !r.found) return setText(err, 'This USN is not registered. Ask the student to pre-register first.');
      if (r.already_verified) return setText(err, r.full_name + ' (' + r.usn + ') has already been verified.');
      state.lookup = r;
      $('#vpName').textContent = r.full_name;
      $('#vpUsn').textContent = r.usn;
      $('#vpDept').textContent = r.department;
      $('#volBags').value = 3;
      $('#volPhoto').value = '';
      $('#volPreview').hidden = true;
      verifyForm.hidden = false;
      verifyForm.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (ex) {
      if (pinRejected(ex)) return;
      setText(err, ex && ex.code === 'NO_CONFIG' ? NO_CONFIG_MSG : NETWORK_MSG);
    } finally {
      btn.disabled = false;
    }
  });

  $('#volPhoto').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    const img = $('#volPreview');
    if (!f) { img.hidden = true; return; }
    if (img.dataset.url) URL.revokeObjectURL(img.dataset.url);
    const url = URL.createObjectURL(f);
    img.dataset.url = url;
    img.src = url;
    img.hidden = false;
  });

  function compressImage(file, maxSide, quality) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob((b) => (b ? resolve(b) : reject(new Error('compress'))), 'image/jpeg', quality);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image')); };
      img.src = url;
    });
  }

  verifyForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#verifyError');
    const okMsg = $('#verifyOk');
    setText(err, ''); setText(okMsg, '');

    const lookup = state.lookup;
    if (!lookup) return setText(err, 'Search for a registered USN first.');

    const bags = parseInt($('#volBags').value, 10);
    if (!Number.isInteger(bags) || bags < 3) return setText(err, 'A participant needs at least 3 physical bags to be verified.');

    const file = $('#volPhoto').files && $('#volPhoto').files[0];
    if (!file) return setText(err, 'Take or choose a photo of the participant holding the stamped bags.');
    if (!/^image\//.test(file.type)) return setText(err, 'The selected file is not an image.');

    const btn = $('#verifySubmit');
    btn.disabled = true;
    btn.textContent = 'Uploading...';

    try {
      const blob = await compressImage(file, 1600, 0.82);
      const path = lookup.usn + '/' + Date.now() + '.jpg';
      const up = await sb.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false });
      if (up.error) throw up.error;

      btn.textContent = 'Saving...';
      const res = await rpc('volunteer_finalize', {
        p_pin: state.pin,
        p_usn: lookup.usn,
        p_bag_count: bags,
        p_photo_path: path,
        p_volunteer_name: $('#volName').value.trim() || null
      });

      setText(okMsg, 'Verified: ' + res.full_name + ' (' + res.usn + '), ' + res.bag_count + ' bags recorded.');
      verifyForm.hidden = true;
      state.lookup = null;
      volUsn.value = '';
      $('#volPhoto').value = '';
      $('#volPreview').hidden = true;
      setText($('#usnError'), '');
      $('#usnError').insertAdjacentElement('afterend', okMsg);
      refreshVerifiedList();
    } catch (ex) {
      if (pinRejected(ex)) return;
      const msg = String((ex && ex.message) || '');
      if (!sb) setText(err, NO_CONFIG_MSG);
      else if (ex && ex.code === '23505' || /ALREADY_VERIFIED/.test(msg)) setText(err, 'This participant has already been verified. Duplicate submissions are blocked.');
      else if (/MIN_BAGS/.test(msg)) setText(err, 'At least 3 bags are required.');
      else if (/NOT_REGISTERED/.test(msg)) setText(err, 'This USN is not registered.');
      else if (/PHOTO_MISSING/.test(msg)) setText(err, 'The photo upload did not complete. Please try again.');
      else if (/mime|size|exceed/i.test(msg)) setText(err, 'The photo could not be uploaded. Try a smaller image.');
      else setText(err, NETWORK_MSG);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Finalize verification';
    }
  });

  async function refreshVerifiedList() {
    if (!state.pin) return;
    try {
      const rows = await rpc('volunteer_list_verified', { p_pin: state.pin });
      state.verifiedRows = rows || [];
      renderVerifiedList();
    } catch (ex) {
      pinRejected(ex);
    }
  }

  function renderVerifiedList() {
    const q = $('#volFilter').value.trim().toLowerCase();
    const list = $('#volList');
    list.innerHTML = '';
    const rows = state.verifiedRows.filter((r) =>
      !q || r.full_name.toLowerCase().includes(q) || r.usn.toLowerCase().includes(q));

    setText($('#volCount'), state.verifiedRows.length
      ? rows.length + ' of ' + state.verifiedRows.length + ' verified participants shown'
      : 'No participants verified yet.');

    rows.forEach((r) => {
      const li = document.createElement('li');
      const left = document.createElement('div');
      const n = document.createElement('div');
      n.className = 'vn'; n.textContent = r.full_name;
      const m = document.createElement('div');
      m.className = 'vm';
      m.textContent = r.usn + ' \u2022 ' + r.department;
      left.append(n, m);
      const b = document.createElement('span');
      b.className = 'vb';
      b.textContent = r.bag_count + ' bags';
      li.append(left, b);
      list.appendChild(li);
    });
  }
  $('#volFilter').addEventListener('input', renderVerifiedList);

  /* ---------- Certificates ---------- */
  const certForm = $('#certForm');

  function resetCertModal() {
    $('#certResult').hidden = true;
    setText($('#certError'), '');
  }

  certForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#certError');
    setText(err, '');
    $('#certResult').hidden = true;

    const usn = $('#certUsn').value.trim().toUpperCase();
    if (!USN_RE.test(usn)) return setText(err, 'Enter a valid USN, for example 1RN23CS001.');

    const btn = $('#certSubmit');
    btn.disabled = true;
    try {
      const d = await rpc('get_verified_certificate', { p_usn: usn });
      state.cert = d;
      $('#certResult').hidden = false;
      await drawCertificate(d);
    } catch (ex) {
      const msg = String((ex && ex.message) || '');
      if (ex && ex.code === 'NO_CONFIG') setText(err, NO_CONFIG_MSG);
      else if (/CERTIFICATES_CLOSED/.test(msg)) setText(err, 'Certificates are yet to open.');
      else if (/NOT_REGISTERED/.test(msg)) setText(err, 'This USN is not registered.');
      else if (/NOT_VERIFIED/.test(msg)) setText(err, 'No verified attendance was found for this USN. A volunteer must have verified at least 3 stamped bags on Dec 2.');
      else setText(err, NETWORK_MSG);
    } finally {
      btn.disabled = false;
    }
  });

  function loadImage(srcList) {
    return new Promise((resolve) => {
      const list = srcList.slice();
      const tryNext = () => {
        if (!list.length) return resolve(null);
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = tryNext;
        img.src = list.shift();
      };
      tryNext();
    });
  }

  function verifyUrl(id) {
    const base = location.href.split('#')[0].split('?')[0];
    return base + '?verify=' + encodeURIComponent(id);
  }

  function wrapText(ctx, text, x, y, maxW, lh) {
    const words = text.split(' ');
    let line = '';
    words.forEach((w) => {
      const test = line ? line + ' ' + w : w;
      if (ctx.measureText(test).width > maxW && line) {
        ctx.fillText(line, x, y);
        line = w; y += lh;
      } else { line = test; }
    });
    if (line) ctx.fillText(line, x, y);
    return y;
  }

  async function drawCertificate(d) {
    try {
      await Promise.all([
        document.fonts.load('800 80px Fraunces'),
        document.fonts.load('700 30px Fraunces'),
        document.fonts.load('700 30px "Plus Jakarta Sans"'),
        document.fonts.load('800 30px "Plus Jakarta Sans"'),
        document.fonts.load('600 30px "Plus Jakarta Sans"')
      ]);
    } catch (_) {}

    const canvas = $('#certCanvas');
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    const GREEN = '#1E4620', TERRA = '#B84A27', GOLD = '#EFA02E', INK = '#181818';

    // Paper
    ctx.fillStyle = '#FBF7EE';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(24,24,24,0.025)';
    for (let x = 0; x < W; x += 84) ctx.fillRect(x, 0, 1, H);

    // Borders
    ctx.strokeStyle = GREEN; ctx.lineWidth = 14; ctx.strokeRect(40, 40, W - 80, H - 80);
    ctx.strokeStyle = INK; ctx.lineWidth = 3; ctx.strokeRect(66, 66, W - 132, H - 132);
    ctx.strokeStyle = GOLD; ctx.lineWidth = 6; ctx.strokeRect(78, 78, W - 156, H - 156);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';

    // Logo (local public/ only)
    const logo = await loadImage(['/rnsit-logo.webp', '/public/rnsit-logo.webp', './public/rnsit-logo.webp']);
    let y = 190;
    if (logo) {
      const lh = 120, lw = logo.width * (lh / logo.height);
      ctx.drawImage(logo, W / 2 - lw / 2, 112, lw, lh);
      y = 280;
    }

    ctx.fillStyle = INK;
    ctx.font = '800 30px "Plus Jakarta Sans", sans-serif';
    ctx.fillText('RNS INSTITUTE OF TECHNOLOGY, BENGALURU', W / 2, y);

    ctx.fillStyle = TERRA;
    ctx.font = '800 26px "Plus Jakarta Sans", sans-serif';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '6px';
    ctx.fillText('PLASTIC-FREE KADALEKAYI PARISHE 2026', W / 2, y + 48);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';

    ctx.fillStyle = GREEN;
    ctx.font = '800 92px Fraunces, Georgia, serif';
    ctx.fillText('Certificate of Participation', W / 2, y + 170);

    ctx.fillStyle = INK;
    ctx.font = '600 30px "Plus Jakarta Sans", sans-serif';
    ctx.fillText('This is to certify that', W / 2, y + 240);

    // Name
    ctx.fillStyle = GREEN;
    let size = 84;
    ctx.font = '800 ' + size + 'px Fraunces, Georgia, serif';
    while (ctx.measureText(d.full_name).width > W - 360 && size > 40) {
      size -= 4;
      ctx.font = '800 ' + size + 'px Fraunces, Georgia, serif';
    }
    ctx.fillText(d.full_name, W / 2, y + 340);
    const nw = Math.min(ctx.measureText(d.full_name).width + 60, W - 300);
    ctx.fillStyle = INK; ctx.fillRect(W / 2 - nw / 2, y + 362, nw, 3);

    ctx.fillStyle = INK;
    ctx.font = '700 30px "Plus Jakarta Sans", sans-serif';
    ctx.fillText('USN: ' + d.usn + '   |   ' + d.department, W / 2, y + 420);

    ctx.font = '600 30px "Plus Jakarta Sans", sans-serif';
    wrapText(
      ctx,
      'has participated in Plastic-Free Kadalekayi Parishe 2026, upcycling old newspapers into carry bags for street vendors at the Basavanagudi Kadalekayi Parishe, held on 2 December 2026 at RNS Institute of Technology, Bengaluru.',
      W / 2, y + 480, W - 440, 44
    );

    // Footer: ID + QR
    const url = verifyUrl(d.certificate_id);
    const qrSize = 170, qx = W - 78 - 60 - qrSize, qy = H - 78 - 40 - qrSize;
    ctx.fillStyle = '#fff'; ctx.fillRect(qx - 12, qy - 12, qrSize + 24, qrSize + 24);
    ctx.strokeStyle = INK; ctx.lineWidth = 3; ctx.strokeRect(qx - 12, qy - 12, qrSize + 24, qrSize + 24);
    drawQR(ctx, url, qx, qy, qrSize);

    ctx.textAlign = 'left';
    ctx.fillStyle = INK;
    ctx.font = '800 22px "Plus Jakarta Sans", sans-serif';
    ctx.fillText('CERTIFICATE ID', 150, H - 78 - 110);
    ctx.fillStyle = TERRA;
    ctx.font = '800 44px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(d.certificate_id, 150, H - 78 - 62);
    ctx.fillStyle = INK;
    ctx.font = '600 22px "Plus Jakarta Sans", sans-serif';
    ctx.fillText('Bags verified in person by a volunteer on event day.', 150, H - 78 - 24);

    ctx.textAlign = 'center';
    ctx.fillStyle = INK;
    ctx.font = '700 20px "Plus Jakarta Sans", sans-serif';
    ctx.fillText('Scan to verify', qx + qrSize / 2, qy + qrSize + 40);

    ctx.fillStyle = GREEN;
    ctx.font = '700 28px "Noto Sans Kannada", sans-serif';
    ctx.fillText('\u0CA8\u0CAE\u0CCD\u0CAE \u0CAC\u0CC6\u0C82\u0C97\u0CB3\u0CC2\u0CB0\u0CC1 \u00B7 \u0CA8\u0CAE\u0CCD\u0CAE \u0CAA\u0CB0\u0CBF\u0CB7\u0CC6', W / 2, H - 78 - 30);
  }

  function drawQR(ctx, text, x, y, size) {
    if (typeof qrcode !== 'function') return;
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    const cell = size / n;
    ctx.fillStyle = '#181818';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (qr.isDark(r, c)) ctx.fillRect(Math.round(x + c * cell), Math.round(y + r * cell), Math.ceil(cell), Math.ceil(cell));
      }
    }
  }

  $('#certDownload').addEventListener('click', () => {
    const canvas = $('#certCanvas');
    try {
      const a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = (state.cert ? state.cert.certificate_id : 'certificate') + '.png';
      document.body.appendChild(a); a.click(); a.remove();
    } catch (_) {
      setText($('#certError'), 'Download is blocked by the browser here. Use Print / Save PDF instead.');
    }
  });
  $('#certPrint').addEventListener('click', () => window.print());

  /* ---------- Certificate authenticity (QR landing) ---------- */
  async function checkVerifyParam() {
    const id = new URLSearchParams(location.search).get('verify');
    if (!id) return;
    const body = $('#vfyBody');
    body.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'form-note';
    p.textContent = 'Checking certificate ' + id + '...';
    body.appendChild(p);
    openModal('verifyModal');

    try {
      const r = await rpc('verify_certificate', { p_cert_id: id });
      body.innerHTML = '';
      if (r && r.valid) {
        const card = document.createElement('div');
        card.className = 'pass';
        const lines = [
          ['Status', 'Valid certificate'],
          ['Name', r.full_name],
          ['USN', r.usn],
          ['Department', r.department],
          ['Certificate ID', r.certificate_id]
        ];
        const dl = document.createElement('dl');
        dl.className = 'pass-grid';
        lines.forEach(([k, v]) => {
          const div = document.createElement('div');
          div.className = 'wide';
          const dt = document.createElement('dt'); dt.textContent = k;
          const dd = document.createElement('dd'); dd.textContent = v;
          div.append(dt, dd); dl.appendChild(div);
        });
        card.appendChild(dl);
        body.appendChild(card);
      } else {
        const m = document.createElement('p');
        m.className = 'form-error';
        m.textContent = 'No certificate was found with this ID.';
        body.appendChild(m);
      }
    } catch (ex) {
      body.innerHTML = '';
      const m = document.createElement('p');
      m.className = 'form-error';
      m.textContent = ex && ex.code === 'NO_CONFIG' ? NO_CONFIG_MSG : NETWORK_MSG;
      body.appendChild(m);
    }
  }

  /* ---------- Init ---------- */
  initDockObserver();
  applyPhase();
  loadPhase();
  checkVerifyParam();
})();
