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

  const state = { phase: 'PRE_EVENT', pin: null, cert: null, verifiedRows: [], lookup: null };

  async function rpc(name, args) {
    if (!sb) {
      throw { code: 'NO_CONFIG', message: 'NO_CONFIG' };
    }
    const { data, error } = await sb.rpc(name, args || {});
    if (error) throw error;
    return data;
  }

  const setText = (el, msg) => { el.textContent = msg || ''; };
  const NO_CONFIG_MSG = 'The website is not connected to Supabase yet. Add your project URL and anon key in config.js.';
  const NETWORK_MSG = 'Something went wrong. Please check your connection and try again.';

  /* ---------- Modal / drawer manager ---------- */
  let lastFocus = null;

  function openModal(id) {
    closeAll(true);
    const el = document.getElementById(id);
    if (!el) return;
    lastFocus = document.activeElement;
    el.classList.add('open');
    el.setAttribute('aria-hidden', 'false');
    document.body.classList.add('lock');
    const focusable = el.querySelector('input:not([type=hidden]):not([disabled]), select, button:not(.modal-close)');
    setTimeout(() => focusable && focusable.focus({ preventScroll: true }), 60);
  }

  function closeAll(keepLock) {
    $$('.overlay.open').forEach((o) => {
      o.classList.remove('open');
      o.setAttribute('aria-hidden', 'true');
    });
    if (!keepLock) {
      document.body.classList.remove('lock');
      if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
    }
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { closeAll(); }
  });

  /* ---------- Tactile button press feedback ---------- */
  const PRESS_SELECTOR = '.pill, .btn, .modal-close, .menu-link';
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

  /* ---------- Navigation ---------- */
  function scrollToId(id) {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  $('#btnWhatToDo').addEventListener('click', () => scrollToId('what-to-do'));
  $('#btnMenu').addEventListener('click', () => openModal('menuDrawer'));

  $$('[data-nav]').forEach((a) => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      const id = a.getAttribute('href').slice(1);
      closeAll();
      setTimeout(() => scrollToId(id), 60);
    });
  });

  $('#menuVolunteer').addEventListener('click', () => {
    openModal('volunteerModal');
    if (state.pin) refreshVerifiedList();
  });

  $('#menuCert').addEventListener('click', () => {
    if (state.phase !== 'POST_EVENT') return;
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
    if (closed) {
      cert.textContent = 'Certificates';
      cert.setAttribute('aria-disabled', 'false');
    } else {
      cert.textContent = 'Certificates (Yet to Open)';
      cert.setAttribute('aria-disabled', 'true');
    }
  }

  async function loadPhase() {
    try {
      const phase = await rpc('get_event_phase');
      if (phase) state.phase = phase;
    } catch (_) { /* keep default */ }
    applyPhase();
  }

  /* ---------- Student registration ---------- */
  const regForm = $('#regForm');
  const regUsn = $('#regUsn');
  const regPhone = $('#regPhone');

  $$('[data-register]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.phase === 'POST_EVENT') return;
      showRegForm();
      openModal('registerModal');
    });
  });

  function showRegForm() {
    regForm.hidden = false;
    $('#regPass').hidden = true;
    $('#regTitle').textContent = 'Pre-Registration';
  }

  regUsn.addEventListener('input', () => {
    const pos = regUsn.selectionStart;
    regUsn.value = regUsn.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    try { regUsn.setSelectionRange(pos, pos); } catch (_) {}
  });
  regPhone.addEventListener('input', () => { regPhone.value = regPhone.value.replace(/\D/g, '').slice(0, 10); });

  function fieldErr(name, msg) {
    const span = $('[data-err="' + name + '"]', regForm);
    const input = regForm.elements[name];
    setText(span, msg);
    if (input) input.setAttribute('aria-invalid', msg ? 'true' : 'false');
  }

  regForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#regError');
    setText(err, '');

    const name = regForm.elements.name.value.trim().replace(/\s+/g, ' ');
    const usn = regForm.elements.usn.value.trim().toUpperCase();
    const department = regForm.elements.department.value;
    const email = regForm.elements.email.value.trim();
    const phone = regForm.elements.phone.value.trim();

    let ok = true;
    const check = (field, cond, msg) => { fieldErr(field, cond ? '' : msg); if (!cond) ok = false; };
    check('name', name.length >= 2, 'Please enter your full name.');
    check('usn', USN_RE.test(usn), 'Enter a valid USN, for example 1RN23CS001.');
    check('department', !!department, 'Please select your department.');
    check('email', EMAIL_RE.test(email), 'Enter a valid college email address.');
    check('phone', PHONE_RE.test(phone), 'Enter a 10 digit phone number.');
    if (!ok) return;

    const btn = $('#regSubmit');
    btn.disabled = true;
    const prev = btn.innerHTML;
    btn.textContent = 'Submitting...';

    try {
      const data = await rpc('register_student', {
        p_full_name: name, p_usn: usn, p_department: department, p_email: email, p_phone: phone
      });
      renderPass(data);
      regForm.reset();
    } catch (ex) {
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
      return setText(err, 'This USN has already been registered. Each USN can register only once.');
    }
    if (/REGISTRATION_CLOSED/.test(msg)) {
      state.phase = 'POST_EVENT'; applyPhase();
      return setText(err, 'Registration is closed.');
    }
    if (ex && ex.code === '23514') return setText(err, 'Some details look invalid. Please re-check the form.');
    setText(err, NETWORK_MSG);
  }

  function renderPass(d) {
    $('#passName').textContent = d.full_name;
    $('#passUsn').textContent = d.usn;
    $('#passDept').textContent = d.department;
    $('#passId').textContent = d.reg_code;
    regForm.hidden = true;
    $('#regPass').hidden = false;
    $('#regTitle').textContent = 'You are registered';
    $('#regPass').scrollIntoView({ block: 'nearest' });
  }

  $('#passPrint').addEventListener('click', () => window.print());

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
